import {
  DEFAULT_NOTIFICATION_DELAY,
  type DeadlineNotificationSettings,
} from "./deadline-notifications";
import type { NotificationSyncResult } from "./deadline-notifications-service";

let settings: DeadlineNotificationSettings = { enabled: false, delayDays: DEFAULT_NOTIFICATION_DELAY };

export async function loadNotificationSettings(): Promise<DeadlineNotificationSettings> {
  return settings;
}

export async function saveNotificationSettings(next: DeadlineNotificationSettings): Promise<void> {
  settings = next;
}

export async function requestNotificationPermission(): Promise<boolean> {
  return true;
}

export async function syncDeadlineNotifications(): Promise<NotificationSyncResult> {
  return settings.enabled ? { status: "scheduled", notifications: [] } : { status: "disabled" };
}
