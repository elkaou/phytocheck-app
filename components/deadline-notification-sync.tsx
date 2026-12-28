import * as Notifications from "expo-notifications";
import { useRouter } from "expo-router";
import { useEffect } from "react";
import { AppState } from "react-native";

import { useApp } from "@/lib/app-context";
import { useData } from "@/lib/data-context";
import { syncDeadlineNotifications } from "@/lib/deadline-notifications-service";

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: false,
    shouldSetBadge: false,
  }),
});

const SYNC_DELAY_MS = 2000;

/** Garde les notifications alignées sur le stock, les données E‑Phy et Premium. */
export function DeadlineNotificationSync() {
  const router = useRouter();
  const { stock, isPremium } = useApp();
  const { products, usages } = useData();
  const response = Notifications.useLastNotificationResponse();

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        syncDeadlineNotifications(products, usages).catch((error: unknown) =>
          console.warn("Notifications d’échéance impossibles à programmer:", error),
        );
      }, SYNC_DELAY_MS);
    };
    schedule();
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") schedule();
    });
    return () => {
      clearTimeout(timer);
      subscription.remove();
    };
  }, [stock, isPremium, products, usages]);

  useEffect(() => {
    if (response?.notification.request.content.data?.screen !== "stock") return;
    Notifications.clearLastNotificationResponse();
    router.navigate("/stock");
  }, [response, router]);

  return null;
}
