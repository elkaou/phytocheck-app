import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import type { ProductUsage } from "@/lib/data-context";
import type { ClassifiedProduct } from "@/lib/product-service";
import {
  extractActiveSubstanceNames,
  getProductByAMM,
  isProductNameInStock,
  moveStockItemsFirst,
  searchByExactSubstances,
} from "@/lib/product-service";
import { getUsageAmm, getUsagesForProduct } from "@/lib/product-usages";
import {
  getUpcomingUsageDeadlineWarning,
  getUsageRegulatoryStatus,
  isUsageStockUsable,
} from "@/lib/usage-regulatory";
import bundledUsages from "@/assets/data/usages.json";

const source = readFileSync(resolve(__dirname, "../app/active-substances.tsx"), "utf8");
const detail = readFileSync(resolve(__dirname, "../app/product/[amm].tsx"), "utf8");
const ast = ts.createSourceFile("active-substances.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const helper = ast.statements.find((node) => ts.isFunctionDeclaration(node) &&
  node.name?.text === "getActiveSubstanceRegulatoryMetadata")!;
const compiled = ts.transpileModule(helper.getText(ast), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

type Helpers = Pick<typeof import("../app/active-substances"), "getActiveSubstanceRegulatoryMetadata">;
function loadMetadata(dependencies: Record<string, unknown> = {}) {
  const exports = {} as Helpers;
  runInNewContext(compiled, {
    exports, getUsageAmm, getUsagesForProduct, getUpcomingUsageDeadlineWarning,
    getUsageRegulatoryStatus, isUsageStockUsable, ...dependencies,
  });
  return exports.getActiveSubstanceRegulatoryMetadata;
}
const metadata = loadMetadata();
const today = "2026-12-02";
function product(amm: string, etat = "AUTORISE"): ClassifiedProduct {
  return {
    amm, nom: `Produit ${amm}`, nomsSecondaires: "SECOND NOM", titulaire: "Titulaire",
    gammeUsage: "Professionnel", substancesActives: "Glyphosate 360 g/L",
    fonctions: "Herbicide", formulation: "WG", etat, dateRetrait: "", dateAutorisation: "",
    classification: etat === "RETIRE" ? "retire" : "homologue", isCMR: false, isToxique: false,
    riskPhrases: [],
  };
}
function usage(overrides: Partial<ProductUsage> = {}): ProductUsage {
  return { culture: "Blé", application: "Désherbage", etat: "Autorisation", ...overrides };
}
function grace(overrides: Partial<ProductUsage> = {}): ProductUsage {
  return usage({ etat: "Retrait", date_retrait_usage: "2025-12-10",
    date_fin_distribution: "2026-06-10", date_fin_utilisation: "2026-12-10",
    regulatory_dates_known: true, ...overrides });
}
function variable(name: string): string {
  let found = "";
  function visit(node: ts.Node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(ast) === name) found = node.getText(ast);
    ts.forEachChild(node, visit);
  }
  visit(ast);
  if (!found) throw new Error(`Variable ${name} absente`);
  return found;
}

// Exécute les vrais mémos de sélection/tri/pagination, sans monter React Native.
function selectResults(
  results: ClassifiedProduct[],
  usages: Record<string, ProductUsage[]>,
  visibleCount = 20,
  stock: { amm: string; nom: string; secondaryName?: string }[] = [],
) {
  const selection = ts.transpileModule([
    `const ${variable("displayedNameCollator")};`,
    `const ${variable("sortedResults")};`,
    `const ${variable("visibleResults")};`,
    "({ sortedResults, visibleResults });",
  ].join("\n"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  return runInNewContext(selection, {
    results, regulatoryMetadataByAmm: metadata(results, usages, today),
    visibleCount, stock, moveStockItemsFirst,
    useMemo: (factory: () => unknown) => factory(),
  }) as { sortedResults: ClassifiedProduct[]; visibleResults: ClassifiedProduct[] };
}

// Exécution des véritables fonctions pures de l'écran, sans runtime React Native.
describe("composition exacte et usages réglementaires", () => {
  it("affiche réellement ANKORA depuis FOSBURI au 02/12, encore le 10/12 inclus, jamais le 11/12", () => {
    const fosburi = getProductByAMM("2080145")!;
    const results = searchByExactSubstances(extractActiveSubstanceNames(fosburi.substancesActives),
      10000, undefined, undefined, { includeRetired: true });
    const snapshot = JSON.stringify(results);
    const rows = bundledUsages as Record<string, ProductUsage[]>;
    expect(rows["2230520"].map((row) => row.culture)).toEqual(["Blé", "Orge"]);
    for (const day of [today, "2026-12-10"]) {
      const result = metadata(results, rows, day);
      expect(result.get("2230520")?.group).toBe("stockUsable");
      expect(result.get("2080145")?.group).toBe("stockUsable");
      expect(result.get("2230520")?.warning).toEqual({ date: "2026-12-10",
        label: "Fin d’utilisation de certains usages le 10/12/2026 — voir les usages" });
      expect(results.filter((p) => p.amm === "2230520" && result.get(p.amm)?.group)).toHaveLength(8);
    }
    const after = metadata(results, rows, "2026-12-11");
    expect(after.get("2230520")?.group).toBeNull();
    expect(after.get("2230520")?.warning).toBeUndefined();
    expect(after.get("2080145")?.group).toBeNull();
    expect(results.filter((p) => p.amm === "2230520" && after.get(p.amm)?.group)).toHaveLength(0);
    expect(JSON.stringify(results)).toBe(snapshot);
    expect(results.find((p) => p.amm === "2230520")?.classification).toBe("retire");
  });

  it("identifie autorisé et grâce sans dupliquer une carte mixte ni renommer la classification", () => {
    const active = product("active");
    const retired = product("retired", "RETIRE");
    const mixed = product("mixed");
    const result = metadata([active, retired, mixed], {
      active: [usage()], retired: [grace()], mixed: [usage(), grace()],
    }, today);
    expect(result.get(active.amm)?.group).toBe("authorized");
    expect(result.get(retired.amm)?.group).toBe("stockUsable");
    expect(result.get(mixed.amm)?.group).toBe("authorized");
    expect(result.get(mixed.amm)?.warning?.date).toBe("2026-12-10");
    expect(retired.classification).toBe("retire");
    expect(retired.etat).toBe("RETIRE");
  });

  it("accepte les stocks distribuables aussi, puis les exclut après la fin inclusive", () => {
    const p = product("distribution", "RETIRE");
    const rows = { [p.amm]: [grace({ date_fin_distribution: "2026-12-05" })] };
    expect(metadata([p], rows, today).get(p.amm)?.group).toBe("stockUsable");
    expect(metadata([p], rows, "2026-12-10").get(p.amm)?.group).toBe("stockUsable");
    expect(metadata([p], rows, "2026-12-11").get(p.amm)?.group).toBeNull();
  });

  it("ne montre aucun usage inconnu, données absentes, incohérentes, sans grâce ou expirées comme utilisable", () => {
    const cases: ProductUsage[][] = [
      [], [usage({ etat: "Inconnu" })], [usage({ etat: "Retrait" })],
      [usage({ etat: "Retrait", regulatory_dates_known: true })],
      [grace({ regulatory_dates_known: false })], [grace({ date_fin_utilisation: "2026-02-30" })],
      [grace({ date_fin_distribution: "2026-12-20" })],
      [grace({ date_fin_utilisation: "2026-12-01" })], [usage()],
      [usage({ etat: undefined })],
    ];
    for (const rows of cases) {
      const p = product("unknown-case", "RETIRE");
      const result = metadata([p], { [p.amm]: rows }, today).get(p.amm);
      expect(result?.group).toBeNull();
      expect(result?.warning).toBeUndefined();
    }
    expect(metadata([product("no-source")], {}, today).get("no-source")?.group).toBeNull();
    expect(metadata([product("empty-source")], { "empty-source": [] }, today).get("empty-source")?.group).toBeNull();
  });

  it("refuse la grâce héritée d’une AMM de référence pour un PCP retiré", () => {
    const pcp = { ...product("pcp-test", "RETIRE"), referenceAmm: "reference-test" };
    const result = metadata([pcp], { "reference-test": [grace()] }, today).get(pcp.amm);
    expect(result?.group).toBeNull();
    expect(result?.warning).toBeUndefined();
    const legacyPcp = product("pcp-legacy", "RETIRE");
    const fallback = loadMetadata({ getUsageAmm: () => "reference-test", getUsagesForProduct: () => [grace()] });
    expect(fallback([legacyPcp], {}, today).get(legacyPcp.amm)?.group).toBeNull();
    expect(legacyPcp.referenceAmm).toBeUndefined();
  });

  it("ne crée aucune alerte sans date connue, au-delà ou exactement à un an, et retient la première échéance", () => {
    const p = product("warnings");
    for (const rows of [[usage()], [usage({ date_fin_utilisation: "2027-12-02" })],
      [usage({ date_fin_utilisation: "2028-01-01" })]]) {
      const result = metadata([p], { [p.amm]: rows }, today).get(p.amm);
      expect(result?.group).toBe("authorized");
      expect(result?.warning).toBeUndefined();
    }
    expect(metadata([p], { [p.amm]: [grace({ date_fin_utilisation: "2027-01-31" }), grace()] }, today)
      .get(p.amm)?.warning?.date).toBe("2026-12-10");
  });

  it("calcule statuts et alerte une fois par AMM tout en préservant chaque nom exact dans le stock", () => {
    const p = product("names", "RETIRE");
    const cards = [p, { ...p, matchedName: "SECOND NOM" }, product("different-amm", "RETIRE")];
    const status = vi.fn(getUsageRegulatoryStatus);
    const warning = vi.fn(getUpcomingUsageDeadlineWarning);
    const resolveRows = vi.fn(getUsagesForProduct);
    const once = loadMetadata({ getUsageRegulatoryStatus: status,
      getUpcomingUsageDeadlineWarning: warning, getUsagesForProduct: resolveRows });
    const result = once(cards, { names: [grace()], "different-amm": [grace()] }, today);
    expect(result.size).toBe(2);
    expect(status).toHaveBeenCalledTimes(2);
    expect(warning).toHaveBeenCalledTimes(2);
    expect(resolveRows).toHaveBeenCalledTimes(2);
    expect(cards.filter((item) => result.get(item.amm)?.group)).toHaveLength(3);
    const stock = [{ amm: "names", nom: p.nom, secondaryName: "SECOND NOM" }];
    expect(cards.filter((item) => isProductNameInStock(item, stock))).toEqual([cards[1]]);
  });
});

describe("ordre de la composition exacte : stock en tête, puis alphabétique", () => {
  it("mélange autorisés et retirés utilisables selon le nom visible, principal ou secondaire", () => {
    const zulu = { ...product("zulu"), nom: "Zulu" };
    const eclair = { ...product("eclair"), nom: "Éclair" };
    const beta = { ...product("beta", "RETIRE"), nom: "Bêta" };
    const alias = { ...zulu, matchedName: "alpha" };
    const delta = { ...beta, matchedName: "Delta" };
    const expired = { ...product("expired", "RETIRE"), nom: "AAA expiré" };
    const unknown = { ...product("unknown"), nom: "AAA inconnu" };
    const cards = [zulu, eclair, beta, alias, delta, expired, unknown];
    const snapshot = JSON.stringify(cards);
    const { sortedResults, visibleResults } = selectResults(cards, {
      zulu: [usage()], eclair: [usage()], beta: [grace()],
      expired: [grace({ date_fin_utilisation: "2026-12-01" })],
      unknown: [usage({ etat: "Inconnu" })],
    });
    expect(sortedResults.map((p) => p.matchedName || p.nom))
      .toEqual(["alpha", "Bêta", "Delta", "Éclair", "Zulu"]);
    expect(visibleResults).toEqual([alias, beta, delta, eclair, zulu]);
    expect(sortedResults.filter((p) => p.amm === "zulu")).toHaveLength(2);
    expect(sortedResults.filter((p) => p.amm === "beta")).toHaveLength(2);
    expect(beta.classification).toBe("retire");
    expect(JSON.stringify(cards)).toBe(snapshot);
  });

  it("fait remonter le seul nom en stock et conserve son identification par AMM et nom", () => {
    const principal = { ...product("shared"), nom: "Alpha" };
    const secondary = { ...principal, matchedName: "Zulu" };
    const beta = { ...product("other", "RETIRE"), nom: "Bêta" };
    const stock = [{ amm: "shared", nom: "Alpha", secondaryName: "Zulu" }];
    const selected = selectResults([secondary, beta, principal], {
      shared: [usage()], other: [grace()],
    }, 20, stock);
    expect(selected.visibleResults).toEqual([secondary, principal, beta]);
    expect(selected.visibleResults.filter((p) => isProductNameInStock(p, stock)))
      .toEqual([secondary]);
  });

  it("affiche dès la première page un produit en stock classé en fin d’alphabet", () => {
    const cards = Array.from({ length: 45 }, (_, index) =>
      ({ ...product(String(index)), nom: `Produit ${String(index).padStart(2, "0")}` }));
    const rows = Object.fromEntries(cards.map((p) => [p.amm, [usage()]]));
    const { visibleResults } = selectResults(cards, rows, 20, [cards[44], cards[30]]);
    expect(visibleResults.slice(0, 3).map((p) => p.nom)).toEqual(["Produit 30", "Produit 44", "Produit 00"]);
    expect(visibleResults).toHaveLength(20);
  });

  it("applique les pages de 20 après le tri de toute la liste, tous statuts confondus", () => {
    const cards = Array.from({ length: 45 }, (_, index) => {
      const number = 45 - index;
      const label = `Produit ${String(number).padStart(2, "0")}`;
      return { ...product(String(number), number % 2 ? "RETIRE" : "AUTORISE"),
        nom: number === 1 ? "Zulu principal" : label,
        ...(number === 1 ? { matchedName: label } : {}) };
    });
    const rows = Object.fromEntries(cards.map((p) => [p.amm,
      [p.etat === "RETIRE" ? grace() : usage()]]));
    const expected = Array.from({ length: 45 }, (_, index) =>
      `Produit ${String(index + 1).padStart(2, "0")}`);
    for (const count of [20, 40, 60]) {
      const { sortedResults, visibleResults } = selectResults(cards, rows, count);
      expect(sortedResults).toHaveLength(45);
      expect(visibleResults.map((p) => p.matchedName || p.nom)).toEqual(expected.slice(0, count));
      expect(visibleResults.slice(0, 2).map((p) => p.etat)).toEqual(["RETIRE", "AUTORISE"]);
    }
    expect(cards[0].amm).toBe("45");
  });
});

describe("invariants source composition et compteur", () => {
  it("protège la recherche Premium et ne compte qu’une seule fois", () => {
    expect(source).toContain("if (countedSearch.current) return;");
    expect(source).toContain("if (!isPremium)");
    expect(source).toContain("void performSearch().then");
    expect(source.match(/performSearch\(\)/g)).toHaveLength(1);
    expect(source).toContain("const countedSearch = useRef(false)");
  });

  it("mémoïse le scan sur seules substances/données catalogue et les statuts sur résultats/usages/date", () => {
    const exact = variable("getExactMatches");
    expect(exact).toContain("useMemo(");
    expect(exact).toContain("cached ??= searchByExactSubstances(");
    expect(exact).toContain("{ includeRetired: true }");
    expect(exact).toContain("[activeNames, products, riskPhrases]");
    expect(exact).not.toContain("today");
    expect(exact).not.toContain("performSearch");
    expect(variable("regulatoryMetadataByAmm")).toContain("[results, usages, today]");
    expect(variable("sortedResults")).toContain("useMemo(");
    expect(variable("sortedResults")).toContain("[results, regulatoryMetadataByAmm, stock]");
    expect(variable("visibleResults")).toContain("useMemo(");
    expect(variable("visibleResults")).toContain("[sortedResults, visibleCount]");
    expect(source).toContain("const today = useRegulatoryDate()");
    expect(source).toContain("setResults(getExactMatches())");
    expect(source).toContain("const timer = setTimeout(");
  });

  it("borne la liste unique à 20 initialement avec bouton, état source et seule alerte courte", () => {
    expect(source).toContain("useState(20)");
    expect(source).toContain("setVisibleCount(20)");
    expect(source).toContain("setVisibleCount((count) => count + 20)");
    expect(source).toContain("sortedResults.slice(0, visibleCount)");
    expect(source).toContain("visibleResults.map((product)");
    expect(source).toContain("visibleCount < sortedResults.length");
    expect(source).toContain("Afficher suivants");
    expect(source).not.toContain("resultGroups");
    expect(source).not.toContain('title: "Usages autorisés"');
    expect(source).not.toContain('title: "Produits retirés — stocks encore utilisables"');
    expect(source).toContain("État AMM (source)");
    expect(source).toContain("getClassificationLabel(");
    expect(source).toContain("product.classification");
    expect(source).toContain('nameType === "secondaire"');
    expect(source).toContain('key={`${product.amm}:${normalizeStockName(product.matchedName || product.nom)}`}');
    expect(source).toContain("warning ? (");
    expect(source).toContain("{warning.label}");
    expect(source).not.toContain("summarizeUsageRegulatoryStatus");
    expect(source).not.toContain("authorizedCount");
    expect(source).toContain('params: { amm: product.amm, name: product.matchedName || product.nom }');
    expect(detail).toContain("ayant des usages autorisés ou des stocks encore utilisables");
    expect(detail).toContain("stocks encore utilisables");
  });
});
