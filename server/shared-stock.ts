import { createHash, randomBytes, randomInt, randomUUID } from "node:crypto";
import { sql, type SQL } from "drizzle-orm";
import type { PremiumProof } from "../shared/premium";
import {
  MAX_SHARED_STOCK_MEMBERS,
  MAX_SHARED_STOCK_PRODUCTS,
  type OperationResult,
  type SharedStockError,
  type SharedStockItem,
  type SharedStockMember,
  type StockOperation,
  type SyncInput,
  type SyncResponse,
} from "../shared/shared-stock";
import { getDb } from "./db";
import { verifyPremiumProof } from "./premium-verification";

const DAY_MS = 24 * 60 * 60 * 1000;
const INVITATION_MS = DAY_MS;
const MAX_PENDING_INVITATIONS = 10;
/**
 * Le renouvellement n'est connu que lorsque le responsable ouvre l'app : ce
 * délai évite de couper son équipe entre-temps. Il est déjà compté pour Apple.
 */
const ANDROID_RENEWAL_MARGIN_MS = 16 * DAY_MS;

/** Sans I, L, O, 0 ni 1, faciles à confondre lors d'une dictée. */
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const CODE_LENGTH = 8;

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Failure = { ok: false; error: SharedStockError };
export type Result<T> = ({ ok: true } & T) | Failure;

const fail = (error: SharedStockError): Failure => ({ ok: false, error });
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const newToken = () => randomBytes(32).toString("base64url");
const round = (value: number) => Math.round(value * 1e6) / 1e6;

export function normalizeInvitationCode(code: string): string {
  return code.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

async function rows<T>(tx: Tx, query: SQL): Promise<T[]> {
  return (await tx.execute(query)).rows as T[];
}

/** Une base indisponible doit rester une erreur, jamais ressembler à un retrait. */
async function transaction<T>(run: (tx: Tx) => Promise<T>): Promise<T> {
  const db = await getDb();
  if (!db) throw new Error("Base de données indisponible");
  return db.transaction(run);
}

type Subscription = { key: string; until: Date };

async function checkSubscription(proof: PremiumProof): Promise<Subscription | Failure> {
  // Toujours exigé ici, même en mode observation : seule la version qui
  // propose le partage appelle ces fonctions, et elle envoie une preuve.
  const check = await verifyPremiumProof(proof);
  if (check.status === "unavailable") return fail("premium_unavailable");
  if (check.status === "inactive") return fail("premium_required");
  const margin = proof.platform === "android" ? ANDROID_RENEWAL_MARGIN_MS : 0;
  return { key: check.subscriptionKey, until: new Date(check.expiresAt + margin) };
}

type Membership = {
  memberId: string;
  role: SharedStockMember["role"];
  stockId: string;
  stockName: string;
  subscriptionKey: string;
  version: number;
  active: boolean;
};

/** Verrouille le stock : les écritures d'un même partage passent une par une. */
async function authenticate(tx: Tx, token: string): Promise<Membership | undefined> {
  const [member] = await rows<Membership>(tx, sql`
    SELECT m."id" AS "memberId", m."role", s."id" AS "stockId", s."name" AS "stockName",
      s."subscriptionKey", s."version", s."premiumUntil" > now() AS "active"
    FROM "sharedStocks" s JOIN "sharedStockMembers" m ON m."stockId" = s."id"
    WHERE m."tokenHash" = ${hash(token)} AND m."removedAt" IS NULL
    FOR UPDATE OF s, m`);
  return member;
}

async function asOwner<T extends object>(
  token: string,
  run: (tx: Tx, owner: Membership) => Promise<Result<T>>,
): Promise<Result<T>> {
  return transaction(async (tx) => {
    const member = await authenticate(tx, token);
    if (!member) return fail("not_member");
    if (member.role !== "owner") return fail("not_owner");
    return run(tx, member);
  });
}

export async function createSharedStock(
  stockName: string,
  memberName: string,
  proof: PremiumProof,
): Promise<Result<{ token: string }>> {
  const subscription = await checkSubscription(proof);
  if ("ok" in subscription) return subscription;
  return transaction<Result<{ token: string }>>(async (tx) => {
    const stockId = randomUUID();
    const created = await rows(tx, sql`
      INSERT INTO "sharedStocks" ("id", "name", "subscriptionKey", "premiumUntil")
      VALUES (${stockId}, ${stockName}, ${subscription.key}, ${subscription.until})
      ON CONFLICT ("subscriptionKey") DO NOTHING RETURNING "id"`);
    if (created.length === 0) return fail("already_exists");
    const token = newToken();
    await tx.execute(sql`
      INSERT INTO "sharedStockMembers" ("id", "stockId", "name", "role", "tokenHash")
      VALUES (${randomUUID()}, ${stockId}, ${memberName}, 'owner', ${hash(token)})`);
    return { ok: true, token };
  });
}

/**
 * Téléphone changé ou application réinstallée : l'abonnement restauré prouve
 * que c'est le responsable. L'ancien téléphone perd son accès.
 */
export async function recoverSharedStock(proof: PremiumProof): Promise<Result<{ token: string }>> {
  const subscription = await checkSubscription(proof);
  if ("ok" in subscription) return subscription;
  return transaction<Result<{ token: string }>>(async (tx) => {
    const token = newToken();
    const recovered = await rows(tx, sql`
      UPDATE "sharedStockMembers" m SET "tokenHash" = ${hash(token)}
      FROM "sharedStocks" s
      WHERE m."stockId" = s."id" AND m."role" = 'owner' AND s."subscriptionKey" = ${subscription.key}
      RETURNING m."id"`);
    return recovered.length > 0 ? { ok: true, token } : fail("not_found");
  });
}

async function countMembers(tx: Tx, stockId: string): Promise<number> {
  const [{ count }] = await rows<{ count: number }>(tx, sql`
    SELECT count(*)::int AS "count" FROM "sharedStockMembers"
    WHERE "stockId" = ${stockId} AND "removedAt" IS NULL`);
  return count;
}

export async function createInvitation(token: string): Promise<Result<{ code: string; expiresAt: number }>> {
  return asOwner(token, async (tx, owner) => {
    if (!owner.active) return fail("paused");
    if ((await countMembers(tx, owner.stockId)) >= MAX_SHARED_STOCK_MEMBERS) return fail("full");
    // Les codes périmés, puis les plus anciens au-delà du plafond.
    await tx.execute(sql`
      DELETE FROM "sharedStockInvitations" WHERE "stockId" = ${owner.stockId} AND ("expiresAt" <= now()
        OR "codeHash" IN (SELECT "codeHash" FROM "sharedStockInvitations" WHERE "stockId" = ${owner.stockId}
          ORDER BY "expiresAt" DESC OFFSET ${MAX_PENDING_INVITATIONS - 1}))`);
    const code = Array.from({ length: CODE_LENGTH }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join("");
    const expiresAt = Date.now() + INVITATION_MS;
    await tx.execute(sql`
      INSERT INTO "sharedStockInvitations" ("codeHash", "stockId", "expiresAt")
      VALUES (${hash(code)}, ${owner.stockId}, ${new Date(expiresAt)})`);
    return { ok: true, code, expiresAt };
  });
}

export async function joinSharedStock(
  code: string,
  memberName: string,
): Promise<Result<{ token: string; stockName: string }>> {
  const codeHash = hash(normalizeInvitationCode(code));
  return transaction<Result<{ token: string; stockName: string }>>(async (tx) => {
    const [stock] = await rows<{ id: string; name: string; active: boolean }>(tx, sql`
      SELECT s."id", s."name", s."premiumUntil" > now() AS "active"
      FROM "sharedStocks" s JOIN "sharedStockInvitations" i ON i."stockId" = s."id"
      WHERE i."codeHash" = ${codeHash} AND i."expiresAt" > now()
      FOR UPDATE OF s, i`);
    if (!stock) return fail("invalid_code");
    if (!stock.active) return fail("paused");
    if ((await countMembers(tx, stock.id)) >= MAX_SHARED_STOCK_MEMBERS) return fail("full");
    // Un code ne sert qu'une fois.
    await tx.execute(sql`DELETE FROM "sharedStockInvitations" WHERE "codeHash" = ${codeHash}`);
    const token = newToken();
    await tx.execute(sql`
      INSERT INTO "sharedStockMembers" ("id", "stockId", "name", "role", "tokenHash")
      VALUES (${randomUUID()}, ${stock.id}, ${memberName}, 'editor', ${hash(token)})`);
    return { ok: true, token, stockName: stock.name };
  });
}

export async function renameSharedStock(token: string, name: string): Promise<Result<object>> {
  return asOwner(token, async (tx, owner) => {
    await tx.execute(sql`UPDATE "sharedStocks" SET "name" = ${name} WHERE "id" = ${owner.stockId}`);
    return { ok: true };
  });
}

export async function removeMember(token: string, memberId: string): Promise<Result<object>> {
  return asOwner(token, async (tx, owner) => {
    const removed = await rows(tx, sql`
      UPDATE "sharedStockMembers" SET "removedAt" = now()
      WHERE "id" = ${memberId} AND "stockId" = ${owner.stockId} AND "role" <> 'owner' AND "removedAt" IS NULL
      RETURNING "id"`);
    return removed.length > 0 ? { ok: true } : fail("not_found");
  });
}

/** Un invité quitte le partage ; le responsable le supprime pour tous. */
export async function leaveSharedStock(token: string): Promise<Result<object>> {
  return transaction<Result<object>>(async (tx) => {
    const member = await authenticate(tx, token);
    if (!member) return fail("not_member");
    await tx.execute(
      member.role === "owner"
        ? sql`DELETE FROM "sharedStocks" WHERE "id" = ${member.stockId}`
        : sql`UPDATE "sharedStockMembers" SET "removedAt" = now() WHERE "id" = ${member.memberId}`,
    );
    return { ok: true };
  });
}

async function applyOperation(
  tx: Tx,
  member: Membership,
  operation: StockOperation,
): Promise<OperationResult["status"]> {
  const { stockId } = member;
  const known = await rows(tx, sql`
    SELECT 1 FROM "sharedStockMovements" WHERE "stockId" = ${stockId} AND "id" = ${operation.id}`);
  if (known.length > 0) return "applied";

  const [current] = await rows<{ quantity: number; unit: string }>(tx, sql`
    SELECT "quantity"::float8 AS "quantity", "unit" FROM "sharedStockItems"
    WHERE "stockId" = ${stockId} AND "amm" = ${operation.amm}`);
  const before = current?.quantity ?? 0;
  if (before > 0 && current.unit !== operation.unite) return "unit_mismatch";
  const after = Math.max(0, round(before + operation.delta));

  if (before === 0 && after > 0) {
    const [{ count }] = await rows<{ count: number }>(tx, sql`
      SELECT count(*)::int AS "count" FROM "sharedStockItems" WHERE "stockId" = ${stockId} AND "quantity" > 0`);
    if (count >= MAX_SHARED_STOCK_PRODUCTS) return "too_many_products";
  }

  const version = ++member.version;
  // Une horloge de téléphone en avance ne doit pas dater un mouvement dans le futur.
  const occurredAt = new Date(Math.min(operation.occurredAt, Date.now()));
  if (current || after > 0) {
    await tx.execute(sql`
      INSERT INTO "sharedStockItems" ("stockId", "amm", "product", "quantity", "unit", "addedAt", "version")
      VALUES (${stockId}, ${operation.amm}, ${JSON.stringify(operation.product)}::jsonb, ${after},
        ${operation.unite}, ${occurredAt}, ${version})
      ON CONFLICT ("stockId", "amm") DO UPDATE SET "product" = excluded."product", "quantity" = excluded."quantity",
        "unit" = excluded."unit", "version" = excluded."version",
        "addedAt" = CASE WHEN "sharedStockItems"."quantity" > 0 THEN "sharedStockItems"."addedAt" ELSE excluded."addedAt" END`);
  }
  await tx.execute(sql`
    INSERT INTO "sharedStockMovements"
      ("stockId", "id", "memberId", "amm", "productName", "requestedDelta", "appliedDelta", "unit", "occurredAt", "version")
    VALUES (${stockId}, ${operation.id}, ${member.memberId}, ${operation.amm},
      ${operation.product.secondaryName || operation.product.nom}, ${operation.delta}, ${round(after - before)},
      ${operation.unite}, ${occurredAt}, ${version})`);
  return "applied";
}

/** Prolonge le partage avec l'abonnement actuel du responsable. */
async function renew(tx: Tx, member: Membership, subscription: Subscription): Promise<void> {
  // Un abonnement ne porte qu'un seul partage, même après un changement de formule.
  const renewed = await rows<{ active: boolean }>(tx, sql`
    UPDATE "sharedStocks" SET "subscriptionKey" = ${subscription.key}, "premiumUntil" = ${subscription.until}
    WHERE "id" = ${member.stockId} AND NOT EXISTS (
      SELECT 1 FROM "sharedStocks" WHERE "subscriptionKey" = ${subscription.key} AND "id" <> ${member.stockId})
    RETURNING "premiumUntil" > now() AS "active"`);
  if (renewed.length > 0) member.active = renewed[0].active;
}

export async function syncSharedStock(input: SyncInput): Promise<Result<SyncResponse>> {
  // Appel à Google avant la transaction, pour ne pas bloquer l'équipe pendant ce temps.
  const subscription = input.proof ? await checkSubscription(input.proof) : undefined;
  return transaction<Result<SyncResponse>>(async (tx) => {
    const member = await authenticate(tx, input.token);
    if (!member) return fail("not_member");
    if (member.role === "owner" && subscription && !("ok" in subscription)) await renew(tx, member, subscription);
    await tx.execute(sql`UPDATE "sharedStockMembers" SET "lastSeenAt" = now() WHERE "id" = ${member.memberId}`);

    const results: OperationResult[] = [];
    if (member.active) {
      const initialVersion = member.version;
      for (const operation of input.operations) {
        results.push({ id: operation.id, status: await applyOperation(tx, member, operation) });
      }
      if (member.version !== initialVersion) {
        await tx.execute(sql`UPDATE "sharedStocks" SET "version" = ${member.version} WHERE "id" = ${member.stockId}`);
      }
    }

    // Version inconnue du serveur (base restaurée à une date antérieure) : tout renvoyer.
    const full = input.since === 0 || input.since > member.version;
    const items = await rows<Pick<SharedStockItem, "amm" | "quantite" | "unite"> & {
      product: Omit<SharedStockItem, "amm" | "quantite" | "unite" | "dateAjout">;
      addedAt: number;
    }>(tx, sql`
      SELECT "amm", "product", "quantity"::float8 AS "quantite", "unit" AS "unite",
        (extract(epoch FROM "addedAt") * 1000)::float8 AS "addedAt"
      FROM "sharedStockItems"
      WHERE "stockId" = ${member.stockId} AND ${full ? sql`"quantity" > 0` : sql`"version" > ${input.since}`}
      ORDER BY "addedAt", "amm"`);
    const members = await rows<SharedStockMember>(tx, sql`
      SELECT "id", "name", "role" FROM "sharedStockMembers"
      WHERE "stockId" = ${member.stockId} AND "removedAt" IS NULL
      ORDER BY "role" = 'owner' DESC, "createdAt"`);

    return {
      ok: true,
      stockName: member.stockName,
      status: member.active ? "active" : "paused",
      memberId: member.memberId,
      members,
      version: member.version,
      full,
      items: items.map(({ product, addedAt, ...item }) => ({
        ...product,
        ...item,
        dateAjout: new Date(addedAt).toISOString(),
      })),
      results,
    };
  });
}
