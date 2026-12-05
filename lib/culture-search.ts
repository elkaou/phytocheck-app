import type { ProductUsage } from "./data-context";
import {
  classifyProductWithData,
  type ClassifiedProduct,
  type Product,
  type RiskPhrase,
} from "./product-service";
import { normalizeCultureName } from "./culture-aliases";
import { createEphyCultureMatcher } from "./culture-usage-scope";
import { getUsageAmm } from "./product-usages";
import { getBeeWarningForAmm, type BeeWarningLevel } from "./bee-restrictions";
import { getTodayIsoDate, getUsageRegulatoryStatus, isUsageStockUsable, type RegulatoryUsageStatus } from "./usage-regulatory";

export type CultureProductType =
  "Tous" | "Herbicide" | "Fongicide" | "Insecticide" | "Acaricide";

export interface CultureSearchOptions {
  mode?: "authorized" | "usable" | "all";
  today?: string;
}

export interface CultureSearchResult {
  products: ClassifiedProduct[];
  authorizedProducts: ClassifiedProduct[];
  stockUsableProducts: ClassifiedProduct[];
  withdrawnProducts: ClassifiedProduct[];
  /** Lignes complètes, sans fusionner deux doses/DAR/conditions. */
  matchedUsagesByAmm: ReadonlyMap<string, readonly ProductUsage[]>;
  ciblesByAmm: ReadonlyMap<string, readonly string[]>;
  beeRestrictedAmms: ReadonlySet<string>;
  beeWarningsByAmm: ReadonlyMap<string, BeeWarningLevel>;
}

export const BEE_RESTRICTION_PATTERN =
  /en\s+dehors\s+de\s+la\s+présence\s+(?:(?:d['’])|des?\s+)?abeilles?/i;
const BEE_FLOWERING_RESTRICTION_PATTERN =
  /SPe\s*8[\s\S]*abeilles?[\s\S]*(?:ne\s+pas\s+appliquer|ne\s+pas\s+utiliser)[\s\S]*(?:durant|pendant)\s+la\s+floraison/i;
const BEE_PRESENCE_RESTRICTION_PATTERN =
  /SPe\s*8[\s\S]*abeilles?[\s\S]*ne\s+pas\s+(?:appliquer|utiliser)[\s\S]*en\s+présence/i;

export interface CultureSearchIndex {
  cultures: readonly string[];
  search: (cultureName: string, typeFilter: CultureProductType, options?: CultureSearchOptions) => CultureSearchResult;
}

function expandCommercialNames(product: ClassifiedProduct): ClassifiedProduct[] {
  return [product, ...(product.nomsSecondaires || "").split("|").map((name) => name.trim())
    .filter(Boolean).map((matchedName) => ({ ...product, matchedName }))];
}

const productNameCollator = new Intl.Collator("fr", { sensitivity: "base" });

function compareProducts(a: ClassifiedProduct, b: ClassifiedProduct): number {
  return productNameCollator.compare(a.matchedName || a.nom, b.matchedName || b.nom);
}

/** Index une fois par instantané. Recherches mémorisées par jour, mode et culture. */
export function createCultureSearchIndex(
  products: readonly Product[],
  riskPhrases: Record<string, RiskPhrase[]>,
  usages: Record<string, ProductUsage[]>,
): CultureSearchIndex {
  const ammsByCulture = new Map<string, Set<string>>();
  const productsByAmm = new Map<string, Product[]>();
  const productAmmsByUsageAmm = new Map<string, Set<string>>();
  const cultureLabels = new Map<string, string>();
  const preparedUsagesByAmm = new Map<string, Array<{ cultureKey: string; usage: ProductUsage }>>();
  const cultureKeys = new Map<string, string>();
  const normalizedFunctionsByProduct = new WeakMap<Product, readonly string[]>();
  const classifiedProducts = new WeakMap<Product, ClassifiedProduct>();
  const searchCache = new Map<string, CultureSearchResult>();
  let cachedDay = "";
  let statusesByProduct = new WeakMap<Product, WeakMap<ProductUsage, RegulatoryUsageStatus>>();

  for (const product of products) {
    const entries = productsByAmm.get(product.amm) ?? [];
    entries.push(product);
    productsByAmm.set(product.amm, entries);
    const usageAmm = getUsageAmm(product);
    const productAmms = productAmmsByUsageAmm.get(usageAmm) ?? new Set<string>();
    productAmms.add(product.amm);
    productAmmsByUsageAmm.set(usageAmm, productAmms);
  }
  for (const [amm, rows] of Object.entries(usages)) {
    for (const usage of rows) {
      if (!usage.culture) continue;
      let cultureKey = cultureKeys.get(usage.culture);
      if (!cultureKey) {
        cultureKey = normalizeCultureName(usage.culture);
        cultureKeys.set(usage.culture, cultureKey);
      }
      const amms = ammsByCulture.get(cultureKey) ?? new Set<string>();
      for (const productAmm of productAmmsByUsageAmm.get(amm) ?? [amm]) amms.add(productAmm);
      ammsByCulture.set(cultureKey, amms);
      if (!cultureLabels.has(cultureKey)) cultureLabels.set(cultureKey, usage.culture);
      const prepared = preparedUsagesByAmm.get(amm) ?? [];
      prepared.push({ cultureKey, usage });
      preparedUsagesByAmm.set(amm, prepared);
    }
  }
  return {
    cultures: [...cultureLabels.values()].sort((a, b) => a.localeCompare(b, "fr")),
    search(cultureName, typeFilter, options = {}) {
      const today = options.today ?? getTodayIsoDate();
      const mode = options.mode ?? "authorized";
      if (cachedDay !== today) {
        searchCache.clear(); cachedDay = today;
        statusesByProduct = new WeakMap();
      }
      const key = JSON.stringify([cultureName, typeFilter, mode]);
      const cached = searchCache.get(key);
      if (cached) return cached;
      const matcher = createEphyCultureMatcher(cultureName);
      const cultureNames = matcher.normalizedCultures;
      const type = typeFilter === "Tous" ? null : normalizeCultureName(typeFilter);
      const matchingAmms = new Set<string>();
      for (const name of cultureNames) {
        for (const amm of ammsByCulture.get(name) ?? []) matchingAmms.add(amm);
      }
      const authorizedProducts: ClassifiedProduct[] = [];
      const stockUsableProducts: ClassifiedProduct[] = [];
      const withdrawnProducts: ClassifiedProduct[] = [];
      const matchedUsagesByAmm = new Map<string, readonly ProductUsage[]>();
      const ciblesByAmm = new Map<string, readonly string[]>();
      const beeRestrictedAmms = new Set<string>();
      const beeWarningsByAmm = new Map<string, BeeWarningLevel>();
      const found: ClassifiedProduct[] = [];

      for (const amm of matchingAmms) {
        for (const product of productsByAmm.get(amm) ?? []) {
          if (type) {
            let functions = normalizedFunctionsByProduct.get(product);
            if (!functions) {
              functions = (product.fonctions || "").split("|").map(normalizeCultureName);
              normalizedFunctionsByProduct.set(product, functions);
            }
            if (!functions.some((fn) => fn.includes(type))) continue;
          }
          const usageAmm = getUsageAmm(product);
          const authorizedRows: ProductUsage[] = [];
          const stockRows: ProductUsage[] = [];
          const withdrawnRows: ProductUsage[] = [];
          let statuses = statusesByProduct.get(product);
          if (!statuses) { statuses = new WeakMap(); statusesByProduct.set(product, statuses); }
          for (const row of preparedUsagesByAmm.get(usageAmm) ?? []) {
            if (!cultureNames.has(row.cultureKey) || !matcher.allowsCondition(row.usage)) continue;
            let status = statuses.get(row.usage);
            if (!status) {
              status = getUsageRegulatoryStatus(row.usage, today, product);
              statuses.set(row.usage, status);
            }
            if (status === "authorized") authorizedRows.push(row.usage);
            else if (isUsageStockUsable(status)) stockRows.push(row.usage);
            else withdrawnRows.push(row.usage);
          }
          const selectedRows = mode === "all"
            ? [...authorizedRows, ...stockRows, ...withdrawnRows]
            : mode === "usable" ? [...authorizedRows, ...stockRows] : authorizedRows;
          if (!selectedRows.length) continue;
          // Catégories exclusives par AMM; la sélection d'une cible dans l'UI
          // recalcule cette catégorie à partir des seules lignes de cette cible.
          let classified = classifiedProducts.get(product);
          if (!classified) {
            classified = classifyProductWithData(product, riskPhrases);
            classifiedProducts.set(product, classified);
          }
          const names = expandCommercialNames(classified);
          if (authorizedRows.length) authorizedProducts.push(...names);
          else if (stockRows.length) stockUsableProducts.push(...names);
          else withdrawnProducts.push(...names);
          found.push(...names);
          matchedUsagesByAmm.set(amm, selectedRows);
          const cibles = new Set(selectedRows.map((row) => row.cible?.trim()).filter((value): value is string => Boolean(value)));
          ciblesByAmm.set(amm, [...cibles].sort((a, b) => a.localeCompare(b, "fr")));
          let hasRestriction = false;
          let usageWarning: BeeWarningLevel | undefined;
          for (const row of selectedRows) {
            const condition = row.condition ?? "";
            if (BEE_FLOWERING_RESTRICTION_PATTERN.test(condition)) {
              hasRestriction = true; usageWarning = "restricted-during-flowering";
            } else if (BEE_PRESENCE_RESTRICTION_PATTERN.test(condition)) {
              hasRestriction = true;
              if (usageWarning !== "restricted-during-flowering") usageWarning = "restricted-in-presence-of-bees";
            } else if (BEE_RESTRICTION_PATTERN.test(condition)) {
              hasRestriction = true; usageWarning ??= "conditional";
            }
          }
          const dataWarning = getBeeWarningForAmm(usageAmm);
          const warning = dataWarning === "restricted-during-flowering" || usageWarning === "restricted-during-flowering"
            ? "restricted-during-flowering"
            : dataWarning === "restricted-in-presence-of-bees" || usageWarning === "restricted-in-presence-of-bees"
              ? "restricted-in-presence-of-bees" : dataWarning || usageWarning;
          if (hasRestriction || warning) beeRestrictedAmms.add(amm);
          if (warning) beeWarningsByAmm.set(amm, warning);
        }
      }
      [found, authorizedProducts, stockUsableProducts, withdrawnProducts].forEach((rows) => rows.sort(compareProducts));
      const result = { products: found, authorizedProducts, stockUsableProducts, withdrawnProducts,
        matchedUsagesByAmm, ciblesByAmm, beeRestrictedAmms, beeWarningsByAmm };
      if (searchCache.size >= 64) searchCache.delete(searchCache.keys().next().value!);
      searchCache.set(key, result);
      return result;
    },
  };
}
