import type { ProductUsage } from "./data-context";
import type { Product } from "./product-service";

export type RegulatoryUsageStatus =
  | "authorized"
  | "withdrawn_distributable"
  | "withdrawn_stock_usable"
  | "withdrawn_expired"
  | "withdrawn_no_grace"
  | "unknown";

export type RegulatoryProduct = Pick<Product, "amm" | "etat" | "dateRetrait"> &
  Partial<Pick<Product, "referenceAmm">>;

const frenchCalendar = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit",
});

/** Les échéances françaises sont des jours calendaires, pas des instants UTC. */
export function getTodayIsoDate(now = new Date()): string {
  const parts = frenchCalendar.formatToParts(now);
  const part = (type: string) => parts.find((entry) => entry.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

const normalizedDateCache = new Map<string, string | undefined>();

/** Accepte ISO ou un ancien JJ/MM/AAAA, sans normaliser une date impossible. */
export function normalizeRegulatoryDate(value: unknown): string | undefined {
  if (typeof value !== "string" || !value.trim()) return undefined;
  const raw = value.trim();
  if (normalizedDateCache.has(raw)) return normalizedDateCache.get(raw);
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  const french = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(raw);
  if (!iso && !french) return undefined;
  const year = Number(iso ? iso[1] : french![3]);
  const month = Number(iso ? iso[2] : french![2]);
  const day = Number(iso ? iso[3] : french![1]);
  if (year < 1900 || year > 9999) return undefined;
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return undefined;
  const normalized = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  if (normalizedDateCache.size >= 2048) normalizedDateCache.delete(normalizedDateCache.keys().next().value!);
  normalizedDateCache.set(raw, normalized);
  return normalized;
}

export function formatRegulatoryDate(value: unknown): string {
  const date = normalizeRegulatoryDate(value);
  return date ? `${date.slice(8, 10)}/${date.slice(5, 7)}/${date.slice(0, 4)}` : "Non renseignée";
}

export interface UpcomingUsageDeadlineWarning {
  date: string;
  label: string;
}

/** Première échéance encore valide, strictement avant l'anniversaire à un an. */
export function getUpcomingUsageDeadlineWarning(
  usages: readonly ProductUsage[],
  today = getTodayIsoDate(),
  product?: RegulatoryProduct,
): UpcomingUsageDeadlineWarning | undefined {
  const day = normalizeRegulatoryDate(today);
  if (!day) return undefined;
  const nextYear = Number(day.slice(0, 4)) + 1;
  const month = Number(day.slice(5, 7));
  // Pour le 29 février, l'anniversaire tombe le 28 février de l'année suivante.
  const lastDay = new Date(Date.UTC(nextYear, month, 0)).getUTCDate();
  const anniversary = `${nextYear}-${day.slice(5, 7)}-${String(Math.min(Number(day.slice(8, 10)), lastDay)).padStart(2, "0")}`;
  let earliest: string | undefined;
  for (const usage of usages) {
    const end = normalizeRegulatoryDate(usage.date_fin_utilisation);
    if (!end || end < day || end >= anniversary) continue;
    const status = getUsageRegulatoryStatus(usage, day, product);
    if (status !== "authorized" && !isUsageStockUsable(status)) continue;
    if (!earliest || end < earliest) earliest = end;
  }
  return earliest ? {
    date: earliest,
    label: `Fin d’utilisation de certains usages le ${formatRegulatoryDate(earliest)} — voir les usages`,
  } : undefined;
}

function normalizeState(state?: string): string {
  return (state ?? "").trim().normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

export function isUsageStockUsable(status: RegulatoryUsageStatus): boolean {
  return status === "withdrawn_distributable" || status === "withdrawn_stock_usable";
}

/**
 * Une absence de date dans un ancien cache n'est pas une absence de délai
 * officiellement vérifiée. Aucun délai n'est créé à partir de la date AMM.
 * Le permis retiré ne peut pas hériter des délais de son produit de référence.
 */
export function getUsageRegulatoryStatus(
  usage: ProductUsage,
  today = getTodayIsoDate(),
  product?: RegulatoryProduct,
): RegulatoryUsageStatus {
  const calendarDay = normalizeRegulatoryDate(today);
  if (!calendarDay) return "unknown";
  const state = normalizeState(usage.etat);
  const productState = normalizeState(product?.etat);
  const productWithdrawal = normalizeRegulatoryDate(product?.dateRetrait);
  const productIsWithdrawn = productState === "retire" ||
    Boolean(productWithdrawal && productWithdrawal <= calendarDay);
  const withdrawal = normalizeRegulatoryDate(usage.date_retrait_usage);
  const distribution = normalizeRegulatoryDate(usage.date_fin_distribution);
  const useEnd = normalizeRegulatoryDate(usage.date_fin_utilisation);
  const supplied = [usage.date_retrait_usage, usage.date_fin_distribution, usage.date_fin_utilisation];
  if (supplied.some((value) => value != null && value !== "" && !normalizeRegulatoryDate(value))) return "unknown";
  if ((withdrawal && useEnd && useEnd < withdrawal) ||
      (withdrawal && distribution && distribution < withdrawal) ||
      (distribution && useEnd && distribution > useEnd)) return "unknown";
  const withdrawn = state === "retrait" || state === "retire";
  const active = state === "autorise" || state === "autorisation";
  if (!withdrawn && !active && state !== "") return "unknown";
  // Le convertisseur marque explicitement une source incomplète/invalide.
  // Une date valide restante ne suffit pas à accorder une grâce à cette ligne.
  if (withdrawn && usage.regulatory_dates_known === false) return "unknown";
  // Conserver la compatibilité des anciennes lignes sans état, mais jamais
  // considérer une ligne active comme autorisée sous une AMM déjà retirée.
  if (!withdrawn) {
    if (productIsWithdrawn || (withdrawal && withdrawal <= calendarDay)) return "unknown";
    return "authorized";
  }
  if (withdrawal && calendarDay < withdrawal && !productIsWithdrawn) return "authorized";
  if (productIsWithdrawn && product?.referenceAmm && product.referenceAmm !== product.amm) return "unknown";
  if (!useEnd) return usage.regulatory_dates_known === true ? "withdrawn_no_grace" : "unknown";
  if (calendarDay > useEnd) return "withdrawn_expired";
  if (distribution && calendarDay <= distribution) return "withdrawn_distributable";
  return "withdrawn_stock_usable";
}

export function getUsageRegulatoryLabel(
  usage: ProductUsage,
  today = getTodayIsoDate(),
  product?: RegulatoryProduct,
): string {
  switch (getUsageRegulatoryStatus(usage, today, product)) {
    case "authorized": return "Usage autorisé";
    case "withdrawn_distributable":
      return `Usage retiré — distribution jusqu’au ${formatRegulatoryDate(usage.date_fin_distribution)}, stocks utilisables jusqu’au ${formatRegulatoryDate(usage.date_fin_utilisation)}`;
    case "withdrawn_stock_usable":
      return `Usage retiré — stocks utilisables jusqu’au ${formatRegulatoryDate(usage.date_fin_utilisation)}`;
    case "withdrawn_expired":
      return `Usage retiré — délai d’utilisation expiré le ${formatRegulatoryDate(usage.date_fin_utilisation)}`;
    case "withdrawn_no_grace": return "Usage retiré — aucun délai d’utilisation renseigné dans la source traitée ; vérifier la décision ANSES";
    default: return "Délai non disponible ou incohérent — vérifier la décision ANSES";
  }
}

export interface UsageRegulatorySummary {
  authorizedCount: number;
  stockUsableCount: number;
  expiredCount: number;
  unknownCount: number;
  noGraceCount: number;
  latestStockUseDate?: string;
}

/** Résumé informatif seulement : la date maximale n'autorise jamais tous les usages. */
export function summarizeUsageRegulatoryStatus(
  usages: readonly ProductUsage[],
  today = getTodayIsoDate(),
  product?: RegulatoryProduct,
): UsageRegulatorySummary {
  const summary: UsageRegulatorySummary = {
    authorizedCount: 0, stockUsableCount: 0, expiredCount: 0, unknownCount: 0, noGraceCount: 0,
  };
  for (const usage of usages) {
    const status = getUsageRegulatoryStatus(usage, today, product);
    if (status === "authorized") summary.authorizedCount++;
    else if (isUsageStockUsable(status)) {
      summary.stockUsableCount++;
      const date = normalizeRegulatoryDate(usage.date_fin_utilisation)!;
      if (!summary.latestStockUseDate || date > summary.latestStockUseDate) summary.latestStockUseDate = date;
    } else if (status === "withdrawn_expired") summary.expiredCount++;
    else if (status === "withdrawn_no_grace") summary.noGraceCount++;
    else summary.unknownCount++;
  }
  return summary;
}
