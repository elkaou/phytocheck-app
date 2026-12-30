import type { DeadlineNotificationSettings } from "./deadline-notifications";
import type { SubscriptionType } from "./iap-service";
import type { SharedStockState } from "./shared-stock-state";

const MAX_CULTURES_SHOWN = 3;

export function describeFarmCultures(cultures: readonly string[]): string {
  if (cultures.length === 0) return "Quelles cultures pratiquez-vous ?";
  const others = cultures.length - MAX_CULTURES_SHOWN;
  const shown = cultures.slice(0, MAX_CULTURES_SHOWN).join(", ");
  if (others <= 0) return shown;
  return `${shown} et ${others} autre${others > 1 ? "s" : ""}`;
}

export function describeNotifications(
  isPremium: boolean,
  settings: DeadlineNotificationSettings | null,
): string {
  if (!isPremium || !settings) return "Choisir quand être prévenu";
  return settings.enabled ? `${settings.delayDays} jours avant` : "Désactivées";
}

/** Le type reste inconnu tant que le store n'a pas répondu : ne rien inventer. */
export function describeSubscription(type: SubscriptionType): string {
  if (type === "monthly") return "Abonnement mensuel";
  if (type === "yearly") return "Abonnement annuel";
  return "Voir mon abonnement";
}

export function describeSharedStock(
  shared: Pick<SharedStockState, "stockName" | "members" | "status"> | null,
  isPremium: boolean,
): string {
  if (!shared) return isPremium ? "Travailler à plusieurs sur le même stock" : "Rejoindre, ou créer avec Premium";
  const count = shared.members.length;
  const details = shared.status === "paused" ? "en pause" : count > 0 && `${count} personne${count > 1 ? "s" : ""}`;
  return [shared.stockName, details].filter(Boolean).join(", ") || "Partage en cours";
}
