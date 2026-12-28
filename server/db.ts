import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { InsertUser, users, devices, Device } from "../drizzle/schema";
import { ENV } from "./_core/env";

let _db: ReturnType<typeof drizzle> | null = null;

// Lazily create the drizzle instance so local tooling can run without a DB.
export async function getDb() {
  if (!_db && process.env.DATABASE_URL) {
    try {
      const pool = new Pool({
        connectionString: process.env.DATABASE_URL,
        ssl: { rejectUnauthorized: false },
      });
      _db = drizzle(pool);
    } catch (error) {
      console.warn("[Database] Failed to connect:", error);
      _db = null;
    }
  }
  return _db;
}

/**
 * Ajoute la colonne du compteur mensuel si elle manque. Sans elle, toutes les
 * requêtes sur devices échouent et le serveur ne compte plus rien.
 * Sans effet si la colonne existe déjà.
 */
export async function ensureDeviceSchema(): Promise<void> {
  const db = await getDb();
  if (!db) return;
  try {
    await db.execute(
      sql`ALTER TABLE "devices" ADD COLUMN IF NOT EXISTS "searchPeriod" varchar(7) NOT NULL DEFAULT '1970-01'`,
    );
    console.log("[Database] Structure de devices à jour");
  } catch (error) {
    console.error("[Database] ensureDeviceSchema error:", error);
  }
}

export async function upsertUser(user: InsertUser): Promise<void> {
  if (!user.openId) {
    throw new Error("User openId is required for upsert");
  }

  const db = await getDb();
  if (!db) {
    console.warn("[Database] Cannot upsert user: database not available");
    return;
  }

  try {
    const values: InsertUser = {
      openId: user.openId,
    };
    const updateSet: Record<string, unknown> = {};

    const textFields = ["name", "email", "loginMethod"] as const;
    type TextField = (typeof textFields)[number];

    const assignNullable = (field: TextField) => {
      const value = user[field];
      if (value === undefined) return;
      const normalized = value ?? null;
      values[field] = normalized;
      updateSet[field] = normalized;
    };

    textFields.forEach(assignNullable);

    if (user.lastSignedIn !== undefined) {
      values.lastSignedIn = user.lastSignedIn;
      updateSet.lastSignedIn = user.lastSignedIn;
    }
    if (user.role !== undefined) {
      values.role = user.role;
      updateSet.role = user.role;
    } else if (user.openId === ENV.ownerOpenId) {
      values.role = "admin";
      updateSet.role = "admin";
    }

    if (!values.lastSignedIn) {
      values.lastSignedIn = new Date();
    }

    if (Object.keys(updateSet).length === 0) {
      updateSet.lastSignedIn = new Date();
    }

    await db
      .insert(users)
      .values(values)
      .onConflictDoUpdate({
        target: users.openId,
        set: updateSet,
      });
  } catch (error) {
    console.error("[Database] Failed to upsert user:", error);
    throw error;
  }
}

export async function getUserByOpenId(openId: string) {
  const db = await getDb();
  if (!db) {
    console.warn("[Database] Cannot get user: database not available");
    return undefined;
  }

  const result = await db.select().from(users).where(eq(users.openId, openId)).limit(1);

  return result.length > 0 ? result[0] : undefined;
}

// ─── Device tracking (Freemium counter) ──────────────────────────────────────

/**
 * Synchronise un appareil avec le serveur.
 * Crée l'entrée si absente, met à jour isPremium et lastSeen si présente.
 * Retourne l'état actuel de l'appareil (searchCount, isPremium).
 *
 * @param allowDowngrade - Si false (défaut), ne rétrograde pas isPremium de true→false.
 *   Utilisé au démarrage de l'app pour éviter d'écraser le statut Premium avant que
 *   IAPProvider ait vérifié l'abonnement Google Play/Apple.
 *   Mettre à true uniquement quand IAPProvider confirme l'expiration de l'abonnement.
 */
export async function syncDevice(
  deviceId: string,
  isPremium: boolean,
  allowDowngrade = true
): Promise<Device | null> {
  const db = await getDb();
  if (!db) return null;
  try {
    const now = new Date();
    const currentPeriod = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
    if (!allowDowngrade && !isPremium) {
      // Mode démarrage : ne pas écraser isPremium:true par false.
      // On met uniquement à jour lastSeen, et isPremium seulement si on passe à true.
      const existing = await db.select().from(devices).where(eq(devices.deviceId, deviceId)).limit(1);
      if (existing.length > 0 && existing[0].isPremium) {
        // L'appareil est déjà Premium en base → garder true, juste mettre à jour lastSeen
        await db
          .update(devices)
          .set({ lastSeen: new Date() })
          .where(eq(devices.deviceId, deviceId));
        const result = await db.select().from(devices).where(eq(devices.deviceId, deviceId)).limit(1);
        return result.length > 0 ? result[0] : null;
      }
      // Pas encore en base ou déjà false → comportement normal
    }
    await db
      .insert(devices)
      .values({ deviceId, isPremium, searchCount: 0, searchPeriod: currentPeriod })
      .onConflictDoUpdate({
        target: devices.deviceId,
        set: { isPremium, lastSeen: new Date() },
      });
    const result = await db.select().from(devices).where(eq(devices.deviceId, deviceId)).limit(1);
    if (result.length > 0 && result[0].searchPeriod !== currentPeriod) {
      await db
        .update(devices)
        .set({ searchCount: 0, searchPeriod: currentPeriod, lastSeen: new Date() })
        .where(eq(devices.deviceId, deviceId));
      result[0].searchCount = 0;
      result[0].searchPeriod = currentPeriod;
    }
    return result.length > 0 ? result[0] : null;
  } catch (error) {
    console.error("[Database] syncDevice error:", error);
    return null;
  }
}

/**
 * Incrémente le compteur de recherche pour un appareil.
 * Retourne { allowed, searchCount }.
 * En mode dégradé (pas de DB), retourne allowed: true pour ne pas bloquer l'utilisateur.
 */
export async function incrementDeviceSearch(
  deviceId: string,
  limit: number,
  amount: number = 1,
): Promise<{ allowed: boolean; searchCount: number }> {
  const db = await getDb();
  if (!db) return { allowed: true, searchCount: 0 }; // mode offline : autorisé

  const increment = Number.isFinite(amount) ? Math.max(1, Math.floor(amount)) : 1;

  try {
    const now = new Date();
    const currentPeriod = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
    const result = await db.select().from(devices).where(eq(devices.deviceId, deviceId)).limit(1);

    if (result.length === 0) {
      // Appareil inconnu : créer et autoriser
      if (increment > limit) return { allowed: false, searchCount: 0 };
      await db.insert(devices).values({ deviceId, searchCount: increment, isPremium: false, searchPeriod: currentPeriod });
      return { allowed: true, searchCount: increment };
    }

    const device = result[0];

    if (device.searchPeriod !== currentPeriod) {
      await db
        .update(devices)
        .set({ searchCount: 0, searchPeriod: currentPeriod, lastSeen: new Date() })
        .where(eq(devices.deviceId, deviceId));
      device.searchCount = 0;
      device.searchPeriod = currentPeriod;
    }

    // Si Premium côté serveur, toujours autorisé
    if (device.isPremium) {
      await db
        .update(devices)
        .set({ searchCount: device.searchCount + increment })
        .where(eq(devices.deviceId, deviceId));
      return { allowed: true, searchCount: device.searchCount + increment };
    }

    // Vérifier la limite
    if (device.searchCount + increment > limit) {
      return { allowed: false, searchCount: device.searchCount };
    }

    const newCount = device.searchCount + increment;
    await db
      .update(devices)
      .set({ searchCount: newCount })
      .where(eq(devices.deviceId, deviceId));
    return { allowed: true, searchCount: newCount };
  } catch (error) {
    console.error("[Database] incrementDeviceSearch error:", error);
    return { allowed: true, searchCount: 0 }; // mode dégradé : autorisé
  }
}
