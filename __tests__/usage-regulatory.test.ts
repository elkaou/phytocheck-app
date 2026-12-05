import { describe, expect, it } from "vitest";
import type { ProductUsage } from "@/lib/data-context";
import type { Product } from "@/lib/product-service";
import { createCultureSearchIndex } from "@/lib/culture-search";
import {
  getTodayIsoDate, normalizeRegulatoryDate, formatRegulatoryDate,
  getUsageRegulatoryStatus, summarizeUsageRegulatoryStatus,
} from "@/lib/usage-regulatory";

const fosburi: ProductUsage = {
  culture: "Blé", application: "Désherbage", etat: "Retrait",
  date_retrait_usage: "2025-12-10", date_fin_distribution: "2026-06-10",
  date_fin_utilisation: "2026-12-10", regulatory_dates_known: true,
};
const product: Product = {
  amm: "2080145", nom: "FOSBURI", nomsSecondaires: "ANTILOPE | VALMAX",
  titulaire: "Bayer", gammeUsage: "Professionnel", substancesActives: "Test",
  fonctions: "Herbicide", formulation: "SC", etat: "RETIRE",
  dateRetrait: "10/12/2025", dateAutorisation: "20/01/2010",
};

describe("dates réglementaires calendaires", () => {
  it("valide ISO et anciennes dates françaises sans rollover", () => {
    expect(normalizeRegulatoryDate("10/12/2026")).toBe("2026-12-10");
    expect(normalizeRegulatoryDate("2024-02-29")).toBe("2024-02-29");
    for (const date of ["2026-02-29", "31/04/2026", "2026-13-01", "2026-1-2", "-", null]) {
      expect(normalizeRegulatoryDate(date)).toBeUndefined();
    }
    expect(formatRegulatoryDate("2026-12-10")).toBe("10/12/2026");
  });
  it("prend le jour en France et non celui du fuseau du téléphone", () => {
    expect(getTodayIsoDate(new Date("2026-12-10T23:00:00Z"))).toBe("2026-12-11");
    expect(getTodayIsoDate(new Date("2026-06-10T22:00:00Z"))).toBe("2026-06-11");
  });
});

describe("délais d'utilisation par ligne", () => {
  it("distingue distribution et utilisation avec bornes inclusives", () => {
    expect(getUsageRegulatoryStatus(fosburi, "2026-06-10", product)).toBe("withdrawn_distributable");
    expect(getUsageRegulatoryStatus(fosburi, "2026-06-11", product)).toBe("withdrawn_stock_usable");
    expect(getUsageRegulatoryStatus(fosburi, "2026-12-10", product)).toBe("withdrawn_stock_usable");
    expect(getUsageRegulatoryStatus(fosburi, "2026-12-11", product)).toBe("withdrawn_expired");
  });
  it("ne transforme pas une AMM retirée en homologation", () => {
    expect(getUsageRegulatoryStatus({ culture: "Blé", etat: "Autorisé" }, "2026-12-02", product)).toBe("unknown");
    expect(product.etat).toBe("RETIRE");
  });
  it("maintient l'usage actif pour les anciennes données sans état", () => {
    expect(getUsageRegulatoryStatus({ culture: "Blé" }, "2026-12-02", { ...product, etat: "AUTORISE", dateRetrait: "" })).toBe("authorized");
  });
  it("ne confond pas anciens caches incomplets et source traitée sans délai", () => {
    expect(getUsageRegulatoryStatus({ culture: "Blé", etat: "Retrait" }, "2026-12-02")).toBe("unknown");
    expect(getUsageRegulatoryStatus({ culture: "Blé", etat: "Retrait", regulatory_dates_known: true }, "2026-12-02")).toBe("withdrawn_no_grace");
  });
  it("ne dérive jamais 12 ou 18 mois de la date de retrait", () => {
    expect(getUsageRegulatoryStatus({ culture: "Blé", etat: "Retrait", date_retrait_usage: "2026-11-01" }, "2026-12-02")).toBe("unknown");
  });
  it("refuse la grâce quand une date invalide a été omise par le convertisseur", () => {
    expect(getUsageRegulatoryStatus({ ...fosburi, date_fin_distribution: undefined, regulatory_dates_known: false }, "2026-12-02", product)).toBe("unknown");
  });
  it("refuse date invalide, conflit chronologique et état inconnu", () => {
    expect(getUsageRegulatoryStatus({ ...fosburi, date_fin_utilisation: "2026-02-31" }, "2026-02-01")).toBe("unknown");
    expect(getUsageRegulatoryStatus({ ...fosburi, date_fin_distribution: "2027-06-10" }, "2026-12-02")).toBe("unknown");
    expect(getUsageRegulatoryStatus({ ...fosburi, date_fin_utilisation: "2025-01-01" }, "2026-12-02")).toBe("unknown");
    expect(getUsageRegulatoryStatus({ ...fosburi, etat: "mystère" }, "2026-12-02")).toBe("unknown");
    expect(getUsageRegulatoryStatus(fosburi, "2026-02-31")).toBe("unknown");
  });
  it("ne transmet pas la grâce d'une référence à un permis déjà retiré", () => {
    expect(getUsageRegulatoryStatus(fosburi, "2026-12-02", { ...product, amm: "permis", referenceAmm: "2080145" })).toBe("unknown");
  });
  it("compte séparément deux DAR différents et deux échéances différentes", () => {
    const summary = summarizeUsageRegulatoryStatus([
      { ...fosburi, dar: "14" }, { ...fosburi, dar: "28" },
      { ...fosburi, culture: "Orge", date_fin_utilisation: "2026-11-30" },
    ], "2026-12-02", product);
    expect(summary.stockUsableCount).toBe(2);
    expect(summary.expiredCount).toBe(1);
    expect(summary.latestStockUseDate).toBe("2026-12-10");
  });
  it("gère Fosfocymstar jusqu'au 30 avril 2027 seulement", () => {
    const row = { ...fosburi, culture: "Vigne", application: "Trt Part.Aer.", cible: "Mildiou(s)", date_retrait_usage: "2025-10-31", date_fin_distribution: "2026-04-30", date_fin_utilisation: "2027-04-30" };
    expect(getUsageRegulatoryStatus(row, "2027-04-30")).toBe("withdrawn_stock_usable");
    expect(getUsageRegulatoryStatus(row, "2027-05-01")).toBe("withdrawn_expired");
  });
});

describe("recherche indexée et catégories réglementaires", () => {
  const rows = { "2080145": [fosburi, { ...fosburi, culture: "Orge", date_fin_utilisation: "2026-11-30" }] };
  const index = createCultureSearchIndex([product], {}, rows);
  it("garde le mode homologué par défaut sans classer une grâce en autorisation", () => {
    expect(index.search("Blé", "Herbicide", { today: "2026-12-02" }).products).toEqual([]);
    const result = index.search("Blé", "Herbicide", { mode: "usable", today: "2026-12-02" });
    expect(result.products).toHaveLength(3);
    expect(result.authorizedProducts).toEqual([]);
    expect(result.stockUsableProducts).toHaveLength(3);
    expect(result.products.every((p) => p.classification === "retire")).toBe(true);
  });
  it("n'autorise pas Orge par la date de Blé ni Fraisier par la date AMM", () => {
    expect(index.search("Orge", "Herbicide", { mode: "usable", today: "2026-12-02" }).products).toEqual([]);
    expect(index.search("Fraisier", "Herbicide", { mode: "all", today: "2026-12-02" }).products).toEqual([]);
  });
  it("conserve les expirés uniquement dans le mode explicite historique", () => {
    expect(index.search("Blé", "Herbicide", { mode: "usable", today: "2026-12-11" }).products).toEqual([]);
    const history = index.search("Blé", "Herbicide", { mode: "all", today: "2026-12-11" });
    expect(history.withdrawnProducts).toHaveLength(3);
    expect(history.matchedUsagesByAmm.get("2080145")).toEqual([fosburi]);
  });
  it("invalide le cache au changement de jour sans reconstruire l'index", () => {
    const before = index.search("Blé", "Herbicide", { mode: "usable", today: "2026-12-10" });
    expect(index.search("Blé", "Herbicide", { mode: "usable", today: "2026-12-10" })).toBe(before);
    expect(index.search("Blé", "Herbicide", { mode: "usable", today: "2026-12-11" }).products).toEqual([]);
  });
  it("applique encore la portée Fraisier et les exclusions aux usages de grâce", () => {
    const restricted = createCultureSearchIndex([product], {}, {
      "2080145": [{ ...fosburi, culture: "Cultures légumières", condition: "Toutes cultures sauf fraisier." }],
    });
    expect(restricted.search("Fraisier", "Herbicide", { mode: "all", today: "2026-12-02" }).products).toEqual([]);
  });
  it("ne fusionne pas les lignes de DAR ni les cibles autorisées et retirées", () => {
    const mixed = createCultureSearchIndex([{ ...product, etat: "AUTORISE", dateRetrait: "" }], {}, {
      "2080145": [{ culture: "Blé", cible: "A", etat: "Autorisé" }, { ...fosburi, cible: "B", dar: "14" }, { ...fosburi, cible: "B", dar: "28" }],
    });
    expect(mixed.search("Blé", "Herbicide", { today: "2026-12-02" }).ciblesByAmm.get("2080145")).toEqual(["A"]);
    expect(mixed.search("Blé", "Herbicide", { mode: "all", today: "2026-12-02" }).matchedUsagesByAmm.get("2080145")).toHaveLength(3);
  });
});
