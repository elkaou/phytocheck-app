import type { DeadlineNotificationSettings } from "./deadline-notifications";
import type { SubscriptionType } from "./iap-service";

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
