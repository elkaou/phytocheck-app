import "@/global.css";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useCallback, useEffect, useMemo, useState } from "react";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import "react-native-reanimated";
import { enableFreeze } from "react-native-screens";
import { Platform } from "react-native";
import "@/lib/_core/nativewind-pressable";
import { ThemeProvider } from "@/lib/theme-provider";
import {
  SafeAreaFrameContext,
  SafeAreaInsetsContext,
  SafeAreaProvider,
  initialWindowMetrics,
} from "react-native-safe-area-context";
import type { EdgeInsets, Metrics, Rect } from "react-native-safe-area-context";
import { trpc, createTRPCClient } from "@/lib/trpc";
import {
  initManusRuntime,
  subscribeSafeAreaInsets,
} from "@/lib/_core/manus-runtime";
import { AppProvider, useApp } from "@/lib/app-context";
import { IAPProvider } from "@/lib/iap-context";
import { SharedStockProvider } from "@/lib/shared-stock-context";
import { DataProvider } from "@/lib/data-context";
import { AppUpdateChecker } from "@/components/app-update-checker";
import { DeadlineNotificationSync } from "@/components/deadline-notification-sync";

const DEFAULT_WEB_INSETS: EdgeInsets = { top: 0, right: 0, bottom: 0, left: 0 };
const DEFAULT_WEB_FRAME: Rect = { x: 0, y: 0, width: 0, height: 0 };

export const unstable_settings = {
  anchor: "(tabs)",
};

// Rend effectif `freezeOnBlur` configuré sur l’onglet Stock. Sans cet appel,
// React Navigation accepte l’option mais continue de laisser l’écran inactif
// se recalculer sur Android pendant la transition vers un autre onglet.
enableFreeze(true);

/**
 * IAPBridge : composant interne qui connecte IAPProvider à AppProvider.
 * Doit être à l'intérieur de AppProvider pour accéder à setPremium via useApp().
 * Quand l'abonnement IAP change (achat, restauration, expiration),
 * onPremiumChange appelle setPremium qui met à jour isPremium dans app-context.
 */
function IAPBridge({ children }: { children: React.ReactNode }) {
  const { setPremium } = useApp();
  return <IAPProvider onPremiumChange={setPremium}>{children}</IAPProvider>;
}

export default function RootLayout() {
  const initialInsets = initialWindowMetrics?.insets ?? DEFAULT_WEB_INSETS;
  const initialFrame = initialWindowMetrics?.frame ?? DEFAULT_WEB_FRAME;

  const [insets, setInsets] = useState<EdgeInsets>(initialInsets);
  const [frame, setFrame] = useState<Rect>(initialFrame);

  useEffect(() => {
    initManusRuntime();
  }, []);

  const handleSafeAreaUpdate = useCallback((metrics: Metrics) => {
    setInsets(metrics.insets);
    setFrame(metrics.frame);
  }, []);

  useEffect(() => {
    if (Platform.OS !== "web") return;
    const unsubscribe = subscribeSafeAreaInsets(handleSafeAreaUpdate);
    return () => unsubscribe();
  }, [handleSafeAreaUpdate]);

  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            refetchOnWindowFocus: false,
            retry: 1,
          },
        },
      }),
  );
  const [trpcClient] = useState(() => createTRPCClient());

  const providerInitialMetrics = useMemo(() => {
    const metrics = initialWindowMetrics ?? {
      insets: initialInsets,
      frame: initialFrame,
    };
    return {
      ...metrics,
      insets: {
        ...metrics.insets,
        top: Math.max(metrics.insets.top, 16),
        bottom: Math.max(metrics.insets.bottom, 12),
      },
    };
  }, [initialInsets, initialFrame]);

  const content = (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <AppUpdateChecker>
        <trpc.Provider client={trpcClient} queryClient={queryClient}>
          <QueryClientProvider client={queryClient}>
            <AppProvider>
              <DataProvider>
                <IAPBridge>
                  <SharedStockProvider>
                    <Stack screenOptions={{ headerShown: false }}>
                      <Stack.Screen
                        name="(tabs)"
                        // Lorsqu’une fiche est poussée au-dessus des onglets, le
                        // Stock doit aussi être gelé au niveau de cette pile.
                        // Cela évite qu’Android recalcule ses cartes pendant
                        // l’animation Stock → fiche produit.
                        options={{ freezeOnBlur: true }}
                      />
                      <Stack.Screen
                        name="product/[amm]"
                        options={{ presentation: "card" }}
                      />
                      <Stack.Screen
                        name="active-substances"
                        options={{ presentation: "card" }}
                      />
                      <Stack.Screen
                        name="farm-cultures"
                        options={{ presentation: "card" }}
                      />
                      <Stack.Screen
                        name="premium"
                        options={{ presentation: "card" }}
                      />
                      <Stack.Screen
                        name="shared-stock"
                        options={{ presentation: "card" }}
                      />
                      <Stack.Screen
                        name="import-stock"
                        options={{ presentation: "card" }}
                      />
                      <Stack.Screen
                        name="about"
                        options={{ presentation: "card" }}
                      />
                      <Stack.Screen
                        name="deadline-notifications"
                        options={{ presentation: "card" }}
                      />
                      <Stack.Screen
                        name="scan"
                        options={{ presentation: "modal" }}
                      />
                      <Stack.Screen name="oauth/callback" />
                    </Stack>
                  </SharedStockProvider>
                  <DeadlineNotificationSync />
                  <StatusBar style="auto" />
                </IAPBridge>
              </DataProvider>
            </AppProvider>
          </QueryClientProvider>
        </trpc.Provider>
      </AppUpdateChecker>
    </GestureHandlerRootView>
  );

  const shouldOverrideSafeArea = Platform.OS === "web";

  if (shouldOverrideSafeArea) {
    return (
      <ThemeProvider>
        <SafeAreaProvider initialMetrics={providerInitialMetrics}>
          <SafeAreaFrameContext.Provider value={frame}>
            <SafeAreaInsetsContext.Provider value={insets}>
              {content}
            </SafeAreaInsetsContext.Provider>
          </SafeAreaFrameContext.Provider>
        </SafeAreaProvider>
      </ThemeProvider>
    );
  }

  return (
    <ThemeProvider>
      <SafeAreaProvider initialMetrics={providerInitialMetrics}>
        {content}
      </SafeAreaProvider>
    </ThemeProvider>
  );
}
