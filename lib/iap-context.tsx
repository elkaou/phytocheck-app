/**
 * Contexte IAP (In-App Purchase) pour PhytoCheck
 * Fournit un hook useIAPContext pour accéder aux fonctionnalités d'abonnement
 * Compatible iOS, Android et web (mode dégradé sur web)
 *
 * Google Play Billing v5+ : Utilise un seul product ID avec plusieurs base plans
 *
 * Stratégie de validation (révocation) :
 * - getAvailablePurchases() est la SOURCE DE VÉRITÉ (Google Play ne retourne que les abonnements actifs)
 * - Si vide → onPremiumChange(false) est appelé pour révoquer le statut Premium
 */
import React, {
  createContext,
  useContext,
  useEffect,
  useState,
  useCallback,
  useRef,
} from "react";
import { Platform, Alert } from "react-native";
import {
  IAP_PRODUCTS_ANDROID,
  IAP_PRODUCTS_IOS,
  IAP_BASE_PLANS,
  savePremiumStatus,
  loadPremiumStatus,
  isPlatformSupported,
  type SubscriptionType,
} from "./iap-service";
import {
  IapAlertGate,
  IapPurchaseEventCoordinator,
  getIapTransactionKey,
} from "./iap-purchase-events";
import { rememberPremiumProof } from "./premium-proof";

// Types
interface IAPProduct {
  id: string;
  title: string;
  description: string;
  price: string;
  amount: number;
  currency: string;
  subscriptionType: SubscriptionType;
  basePlanId?: string; // Pour Android : ID du base plan
  offerToken?: string; // Pour Android : token de l'offre
}

interface IAPContextType {
  /** Connexion IAP établie */
  connected: boolean;
  /** Produits disponibles à l'achat */
  products: IAPProduct[];
  /** Achat en cours */
  purchasing: boolean;
  /** Statut premium de l'utilisateur */
  isPremium: boolean;
  /** Type d'abonnement actif */
  subscriptionType: SubscriptionType;
  /** Lancer l'achat d'un abonnement */
  purchaseSubscription: (type: SubscriptionType) => Promise<void>;
  /** Restaurer les achats */
  restorePurchases: () => Promise<void>;
  /** Prix de l'abonnement mensuel */
  monthlyPrice: string;
  /** Prix de l'abonnement annuel */
  yearlyPrice: string;
  /** Montant numérique mensuel, dans la devise du store */
  monthlyAmount: number | null;
  /** Montant numérique annuel, dans la devise du store */
  yearlyAmount: number | null;
  /** Plateforme supportée */
  platformSupported: boolean;
}

const IAPContext = createContext<IAPContextType>({
  connected: false,
  products: [],
  purchasing: false,
  isPremium: false,
  subscriptionType: null,
  purchaseSubscription: async () => {},
  restorePurchases: async () => {},
  monthlyPrice: "—",
  yearlyPrice: "—",
  monthlyAmount: null,
  yearlyAmount: null,
  platformSupported: false,
});

export function useIAPContext() {
  return useContext(IAPContext);
}

interface IAPProviderProps {
  children: React.ReactNode;
  onPremiumChange?: (isPremium: boolean) => void;
}

export function IAPProvider({ children, onPremiumChange }: IAPProviderProps) {
  const [connected, setConnected] = useState(false);
  const [products, setProducts] = useState<IAPProduct[]>([]);
  const [purchasing, setPurchasing] = useState(false);
  const [isPremium, setIsPremium] = useState(false);
  const [subscriptionType, setSubscriptionType] =
    useState<SubscriptionType>(null);
  const [monthlyPrice, setMonthlyPrice] = useState("—");
  const [yearlyPrice, setYearlyPrice] = useState("—");
  const [monthlyAmount, setMonthlyAmount] = useState<number | null>(null);
  const [yearlyAmount, setYearlyAmount] = useState<number | null>(null);
  const platformSupported = isPlatformSupported();

  // Ref pour les modules expo-iap (chargés dynamiquement)
  const iapModuleRef = useRef<any>(null);
  const purchaseEventsRef = useRef(new IapPurchaseEventCoordinator());
  const restoringPurchasesRef = useRef(false);
  const alertGateRef = useRef(new IapAlertGate());
  const premiumChangeRef = useRef(onPremiumChange);
  const premiumEventRevisionRef = useRef(0);
  // Les écouteurs restent installés une fois, avec le callback AppProvider actuel.
  premiumChangeRef.current = onPremiumChange;

  const showIapAlert = useCallback((title: string, message: string) => {
    alertGateRef.current.show((release) => {
      Alert.alert(title, message, [{ text: "OK", onPress: release }], {
        cancelable: false,
        onDismiss: release,
      });
    });
  }, []);

  // Charger le statut premium au démarrage
  useEffect(() => {
    let active = true;
    const revision = premiumEventRevisionRef.current;
    loadPremiumStatus().then((status) => {
      if (!active || premiumEventRevisionRef.current !== revision) return;
      setIsPremium(status.isPremium);
      setSubscriptionType(status.subscriptionType);
    });
    return () => {
      active = false;
    };
  }, []);

  // Initialiser la connexion IAP sur les plateformes supportées
  useEffect(() => {
    if (!platformSupported) return;

    let purchaseUpdateSub: any;
    let purchaseErrorSub: any;
    let active = true;

    const initIAP = async () => {
      try {
        // Import dynamique pour éviter les erreurs sur web
        const iap = await import("expo-iap");
        if (!active) return;
        iapModuleRef.current = iap;

        // Initialiser la connexion
        await iap.initConnection();
        if (!active) {
          await iap.endConnection();
          return;
        }
        setConnected(true);

        // Configurer les listeners d'achat
        purchaseUpdateSub = iap.purchaseUpdatedListener(
          async (purchase: any) => {
            if (!active) return;
            try {
              console.log("[IAP] Purchase received:", purchase.productId);

              let subType: SubscriptionType = null;

              if (Platform.OS === "android") {
                if (
                  (purchase as any).productId === IAP_PRODUCTS_ANDROID.PREMIUM
                ) {
                  const basePlanId =
                    (purchase as any).basePlanId ||
                    (purchase as any).subscriptionOfferDetails?.basePlanId;
                  if (basePlanId === IAP_BASE_PLANS.MONTHLY) {
                    subType = "monthly";
                  } else if (basePlanId === IAP_BASE_PLANS.YEARLY) {
                    subType = "yearly";
                  } else {
                    subType = "monthly";
                  }
                }
              } else {
                // iOS : deux product IDs séparés
                if (
                  (purchase as any).productId ===
                  IAP_PRODUCTS_IOS.PREMIUM_MONTHLY
                ) {
                  subType = "monthly";
                } else if (
                  (purchase as any).productId ===
                  IAP_PRODUCTS_IOS.PREMIUM_YEARLY
                ) {
                  subType = "yearly";
                }
              }

              if (!subType) return;
              if (!getIapTransactionKey(purchase)) {
                console.warn(
                  "[IAP] Transaction sans identifiant : traitement différé.",
                );
                return;
              }

              await purchaseEventsRef.current.process(purchase, {
                activate: async () => {
                  const activationRevision = ++premiumEventRevisionRef.current;
                  await savePremiumStatus(
                    true,
                    subType,
                    new Date().toISOString(),
                  );
                  if (
                    !active ||
                    premiumEventRevisionRef.current !== activationRevision
                  )
                    return;
                  setIsPremium(true);
                  setSubscriptionType(subType);
                  rememberPremiumProof(purchase);
                  // Ne pas retarder finishTransaction sur une requête Render.
                  // AppProvider conserve les synchronisations en attente.
                  void Promise.resolve(premiumChangeRef.current?.(true)).catch(
                    (error) => {
                      console.warn(
                        "[IAP] Synchronisation Premium différée:",
                        error,
                      );
                    },
                  );
                },
                finish: () =>
                  iap.finishTransaction({ purchase, isConsumable: false }),
                confirm: () => {
                  if (!active) return;
                  showIapAlert(
                    "Abonnement activé",
                    `Félicitations ! Votre abonnement ${subType === "monthly" ? "mensuel" : "annuel"} PhytoCheck Premium est actif. Profitez de toutes les fonctionnalités avancées.`,
                  );
                },
              });
            } catch (error) {
              console.error("[IAP] Erreur finalisation achat:", error);
            } finally {
              // Une ancienne transaction ne termine pas le nouvel achat en cours.
              if (active && !purchaseEventsRef.current.hasPendingPurchase()) {
                setPurchasing(false);
              }
            }
          },
        );

        purchaseErrorSub = iap.purchaseErrorListener((error: any) => {
          if (!active) return;
          purchaseEventsRef.current.cancelPurchase();
          console.error("[IAP] Purchase error:", error);
          if (
            error.code !== "E_USER_CANCELLED" &&
            error.code !== "UserCancelled" &&
            error.code !== "user-cancelled"
          ) {
            showIapAlert(
              "Erreur d'achat",
              `L'abonnement n'a pas pu être finalisé. Veuillez réessayer.\n\nDétails: ${error.message || error.code}`,
            );
          }
          setPurchasing(false);
        });

        // Charger les produits
        try {
          const mappedProducts: IAPProduct[] = [];

          if (Platform.OS === "android") {
            // Android : Un seul product ID avec plusieurs base plans
            // type: 'subs' est requis pour les abonnements Google Play Billing v5+
            const fetchedProducts = await iap.fetchProducts({
              skus: [IAP_PRODUCTS_ANDROID.PREMIUM],
              type: "subs",
            });

            console.log(
              "[IAP] Fetched products (Android):",
              JSON.stringify(fetchedProducts, null, 2),
            );

            if (fetchedProducts && fetchedProducts.length > 0) {
              const product = fetchedProducts[0];
              const offerDetails =
                (product as any).subscriptionOfferDetailsAndroid ||
                (product as any).subscriptionOfferDetails ||
                [];

              for (const offer of offerDetails) {
                const basePlanId = offer.basePlanId;
                const pricingPhase = offer.pricingPhases?.pricingPhaseList?.[0];
                const price = pricingPhase?.formattedPrice || "—";
                const priceAmountMicros = Number(
                  pricingPhase?.priceAmountMicros,
                );
                const amount = Number.isFinite(priceAmountMicros)
                  ? priceAmountMicros / 1_000_000
                  : 0;

                if (basePlanId === IAP_BASE_PLANS.MONTHLY) {
                  mappedProducts.push({
                    id: IAP_PRODUCTS_ANDROID.PREMIUM,
                    basePlanId: basePlanId,
                    offerToken: offer.offerToken,
                    title: "PhytoCheck Premium Mensuel",
                    description:
                      "Abonnement mensuel - Toutes les fonctionnalités",
                    price: price,
                    amount,
                    currency: pricingPhase?.priceCurrencyCode || "EUR",
                    subscriptionType: "monthly",
                  });
                  setMonthlyPrice(price);
                  setMonthlyAmount(amount > 0 ? amount : null);
                } else if (basePlanId === IAP_BASE_PLANS.YEARLY) {
                  mappedProducts.push({
                    id: IAP_PRODUCTS_ANDROID.PREMIUM,
                    basePlanId: basePlanId,
                    offerToken: offer.offerToken,
                    title: "PhytoCheck Premium Annuel",
                    description: "Abonnement annuel - Facturation annuelle",
                    price: price,
                    amount,
                    currency: pricingPhase?.priceCurrencyCode || "EUR",
                    subscriptionType: "yearly",
                  });
                  setYearlyPrice(price);
                  setYearlyAmount(amount > 0 ? amount : null);
                }
              }
              console.log(
                "[IAP] Mapped products count:",
                mappedProducts.length,
              );
            } else {
              console.log("[IAP] No products fetched from Google Play!");
            }
          } else {
            // iOS : Deux product IDs séparés pour les abonnements auto-renouvelables
            // IMPORTANT: type: 'subs' est OBLIGATOIRE pour que StoreKit retourne les abonnements
            const fetchedProducts = await iap.fetchProducts({
              skus: [
                IAP_PRODUCTS_IOS.PREMIUM_MONTHLY,
                IAP_PRODUCTS_IOS.PREMIUM_YEARLY,
              ],
              type: "subs",
            });

            console.log(
              "[IAP] Fetched products (iOS):",
              JSON.stringify(fetchedProducts, null, 2),
            );

            if (fetchedProducts && fetchedProducts.length > 0) {
              for (const product of fetchedProducts) {
                // expo-iap utilise product.id (pas product.productId) pour l'identifiant
                const productId =
                  (product as any).id || (product as any).productId;
                const isMonthly =
                  productId === IAP_PRODUCTS_IOS.PREMIUM_MONTHLY;
                const isYearly = productId === IAP_PRODUCTS_IOS.PREMIUM_YEARLY;

                if (!isMonthly && !isYearly) {
                  console.log("[IAP] Produit iOS inconnu:", productId);
                  continue;
                }

                // displayPrice est le prix formaté par StoreKit (ex: "1,99 €").
                const price =
                  (product as any).displayPrice ||
                  (product as any).localizedPrice ||
                  "—";
                const rawAmount =
                  (product as any).price ??
                  (product as any).priceDecimal ??
                  (product as any).amount;
                const parsedAmount = Number(rawAmount);
                const amount = Number.isFinite(parsedAmount) ? parsedAmount : 0;

                mappedProducts.push({
                  id: productId,
                  title: isMonthly
                    ? "PhytoCheck Premium Mensuel"
                    : "PhytoCheck Premium Annuel",
                  description: isMonthly
                    ? "Abonnement mensuel - Toutes les fonctionnalités"
                    : "Abonnement annuel - Facturation annuelle",
                  price: price,
                  amount,
                  currency: (product as any).currency || "EUR",
                  subscriptionType: isMonthly ? "monthly" : "yearly",
                });

                if (isMonthly) {
                  setMonthlyPrice(price);
                  setMonthlyAmount(amount > 0 ? amount : null);
                } else {
                  setYearlyPrice(price);
                  setYearlyAmount(amount > 0 ? amount : null);
                }
              }
              console.log(
                "[IAP] iOS mapped products count:",
                mappedProducts.length,
              );
            } else {
              console.log("[IAP] No products fetched from App Store! Skus:", [
                IAP_PRODUCTS_IOS.PREMIUM_MONTHLY,
                IAP_PRODUCTS_IOS.PREMIUM_YEARLY,
              ]);
              // Les produits ne sont pas disponibles (sandbox, review, ou problème réseau)
              // On ajoute des produits par défaut pour que l'UI reste fonctionnelle
              // L'achat sera tenté directement avec le SKU connu
              mappedProducts.push({
                id: IAP_PRODUCTS_IOS.PREMIUM_MONTHLY,
                title: "PhytoCheck Premium Mensuel",
                description: "Abonnement mensuel - Toutes les fonctionnalités",
                price: "—",
                amount: 0,
                currency: "EUR",
                subscriptionType: "monthly",
              });
              mappedProducts.push({
                id: IAP_PRODUCTS_IOS.PREMIUM_YEARLY,
                title: "PhytoCheck Premium Annuel",
                description: "Abonnement annuel - Facturation annuelle",
                price: "—",
                amount: 0,
                currency: "EUR",
                subscriptionType: "yearly",
              });
            }
          }

          setProducts(mappedProducts);
        } catch (productError) {
          console.error("[IAP] Error loading products:", productError);
          // En cas d'erreur de chargement des produits iOS, ajouter des produits par défaut
          if (Platform.OS === "ios") {
            setProducts([
              {
                id: IAP_PRODUCTS_IOS.PREMIUM_MONTHLY,
                title: "PhytoCheck Premium Mensuel",
                description: "Abonnement mensuel",
                price: "—",
                amount: 0,
                currency: "EUR",
                subscriptionType: "monthly",
              },
              {
                id: IAP_PRODUCTS_IOS.PREMIUM_YEARLY,
                title: "PhytoCheck Premium Annuel",
                description: "Abonnement annuel",
                price: "—",
                amount: 0,
                currency: "EUR",
                subscriptionType: "yearly",
              },
            ]);
          }
        }

        // Vérifier les achats existants (restauration automatique + révocation)
        try {
          const revision = premiumEventRevisionRef.current;
          const availablePurchases = await iap.getAvailablePurchases({
            onlyIncludeActiveItemsIOS: true,
            alsoPublishToEventListenerIOS: false,
          });
          // Ne pas écraser un achat confirmé pendant la requête de restauration.
          if (!active || premiumEventRevisionRef.current !== revision) return;
          const restorationRevision = ++premiumEventRevisionRef.current;
          if (availablePurchases && availablePurchases.length > 0) {
            let premiumPurchase: any = null;
            let subType: SubscriptionType = null;

            if (Platform.OS === "android") {
              premiumPurchase = availablePurchases.find(
                (p: any) => p.productId === IAP_PRODUCTS_ANDROID.PREMIUM,
              );

              if (premiumPurchase) {
                const basePlanId =
                  (premiumPurchase as any).basePlanId ||
                  (premiumPurchase as any).subscriptionOfferDetails?.basePlanId;
                if (basePlanId === IAP_BASE_PLANS.MONTHLY) {
                  subType = "monthly";
                } else if (basePlanId === IAP_BASE_PLANS.YEARLY) {
                  subType = "yearly";
                } else {
                  subType = "monthly";
                }
              }
            } else {
              // iOS : chercher l'un des deux product IDs
              const monthlyPurchase = availablePurchases.find(
                (p: any) => p.productId === IAP_PRODUCTS_IOS.PREMIUM_MONTHLY,
              );
              const yearlyPurchase = availablePurchases.find(
                (p: any) => p.productId === IAP_PRODUCTS_IOS.PREMIUM_YEARLY,
              );

              if (monthlyPurchase) {
                premiumPurchase = monthlyPurchase;
                subType = "monthly";
              } else if (yearlyPurchase) {
                premiumPurchase = yearlyPurchase;
                subType = "yearly";
              }
            }

            if (premiumPurchase && subType) {
              await savePremiumStatus(true, subType, new Date().toISOString());
              if (
                !active ||
                premiumEventRevisionRef.current !== restorationRevision
              )
                return;
              setIsPremium(true);
              setSubscriptionType(subType);
              rememberPremiumProof(premiumPurchase);
              premiumChangeRef.current?.(true);
              console.log(
                "[IAP] Premium actif via getAvailablePurchases:",
                subType,
              );
            } else {
              await savePremiumStatus(false, null);
              if (
                !active ||
                premiumEventRevisionRef.current !== restorationRevision
              )
                return;
              setIsPremium(false);
              setSubscriptionType(null);
              rememberPremiumProof(null);
              premiumChangeRef.current?.(false);
              console.log("[IAP] Aucun abonnement actif → Premium révoqué");
            }
          } else {
            await savePremiumStatus(false, null);
            if (
              !active ||
              premiumEventRevisionRef.current !== restorationRevision
            )
              return;
            setIsPremium(false);
            setSubscriptionType(null);
            rememberPremiumProof(null);
            premiumChangeRef.current?.(false);
            console.log("[IAP] getAvailablePurchases vide → Premium révoqué");
          }
        } catch (restoreError) {
          console.warn(
            "[IAP] Impossible de vérifier les achats existants:",
            restoreError,
          );
        }
      } catch (error) {
        console.warn("[IAP] Erreur initialisation IAP:", error);
        if (active) setConnected(false);
      }
    };

    initIAP();

    return () => {
      active = false;
      purchaseEventsRef.current.cancelPurchase();
      purchaseUpdateSub?.remove();
      purchaseErrorSub?.remove();
      const iap = iapModuleRef.current;
      iapModuleRef.current = null;
      void Promise.resolve(iap?.endConnection?.()).catch((error) => {
        console.warn("[IAP] Erreur fermeture connexion:", error);
      });
    };
  }, [platformSupported, showIapAlert]);

  // Lancer l'achat d'un abonnement
  const purchaseSubscription = useCallback(
    async (type: SubscriptionType) => {
      if (!type) return;
      if (
        purchaseEventsRef.current.hasPendingPurchase() ||
        restoringPurchasesRef.current
      )
        return;

      if (!connected || !iapModuleRef.current) {
        showIapAlert(
          "Service indisponible",
          "Le service d'abonnement n'est pas disponible. Vérifiez votre connexion internet et réessayez.",
        );
        return;
      }

      if (isPremium) {
        showIapAlert(
          "Déjà Premium",
          `Vous bénéficiez déjà d'un abonnement ${subscriptionType === "monthly" ? "mensuel" : "annuel"}. Gérez votre abonnement depuis les paramètres de votre compte ${Platform.OS === "ios" ? "Apple" : "Google Play"}.`,
        );
        return;
      }

      const requestedProductId =
        Platform.OS === "android"
          ? IAP_PRODUCTS_ANDROID.PREMIUM
          : type === "monthly"
            ? IAP_PRODUCTS_IOS.PREMIUM_MONTHLY
            : IAP_PRODUCTS_IOS.PREMIUM_YEARLY;
      if (!purchaseEventsRef.current.beginPurchase(requestedProductId)) return;
      setPurchasing(true);

      try {
        if (Platform.OS === "android") {
          const targetProduct = products.find(
            (p) => p.subscriptionType === type,
          );

          if (!targetProduct || !targetProduct.offerToken) {
            throw new Error(
              "Produit Android non trouvé ou offerToken manquant",
            );
          }

          await iapModuleRef.current.requestPurchase({
            type: "subs",
            request: {
              google: {
                skus: [IAP_PRODUCTS_ANDROID.PREMIUM],
                subscriptionOffers: [
                  {
                    sku: IAP_PRODUCTS_ANDROID.PREMIUM,
                    offerToken: targetProduct.offerToken,
                  },
                ],
              },
            },
          });
        } else {
          // iOS : type: 'subs' OBLIGATOIRE pour les abonnements auto-renouvelables
          const iosSku =
            type === "monthly"
              ? IAP_PRODUCTS_IOS.PREMIUM_MONTHLY
              : IAP_PRODUCTS_IOS.PREMIUM_YEARLY;

          console.log("[IAP] Requesting purchase (iOS):", {
            sku: iosSku,
            type: "subs",
          });

          await iapModuleRef.current.requestPurchase({
            type: "subs",
            request: {
              apple: { sku: iosSku },
            },
          });
        }
      } catch (error: any) {
        purchaseEventsRef.current.cancelPurchase();
        console.error("[IAP] Purchase error:", error);
        if (
          error.code !== "E_USER_CANCELLED" &&
          error.code !== "UserCancelled" &&
          error.code !== "user-cancelled"
        ) {
          showIapAlert(
            "Erreur",
            `Impossible de lancer l'abonnement. Veuillez réessayer.\n\nDétails: ${error.message || error.code}`,
          );
        }
        setPurchasing(false);
      }
    },
    [connected, isPremium, subscriptionType, products, showIapAlert],
  );

  // Restaurer les achats
  const restorePurchases = useCallback(async () => {
    if (
      restoringPurchasesRef.current ||
      purchaseEventsRef.current.hasPendingPurchase()
    )
      return;
    if (!connected || !iapModuleRef.current) {
      showIapAlert(
        "Service indisponible",
        "Le service d'abonnement n'est pas disponible. Vérifiez votre connexion internet.",
      );
      return;
    }

    restoringPurchasesRef.current = true;
    try {
      const availablePurchases =
        await iapModuleRef.current.getAvailablePurchases({
          onlyIncludeActiveItemsIOS: true,
          alsoPublishToEventListenerIOS: false,
        });
      if (availablePurchases && availablePurchases.length > 0) {
        let premiumPurchase: any = null;
        let subType: SubscriptionType = null;

        if (Platform.OS === "android") {
          premiumPurchase = availablePurchases.find(
            (p: any) => p.productId === IAP_PRODUCTS_ANDROID.PREMIUM,
          );

          if (premiumPurchase) {
            const basePlanId =
              (premiumPurchase as any).basePlanId ||
              (premiumPurchase as any).subscriptionOfferDetails?.basePlanId;
            if (basePlanId === IAP_BASE_PLANS.MONTHLY) {
              subType = "monthly";
            } else if (basePlanId === IAP_BASE_PLANS.YEARLY) {
              subType = "yearly";
            } else {
              subType = "monthly";
            }
          }
        } else {
          const monthlyPurchase = availablePurchases.find(
            (p: any) => p.productId === IAP_PRODUCTS_IOS.PREMIUM_MONTHLY,
          );
          const yearlyPurchase = availablePurchases.find(
            (p: any) => p.productId === IAP_PRODUCTS_IOS.PREMIUM_YEARLY,
          );

          if (monthlyPurchase) {
            premiumPurchase = monthlyPurchase;
            subType = "monthly";
          } else if (yearlyPurchase) {
            premiumPurchase = yearlyPurchase;
            subType = "yearly";
          }
        }

        if (premiumPurchase && subType) {
          // Une restauration automatique/cache plus ancienne ne peut plus révoquer
          // cette confirmation manuelle reçue depuis le store.
          const restorationRevision = ++premiumEventRevisionRef.current;
          await savePremiumStatus(true, subType, new Date().toISOString());
          if (premiumEventRevisionRef.current !== restorationRevision) return;
          setIsPremium(true);
          setSubscriptionType(subType);
          rememberPremiumProof(premiumPurchase);
          premiumChangeRef.current?.(true);

          showIapAlert(
            "Abonnement restauré",
            `Votre abonnement ${subType === "monthly" ? "mensuel" : "annuel"} a été restauré avec succès.`,
          );
        } else {
          showIapAlert(
            "Aucun abonnement",
            "Aucun abonnement actif trouvé sur ce compte.",
          );
        }
      } else {
        showIapAlert(
          "Aucun abonnement",
          "Aucun abonnement actif trouvé sur ce compte.",
        );
      }
    } catch (error) {
      console.error("[IAP] Restore error:", error);
      showIapAlert(
        "Erreur",
        "Impossible de restaurer les abonnements. Veuillez réessayer.",
      );
    } finally {
      restoringPurchasesRef.current = false;
    }
  }, [connected, showIapAlert]);

  const value: IAPContextType = {
    connected,
    products,
    purchasing,
    isPremium,
    subscriptionType,
    purchaseSubscription,
    restorePurchases,
    monthlyPrice,
    yearlyPrice,
    monthlyAmount,
    yearlyAmount,
    platformSupported,
  };

  return <IAPContext.Provider value={value}>{children}</IAPContext.Provider>;
}
