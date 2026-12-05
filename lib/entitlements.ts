export const FREE_SEARCH_LIMIT = 50;
export const FREE_STOCK_LIMIT = 50;

export type EntitlementKey =
  | "manualSearch"
  | "regulatoryResults"
  | "beeAndShelterBadges"
  | "regulatoryUses"
  | "stock"
  | "ephyUpdates"
  | "legalSources"
  | "cultureSearch"
  | "substanceSearch"
  | "unlimitedSearches"
  | "photoRecognition"
  | "multipleStockAdd"
  | "unlimitedStock"
  | "stockExport"
  | "advancedFilters"
  | "customAlerts"
  | "regulatoryAlerts"
  | "multiDeviceSync"
  | "cloudBackup"
  | "priorityData";

export const ENTITLEMENT_LABELS: Record<EntitlementKey, string> = {
  manualSearch: "Recherche manuelle par produit ou numéro AMM",
  regulatoryResults: "Produits autorisés et stocks encore utilisables",
  beeAndShelterBadges: "Logos Abeille et Serre",
  regulatoryUses: "Usages réglementaires détaillés",
  stock: "Stock local jusqu’à 50 produits",
  ephyUpdates: "Mises à jour des données E‑Phy",
  legalSources: "Informations légales et sources officielles",
  cultureSearch: "Recherche par culture et intervention",
  substanceSearch: "Recherche par matière active",
  unlimitedSearches: "Recherches illimitées",
  photoRecognition: "Reconnaissance d’un produit par photo",
  multipleStockAdd: "Ajout multiple des produits au stock",
  unlimitedStock: "Stockage illimité",
  stockExport: "Export Excel, CSV ou PDF du stock",
  advancedFilters: "Filtres avancés par culture, fonction, statut ou échéance",
  customAlerts: "Alertes personnalisées avant la fin d’utilisation",
  regulatoryAlerts: "Alertes lors d’une modification réglementaire",
  multiDeviceSync: "Synchronisation du stock entre appareils",
  cloudBackup: "Sauvegarde cloud",
  priorityData: "Accès prioritaire aux nouvelles données",
};

export const FREE_ENTITLEMENTS: readonly EntitlementKey[] = [
  "manualSearch",
  "regulatoryResults",
  "beeAndShelterBadges",
  "regulatoryUses",
  "stock",
  "ephyUpdates",
  "legalSources",
];

export const PREMIUM_ENTITLEMENTS: readonly EntitlementKey[] = [
  ...FREE_ENTITLEMENTS,
  "cultureSearch",
  "substanceSearch",
  "unlimitedSearches",
  "photoRecognition",
  "multipleStockAdd",
  "unlimitedStock",
  "stockExport",
  "advancedFilters",
  "customAlerts",
  "regulatoryAlerts",
  "multiDeviceSync",
  "cloudBackup",
  "priorityData",
];

export function hasEntitlement(
  isPremium: boolean,
  entitlement: EntitlementKey,
): boolean {
  return isPremium || FREE_ENTITLEMENTS.includes(entitlement);
}
