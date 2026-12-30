// Load environment variables with proper priority (system > .env)
import "./scripts/load-env.js";
import type { ExpoConfig } from "expo/config";

// Bundle ID format: space.manus.<project_name_dots>.<timestamp>
// e.g., "my-app" created at 2024-01-15 10:30:45 -> "space.manus.my.app.t20240115103045"
// Bundle ID can only contain letters, numbers, and dots
// Android requires each dot-separated segment to start with a letter
const rawBundleId = "siteswebs.phytocheck.app.t20260219";
const bundleId =
  rawBundleId
    .replace(/[-_]/g, ".") // Replace hyphens/underscores with dots
    .replace(/[^a-zA-Z0-9.]/g, "") // Remove invalid chars
    .replace(/\.+/g, ".") // Collapse consecutive dots
    .replace(/^\.+|\.+$/g, "") // Trim leading/trailing dots
    .toLowerCase()
    .split(".")
    .map((segment) => {
      // Android requires each segment to start with a letter
      // Prefix with 'x' if segment starts with a digit
      return /^[a-zA-Z]/.test(segment) ? segment : "x" + segment;
    })
    .join(".") || "space.manus.app";
// Extract timestamp from bundle ID and prefix with "manus" for deep link scheme
// e.g., "space.manus.my.app.t20240115103045" -> "manus20240115103045"
const timestamp = bundleId.split(".").pop()?.replace(/^t/, "") ?? "";
const schemeFromBundleId = `manus${timestamp}`;

const env = {
  // App branding - update these values directly (do not use env vars)
  appName: "PhytoCheck",
  appSlug: "phytocheck-app",
  // S3 URL of the app logo - set this to the URL returned by generate_image when creating custom logo
  // Leave empty to use the default icon from assets/images/icon.png
  logoUrl:
    "https://files.manuscdn.com/user_upload_by_module/session_file/310519663301976938/TBJqsPYErRPRAlVD.png",
  scheme: schemeFromBundleId,
  iosBundleId: bundleId,
  androidPackage: bundleId,
};

const config: ExpoConfig = {
  name: env.appName,
  slug: env.appSlug,
  version: "1.6.1",
  // Pas de restriction d'orientation pour compatibilité grand écran (Android 16+)
  orientation: "default",
  icon: "./assets/images/icon.png",
  scheme: env.scheme,
  userInterfaceStyle: "automatic",
  newArchEnabled: true,
  ios: {
    supportsTablet: true,
    bundleIdentifier: env.iosBundleId,
    infoPlist: {
      ITSAppUsesNonExemptEncryption: false,
      CFBundleDevelopmentRegion: "fr",
      CFBundleLocalizations: ["fr", "en"],
    },
  },
  android: {
    adaptiveIcon: {
      backgroundColor: "#E6F4FE",
      foregroundImage: "./assets/images/android-icon-foreground.png",
      backgroundImage: "./assets/images/android-icon-background.png",
      monochromeImage: "./assets/images/android-icon-monochrome.png",
    },
    // edgeToEdgeEnabled retiré (obsolète dans Android 15)
    // L'app utilise SafeAreaView pour gérer les zones sûres
    // Les fenêtres de saisie restent visibles au-dessus du clavier Android.
    softwareKeyboardLayoutMode: "resize",
    predictiveBackGestureEnabled: false,
    package: env.androidPackage,
    permissions: ["POST_NOTIFICATIONS"],
    intentFilters: [
      {
        action: "VIEW",
        autoVerify: true,
        data: [
          {
            scheme: env.scheme,
            host: "*",
          },
        ],
        category: ["BROWSABLE", "DEFAULT"],
      },
    ],
  },
  web: {
    bundler: "metro",
    output: "static",
    favicon: "./assets/images/favicon.png",
  },
  plugins: [
    "expo-router",
    "expo-iap",
    "./plugins/with-optional-screen-orientations",
    [
      "expo-notifications",
      {
        icon: "./assets/images/notification-icon.png",
        color: "#0a7ea4",
      },
    ],
    [
      "expo-camera",
      {
        cameraPermission:
          "Autoriser PhytoCheck à accéder à votre appareil photo pour scanner les étiquettes, inventorier votre stock et lire le QR code d’un stock partagé.",
      },
    ],
    [
      "expo-image-picker",
      {
        photosPermission:
          "Autoriser PhytoCheck à accéder à vos photos pour identifier les produits et inventorier votre stock.",
        cameraPermission:
          "Autoriser PhytoCheck à prendre des photos pour scanner les étiquettes et inventorier votre stock.",
      },
    ],
    // expo-audio et expo-video retirés : PhytoCheck n'utilise ni audio ni vidéo en arrière-plan
    // Suppression nécessaire pour éviter UIBackgroundModes audio dans Info.plist (rejet Apple 2.5.4)
    [
      "expo-splash-screen",
      {
        image: "./assets/images/splash-icon.png",
        imageWidth: 200,
        resizeMode: "contain",
        backgroundColor: "#ffffff",
        dark: {
          backgroundColor: "#000000",
        },
      },
    ],
    [
      "expo-build-properties",
      {
        android: {
          buildArchs: ["armeabi-v7a", "arm64-v8a"],
          enableMinifyInReleaseBuilds: true,
          enableShrinkResourcesInReleaseBuilds: true,
          // expo-notifications fournit cette règle sans l'appliquer. Sans elle, R8
          // retire l'enregistrement des notifications et leur programmation échoue.
          extraProguardRules: "-keep class expo.modules.notifications.** { *; }",
          minSdkVersion: 24,
          kotlinVersion: "2.2.0",
        },
      },
    ],
  ],
  extra: {
    eas: {
      projectId: "20954b01-9df9-406a-b1ff-37b48ea5999d",
    },
  },
  experiments: {
    typedRoutes: true,
    reactCompiler: true,
  },
};

export default config;
