import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Notifications from "expo-notifications";
import { Platform } from "react-native";

import type { ProductUsage } from "./data-context";
import {
  DEFAULT_NOTIFICATION_DELAY,
  getStockDeadlines,
  isNotificationDelay,
  NOTIFICATION_ID_PREFIX,
  planDeadlineNotifications,
  type DeadlineNotificationSettings,
  type NotificationHistory,
  type PlannedNotification,
} from "./deadline-notifications";
import type { Product } from "./product-service";
import { getIsPremium, getStock } from "./store";

const SETTINGS_KEY = "@phytocheck/deadline_notification_settings";
const HISTORY_KEY = "@phytocheck/deadline_notification_history";
const CHANNEL_ID = "echeances-stock";

export type NotificationSyncResult =
  | { status: "scheduled"; notifications: PlannedNotification[] }
  | { status: "disabled" | "not_premium" | "permission_denied" };

async function readObject(key: string): Promise<Record<string, unknown>> {
  try {
    const value: unknown = JSON.parse((await AsyncStorage.getItem(key)) ?? "{}");
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export async function loadNotificationSettings(): Promise<DeadlineNotificationSettings> {
  const saved = await readObject(SETTINGS_KEY);
  return {
    enabled: saved.enabled === true,
    delayDays: isNotificationDelay(saved.delayDays) ? saved.delayDays : DEFAULT_NOTIFICATION_DELAY,
  };
}

export async function saveNotificationSettings(settings: DeadlineNotificationSettings): Promise<void> {
  await AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
}

async function ensureChannel(): Promise<void> {
  if (Platform.OS !== "android") return;
  await Notifications.setNotificationChannelAsync(CHANNEL_ID, {
    name: "Échéances du stock",
    importance: Notifications.AndroidImportance.DEFAULT,
  });
}

/** À appeler uniquement après une action explicite de l'utilisateur. */
export async function requestNotificationPermission(): Promise<boolean> {
  // Android 13+ n'affiche la demande que si un canal existe déjà.
  await ensureChannel();
  if ((await Notifications.getPermissionsAsync()).granted) return true;
  return (await Notifications.requestPermissionsAsync()).granted;
}

async function loadHistory(): Promise<NotificationHistory> {
  const saved = await readObject(HISTORY_KEY);
  return Object.fromEntries(
    Object.entries(saved).filter(
      (entry): entry is [string, number] => typeof entry[1] === "number" && entry[0].split("|").length === 4,
    ),
  );
}

async function applyPlan(notifications: PlannedNotification[]): Promise<void> {
  const wanted = new Set(notifications.map((notification) => notification.id));
  const scheduled = await Notifications.getAllScheduledNotificationsAsync();
  for (const { identifier } of scheduled) {
    if (identifier.startsWith(NOTIFICATION_ID_PREFIX) && !wanted.has(identifier)) {
      await Notifications.cancelScheduledNotificationAsync(identifier);
    }
  }
  // Un même identifiant remplace la programmation précédente.
  for (const { id, fireAt, title, body } of notifications) {
    await Notifications.scheduleNotificationAsync({
      identifier: id,
      content: { title, body, data: { screen: "stock" } },
      trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: fireAt, channelId: CHANNEL_ID },
    });
  }
}

async function runSync(
  products: Product[],
  usages: Record<string, ProductUsage[]>,
): Promise<NotificationSyncResult> {
  // Lire le stockage plutôt que l'état React : au démarrage, celui-ci vaut
  // « gratuit, stock vide » et effacerait à tort les notifications prévues.
  const [settings, isPremium, stock, history] = await Promise.all([
    loadNotificationSettings(),
    getIsPremium(),
    getStock(),
    loadHistory(),
  ]);

  const blocked = !settings.enabled
    ? "disabled"
    : !isPremium
      ? "not_premium"
      : !(await Notifications.getPermissionsAsync()).granted
        ? "permission_denied"
        : null;

  const plan = planDeadlineNotifications(
    blocked ? [] : getStockDeadlines(stock, products, usages),
    settings.delayDays,
    history,
  );
  if (!blocked) await ensureChannel();
  await applyPlan(plan.notifications);
  await AsyncStorage.setItem(HISTORY_KEY, JSON.stringify(plan.history));
  return blocked ? { status: blocked } : { status: "scheduled", notifications: plan.notifications };
}

let queue: Promise<unknown> = Promise.resolve();

/** Recalcule les notifications ; les appels simultanés s'exécutent l'un après l'autre. */
export function syncDeadlineNotifications(
  products: Product[],
  usages: Record<string, ProductUsage[]>,
): Promise<NotificationSyncResult> {
  const result = queue.then(() => runSync(products, usages));
  queue = result.catch(() => undefined);
  return result;
}
