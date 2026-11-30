import Constants from "expo-constants";
import { Linking, Platform } from "react-native";

const UPDATE_MANIFEST_URL =
  "https://elkaou.github.io/phytocheck-data/app-version.json";

export const APP_STORE_URLS = {
  android:
    "https://play.google.com/store/apps/details?id=siteswebs.phytocheck.app.t20260219",
  ios: "https://apps.apple.com/fr/app/phytocheck/id6759456810",
} as const;

export const UPDATE_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;

export type AppUpdateManifest = {
  latestVersion: string;
  minimumVersion?: string;
  message?: string;
  androidUrl?: string;
  iosUrl?: string;
};

function parseVersion(value: string): number[] {
  return value
    .trim()
    .replace(/^v/i, "")
    .split(".")
    .map((part) => Number.parseInt(part, 10))
    .map((part) => (Number.isFinite(part) ? part : 0));
}

export function compareVersions(left: string, right: string): number {
  const a = parseVersion(left);
  const b = parseVersion(right);
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference !== 0) return difference > 0 ? 1 : -1;
  }
  return 0;
}

export function getCurrentAppVersion(): string {
  return Constants.expoConfig?.version ?? "0.0.0";
}

export async function fetchAppUpdateManifest(
  signal?: AbortSignal,
): Promise<AppUpdateManifest | null> {
  try {
    const response = await fetch(`${UPDATE_MANIFEST_URL}?t=${Date.now()}`, {
      signal,
      headers: { Accept: "application/json" },
    });
    if (!response.ok) return null;
    const manifest = (await response.json()) as Partial<AppUpdateManifest>;
    if (
      typeof manifest.latestVersion !== "string" ||
      !/^\d+(?:\.\d+){1,3}$/.test(manifest.latestVersion.trim())
    ) {
      return null;
    }
    return {
      latestVersion: manifest.latestVersion.trim(),
      minimumVersion:
        typeof manifest.minimumVersion === "string"
          ? manifest.minimumVersion.trim()
          : undefined,
      message:
        typeof manifest.message === "string"
          ? manifest.message.trim()
          : undefined,
      androidUrl:
        typeof manifest.androidUrl === "string"
          ? manifest.androidUrl
          : undefined,
      iosUrl: typeof manifest.iosUrl === "string" ? manifest.iosUrl : undefined,
    };
  } catch {
    return null;
  }
}

export function getStoreUrl(manifest: AppUpdateManifest): string {
  if (Platform.OS === "ios") return manifest.iosUrl || APP_STORE_URLS.ios;
  return manifest.androidUrl || APP_STORE_URLS.android;
}

export async function openStore(manifest: AppUpdateManifest): Promise<void> {
  const url = getStoreUrl(manifest);
  if (await Linking.canOpenURL(url)) {
    await Linking.openURL(url);
  }
}
