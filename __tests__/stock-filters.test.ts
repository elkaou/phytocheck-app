import { describe, expect, it } from "vitest";
import {
  countActiveStockFilters,
  createStockCultureMatcher,
  EMPTY_STOCK_FILTERS,
  getAvailableStockCultures,
  getStockFunctionFilter,
  isStockProductOutsideFarmCultures,
  stockProductMatchesFilters,
  type StockFilters,
} from "@/lib/stock-filters";
import type { ProductUsage } from "@/lib/data-context";
import type { Product } from "@/lib/product-service";
import { normalizeFarmCultures } from "@/lib/farm-cultures";

const product: Product = {
  amm: "1234567",
  nom: "TEST HERBICIDE",
  nomsSecondaires: "",
  titulaire: "Test",
  gammeUsage: "",
  substancesActives: "",
  fonctions: "Herbicide",
  formulation: "",
  etat: "AUTORISE",
  dateRetrait: "",
  dateAutorisation: "",
};

const usages: Record<string, ProductUsage[]> = {
  "1234567": [{ culture: "Céréales à paille", usage: "Désherbage" }],
};

function matches(
  overrides: Partial<StockFilters> = {},
  options: {
    classification?: string;
    withdrawal?: boolean;
  } = {},
) {
  return stockProductMatchesFilters(
    {
      amm: "1234567",
      classification: options.classification ?? "homologue",
      fonctions: "Herbicide",
      product,
    },
    { ...EMPTY_STOCK_FILTERS, ...overrides },
    new Map([[product.amm, product]]),
    usages,
    new Set(options.withdrawal ? [product.amm] : []),
  );
}

describe("stock-filters", () => {
  it("combine la fonction, le statut sanitaire et la culture", () => {
    expect(
      matches({
        functions: ["Herbicide"],
        statuses: ["Homologués non CMR, non toxiques"],
        cultures: ["Blé"],
      }),
    ).toBe(true);
    expect(matches({ functions: ["Fongicide"] })).toBe(false);
  });

  it("réutilise un index d’alias pour le filtre culturel", () => {
    const matcher = createStockCultureMatcher(["Blé"]);
    expect(
      stockProductMatchesFilters(
        {
          amm: "1234567",
          classification: "homologue",
          fonctions: "Herbicide",
          product,
        },
        { ...EMPTY_STOCK_FILTERS, cultures: ["Blé"] },
        new Map([[product.amm, product]]),
        usages,
        new Set(),
        matcher,
      ),
    ).toBe(true);
  });

  it("filtre les statuts réglementaires sélectionnés", () => {
    expect(
      matches({ statuses: ["Retirés / PPNU"] }, { classification: "retire" }),
    ).toBe(true);
    expect(matches({ statuses: ["CMR"] })).toBe(false);
    expect(
      matches({ statuses: ["CMR"] }, { classification: "homologue_cmr" }),
    ).toBe(true);
    expect(
      matches(
        { statuses: ["Toxiques"] },
        { classification: "homologue_toxique" },
      ),
    ).toBe(true);
    expect(matches({ statuses: ["Homologués non CMR, non toxiques"] })).toBe(
      true,
    );
  });

  it("filtre les produits dont le retrait est prévu sous trois mois", () => {
    expect(
      matches({ statuses: ["Retrait sous 3 mois"] }, { withdrawal: true }),
    ).toBe(true);
    expect(
      matches({ statuses: ["Retrait sous 3 mois"] }, { withdrawal: false }),
    ).toBe(false);
  });

  it("retrouve BORAVI WG avec ses usages retirés encore utilisables sur stock", () => {
    const boravi: Product = {
      ...product,
      amm: "2140040",
      nom: "BORAVI WG",
      fonctions: "Insecticide",
      etat: "RETIRE",
    };
    const boraviUsages: Record<string, ProductUsage[]> = {
      "2140040": [
        {
          culture: "Crucifères oléagineuses",
          cible: "Coléoptères phytophages",
          etat: "Retrait",
          date_retrait_usage: "2026-01-01",
          date_fin_distribution: "2026-06-30",
          date_fin_utilisation: "2026-12-31",
          regulatory_dates_known: true,
        },
      ],
    };

    expect(
      stockProductMatchesFilters(
        {
          amm: boravi.amm,
          classification: "retire",
          fonctions: boravi.fonctions,
          product: boravi,
        },
        {
          ...EMPTY_STOCK_FILTERS,
          functions: ["Insecticide"],
          statuses: ["Retirés / PPNU"],
          cultures: ["Crucifères oléagineuses"],
        },
        new Map([[boravi.amm, boravi]]),
        boraviUsages,
        new Set(),
        undefined,
        "2026-12-02",
      ),
    ).toBe(true);
  });

  it("compte les critères actifs", () => {
    expect(countActiveStockFilters(EMPTY_STOCK_FILTERS)).toBe(0);
    expect(
      countActiveStockFilters({
        ...EMPTY_STOCK_FILTERS,
        functions: ["Herbicide", "Fongicide"],
        statuses: ["CMR"],
        cultures: ["Blé"],
      }),
    ).toBe(4);
  });

  it("regroupe les nématicides et rodenticides dans Autre", () => {
    expect(
      getStockFunctionFilter({ ...product, fonctions: "Nématicide" }),
    ).toEqual(["Autre"]);
    expect(
      getStockFunctionFilter({ ...product, fonctions: "Rodenticide" }),
    ).toEqual(["Autre"]);
    expect(
      getStockFunctionFilter({
        ...product,
        fonctions: "Herbicide | Nématicide",
      }),
    ).toEqual(["Herbicide", "Autre"]);
  });

  it("déduit les cultures disponibles sans doublons", () => {
    expect(
      getAvailableStockCultures({
        a: [{ culture: "Blé" }, { culture: "Colza" }],
        b: [{ culture: "Blé" }],
      }),
    ).toEqual(["Blé", "Colza"]);
  });

  it("conserve les cultures retenues même si elles dépassent la liste initiale", () => {
    const allCultures = ["Blé", "Colza", "Pommes de terre", "Vigne"];
    const selected = ["Pommes de terre"];
    const available = getAvailableStockCultures({
      a: allCultures.map((culture) => ({ culture })),
    });
    expect(available).toContain(selected[0]);
  });

  it("n'affiche pas la catégorie Adjuvants comme une culture", () => {
    expect(
      getAvailableStockCultures({
        fullMax: [
          {
            culture: "Adjuvants",
            condition:
              "Uniquement sur grandes cultures, cultures légumières et vigne.",
          },
        ],
        herbicide: [{ culture: "Grandes cultures" }],
      }),
    ).toEqual(["Grandes cultures"]);
  });

  it("normalise et déduplique les cultures de l’exploitation", () => {
    expect(
      normalizeFarmCultures([" Blé ", "blé", "Pommes de terre", "", 12]),
    ).toEqual(["Blé", "Pommes de terre"]);
  });

  it("signale un produit dont les usages ne correspondent à aucune culture de l’exploitation", () => {
    expect(
      isStockProductOutsideFarmCultures("1234567", ["Vigne"], usages),
    ).toBe(true);
    expect(isStockProductOutsideFarmCultures("1234567", ["Blé"], usages)).toBe(
      false,
    );
  });

  it("ne signale pas un produit quand aucune culture n’est configurée ou si ses usages sont inconnus", () => {
    expect(isStockProductOutsideFarmCultures("1234567", [], usages)).toBe(
      false,
    );
    expect(
      isStockProductOutsideFarmCultures("9999999", ["Vigne"], usages),
    ).toBe(false);
  });

  it("réutilise un matcher pré-calculé pour les alertes culturelles", () => {
    const matcher = createStockCultureMatcher(["Blé"]);
    expect(
      isStockProductOutsideFarmCultures("1234567", ["Blé"], usages, matcher),
    ).toBe(false);
  });

  it("analyse la condition des adjuvants pour reconnaître les grandes cultures", () => {
    const fullMaxUsages: Record<string, ProductUsage[]> = {
      "2140227": [
        {
          culture: "Adjuvants",
          application: "Bouil. Herbicide",
          condition:
            "Uniquement sur grandes cultures, cultures légumières, cultures ornementales, petits fruits et vigne.",
        },
        {
          culture: "Adjuvants",
          application: "Bouil. Herbicide",
          condition: "Uniquement sur vergers.",
        },
      ],
    };

    expect(
      isStockProductOutsideFarmCultures(
        "2140227",
        ["Grandes cultures"],
        fullMaxUsages,
      ),
    ).toBe(false);
    expect(
      isStockProductOutsideFarmCultures("2140227", ["Blé"], fullMaxUsages),
    ).toBe(false);
    expect(
      isStockProductOutsideFarmCultures("2140227", ["Prairies"], fullMaxUsages),
    ).toBe(true);
  });

  it.each([
    ["Cultures fruitières", undefined, false],
    ["Petits fruits", undefined, false],
    ["Fraisier", undefined, true],
    ["Cultures légumières", undefined, true],
    ["Traitements généraux", undefined, false],
    ["Cultures légumières", "Sauf fraisier.", false],
    ["Traitements généraux", "Uniquement sur vigne.", false],
    ["Adjuvants", "Uniquement sur petits fruits.", false],
    ["Adjuvants", "Uniquement sur cultures légumières.", true],
    ["Adjuvants", "Uniquement sur cultures légumières, sauf fraisier.", false],
  ] as const)(
    "applique la même portée Fraisier dans le stock, les alertes et l’index : %s / %s",
    (culture, condition, expected) => {
      const scopedUsages = { [product.amm]: [{ culture, condition }] };
      const filters = { ...EMPTY_STOCK_FILTERS, cultures: ["Fraisier"] };
      const item = {
        amm: product.amm,
        classification: "homologue",
        fonctions: "Herbicide",
        product,
      };
      const map = new Map([[product.amm, product]]);
      expect(
        stockProductMatchesFilters(item, filters, map, scopedUsages, new Set()),
      ).toBe(expected);
      expect(
        stockProductMatchesFilters(
          item,
          filters,
          map,
          scopedUsages,
          new Set(),
          createStockCultureMatcher(filters.cultures),
        ),
      ).toBe(expected);
      expect(
        isStockProductOutsideFarmCultures(product, ["Fraisier"], scopedUsages),
      ).toBe(!expected);
    },
  );

  it("n'exclut pas un produit de l'exploitation si son usage correspond à une autre culture déclarée", () => {
    const scopedUsages = {
      [product.amm]: [
        { culture: "Traitements généraux", condition: "Uniquement sur vigne." },
      ],
    };
    // Le comportement des autres cultures n'est pas élargi à Traitements généraux.
    const vineyardUsages = {
      [product.amm]: [
        ...scopedUsages[product.amm],
        { culture: "Vigne", condition: "" },
      ],
    };
    expect(
      isStockProductOutsideFarmCultures(
        product,
        ["Fraisier", "Vigne"],
        vineyardUsages,
      ),
    ).toBe(false);
  });

  describe("délais réglementaires par usage", () => {
    const today = "2026-12-02";
    const withdrawnProduct = { ...product, etat: "RETIRE", dateRetrait: "2026-01-01" };
    const stockUsage: ProductUsage = {
      culture: "Fraisier",
      etat: "Retrait",
      date_retrait_usage: "2026-01-01",
      date_fin_distribution: "2026-06-30",
      date_fin_utilisation: today,
      regulatory_dates_known: true,
    };

    function matchesUsage(usageRows: ProductUsage[], day = today, currentProduct = withdrawnProduct) {
      return stockProductMatchesFilters(
        { amm: currentProduct.amm, classification: "retire", fonctions: currentProduct.fonctions, product: currentProduct },
        { ...EMPTY_STOCK_FILTERS, statuses: ["Retirés / PPNU"], cultures: ["Fraisier"] },
        new Map([[currentProduct.amm, currentProduct]]),
        { [currentProduct.referenceAmm ?? currentProduct.amm]: usageRows },
        new Set(),
        createStockCultureMatcher(["Fraisier"]),
        day,
      );
    }

    it("inclut un délai valide jusqu’au jour de fin inclus, sans changer la classification retirée", () => {
      expect(matchesUsage([stockUsage])).toBe(true);
      expect(matchesUsage([stockUsage], "2026-12-03")).toBe(false);
      expect(withdrawnProduct.etat).toBe("RETIRE");
    });

    it.each([
      { ...stockUsage, date_fin_utilisation: "2026-12-01" },
      { ...stockUsage, date_fin_utilisation: undefined, regulatory_dates_known: undefined },
      { ...stockUsage, date_fin_utilisation: null, regulatory_dates_known: true },
      { ...stockUsage, date_fin_utilisation: "2026-02-30" },
      { culture: "Fraisier", etat: "Autorisé" },
    ] satisfies ProductUsage[])("ne donne pas de correspondance culturelle pour une ligne expirée, inconnue, sans délai ou contradictoire : %j", (usage) => {
      expect(matchesUsage([usage])).toBe(false);
    });

    it("ne fait pas hériter les délais de référence à un permis PCP retiré", () => {
      const pcp = { ...withdrawnProduct, amm: "9999998", referenceAmm: withdrawnProduct.amm };
      expect(matchesUsage([stockUsage], today, pcp)).toBe(false);
    });

    it("n’étend pas Fraisier à un usage stock limité à une autre culture", () => {
      expect(matchesUsage([{ ...stockUsage, culture: "Cultures légumières", condition: "Sauf fraisier." }])).toBe(false);
      expect(matchesUsage([{ ...stockUsage, culture: "Vigne" }])).toBe(false);
    });

    it("ne retient pas les cultures de lignes expirées ou inconnues dans les options", () => {
      expect(getAvailableStockCultures({
        a: [stockUsage, { culture: "Vigne", etat: "Autorisé" }],
        b: [{ ...stockUsage, culture: "Colza", date_fin_utilisation: "2026-12-01" }],
        c: [{ culture: "Blé", etat: "Retrait" }],
      }, today)).toEqual(["Fraisier", "Vigne"]);
    });

    it("ignore une ligne expirée lorsque les autres usages exploitables sont hors cultures de l’exploitation", () => {
      const rows = {
        [product.amm]: [
          { ...stockUsage, date_fin_utilisation: "2026-12-01" },
          { ...stockUsage, culture: "Vigne" },
        ],
      };
      expect(isStockProductOutsideFarmCultures(withdrawnProduct, ["Fraisier"], rows, undefined, today)).toBe(true);
      expect(isStockProductOutsideFarmCultures(withdrawnProduct, ["Vigne"], rows, undefined, today)).toBe(false);
    });
  });
});
