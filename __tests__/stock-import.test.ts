import { beforeEach, describe, expect, it, vi } from "vitest";
import * as XLSX from "xlsx";

const storage = vi.hoisted(() => new Map<string, string>());
vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: vi.fn(async (key: string) => storage.get(key) ?? null),
    setItem: vi.fn(async (key: string, value: string) => void storage.set(key, value)),
    removeItem: vi.fn(async (key: string) => void storage.delete(key)),
    multiSet: vi.fn(async (entries: [string, string][]) => entries.forEach(([key, value]) => storage.set(key, value))),
  },
}));

import type { Product } from "../lib/product-service";
import { createStockWorkbook } from "../lib/stock-excel-export";
import { buildImportPreview, decodeText, parseCsv, parseQuantity, planImport, readRows } from "../lib/stock-import";
import { readTable } from "../lib/stock-import-file";
import { addToStock, getSharedStock, getStock, importIntoStock, startSharedStock, type StockItem } from "../lib/store";
import { stockOperationSchema } from "../shared/shared-stock";

const product = (amm: string, nom: string, nomsSecondaires = "", etat = "AUTORISE") =>
  ({ amm, nom, nomsSecondaires, etat, titulaire: "T", fonctions: "", dateRetrait: "" }) as Product;
const PRODUCTS = [
  product("1000001", "ALPHA", "ALPHA PRO | ÉPI D'OR"),
  product("1000002", "BETA"),
  product("1000003", "GAMMA", "", "RETIRE"),
  product("1000004", "BETA"),
];
const HEADER = "Nature;Nom;Quantité;Unité;AMM;CMR;Détail CMR;Toxicité;Date de retrait";
const smag = (...lines: string[]) => [HEADER, ...lines].join("\r\n");
const preview = (text: string) => buildImportPreview(readRows(parseCsv(text))!, PRODUCTS, {});
const item = (amm: string, quantite: number, extra: Partial<StockItem> = {}): StockItem => ({
  amm,
  nom: amm,
  classification: "homologue",
  dateAjout: "2026-12-01T09:00:00.000Z",
  titulaire: "",
  fonctions: "",
  etat: "AUTORISE",
  quantite,
  unite: "L",
  ...extra,
});
const options = { mode: "replace" as const, includePacks: false, stockLimit: Infinity };

beforeEach(() => storage.clear());

describe("lecture d’un inventaire", () => {
  it("lit le Windows-1252 et l’UTF-8, avec ou sans marque d’ordre", () => {
    expect(decodeText(Uint8Array.from([0x51, 0x74, 0xe9, 0x20, 0x80, 0x25]))).toBe("Qté €%");
    expect(decodeText(new TextEncoder().encode("\ufeffQté € 5%"))).toBe("Qté € 5%");
  });

  it("gère séparateurs, guillemets et lignes vides", () => {
    expect(parseCsv('a,"b ""c"", d"\n\ne,"f\ng"')).toEqual([["a", 'b "c", d'], ["e", "f\ng"]]);
    expect(parseCsv("a\tb\r\n1\t2")).toEqual([["a", "b"], ["1", "2"]]);
  });

  it("lit les quantités françaises et refuse le reste", () => {
    expect(["0,200", "1 234,5", "1.234,5", "1,234.5", "12", "2.5"].map(parseQuantity)).toEqual([0.2, 1234.5, 1234.5, 1234.5, 12, 2.5]);
    expect(parseQuantity("env. 5")).toBeNaN();
    expect(parseQuantity("")).toBeNaN();
  });

  it("refuse un fichier qui n’est pas un inventaire", () => {
    expect(readRows(parseCsv("Date;Parcelle\n1;2"))).toBeNull();
    expect(readRows([])).toBeNull();
  });
});

describe("reconnaissance des produits", () => {
  it("reconnaît un export Smag par l’AMM et nettoie les noms", () => {
    const { entries, ignored } = preview(
      smag(
        "Fongicide;ALPHA PRO (à partir du 01/06/2015);0,200;l;1000001;non;;;",
        "Herbicide;GAMMA (ancien);500,000;g;1000003;non;;;01/01/2020",
        "Biostimulant;TONUS;3;l;2014_563;non;;;",
        "Divers;BETA;0,000;l;1000002;non;;;",
        "Divers;BETA;2;doses;1000002;non;;;",
      ),
    );
    expect(entries.map((entry) => [entry.product.amm, entry.secondaryName, entry.quantity, entry.unit, entry.note])).toEqual([
      ["1000001", "ALPHA PRO", 0.2, "L", undefined],
      ["1000003", undefined, 0.5, "Kg", undefined],
    ]);
    expect(entries[1].product.classification).toBe("retire");
    expect(ignored.map(({ reason }) => reason)).toEqual([
      "AMM 2014_563 absente d’E‑Phy",
      "Quantité nulle",
      "Unité non reconnue : doses",
    ]);
  });

  it("additionne une même AMM et signale un nom inattendu", () => {
    const { entries } = preview(smag("F;ALPHA;1;l;1000001", "F;ALPHA PRO;2,5;l;1000001", "F;AUTRE;1;l;1000002"));
    expect(entries.map(({ quantity, note }) => [quantity, note])).toEqual([
      [3.5, "Même AMM que ALPHA PRO : quantités additionnées"],
      [1, "Nom dans le fichier : AUTRE"],
    ]);
  });

  it("ne devine pas un produit sans AMM si le nom est ambigu", () => {
    const { entries, ignored } = preview("Nom;Quantité;Unité\népi d’or;1;L\nBETA;1;L\nINCONNU;1;L");
    expect(entries.map(({ product: { amm } }) => amm)).toEqual(["1000001"]);
    expect(ignored).toHaveLength(2);
  });

  it("décompose un pack seulement si tout est reconnu et validé", () => {
    const result = preview(
      smag(
        "F;ALPHA;1;l;1000001",
        "F;PACK (2 l ALPHA PRO + 500 g GAMMA);4,000;packs;1000003, 1000001",
        "F;PACK (2 l AUTRE + 1 l INCONNU);1;packs;1000001, 1000002",
        "F;PACK (1 l ALPHA + 3 l BETTA);1;packs;1000002, 1000001",
      ),
    );
    expect(result.packs.map(({ detail }) => detail)).toEqual([
      "4 × pack = 8 L de ALPHA PRO + 2 Kg de GAMMA",
      "1 × pack = 1 L de ALPHA + 3 L de BETA (BETTA)",
    ]);
    expect(result.ignored).toEqual([{ label: "PACK (2 l AUTRE + 1 l INCONNU)", reason: "Pack à saisir à la main" }]);
    expect(planImport(result, [], options).lines.map(({ result: total }) => total)).toEqual([1]);
    expect(planImport(result, [], { ...options, includePacks: true }).lines.map(({ result: total }) => total)).toEqual([10, 2, 3]);
    // L'aperçu lui-même ne change pas quand on active puis désactive l'option.
    expect(result.entries[0].quantity).toBe(1);
  });
});

describe("enregistrement", () => {
  const twoProducts = () => preview(smag("F;ALPHA PRO;3;l;1000001", "F;BETA;2;kg;1000002"));

  it("remplace ou ajoute, garde le nom choisi et refuse une autre unité", () => {
    const stock = [item("1000001", 10, { secondaryName: "ÉPI D'OR" }), item("1000002", 1)];
    const replaced = planImport(twoProducts(), stock, options);
    expect(replaced.lines).toMatchObject([{ current: 10, result: 3, secondaryName: "ÉPI D'OR" }]);
    expect(replaced.ignored[0].reason).toBe("Déjà en stock en L, en Kg dans le fichier");
    expect(planImport(twoProducts(), stock, { ...options, mode: "add" }).lines[0].result).toBe(13);
  });

  it("respecte la limite gratuite sans bloquer les produits déjà en stock", () => {
    const plan = planImport(twoProducts(), [item("1000001", 10)], { ...options, stockLimit: 1 });
    expect(plan.lines.map(({ product: { amm } }) => amm)).toEqual(["1000001"]);
    expect(plan.overLimit).toBe(1);
  });

  it("enregistre le plan et laisse les autres produits intacts", async () => {
    storage.set("phytocheck_stock", JSON.stringify([item("1000001", 10), item("9", 7)]));
    expect(await importIntoStock(planImport(twoProducts(), await getStock(), options).lines)).toBe(true);
    expect((await getStock()).map(({ amm, quantite, unite }) => [amm, quantite, unite])).toEqual([
      ["1000001", 3, "L"],
      ["9", 7, "L"],
      ["1000002", 2, "Kg"],
    ]);
  });

  it("n’écrit rien si le stock a changé depuis l’aperçu", async () => {
    const { lines } = planImport(twoProducts(), [], options);
    await addToStock(lines[1].product, 5, "Kg");
    const before = storage.get("phytocheck_stock");
    expect(await importIntoStock(lines)).toBe(false);
    expect(storage.get("phytocheck_stock")).toBe(before);
  });

  it("transmet des différences valables à un stock partagé", async () => {
    storage.set("phytocheck_stock", JSON.stringify([item("1000001", 10)]));
    await startSharedStock("jeton", "EARL", "add");
    await importIntoStock(planImport(twoProducts(), await getStock(), options).lines);
    const { pending } = (await getSharedStock())!;
    expect(pending.map(({ amm, delta }) => [amm, delta])).toEqual([["1000001", 10], ["1000001", -7], ["1000002", 2]]);
    for (const operation of pending) expect(stockOperationSchema.safeParse(operation).success).toBe(true);
  });

  it("relit l’export Excel de PhytoCheck à l’identique", async () => {
    const stock = [item("1000001", 4.5, { nom: "ALPHA", secondaryName: "ALPHA PRO" }), item("1000003", 0.25, { nom: "GAMMA", unite: "Kg" })];
    const bytes = new Uint8Array(XLSX.write(createStockWorkbook(XLSX, stock), { type: "array", bookType: "xlsx" }));
    const { entries, ignored } = buildImportPreview(readRows(await readTable(bytes))!, PRODUCTS, {});
    expect(ignored).toEqual([]);
    expect(entries.map((entry) => [entry.product.amm, entry.secondaryName, entry.quantity, entry.unit])).toEqual([
      ["1000001", "ALPHA PRO", 4.5, "L"],
      ["1000003", undefined, 0.25, "Kg"],
    ]);
  });
});
