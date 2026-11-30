import AsyncStorage from "@react-native-async-storage/async-storage";
import { useEffect } from "react";
import { Alert, AppState, Platform } from "react-native";

import {
  compareVersions,
  fetchAppUpdateManifest,
  getCurrentAppVersion,
  openStore,
  UPDATE_CHECK_INTERVAL_MS,
  type AppUpdateManifest,
} from "@/lib/app-update-service";

const LAST_CHECK_KEY = "@phytocheck/app-update-last-check";

export function AppUpdateChecker({ children }: { children: React.ReactNode }) {
  useEffect(() => {
    if (Platform.OS === "web") return;

    let cancelled = false;
    let controller: AbortController | undefined;
    let checking = false;

    const check = async () => {
      if (checking) return;
      checking = true;
      try {
        const lastCheck = Number(await AsyncStorage.getItem(LAST_CHECK_KEY));
        if (
          Number.isFinite(lastCheck) &&
          Date.now() - lastCheck < UPDATE_CHECK_INTERVAL_MS
        ) {
          return;
        }

        controller = new AbortController();
        const timeout = setTimeout(() => controller?.abort(), 5000);
        const manifest = await fetchAppUpdateManifest(controller.signal);
        clearTimeout(timeout);
        if (cancelled || !manifest) return;

        await AsyncStorage.setItem(LAST_CHECK_KEY, String(Date.now()));

        const currentVersion = getCurrentAppVersion();
        if (compareVersions(manifest.latestVersion, currentVersion) <= 0)
          return;

        showUpdateAlert(manifest, currentVersion);
      } catch {
        // Une indisponibilité réseau ne doit jamais bloquer l’ouverture de l’app.
      } finally {
        checking = false;
      }
    };

    const runWhenActive = () => {
      if (AppState.currentState === "active") void check();
    };

    runWhenActive();
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") runWhenActive();
    });

    return () => {
      cancelled = true;
      controller?.abort();
      subscription.remove();
    };
  }, []);

  return children;
}

function showUpdateAlert(manifest: AppUpdateManifest, currentVersion: string) {
  const message =
    manifest.message ||
    `Une nouvelle version de PhytoCheck (${manifest.latestVersion}) est disponible. ` +
      `Vous utilisez actuellement la version ${currentVersion}.`;

  Alert.alert("Mise à jour disponible", message, [
    { text: "Plus tard", style: "cancel" },
    {
      text: "Voir la mise à jour",
      onPress: () => {
        void openStore(manifest);
      },
    },
  ]);
}
