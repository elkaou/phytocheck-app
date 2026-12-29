import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { createHash } from "node:crypto";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import type { ProductUsage } from "@/lib/data-context";
import type { ClassifiedProduct } from "@/lib/product-service";
import { moveStockItemsFirst } from "@/lib/product-service";
import {
  formatRegulatoryDate,
  getUpcomingUsageDeadlineWarning,
  getUsageRegulatoryLabel,
  getUsageRegulatoryStatus,
  isUsageStockUsable,
  summarizeUsageRegulatoryStatus,
} from "@/lib/usage-regulatory";

const source = readFileSync(resolve(__dirname, "../app/(tabs)/search.tsx"), "utf8");
const ast = ts.createSourceFile("search.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const helperNames = new Set([
  "getSearchRegulatorySections", "getSearchRegulatoryVisibility", "getSearchRegulatorySummaryLabel",
  "getAlphabeticalSubstanceResults",
]);
// Exécuter les véritables fonctions pures de l'écran sans charger les modules natifs React Native.
const helpersSource = ast.statements.filter((node) =>
  ts.isFunctionDeclaration(node) && node.name && helperNames.has(node.name.text),
).map((node) => node.getText(ast)).join("\n");
const helperExports = {} as Pick<typeof import("../app/(tabs)/search"),
  "getSearchRegulatorySections" | "getSearchRegulatoryVisibility" | "getSearchRegulatorySummaryLabel" |
  "getAlphabeticalSubstanceResults">;
runInNewContext(ts.transpileModule(helpersSource, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, {
  exports: helperExports,
  substanceNameCollator: new Intl.Collator("fr", { sensitivity: "base" }),
  formatRegulatoryDate, getUpcomingUsageDeadlineWarning, getUsageRegulatoryLabel, getUsageRegulatoryStatus,
  isUsageStockUsable, summarizeUsageRegulatoryStatus, moveStockItemsFirst,
});
const { getSearchRegulatorySections: sections, getSearchRegulatoryVisibility: visibility,
  getSearchRegulatorySummaryLabel: label, getAlphabeticalSubstanceResults: alphabetical } = helperExports;

function product(amm: string, etat = "AUTORISE"): ClassifiedProduct {
  return {
    amm, nom: `Produit ${amm}`, titulaire: "Titulaire", gammeUsage: "Professionnel",
    substancesActives: "Substance", fonctions: "Herbicide", formulation: "WG",
    nomsSecondaires: "Secondaire", etat, dateRetrait: "", dateAutorisation: "",
    classification: etat === "RETIRE" ? "retire" : "homologue", riskPhrases: [],
    isCMR: false, isToxique: false,
  };
}
const today = "2026-12-02";
function usage(overrides: Partial<ProductUsage> = {}): ProductUsage {
  return { culture: "Colza", cible: "Pucerons", etat: "Autorisation", ...overrides };
}
function grace(overrides: Partial<ProductUsage> = {}): ProductUsage {
  return usage({ etat: "Retrait", date_retrait_usage: "2026-09-01",
    date_fin_distribution: "2026-11-30", date_fin_utilisation: "2026-12-31",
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

describe("affichage réglementaire des résultats de recherche", () => {
  it("applique la cible aux lignes avant le zéro autorisé et le repli stocks", () => {
    const p = product("mixte");
    const rows = new Map([[p.amm, [usage({ cible: "Autre cible" }), grace()]]]);
    const result = sections([p], rows, today, "Pucerons");
    expect(result.authorized).toHaveLength(0);
    expect(result.stockUsable.map((p) => p.amm)).toEqual(["mixte"]);
    expect(visibility("culture", result.authorized.length, false, false)).toEqual({
      stockFallback: true, showStockUsable: true, showHistorical: false,
    });
    expect(result.usagesBySection.stockUsable.get(p.amm)?.every((row) => row.cible === "Pucerons")).toBe(true);
  });

  it("ne laisse pas une cible d'un autre usage faire apparaître un produit autorisé", () => {
    const p = product("cibles");
    const result = sections([p], new Map([[p.amm, [usage({ cible: "Mildiou" }), grace({
      cible: "Pucerons", date_fin_utilisation: "2026-12-01",
    })]]]), today, "Pucerons");
    expect(result.authorized).toHaveLength(0);
    expect(result.stockUsable).toHaveLength(0);
    expect(result.historical).toHaveLength(1);
  });

  it("sépare les usages mixtes d'une même AMM dans leurs sections", () => {
    const p = product("mixte");
    const active = usage();
    const stock = grace();
    const expired = grace({ date_fin_utilisation: "2026-12-01" });
    const unknown = usage({ etat: "Retrait" });
    const result = sections([p], new Map([[p.amm, [active, stock, expired, unknown]]]), today);
    expect(result.authorized).toHaveLength(1);
    expect(result.stockUsable).toHaveLength(1);
    expect(result.historical).toHaveLength(1);
    expect(result.usagesBySection.authorized.get(p.amm)).toEqual([active]);
    expect(result.usagesBySection.stockUsable.get(p.amm)).toEqual([stock]);
    expect(result.usagesBySection.historical.get(p.amm)).toEqual([expired, unknown]);
  });

  it("propose les stocks même avec des autorisés sans dévoiler l'historique", () => {
    expect(visibility("culture", 3, false, false)).toEqual({
      stockFallback: false, showStockUsable: false, showHistorical: false,
    });
    expect(visibility("culture", 3, true, false).showStockUsable).toBe(true);
    expect(visibility("culture", 3, true, true).showHistorical).toBe(true);
    expect(source).toContain('onPress={() => setShowCultureStockUsable(true)}');
    expect(source).toContain('if (!isSearching && hasSearched && cultureStockFallback && sortedRegulatorySections.stockUsable.length > 0)');
  });

  it("inclut directement la grâce en recherche nom/AMM même pour une AMM retirée", () => {
    const p = product("retire", "RETIRE");
    const before = { ...p };
    const result = sections([p], new Map([[p.amm, [grace()]]]), today);
    expect(result.authorized).toHaveLength(0);
    expect(result.stockUsable).toHaveLength(1);
    expect(visibility("name", 0, false, false).showStockUsable).toBe(true);
    expect(visibility("substance", 2, false, false).showStockUsable).toBe(true);
    expect(p).toEqual(before);
    expect(p.classification).toBe("retire");
  });

  it("rend la date de fin inclusive puis retire le stock au lendemain", () => {
    const p = product("deadline", "RETIRE");
    const rows = new Map([[p.amm, [grace()]]]);
    expect(sections([p], rows, "2026-12-31").stockUsable).toHaveLength(1);
    const next = sections([p], rows, "2027-01-01");
    expect(next.stockUsable).toHaveLength(0);
    expect(next.historical).toHaveLength(1);
    expect(visibility("culture", 0, false, false).showHistorical).toBe(false);
  });

  it("ne transforme jamais une absence de date de retrait legacy en grâce", () => {
    const p = product("legacy", "RETIRE");
    const result = sections([p], new Map([[p.amm, [usage({ etat: "Retrait" })]]]), today);
    expect(result.stockUsable).toHaveLength(0);
    expect(result.authorized).toHaveLength(0);
    expect(result.historical).toHaveLength(1);
    expect(label([usage({ etat: "Retrait" })], today, p)).toBe("");
  });

  it("maintient la compatibilité des usages sans état seulement sur produit non retiré", () => {
    const rows = [usage({ etat: undefined })];
    const p = product("ancien");
    expect(sections([p], new Map([[p.amm, rows]]), today).authorized).toHaveLength(1);
    const retired = product("ancien", "RETIRE");
    expect(sections([retired], new Map([[retired.amm, rows]]), today).authorized).toHaveLength(0);
  });

  it("ne présente pas des usages absents comme autorisés", () => {
    const p = product("absent");
    const result = sections([p], new Map(), today);
    expect(result.authorized).toHaveLength(0);
    expect(result.historical).toHaveLength(1);
    expect(label([], today, p)).toBe("");
  });

  it("calcule le libellé culture exclusivement sur les lignes de la section sélectionnée", () => {
    const p = product("dates");
    const rows = new Map([[p.amm, [grace({ cible: "Pucerons", date_fin_utilisation: "2026-12-15" }),
      grace({ cible: "Autre", date_fin_utilisation: "2027-06-30" })]]]);
    const result = sections([p], rows, today, "Pucerons");
    const displayed = label(result.usagesBySection.stockUsable.get(p.amm)!, today, p);
    expect(displayed).toContain("15/12/2026");
    expect(displayed).not.toContain("30/06/2027");
  });

  it("résume une AMM manuelle mixte sans autorisation globale ni date maximale trompeuse", () => {
    const p = product("resume");
    const result = label([usage(), grace(), grace({ date_fin_utilisation: "2027-01-10" }),
      grace({ date_fin_utilisation: "2026-12-01" }), usage({ etat: "Retrait" })], today, p);
    expect(result).toContain("31/12/2026");
    expect(result).not.toContain("10/01/2027");
    expect(result).not.toContain("usage(s) autorisé(s)");
    expect(result).not.toContain("délai expiré");
    expect(result).not.toContain("délai non disponible");
    expect(result).not.toContain("Produit autorisé");
  });

  it("garde inconnus et expirés uniquement derrière le bouton historique explicite", () => {
    const p = product("historique");
    const result = sections([p], new Map([[p.amm, [grace({ date_fin_utilisation: "2026-12-01" }),
      usage({ etat: "Retrait" }), usage({ etat: "Retrait", regulatory_dates_known: true })]]]), today);
    expect(result.authorized).toHaveLength(0);
    expect(result.stockUsable).toHaveLength(0);
    expect(result.historical).toHaveLength(1);
    expect(visibility("name", 0, false, false).showHistorical).toBe(false);
    expect(source).toContain("Voir l’historique des usages retirés");
    expect(source).toContain("Usages retirés — délais expirés ou non disponibles");
  });
});

describe("ordre de la recherche par matière active", () => {
  it("mélange autorisés et retirés utilisables sans priorité de statut", () => {
    const z = { ...product("z"), nom: "ZULU" };
    const a = { ...product("a", "RETIRE"), nom: "ANKORA" };
    const e = { ...product("e"), nom: "ÉCLAIR" };
    const m = { ...product("m", "RETIRE"), nom: "MACIS" };
    const rows = new Map([[z.amm, [usage()]], [a.amm, [grace()]],
      [e.amm, [usage()]], [m.amm, [grace()]]]);
    const classified = sections([z, a, e, m], rows, today);
    const result = alphabetical(classified, false, []);
    expect(result.map(({ item }) => item.nom)).toEqual(["ANKORA", "ÉCLAIR", "MACIS", "ZULU"]);
    expect(result.map(({ section }) => section)).toEqual(["stockUsable", "authorized", "stockUsable", "authorized"]);
    expect(a.etat).toBe("RETIRE");
    expect(a.classification).toBe("retire");
    expect(label(rows.get(a.amm)!, today, a)).toContain("31/12/2026");
    // Le tri d'affichage n'altère pas les tableaux réglementaires d'origine.
    expect(classified.authorized.map((item) => item.nom)).toEqual(["ZULU", "ÉCLAIR"]);
  });

  it("trie le nom secondaire visible et garde une carte par nom et par AMM", () => {
    const primary = { ...product("mixte"), nom: "ZULU" };
    const secondary = { ...primary, matchedName: "ALPHA" };
    const otherAmm = { ...product("autre"), nom: "ALPHA" };
    const classified = sections([primary, secondary, otherAmm], new Map([
      [primary.amm, [usage(), grace(), usage({ etat: "Retrait" })]],
      [otherAmm.amm, [usage()]],
    ]), today);
    for (const showHistory of [false, true]) {
      const result = alphabetical(classified, showHistory, []);
      expect(result).toHaveLength(3);
      expect(result.map(({ item }) => item.matchedName || item.nom)).toEqual(["ALPHA", "ALPHA", "ZULU"]);
      expect(new Set(result.map(({ item }) => JSON.stringify([item.amm, item.matchedName || item.nom]))).size).toBe(3);
      expect(result.every(({ section }) => section === "authorized")).toBe(true);
    }
  });

  it("garde les expirés et inconnus masqués sauf ouverture explicite de l'historique", () => {
    const active = { ...product("actif"), nom: "MILIEU" };
    const expired = { ...product("expire", "RETIRE"), nom: "ALPHA" };
    const unknown = { ...product("inconnu", "RETIRE"), nom: "ZULU" };
    const classified = sections([active, expired, unknown], new Map([
      [active.amm, [usage()]],
      [expired.amm, [grace({ date_fin_utilisation: "2026-12-01" })]],
    ]), today);
    expect(alphabetical(classified, false, []).map(({ item }) => item.nom)).toEqual(["MILIEU"]);
    expect(alphabetical(classified, true, []).map(({ item }) => item.nom)).toEqual(["ALPHA", "MILIEU", "ZULU"]);
  });

  it("place le nom en stock en tête, sans remonter les autres noms de la même AMM", () => {
    const primary = { ...product("mixte"), nom: "MILIEU" };
    const secondary = { ...primary, matchedName: "ZULU" };
    const other = { ...product("autre"), nom: "ALPHA" };
    const classified = sections([primary, secondary, other], new Map([
      [primary.amm, [usage()]], [other.amm, [usage()]],
    ]), today);
    const stock = [{ amm: "mixte", nom: "MILIEU", secondaryName: "ZULU" }];
    expect(alphabetical(classified, false, stock).map(({ item }) => item.matchedName || item.nom))
      .toEqual(["ZULU", "ALPHA", "MILIEU"]);
  });

  it("branche le rendu sur une liste unique", () => {
    const memo = variable("alphabeticalSubstanceResults");
    expect(memo).toContain("getAlphabeticalSubstanceResults(sortedRegulatorySections, regulatoryVisibility.showHistorical, stock)");
    expect(variable("sortedRegulatorySections")).toContain('searchType === "substance"\n      ? products');
    expect(source).toContain('searchType === "substance" ? alphabeticalSubstanceResults.map(({ item, section })');
    expect(source).toContain("Résultats par ordre alphabétique");
  });
});

describe("invariants source de l'écran recherche", () => {
  it("affiche seulement l'alerte conditionnelle et supprime le texte répété par carte", () => {
    const renderer = variable("renderProduct");
    expect(renderer).toContain("{metadata?.label ? (");
    expect(renderer).not.toContain("regulatoryBannerHint");
    expect(source).not.toContain("Les autorisations et délais sont propres à chaque usage");
    expect(label([usage()], today, product("normal"))).toBe("");
    expect(label([grace({ date_fin_utilisation: "2027-12-02" })], today, product("loin"))).toBe("");
  });

  it("ne modifie aucun des trois handlers de quota existants", () => {
    const expected = {
      handleCultureSearch: "f9bd9dd696f059fd087280644a133131985f6d33f1985e73273ce8ff95ebd3a6",
      handleSearch: "d14583bcb516f6d03ff23c302bb1c99bc6a9b61e85d169abb039d5aa9105271f",
      handleSubstanceSearch: "af472fba39d5851da5ccc53b996c80e357244db797651346bde2c61a58a556a6",
    };
    for (const [name, hash] of Object.entries(expected)) {
      expect(createHash("sha256").update(variable(name)).digest("hex"), name).toBe(hash);
    }
    expect(source.match(/await performSearch\(\)/g)).toHaveLength(3);
  });

  it("cherche mode all une seule fois dans chaque requête et rafraîchit sans quota", () => {
    expect(variable("searchByCulture").match(/cultureSearchIndex\.search\(/g)).toHaveLength(1);
    expect(variable("searchByCulture")).toContain('mode: "all"');
    const refresh = source.slice(source.indexOf("// Recalcul technique seulement"), source.indexOf("const handleCultureSearch"));
    expect(refresh).toContain('index.search(previous.name, previous.type, { mode: "all", today })');
    expect(refresh).toContain("deferredCultureSearchIndex");
    expect(refresh).not.toMatch(/await performSearch\(|void handleCultureSearch\(/);
    expect(refresh).not.toContain("setSelectedCible");
    expect(refresh).not.toContain("setShowCultureStockUsable");
    expect(source).toContain("const today = useRegulatoryDate()");
  });

  it("mémoïse les usages des seuls résultats, sans parcours catalogue par carte", () => {
    const renderer = variable("renderProduct");
    expect(renderer).toContain('resultMetadata.get(`${section}:${item.amm}`)');
    expect(renderer).not.toContain("getUsagesForProduct");
    expect(renderer).not.toContain("getBeeWarningForProduct");
    expect(renderer).not.toContain("dynamicProducts");
    expect(variable("manualUsagesByAmm")).toContain("for (const product of results)");
    expect(renderer).toContain("État AMM (source)");
    expect(renderer).toContain("getClassificationLabel(item.classification, item.fonctions)");
  });

  it("préserve le spinner écran blanc, le reset focus, les noms, badges et navigation culture", () => {
    expect(source).toContain("isCultureSearchLoading ? (");
    expect(source).toContain("styles.cultureLoadingScreen");
    expect(source).toContain("styles.manualLoadingScreen");
    expect(source).toContain('setQuery("")');
    expect(source).toContain("if (isNavigatingToProduct.current)");
    const renderer = variable("renderProduct");
    expect(renderer).toContain("item.matchedName || item.nom");
    expect(renderer).toContain("handleBeeBadgePress");
    expect(renderer).toContain("<ClosedShelterBadge");
    expect(renderer).toContain("{ culture: cultureQuery.trim() }");
  });
});
