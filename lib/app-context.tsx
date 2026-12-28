import React, {
  createContext,
  useContext,
  useEffect,
  useState,
  useCallback,
  useRef,
} from "react";
import { Platform } from "react-native";
import * as Application from "expo-application";
import * as SecureStore from "expo-secure-store";
import {
  getStock,
  addToStock,
  removeFromStock,
  updateStockQuantity,
  replaceStock,
  getSearchCount,
  resetSearchCount,
  setSearchCountValue,
  incrementSearchCount,
  getIsPremium,
  setIsPremium as setIsPremiumStorage,
  getStockStats,
  StockItem,
  StockStats,
  FREE_SEARCH_LIMIT,
  FREE_STOCK_LIMIT,
} from "./store";
import { ClassifiedProduct, Product, RiskPhrase } from "./product-service";
import {
  checkStockRegulatoryStatus as checkRegulatoryStatus,
  StockRegulatoryChange,
} from "./stock-regulatory-check";
import {
  checkSavedStockEmergencyAuthorizations,
  StockEmergencyAuthorizationChange,
} from "./emergency-stock-check";
import type { EmergencyAuthorization } from "./emergency-authorizations";
import { trpc } from "./trpc";
import { getPremiumProof } from "./premium-proof";

interface AppContextType {
  stock: StockItem[];
  stockStats: StockStats;
  searchCount: number;
  isPremium: boolean;
  remainingSearches: number;
  stockLimit: number;
  deviceId: string | null;
  addProductToStock: (
    product: ClassifiedProduct,
    quantity?: number,
    unite?: "L" | "Kg",
    secondaryName?: string,
  ) => Promise<"added" | "incremented" | "unit_mismatch" | "limit" | "error">;
  removeProductFromStock: (amm: string) => Promise<boolean>;
  updateProductQuantity: (
    amm: string,
    quantity: number,
    secondaryName?: string,
  ) => Promise<boolean>;
  isProductInStock: (amm: string) => boolean;
  getProductQuantity: (amm: string) => number;
  performSearch: (amount?: number) => Promise<boolean>;
  resetDevelopmentSearchCount: () => Promise<void>;
  setPremium: (value: boolean) => Promise<void>;
  refreshStock: () => Promise<void>;
  checkStockRegulatoryStatus: (
    products: Product[],
    riskPhrases: Record<string, RiskPhrase[]>,
  ) => Promise<StockRegulatoryChange[]>;
  checkStockEmergencyAuthorizations: (
    authorizations: EmergencyAuthorization[],
  ) => Promise<StockEmergencyAuthorizationChange[]>;
}

const AppContext = createContext<AppContextType | null>(null);

const SECURE_DEVICE_ID_KEY = "phytocheck_device_id";

/**
 * Récupère l'identifiant unique de l'appareil selon la plateforme.
 * Sur iOS, l'IDFV est réinitialisé à chaque désinstallation. Pour éviter
 * de perdre le compteur de recherches, on persiste l'ID dans le Keychain
 * (SecureStore) qui survit aux désinstallations sur iOS.
 */
async function getDeviceId(): Promise<string | null> {
  try {
    if (Platform.OS === "android") {
      return Application.getAndroidId();
    } else if (Platform.OS === "ios") {
      // 1. Chercher d'abord dans le Keychain (survit aux désinstallations)
      const stored = await SecureStore.getItemAsync(SECURE_DEVICE_ID_KEY);
      if (stored) return stored;
      // 2. Pas encore stocké : utiliser l'IDFV actuel et le persister dans le Keychain
      const idfv = await Application.getIosIdForVendorAsync();
      if (idfv) {
        await SecureStore.setItemAsync(SECURE_DEVICE_ID_KEY, idfv);
        return idfv;
      }
      return null;
    }
    // Web : pas d'identifiant fiable
    return null;
  } catch {
    return null;
  }
}

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [stock, setStock] = useState<StockItem[]>([]);
  const [stockStats, setStockStats] = useState<StockStats>({
    total: 0,
    homologues: 0,
    ppnu: 0,
    cmr: 0,
    toxiques: 0,
  });
  const [searchCount, setSearchCount] = useState(0);
  const searchCountRef = useRef(0);
  const counterReadyRef = useRef(false);
  const counterReadyPromiseRef = useRef<Promise<void> | null>(null);
  const [isPremium, setIsPremiumState] = useState(false);
  const [deviceId, setDeviceId] = useState<string | null>(null);
  // L’IAP peut terminer sa restauration avant que getDeviceId() ait terminé.
  // Conserver le dernier état détecté évite de perdre le sync true dans ce cas.
  const pendingPremiumSyncRef = useRef<boolean | null>(null);
  const premiumSyncInFlightRef = useRef(false);
  const premiumStateRevisionRef = useRef(0);

  const remainingSearches = isPremium
    ? Infinity
    : Math.max(0, FREE_SEARCH_LIMIT - searchCount);
  const stockLimit = isPremium ? Infinity : FREE_STOCK_LIMIT;

  // tRPC mutations pour le tracking appareil
  const syncDeviceMutation = trpc.device.sync.useMutation();
  const incrementSearchMutation = trpc.device.incrementSearch.useMutation();

  const flushPendingPremiumSync = useCallback(
    async (id: string | null = deviceId) => {
      const value = pendingPremiumSyncRef.current;
      if (!id || value === null || premiumSyncInFlightRef.current) return;

      premiumSyncInFlightRef.current = true;
      try {
        const revision = premiumStateRevisionRef.current;
        const result = await syncDeviceMutation.mutateAsync({
          deviceId: id,
          isPremium: value,
          allowDowngrade: true,
          proof: value ? getPremiumProof() : undefined,
        });

        // Apple ou Google a démenti l'abonnement : retirer l'accès. Une panne
        // ou un serveur injoignable ne passe jamais ici.
        if (result.revoked && premiumStateRevisionRef.current === revision) {
          premiumStateRevisionRef.current += 1;
          await setIsPremiumStorage(false);
          setIsPremiumState(false);
        }

        // Ne supprimer que la valeur effectivement envoyée : un nouvel état
        // IAP peut avoir été reçu pendant l’appel réseau.
        if (pendingPremiumSyncRef.current === value) {
          pendingPremiumSyncRef.current = null;
        }
      } catch {
        // Conserver la valeur en attente pour permettre une nouvelle tentative
        // lorsqu’un nouvel événement IAP ou une nouvelle initialisation survient.
      } finally {
        premiumSyncInFlightRef.current = false;
        if (pendingPremiumSyncRef.current !== null && pendingPremiumSyncRef.current !== value) {
          void flushPendingPremiumSync(id);
        }
      }
    },
    [deviceId, syncDeviceMutation],
  );

  // Si IAP a répondu avant l’identifiant appareil, rejouer le statut dès que
  // celui-ci devient disponible. allowDowngrade=true est volontaire ici : le
  // statut vient d’une vérification Apple/Google et peut donc être false.
  useEffect(() => {
    if (deviceId && pendingPremiumSyncRef.current !== null) {
      void flushPendingPremiumSync(deviceId);
    }
  }, [deviceId, flushPendingPremiumSync]);

  // Load initial data + synchronisation appareil au démarrage
  useEffect(() => {
    const initializeCounter = async () => {
      const premiumRevision = premiumStateRevisionRef.current;
      const [s, sc, ip] = await Promise.all([
        getStock(),
        getSearchCount(),
        getIsPremium(),
      ]);
      setStock(s);
      // Ne pas remplacer une confirmation IAP arrivée pendant la lecture locale.
      if (premiumStateRevisionRef.current === premiumRevision) {
        setIsPremiumState(ip);
      }
      const stats = await getStockStats();
      setStockStats(stats);

      // L'aperçu Web de développement doit toujours rester testable. Les builds
      // Android/iOS et les environnements de production conservent le compteur
      // normal, synchronisé avec l'appareil et le serveur.
      const isDevelopmentPreview =
        Platform.OS === "web" && process.env.NODE_ENV !== "production";
      if (isDevelopmentPreview) {
        await resetSearchCount();
        searchCountRef.current = 0;
        setSearchCount(0);
        return;
      }

      // Récupérer l'identifiant appareil
      const id = await getDeviceId();
      setDeviceId(id);

      if (id) {
        try {
          // Synchroniser avec le serveur pour récupérer le searchCount.
          // On envoie isPremium: false + allowDowngrade: false : le serveur ne rétrograde
          // pas un statut Premium déjà enregistré en base. C'est IAPProvider qui est
          // responsable de la vérification réelle via getAvailablePurchases() et qui
          // appellera setPremium(true/false) avec allowDowngrade:true si l'abonnement a expiré.
          const result = await syncDeviceMutation.mutateAsync({
            deviceId: id,
            isPremium: false,
            allowDowngrade: false,
          });
          if (!result.offline) {
            // Render est la référence au démarrage. Cela répare aussi un
            // ancien compteur local bloqué à 20 après un précédent bug.
            const serverCount = Math.min(
              FREE_SEARCH_LIMIT,
              Math.max(0, result.searchCount),
            );
            searchCountRef.current = serverCount;
            await setSearchCountValue(serverCount);
            setSearchCount(serverCount);
          } else {
            // Mode offline : utiliser le compteur local
            searchCountRef.current = Math.max(0, sc);
            setSearchCount(sc);
          }
        } catch {
          // Serveur inaccessible : utiliser le compteur local
          searchCountRef.current = Math.max(0, sc);
          setSearchCount(sc);
        }
      } else {
        searchCountRef.current = Math.max(0, sc);
        setSearchCount(sc);
      }
      counterReadyRef.current = true;
    };

    counterReadyPromiseRef.current = initializeCounter().catch(() => {
      // En cas d'erreur inattendue, le compteur local reste utilisable.
      counterReadyRef.current = true;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const refreshStock = useCallback(async () => {
    const s = await getStock();
    setStock(s);
    const stats = await getStockStats();
    setStockStats(stats);
  }, []);

  const addProductToStock = useCallback(
    async (
      product: ClassifiedProduct,
      quantity: number = 1,
      unite: "L" | "Kg" = "L",
      secondaryName?: string,
    ): Promise<
      "added" | "incremented" | "unit_mismatch" | "limit" | "error"
    > => {
      const result = await addToStock(product, quantity, unite, secondaryName);
      if (result === "added" || result === "incremented") {
        await refreshStock();
      }
      return result;
    },
    [refreshStock],
  );

  const updateProductQuantity = useCallback(
    async (
      amm: string,
      quantity: number,
      secondaryName?: string,
    ): Promise<boolean> => {
      const success = await updateStockQuantity(amm, quantity, secondaryName);
      if (success) {
        await refreshStock();
      }
      return success;
    },
    [refreshStock],
  );

  const checkStockRegulatoryStatus = useCallback(
    async (
      products: Product[],
      riskPhrases: Record<string, RiskPhrase[]>,
    ): Promise<StockRegulatoryChange[]> => {
      const storedStock = await getStock();
      const result = checkRegulatoryStatus(storedStock, products, riskPhrases);
      if (result.changes.length === 0) return [];

      const saved = await replaceStock(result.updatedStock);
      if (saved) await refreshStock();
      return result.changes;
    },
    [refreshStock],
  );

  const checkStockEmergencyAuthorizations = useCallback(
    async (
      authorizations: EmergencyAuthorization[],
    ): Promise<StockEmergencyAuthorizationChange[]> => {
      const storedStock = await getStock();
      return checkSavedStockEmergencyAuthorizations(
        storedStock,
        authorizations,
      );
    },
    [],
  );

  const getProductQuantity = useCallback(
    (amm: string): number => {
      const item = stock.find((i) => i.amm === amm);
      return item?.quantite || 0;
    },
    [stock],
  );

  const removeProductFromStock = useCallback(
    async (amm: string): Promise<boolean> => {
      const success = await removeFromStock(amm);
      if (success) {
        await refreshStock();
      }
      return success;
    },
    [refreshStock],
  );

  const isProductInStock = useCallback(
    (amm: string): boolean => {
      return stock.some((item) => item.amm === amm);
    },
    [stock],
  );

  /**
   * Vérifie la limite locale puis synchronise le décompte avec le serveur.
   * Une recherche ne doit jamais attendre le réseau : Render ou une connexion
   * mobile lente ne doivent pas bloquer l'affichage des résultats E-Phy.
   */
  const performSearch = useCallback(
    async (amount: number = 1): Promise<boolean> => {
      // Ne jamais lancer une recherche pendant que la synchronisation initiale
      // peut encore remplacer le compteur local avec une valeur Render
      // obsolète. C'était la cause du saut à 0 restante après une seule
      // recherche effectuée juste après l'ouverture de l'application.
      if (!counterReadyRef.current && counterReadyPromiseRef.current) {
        await counterReadyPromiseRef.current;
      }
      const increment = Number.isFinite(amount)
        ? Math.max(1, Math.floor(amount))
        : 1;
      // Premium : toujours autorisé
      if (isPremium) {
        // Incrémenter quand même côté local pour cohérence
        const newCount = await incrementSearchCount(increment);
        searchCountRef.current = newCount;
        setSearchCount(newCount);
        return true;
      }

      // Vérification locale d'abord (réponse instantanée)
      const currentCount = searchCountRef.current;
      if (currentCount + increment > FREE_SEARCH_LIMIT) {
        return false;
      }

      // Le compteur local est la réponse immédiate pour garder la recherche
      // réactive. Le serveur reste synchronisé sans être sur le chemin critique.
      const newCount = await incrementSearchCount(increment);
      searchCountRef.current = newCount;
      setSearchCount(newCount);

      if (deviceId) {
        void incrementSearchMutation
          .mutateAsync({ deviceId, isPremium, amount: increment })
          .then((result) => {
            // Le serveur peut refuser l'incrément si son compteur est déjà
            // supérieur au compteur local (par exemple après une recherche
            // effectuée sur un autre écran ou une synchronisation retardée).
            // Dans ce cas, utiliser le compteur réellement renvoyé par le
            // serveur. Ne jamais remplacer arbitrairement ce compteur par la
            // limite : cela affichait « 0 restante » alors que Render pouvait
            // encore être à 12 recherches utilisées.
            if (result.allowed && Number.isFinite(result.searchCount)) {
              const serverCount = Math.max(0, result.searchCount);
              // Pour une recherche unique, Render doit confirmer exactement
              // la nouvelle valeur locale. Une valeur beaucoup plus élevée
              // est un retour obsolète ou lié à un autre état d'appareil et
              // ne doit pas afficher « 0 restante ».
              if (serverCount === searchCountRef.current) {
                void setSearchCountValue(serverCount);
                setSearchCount(serverCount);
              }
            }
          })
          .catch(() => {
            // Hors ligne ou serveur temporairement indisponible : le compteur
            // local a déjà été enregistré, aucune action visible n'est requise.
          });
      }

      return true;
    },
    [isPremium, deviceId, incrementSearchMutation],
  );

  const setPremium = useCallback(
    async (value: boolean) => {
      const premiumRevision = ++premiumStateRevisionRef.current;
      // Toujours mémoriser le dernier état IAP, y compris lorsque deviceId n’est
      // pas encore connu. Cela corrige la course IAP ↔ initialisation appareil.
      pendingPremiumSyncRef.current = value;
      await setIsPremiumStorage(value);
      if (premiumStateRevisionRef.current !== premiumRevision) return;
      setIsPremiumState(value);

      // Si l’identifiant est déjà disponible, synchroniser immédiatement. Sinon
      // l’effet ci-dessus rejouera cette synchronisation dès qu’il le sera.
      if (deviceId) {
        await flushPendingPremiumSync(deviceId);
      }
    },
    [deviceId, flushPendingPremiumSync],
  );

  const resetDevelopmentSearchCount = useCallback(async () => {
    if (Platform.OS !== "web" || process.env.NODE_ENV === "production") return;
    await resetSearchCount();
    searchCountRef.current = 0;
    setSearchCount(0);
  }, []);

  return (
    <AppContext.Provider
      value={{
        stock,
        stockStats,
        searchCount,
        isPremium,
        remainingSearches,
        stockLimit,
        deviceId,
        addProductToStock,
        removeProductFromStock,
        updateProductQuantity,
        checkStockRegulatoryStatus,
        checkStockEmergencyAuthorizations,
        isProductInStock,
        getProductQuantity,
        performSearch,
        resetDevelopmentSearchCount,
        setPremium,
        refreshStock,
      }}
    >
      {children}
    </AppContext.Provider>
  );
}

export function useApp() {
  const context = useContext(AppContext);
  if (!context) {
    throw new Error("useApp must be used within an AppProvider");
  }
  return context;
}
