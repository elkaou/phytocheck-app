import { sql } from "drizzle-orm";
import { getDb } from "./db";

/**
 * Tables du stock partagé, créées au démarrage si elles manquent (rejouable).
 * Seules les empreintes des jetons et des codes d'invitation sont enregistrées.
 */
const STATEMENTS = [
  sql`CREATE TABLE IF NOT EXISTS "sharedStocks" (
    "id" uuid PRIMARY KEY,
    "name" varchar(60) NOT NULL,
    "subscriptionKey" varchar(64) NOT NULL UNIQUE,
    "premiumUntil" timestamptz NOT NULL,
    "version" integer NOT NULL DEFAULT 0,
    "createdAt" timestamptz NOT NULL DEFAULT now()
  )`,
  sql`CREATE TABLE IF NOT EXISTS "sharedStockMembers" (
    "id" uuid PRIMARY KEY,
    "stockId" uuid NOT NULL REFERENCES "sharedStocks"("id") ON DELETE CASCADE,
    "name" varchar(40) NOT NULL,
    "role" varchar(16) NOT NULL,
    "tokenHash" varchar(64) NOT NULL UNIQUE,
    "createdAt" timestamptz NOT NULL DEFAULT now(),
    "lastSeenAt" timestamptz NOT NULL DEFAULT now(),
    "removedAt" timestamptz
  )`,
  sql`CREATE INDEX IF NOT EXISTS "sharedStockMembers_stockId" ON "sharedStockMembers" ("stockId")`,
  sql`CREATE TABLE IF NOT EXISTS "sharedStockInvitations" (
    "codeHash" varchar(64) PRIMARY KEY,
    "stockId" uuid NOT NULL REFERENCES "sharedStocks"("id") ON DELETE CASCADE,
    "expiresAt" timestamptz NOT NULL
  )`,
  sql`CREATE INDEX IF NOT EXISTS "sharedStockInvitations_stockId" ON "sharedStockInvitations" ("stockId")`,
  sql`CREATE TABLE IF NOT EXISTS "sharedStockItems" (
    "stockId" uuid NOT NULL REFERENCES "sharedStocks"("id") ON DELETE CASCADE,
    "amm" varchar(40) NOT NULL,
    "product" jsonb NOT NULL,
    "quantity" numeric(16,6) NOT NULL,
    "unit" varchar(2) NOT NULL,
    "addedAt" timestamptz NOT NULL,
    "version" integer NOT NULL,
    PRIMARY KEY ("stockId", "amm")
  )`,
  sql`CREATE TABLE IF NOT EXISTS "sharedStockMovements" (
    "stockId" uuid NOT NULL REFERENCES "sharedStocks"("id") ON DELETE CASCADE,
    "id" uuid NOT NULL,
    "memberId" uuid NOT NULL REFERENCES "sharedStockMembers"("id") ON DELETE CASCADE,
    "amm" varchar(40) NOT NULL,
    "productName" varchar(300) NOT NULL,
    "requestedDelta" numeric(16,6) NOT NULL,
    "appliedDelta" numeric(16,6) NOT NULL,
    "unit" varchar(2) NOT NULL,
    "occurredAt" timestamptz NOT NULL,
    "receivedAt" timestamptz NOT NULL DEFAULT now(),
    "version" integer NOT NULL,
    PRIMARY KEY ("stockId", "id")
  )`,
];

export async function ensureSharedStockSchema(): Promise<void> {
  const db = await getDb();
  if (!db) return;
  try {
    await db.transaction(async (tx) => {
      for (const statement of STATEMENTS) await tx.execute(statement);
    });
    console.log("[Database] Tables du stock partagé à jour");
  } catch (error) {
    console.error("[Database] ensureSharedStockSchema error:", error);
  }
}
