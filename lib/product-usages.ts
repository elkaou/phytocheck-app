import type { ProductUsage } from "./data-context";
import type { Product } from "./product-service";
import bundledProducts from "@/assets/data/products.json";
import bundledUsages from "@/assets/data/usages.json";

// GitHub Pages peut temporairement publier un products.json issu d’un ancien
// convertisseur, sans referenceAmm pour les permis de commerce parallèle. Les
// références connues du catalogue embarqué restent alors une source de secours
// précise : elles ne sont jamais déduites du nom commercial.
const BUNDLED_REFERENCE_AMMS = new Map(
  (bundledProducts as Product[]).flatMap((product) => {
    const referenceAmm = product.referenceAmm?.trim();
    return referenceAmm ? ([[product.amm, referenceAmm]] as const) : [];
  }),
);

const BUNDLED_USAGE_DATA = bundledUsages as Record<string, ProductUsage[]>;

function getUsageRows(
  usageAmm: string,
  usages: Record<string, ProductUsage[]> | undefined,
): ProductUsage[] {
  // Les données distantes peuvent être publiées de façon partielle pendant la
  // mise à jour de GitHub Pages. Dans ce cas, conserver les usages embarqués
  // évite qu'un produit existant comme BORAVI WG disparaisse d'un filtre
  // culturel sur Android. Une entrée distante présente, même vide, reste
  // prioritaire afin de respecter la source réglementaire publiée.
  if (usages && Object.prototype.hasOwnProperty.call(usages, usageAmm)) {
    const rows = usages[usageAmm];
    if (!Array.isArray(rows)) return [];

    // Un cache mobile peut encore contenir une ancienne exportation des usages
    // sans les délais réglementaires ajoutés ensuite. Ne pas laisser cette
    // version historique transformer un stock encore utilisable en historique :
    // lorsque la ligne distante est legacy et qu'une ligne embarquée possède la
    // même clé E-Phy, compléter uniquement les champs réglementaires manquants.
    const bundledRows = BUNDLED_USAGE_DATA[usageAmm] ?? [];
    if (bundledRows.length === 0) return rows;

    return rows.map((row) => {
      if (!isLegacyRegulatoryRow(row)) return row;
      const bundled = findMatchingUsageRow(row, bundledRows);
      return bundled ? { ...bundled, ...row } : row;
    });
  }
  return BUNDLED_USAGE_DATA[usageAmm] ?? [];
}

function isLegacyRegulatoryRow(row: ProductUsage): boolean {
  return (
    row.regulatory_dates_known === undefined &&
    !row.date_retrait_usage &&
    !row.date_fin_distribution &&
    !row.date_fin_utilisation
  );
}

function findMatchingUsageRow(
  row: ProductUsage,
  bundledRows: readonly ProductUsage[],
): ProductUsage | undefined {
  return bundledRows.find((candidate) => {
    if (row.usage_key && candidate.usage_key) {
      return row.usage_key === candidate.usage_key;
    }
    if (row.usage_id && candidate.usage_id) {
      return row.usage_id === candidate.usage_id;
    }
    return (
      row.culture === candidate.culture &&
      row.application === candidate.application
    );
  });
}

/**
 * Retourne l'AMM qui porte les usages réglementaires d'un produit.
 *
 * Les produits issus d'un permis de commerce parallèle possèdent leur propre
 * numéro de permis, mais leurs usages sont publiés sous l'AMM française de
 * référence. Les produits E-Phy classiques utilisent leur propre AMM.
 */
export function getUsageAmm(
  product: Pick<Product, "amm" | "referenceAmm">,
): string {
  const amm = String(product.amm).trim();
  const referenceAmm =
    typeof product.referenceAmm === "string"
      ? product.referenceAmm.trim()
      : undefined;
  return referenceAmm || (BUNDLED_REFERENCE_AMMS.get(amm) ?? amm);
}

/** Résout aussi les usages lorsqu’une carte Stock ne contient que son AMM. */
export function getUsagesForAmm(
  amm: string,
  usages: Record<string, ProductUsage[]>,
): ProductUsage[] {
  return getUsageRows(BUNDLED_REFERENCE_AMMS.get(amm) ?? amm, usages);
}

/** Retourne les usages rattachés au produit, avant filtrage des retraits. */
export function getUsagesForProduct(
  product: Pick<Product, "amm" | "referenceAmm">,
  usages: Record<string, ProductUsage[]>,
): ProductUsage[] {
  return getUsageRows(getUsageAmm(product), usages);
}

/** Un usage retiré ne doit pas être présenté comme un usage autorisé. */
export function isActiveProductUsage(usage: ProductUsage): boolean {
  return (
    !usage.etat || usage.etat.trim().toLocaleLowerCase("fr-FR") !== "retrait"
  );
}

/**
 * Indique si l'usage est explicitement limité à un abri fermé.
 * La restriction est portée par la ligne d'usage, jamais par l'AMM entière.
 */
export function isClosedShelterOnlyUsage(usage: ProductUsage): boolean {
  const condition = usage.condition?.replace(/\s+/g, " ").trim() ?? "";
  return /\b(?:uniquement|exclusivement)\b[^.]{0,80}\bsous\s+abri\s+fermé(?:\b|\s|\.|$)/i.test(
    condition,
  );
}
