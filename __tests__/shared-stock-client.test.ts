import { create } from "qrcode";
import { beforeEach, describe, expect, it, vi } from "vitest";

const storage = vi.hoisted(() => new Map<string, string>());
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: vi.fn(async (key: string) => storage.get(key) ?? null),
    setItem: vi.fn(async (key: string, value: string) => void storage.set(key, value)),
    removeItem: vi.fn(async (key: string) => void storage.delete(key)),
    multiSet: vi.fn(async (entries: [string, string][]) => entries.forEach(([key, value]) => storage.set(key, value))),
  },
}));

import type { ClassifiedProduct } from "../lib/product-service";
import { describeSharedStock } from "../lib/settings-summary";
import { describeSync, readQrContent, toQrContent } from "../lib/shared-stock-messages";
import {
  addToStock,
  applySharedStockSync,
  endSharedStock,
  getSharedStock,
  getStock,
  removeFromStock,
  replaceStock,
  startSharedStock,
  updateStockQuantity,
  type StockItem,
} from "../lib/store";
import { stockOperationSchema, type SharedStockItem, type SyncResponse } from "../shared/shared-stock";

const TOKEN = "jeton";
const product = (amm: string) =>
  ({ amm, nom: `Produit ${amm}`, classification: "homologue", titulaire: "T", fonctions: "", etat: "AUTORISE" }) as ClassifiedProduct;
const serverItem = (amm: string, quantite: number, extra: Partial<SharedStockItem> = {}): SharedStockItem => ({
  ...product(amm),
  quantite,
  unite: "L",
  dateAjout: "2026-12-01T09:00:00.000Z",
  ...extra,
});
const response = (extra: Partial<SyncResponse> = {}): SyncResponse => ({
  stockName: "EARL Exemple",
  status: "active",
  memberId: "m1",
  members: [],
  version: 1,
  full: false,
  items: [],
  results: [],
  ...extra,
});
const quantities = async () => Object.fromEntries((await getStock()).map((item) => [item.amm, item.quantite]));
const pending = async () => (await getSharedStock())!.pending;
const accept = async () => (await pending()).map(({ id }) => ({ id, status: "applied" as const }));

beforeEach(() => storage.clear());

describe("stock partagé sur le téléphone", () => {
  it("ne change rien pour un stock non partagé", async () => {
    await addToStock(product("1"), 3);
    await updateStockQuantity("1", 2);
    expect([...storage.keys()]).toEqual(["phytocheck_stock"]);
  });

  it("partage le stock existant du responsable avec des mouvements acceptés par le serveur", async () => {
    await addToStock(product("1"), 3);
    await addToStock({ ...product("2"), nom: " ".repeat(3), fonctions: "x".repeat(900) }, 1.5, "Kg");
    await startSharedStock(TOKEN, "EARL", "add");
    expect((await pending()).map(({ amm, delta, unite }) => [amm, delta, unite])).toEqual([["1", 3, "L"], ["2", 1.5, "Kg"]]);
    for (const operation of await pending()) expect(stockOperationSchema.safeParse(operation).success).toBe(true);
  });

  it("prépare des différences, et non des totaux", async () => {
    await startSharedStock(TOKEN, "EARL", "add");
    await addToStock(product("1"), 10);
    await addToStock(product("1"), 2.1);
    await updateStockQuantity("1", 8);
    await removeFromStock("1");
    expect((await pending()).map(({ delta }) => delta)).toEqual([10, 2.1, -4.1, -8]);
    expect(new Set((await pending()).map(({ id }) => id)).size).toBe(4);
    expect(await getStock()).toEqual([]);
  });

  it("combine les retraits d’un collègue avec ceux faits hors ligne ici", async () => {
    await startSharedStock(TOKEN, "EARL", "set_aside");
    await applySharedStockSync(TOKEN, response({ full: true, items: [serverItem("1", 10)] }));
    await updateStockQuantity("1", 8);
    await applySharedStockSync(TOKEN, response({ version: 2, items: [serverItem("1", 7)] }));
    expect(await quantities()).toEqual({ 1: 5 });
    await applySharedStockSync(TOKEN, response({ version: 3, items: [serverItem("1", 5)], results: await accept() }));
    expect(await quantities()).toEqual({ 1: 5 });
    expect(await pending()).toEqual([]);
  });

  it("ne perd pas une saisie faite pendant l’échange", async () => {
    await startSharedStock(TOKEN, "EARL", "add");
    await addToStock(product("1"), 10);
    const results = await accept();
    await Promise.all([
      addToStock(product("2"), 4),
      applySharedStockSync(TOKEN, response({ items: [serverItem("1", 10)], results })),
    ]);
    expect(await quantities()).toEqual({ 1: 10, 2: 4 });
    expect((await pending()).map(({ amm }) => amm)).toEqual(["2"]);
  });

  it("retire les produits supprimés par l’équipe et suit une réponse complète", async () => {
    await startSharedStock(TOKEN, "EARL", "set_aside");
    await applySharedStockSync(TOKEN, response({ full: true, items: [serverItem("1", 10), serverItem("2", 1)] }));
    await applySharedStockSync(TOKEN, response({ items: [serverItem("1", 0)] }));
    expect(await quantities()).toEqual({ 2: 1 });
    await applySharedStockSync(TOKEN, response({ full: true, items: [serverItem("3", 1)] }));
    expect(await quantities()).toEqual({ 3: 1 });
  });

  it("signale un mouvement refusé et revient à la quantité de l’équipe", async () => {
    await startSharedStock(TOKEN, "EARL", "add");
    await addToStock(product("1"), 3, "L", "Alias");
    const [{ id }] = await pending();
    const result = await applySharedStockSync(
      TOKEN,
      response({ items: [serverItem("1", 5, { unite: "Kg" })], results: [{ id, status: "unit_mismatch" }] }),
    );
    expect(result?.rejected).toEqual([{ productName: "Alias", reason: "unit_mismatch" }]);
    expect((await getStock())[0]).toMatchObject({ quantite: 5, unite: "Kg" });
  });

  it("garde les mouvements pendant une pause", async () => {
    await startSharedStock(TOKEN, "EARL", "add");
    await addToStock(product("1"), 3);
    await applySharedStockSync(TOKEN, response({ status: "paused" }));
    expect(await pending()).toHaveLength(1);
    expect(await quantities()).toEqual({ 1: 3 });
  });

  it("n’applique pas la limite gratuite à un invité", async () => {
    await startSharedStock(TOKEN, "EARL", "set_aside");
    await applySharedStockSync(
      TOKEN,
      response({ full: true, items: Array.from({ length: 50 }, (_, index) => serverItem(`${index}`, 1)) }),
    );
    expect(await addToStock(product("nouveau"))).toBe("added");
    await endSharedStock(TOKEN);
    expect(await addToStock(product("encore"))).toBe("limit");
  });

  it("met de côté puis rend le stock personnel de l’invité", async () => {
    await addToStock(product("perso"), 1);
    await startSharedStock(TOKEN, "EARL", "set_aside");
    expect(await getStock()).toEqual([]);
    await applySharedStockSync(TOKEN, response({ full: true, items: [serverItem("1", 10)] }));
    expect(await endSharedStock(TOKEN)).toBe("personal_restored");
    expect(await quantities()).toEqual({ perso: 1 });
    expect(await getSharedStock()).toBeNull();
  });

  it("laisse une copie à la fin du partage et ignore une réponse tardive", async () => {
    await startSharedStock(TOKEN, "EARL", "add");
    await applySharedStockSync(TOKEN, response({ full: true, items: [serverItem("1", 10)] }));
    expect(await endSharedStock(TOKEN)).toBe("copy_kept");
    expect(await applySharedStockSync(TOKEN, response({ full: true }))).toBeNull();
    expect(await quantities()).toEqual({ 1: 10 });
  });

  it("recalcule les statuts sans toucher aux quantités, et les conserve ensuite", async () => {
    await startSharedStock(TOKEN, "EARL", "set_aside");
    await applySharedStockSync(TOKEN, response({ full: true, items: [serverItem("1", 10), serverItem("2", 1)] }));
    const old: StockItem[] = (await getStock()).map((item) => ({ ...item, classification: "retire", etat: "RETIRE" }));
    await updateStockQuantity("1", 6);
    await removeFromStock("2");
    await replaceStock(old);
    expect(await quantities()).toEqual({ 1: 6 });
    await applySharedStockSync(TOKEN, response({ version: 2, items: [serverItem("1", 6)], results: await accept() }));
    expect((await getStock())[0]).toMatchObject({ quantite: 6, classification: "retire", etat: "RETIRE" });
  });
});

describe("textes et QR code du partage", () => {
  it("ne lit que ses propres QR codes", () => {
    expect(readQrContent(toQrContent("ABCD2345"))).toBe("ABCD2345");
    expect(readQrContent("https://exemple.fr/ABCD2345")).toBeNull();
    expect(readQrContent("PHYTOCHECK-PARTAGE:../x")).toBeNull();
    expect(create(toQrContent("ABCD2345")).modules.size).toBeGreaterThan(20);
  });

  it("décrit l’état réel de la synchronisation", () => {
    const state = { status: "active" as const, pending: [], lastSyncAt: 1 };
    expect(describeSync(state, false).label).toBe("À jour");
    expect(describeSync(state, true).label).toBe("Hors ligne");
    expect(describeSync({ ...state, pending: [{} as never] }, true).label).toBe("Hors ligne, 1 modification à envoyer");
    expect(describeSync({ ...state, status: "paused" }, true).tone).toBe("paused");
    expect(describeSync({ ...state, lastSyncAt: undefined }, false).tone).toBe("waiting");
  });

  it("résume le partage dans Réglages", () => {
    expect(describeSharedStock(null, false)).toBe("Rejoindre, ou créer avec Premium");
    const members = [{ id: "1", name: "A", role: "owner" as const }];
    expect(describeSharedStock({ stockName: "EARL", members, status: "active" }, true)).toBe("EARL, 1 personne");
    expect(describeSharedStock({ stockName: "EARL", members, status: "paused" }, true)).toBe("EARL, en pause");
  });
});
