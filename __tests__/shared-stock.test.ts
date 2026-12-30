import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Ces tests vident les tables du stock partagé : ils exigent une base PostgreSQL
 * dédiée, désignée par TEST_DATABASE_URL, et sont ignorés sans elle.
 */
const { url, premium } = vi.hoisted(() => {
  const url = process.env.TEST_DATABASE_URL;
  if (url) process.env.DATABASE_URL = url;
  return { url, premium: { verifyPremiumProof: vi.fn(), decidePremium: vi.fn() } };
});
vi.mock("../server/premium-verification", () => premium);
vi.mock("../server/_core/llm", () => ({ invokeLLM: vi.fn() }));

import { getDb } from "../server/db";
import { appRouter } from "../server/routers";
import { ensureSharedStockSchema } from "../server/shared-stock-schema";
import { ATTEMPTS_PER_HOUR, resetAttempts } from "../server/shared-stock-router";

const DAY = 24 * 60 * 60 * 1000;
const proof = (token = "abonnement-1") => ({ platform: "ios" as const, token });
const api = appRouter.createCaller({
  user: null,
  req: { headers: { "cf-connecting-ip": "1.1.1.1" } },
  res: {},
} as any).sharedStock;

let expiresIn: number;
const operation = (delta: number, amm = "2000001", extra: object = {}) => ({
  id: randomUUID(),
  amm,
  delta,
  unite: "L" as const,
  occurredAt: Date.now(),
  product: { nom: `Produit ${amm}`, classification: "homologue", titulaire: "T", fonctions: "Herbicide", etat: "AUTORISE" },
  ...extra,
});
const ok = <T extends { ok: boolean }>(result: T) => {
  expect(result).toMatchObject({ ok: true });
  return result as Extract<T, { ok: true }>;
};
const sync = async (token: string, operations: ReturnType<typeof operation>[] = [], since = 0) =>
  ok(await api.sync({ token, since, operations }));
const create = async (subscription?: string) =>
  ok(await api.create({ stockName: "EARL Exemple", memberName: "Anne", proof: proof(subscription) })).token;
const invite = async (owner: string) => ok(await api.invite({ token: owner })).code;
const join = async (owner: string, memberName = "Paul") =>
  ok(await api.join({ code: await invite(owner), memberName })).token;
const execute = async (query: ReturnType<typeof sql>) => (await (await getDb())!.execute(query)).rows as any[];

describe.skipIf(!url)("stock partagé", () => {
  beforeEach(async () => {
    resetAttempts();
    expiresIn = 30 * DAY;
    premium.verifyPremiumProof.mockImplementation(async ({ token }: { token: string }) =>
      token === "expire"
        ? { status: "inactive", reason: "x" }
        : token === "panne"
          ? { status: "unavailable", reason: "x" }
          : { status: "active", subscriptionKey: token, expiresAt: Date.now() + expiresIn },
    );
    await ensureSharedStockSchema();
    await ensureSharedStockSchema();
    await execute(sql`TRUNCATE "sharedStocks" CASCADE`);
  });

  it("réserve la création à un abonnement confirmé", async () => {
    const attempt = (token: string) => api.create({ stockName: "S", memberName: "A", proof: proof(token) });
    expect(await attempt("expire")).toEqual({ ok: false, error: "premium_required" });
    expect(await attempt("panne")).toEqual({ ok: false, error: "premium_unavailable" });
    await create();
    expect(await attempt("abonnement-1")).toEqual({ ok: false, error: "already_exists" });
  });

  it("partage le stock avec un invité, sans exiger Premium de sa part", async () => {
    const owner = await create();
    await sync(owner, [operation(10), operation(5, "2000002")]);
    const guest = await join(owner);
    const received = await sync(guest);
    expect(received.items.map((item) => [item.amm, item.quantite])).toEqual([["2000001", 10], ["2000002", 5]]);
    expect(received.members.map(({ name, role }) => [name, role])).toEqual([["Anne", "owner"], ["Paul", "editor"]]);
    expect(received).toMatchObject({ stockName: "EARL Exemple", status: "active", full: true });
  });

  it("additionne les retraits faits hors ligne par deux personnes", async () => {
    const owner = await create();
    const guest = await join(owner);
    await sync(owner, [operation(10)]);
    await Promise.all([sync(owner, [operation(-2)]), sync(guest, [operation(-2)])]);
    expect((await sync(owner)).items[0].quantite).toBe(6);
  });

  it("garde des versions exactes quand toute l’équipe envoie en même temps", async () => {
    const owner = await create();
    const tokens = [owner, await join(owner, "B"), await join(owner, "C"), await join(owner, "D")];
    await Promise.all(tokens.flatMap((token) => Array.from({ length: 10 }, () => sync(token, [operation(0.1)]))));
    const { items, version } = await sync(owner);
    expect(items[0].quantite).toBe(4);
    expect(version).toBe(40);
  });

  it("ne compte qu’une fois un mouvement renvoyé après une coupure", async () => {
    const owner = await create();
    const add = operation(10);
    await sync(owner, [add]);
    expect((await sync(owner, [add, add])).results.map((result) => result.status)).toEqual(["applied", "applied"]);
    expect((await sync(owner)).items[0].quantite).toBe(10);
  });

  it("ne descend jamais sous zéro et enregistre le retrait réel", async () => {
    const owner = await create();
    await sync(owner, [operation(3), operation(-5)]);
    const { items, version } = await sync(owner, [operation(2)]);
    expect(items[0].quantite).toBe(2);
    expect(version).toBe(3);
    const movements = await execute(sql`
      SELECT "requestedDelta"::float8 AS r, "appliedDelta"::float8 AS a FROM "sharedStockMovements" ORDER BY "version"`);
    expect(movements).toEqual([{ r: 3, a: 3 }, { r: -5, a: -3 }, { r: 2, a: 2 }]);
  });

  it("n’envoie que les changements, y compris les produits retirés", async () => {
    const owner = await create();
    const { version } = await sync(owner, [operation(3), operation(4, "2000002")]);
    await sync(owner, [operation(-3)]);
    const changes = await sync(owner, [], version);
    expect(changes.full).toBe(false);
    expect(changes.items.map((item) => [item.amm, item.quantite])).toEqual([["2000001", 0]]);
    expect((await sync(owner)).items.map((item) => item.amm)).toEqual(["2000002"]);
    // Base restaurée à une date antérieure : le téléphone est en avance.
    expect(await sync(owner, [], 999)).toMatchObject({ full: true, version: 3 });
  });

  it("refuse de mélanger litres et kilos sans bloquer les autres mouvements", async () => {
    const owner = await create();
    const { results, items } = await sync(owner, [
      operation(3),
      operation(1, "2000001", { unite: "Kg" }),
      operation(1, "2000002"),
    ]);
    expect(results.map((result) => result.status)).toEqual(["applied", "unit_mismatch", "applied"]);
    expect(items).toHaveLength(2);
  });

  it("limite l’équipe à cinq, même si deux personnes entrent ensemble", async () => {
    const owner = await create();
    for (const name of ["B", "C", "D"]) await join(owner, name);
    const codes = [await invite(owner), await invite(owner)];
    const results = await Promise.all(codes.map((code) => api.join({ code, memberName: "E" })));
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.find((result) => !result.ok)).toEqual({ ok: false, error: "full" });
    expect(await api.invite({ token: owner })).toEqual({ ok: false, error: "full" });
  });

  it("n’accepte un code qu’une fois, avant son expiration, quelle que soit sa saisie", async () => {
    const owner = await create();
    const code = await invite(owner);
    expect(code).toMatch(/^[A-HJKMNP-Z2-9]{8}$/);
    const typed = `${code.slice(0, 4).toLowerCase()} - ${code.slice(4)}`;
    ok(await api.join({ code: typed, memberName: "Paul" }));
    expect(await api.join({ code, memberName: "Paul" })).toEqual({ ok: false, error: "invalid_code" });
    const late = await invite(owner);
    await execute(sql`UPDATE "sharedStockInvitations" SET "expiresAt" = now() - interval '1 second'`);
    expect(await api.join({ code: late, memberName: "Paul" })).toEqual({ ok: false, error: "invalid_code" });
  });

  it("bloque les essais de codes en série", async () => {
    for (let i = 0; i < ATTEMPTS_PER_HOUR; i++) await api.join({ code: "AAAA2222", memberName: "X" });
    expect(await api.join({ code: "AAAA2222", memberName: "X" })).toEqual({ ok: false, error: "too_many_attempts" });
  });

  it("retire un membre, et réserve la gestion au responsable", async () => {
    const owner = await create();
    const guest = await join(owner);
    const { members } = await sync(owner);
    for (const result of [
      await api.invite({ token: guest }),
      await api.rename({ token: guest, name: "X" }),
      await api.removeMember({ token: guest, memberId: members[0].id }),
    ]) {
      expect(result).toEqual({ ok: false, error: "not_owner" });
    }
    expect(await api.removeMember({ token: owner, memberId: members[0].id })).toEqual({ ok: false, error: "not_found" });
    ok(await api.removeMember({ token: owner, memberId: members[1].id }));
    expect(await api.sync({ token: guest, since: 0, operations: [operation(1)] })).toEqual({ ok: false, error: "not_member" });
  });

  it("isole les exploitations entre elles", async () => {
    const first = await create("abonnement-1");
    const second = await create("abonnement-2");
    await sync(first, [operation(10)]);
    const guestId = (await sync(await join(first))).memberId;
    expect((await sync(second)).items).toEqual([]);
    expect(await api.removeMember({ token: second, memberId: guestId })).toEqual({ ok: false, error: "not_found" });
  });

  it("met en pause sans rien effacer, puis reprend au renouvellement", async () => {
    const owner = await create();
    const guest = await join(owner);
    await sync(owner, [operation(10)]);
    await execute(sql`UPDATE "sharedStocks" SET "premiumUntil" = now() - interval '1 second'`);

    const waiting = operation(-1);
    expect(await sync(guest, [waiting])).toMatchObject({ status: "paused", results: [], items: [{ quantite: 10 }] });
    expect(await api.invite({ token: owner })).toEqual({ ok: false, error: "paused" });
    // La preuve d'un invité ne prolonge pas le partage du responsable.
    expect(ok(await api.sync({ token: guest, since: 0, operations: [], proof: proof("abonnement-9") })).status).toBe("paused");
    expect(ok(await api.sync({ token: owner, since: 0, operations: [], proof: proof("panne") })).status).toBe("paused");

    // Nouvelle formule : la clé d'abonnement change.
    expect(ok(await api.sync({ token: owner, since: 0, operations: [], proof: proof("abonnement-1b") })).status).toBe("active");
    expect((await sync(guest, [waiting])).items[0].quantite).toBe(9);
  });

  it("n’étend pas un abonnement à un deuxième partage", async () => {
    await create("abonnement-1");
    const second = await create("abonnement-2");
    await execute(sql`UPDATE "sharedStocks" SET "premiumUntil" = now() - interval '1 second'`);
    const result = await api.sync({ token: second, since: 0, operations: [], proof: proof("abonnement-1") });
    expect(ok(result).status).toBe("paused");
  });

  it("rend le partage au responsable sur un nouveau téléphone", async () => {
    const lost = await create();
    await sync(lost, [operation(10)]);
    const recovered = ok(await api.recover({ proof: proof() })).token;
    expect((await sync(recovered)).items[0].quantite).toBe(10);
    expect(await api.sync({ token: lost, since: 0, operations: [] })).toEqual({ ok: false, error: "not_member" });
    expect(await api.recover({ proof: proof("abonnement-2") })).toEqual({ ok: false, error: "not_found" });
  });

  it("supprime toutes les données quand le responsable arrête le partage", async () => {
    const owner = await create();
    const guest = await join(owner);
    await invite(owner);
    await sync(guest, [operation(1)]);
    ok(await api.leave({ token: guest }));
    expect((await sync(owner)).members).toHaveLength(1);
    ok(await api.leave({ token: owner }));
    for (const table of ["sharedStocks", "sharedStockMembers", "sharedStockInvitations", "sharedStockItems", "sharedStockMovements"]) {
      expect(await execute(sql`SELECT count(*)::int AS n FROM ${sql.identifier(table)}`), table).toEqual([{ n: 0 }]);
    }
  });

  it("n’enregistre ni jeton ni code en clair", async () => {
    const owner = await create();
    const code = await invite(owner);
    const stored = JSON.stringify([
      await execute(sql`SELECT * FROM "sharedStockMembers"`),
      await execute(sql`SELECT * FROM "sharedStockInvitations"`),
    ]);
    expect(stored).not.toContain(owner);
    expect(stored).not.toContain(code);
  });
});
