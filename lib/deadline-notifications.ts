import type { ProductUsage } from "./data-context";
import type { Product } from "./product-service";
import { getUsagesForProduct } from "./product-usages";
import type { StockItem } from "./store";
import {
  formatRegulatoryDate,
  getTodayIsoDate,
  getUsageRegulatoryStatus,
  isUsageStockUsable,
  normalizeRegulatoryDate,
} from "./usage-regulatory";

export const NOTIFICATION_DELAYS = [15, 30, 60, 90, 180] as const;
export type NotificationDelay = (typeof NOTIFICATION_DELAYS)[number];
export const DEFAULT_NOTIFICATION_DELAY: NotificationDelay = 90;

/** iOS ne conserve que 64 notifications locales programmées par application. */
export const MAX_SCHEDULED_NOTIFICATIONS = 60;
const NOTIFICATION_HOUR = 9;
export const NOTIFICATION_ID_PREFIX = "phytocheck-deadline:";

export interface DeadlineNotificationSettings {
  enabled: boolean;
  delayDays: NotificationDelay;
}

export interface StockDeadline {
  amm: string;
  productName: string;
  /** Dernier jour d'utilisation (ou jour du retrait), AAAA-MM-JJ. */
  date: string;
  kind: "some_usages" | "all_usages" | "withdrawal";
}

/** Instant prévu (ms) par échéance et délai ; un instant passé vaut « déjà notifié ». */
export type NotificationHistory = Record<string, number>;

export interface PlannedNotification {
  id: string;
  fireAt: number;
  title: string;
  body: string;
}

export interface NotificationPlan {
  notifications: PlannedNotification[];
  history: NotificationHistory;
}

export function isNotificationDelay(value: unknown): value is NotificationDelay {
  return NOTIFICATION_DELAYS.some((delay) => delay === value);
}

/** Échéances à venir, tirées uniquement des dates publiées par E‑Phy. */
export function getStockDeadlines(
  stock: readonly StockItem[],
  products: readonly Product[],
  usages: Record<string, ProductUsage[]>,
  today = getTodayIsoDate(),
): StockDeadline[] {
  const stockAmms = new Set(stock.map((item) => item.amm));
  const productsByAmm = new Map(
    products.filter((product) => stockAmms.has(product.amm)).map((product) => [product.amm, product]),
  );
  const deadlines: StockDeadline[] = [];

  for (const item of stock) {
    const product = productsByAmm.get(item.amm);
    if (!product) continue;
    const productName = item.secondaryName || item.nom || product.nom;

    const withdrawal = normalizeRegulatoryDate(product.dateRetrait);
    if (product.etat === "AUTORISE" && withdrawal && withdrawal >= today) {
      deadlines.push({ amm: item.amm, productName, date: withdrawal, kind: "withdrawal" });
    }

    const endDates = new Set<string>();
    let latestEnd = "";
    let hasOpenEndedUsage = false;
    for (const usage of getUsagesForProduct(product, usages)) {
      const status = getUsageRegulatoryStatus(usage, today, product);
      const end = normalizeRegulatoryDate(usage.date_fin_utilisation);
      if (end && end >= today && (status === "authorized" || isUsageStockUsable(status))) {
        endDates.add(end);
        if (end > latestEnd) latestEnd = end;
      } else if (status === "authorized" || status === "unknown") {
        // Sans certitude sur tous les usages, ne jamais annoncer une fin totale.
        hasOpenEndedUsage = true;
      }
    }
    for (const date of endDates) {
      deadlines.push({
        amm: item.amm,
        productName,
        date,
        kind: !hasOpenEndedUsage && date === latestEnd ? "all_usages" : "some_usages",
      });
    }
  }

  return deadlines.sort(
    (left, right) => left.date.localeCompare(right.date) || left.productName.localeCompare(right.productName, "fr"),
  );
}

function localMorning(isoDate: string, offsetDays = 0): number {
  const [year, month, day] = isoDate.split("-").map(Number);
  return new Date(year, month - 1, day + offsetDays, NOTIFICATION_HOUR).getTime();
}

function nextMorning(now: number): number {
  const date = new Date(now);
  const today = new Date(date.getFullYear(), date.getMonth(), date.getDate(), NOTIFICATION_HOUR).getTime();
  return today > now
    ? today
    : new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1, NOTIFICATION_HOUR).getTime();
}

function describe({ productName, date, kind }: StockDeadline): string {
  const day = formatRegulatoryDate(date);
  if (kind === "withdrawal") return `${productName} : retrait prévu le ${day}.`;
  if (kind === "all_usages") return `${productName} : utilisation possible jusqu’au ${day} inclus.`;
  return `${productName} : certains usages prennent fin le ${day} inclus.`;
}

/**
 * Prévoit une notification par échéance, à 9 h, `delayDays` jours avant.
 * Si ce jour est déjà passé (produit ajouté tardivement), elle part le
 * prochain matin, une seule fois grâce à l'historique.
 */
export function planDeadlineNotifications(
  deadlines: readonly StockDeadline[],
  delayDays: NotificationDelay,
  history: NotificationHistory,
  now = Date.now(),
): NotificationPlan {
  const nextHistory: NotificationHistory = {};
  // Mémoriser les envois passés tant que l'échéance n'est pas dépassée, même si
  // le produit quitte le stock ou si les notifications sont coupées un temps.
  for (const [key, fireAt] of Object.entries(history)) {
    if (fireAt <= now && localMorning(key.split("|")[2], 1) > now) nextHistory[key] = fireAt;
  }

  const groups = new Map<string, { fireAt: number; keys: string[]; items: StockDeadline[] }>();
  for (const deadline of deadlines) {
    const key = [deadline.amm, deadline.kind === "withdrawal" ? "retrait" : "usage", deadline.date, delayDays].join("|");
    if (key in nextHistory) continue;
    let fireAt = localMorning(deadline.date, -delayDays);
    if (fireAt <= now) {
      fireAt = history[key] ?? nextMorning(now);
      if (fireAt > localMorning(deadline.date)) continue;
    }
    // Un seul message par matin et par échéance, même pour plusieurs produits.
    const groupKey = `${deadline.date}:${fireAt}`;
    const group = groups.get(groupKey) ?? { fireAt, keys: [], items: [] };
    group.keys.push(key);
    group.items.push(deadline);
    groups.set(groupKey, group);
  }

  const notifications = [...groups.entries()]
    .sort(([, left], [, right]) => left.fireAt - right.fireAt)
    .slice(0, MAX_SCHEDULED_NOTIFICATIONS)
    .map(([groupKey, { fireAt, keys, items }]) => {
      for (const key of keys) nextHistory[key] = fireAt;
      const productCount = new Set(items.map((item) => item.amm)).size;
      const shown = items.slice(0, 3).map(describe);
      if (items.length > 3) shown.push(`… et ${items.length - 3} autre${items.length > 4 ? "s" : ""}.`);
      return {
        id: NOTIFICATION_ID_PREFIX + groupKey,
        fireAt,
        title: productCount > 1 ? `Échéance pour ${productCount} produits de votre stock` : "Échéance dans votre stock",
        body: shown.join("\n"),
      };
    });

  return { notifications, history: nextHistory };
}
