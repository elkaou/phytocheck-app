import MaterialIcons from "@expo/vector-icons/MaterialIcons";
import { useRouter } from "expo-router";
import { useState } from "react";
import {
  ScrollView,
  Text,
  View,
  Pressable,
  StyleSheet,
  Platform,
  Alert,
  Linking,
} from "react-native";
import { BackButton } from "@/components/back-button";
import { ScreenContainer } from "@/components/screen-container";
import { IconSymbol } from "@/components/ui/icon-symbol";
import { useApp } from "@/lib/app-context";
import { useIAPContext } from "@/lib/iap-context";
import type { SubscriptionType } from "@/lib/iap-service";
import { FREE_SEARCH_LIMIT, FREE_STOCK_LIMIT } from "@/lib/entitlements";

export default function PremiumScreen() {
  const router = useRouter();
  const [selectedPlan, setSelectedPlan] = useState<"monthly" | "yearly">("yearly");
  const { isPremium: appIsPremium, setPremium } = useApp();
  const {
    connected,
    purchasing,
    isPremium: iapIsPremium,
    subscriptionType,
    purchaseSubscription,
    restorePurchases,
    monthlyPrice,
    yearlyPrice,
    monthlyAmount,
    yearlyAmount,
    platformSupported,
  } = useIAPContext();

  // L'utilisateur est premium si l'un des deux systèmes le confirme
  const isPremium = appIsPremium || iapIsPremium;

  const featureRows = [
    ["Recherche par produit ou n° AMM", "Inclus", "Inclus"],
    ["Produits autorisés et stocks encore utilisables", "Inclus", "Inclus"],
    ["Logos Abeille et Serre", "Inclus", "Inclus"],
    ["Usages réglementaires et sources officielles", "Inclus", "Inclus"],
    ["Recherches mensuelles", `${FREE_SEARCH_LIMIT} max`, "Illimitées"],
    ["Recherche par culture / intervention", "—", "Inclus"],
    ["Recherche par matière active", "—", "Inclus"],
    ["Reconnaissance par photo", "—", "Inclus"],
    ["Ajout multiple au stock", "—", "Inclus"],
    ["Stock", `${FREE_STOCK_LIMIT} produits`, "Illimité"],
    ["Filtres avancés", "—", "Inclus"],
    ["Alertes réglementaires et échéances", "—", "Inclus"],
    ["Notifications avant échéance, délai au choix", "—", "Inclus"],
    ["Stock partagé, jusqu’à 5 personnes", "Sur invitation", "Inclus"],
    ["Export Excel, CSV ou PDF", "Bloqué", "Inclus"],
  ] as const;

  const annualEquivalent = monthlyAmount !== null ? monthlyAmount * 12 : null;
  const annualSavingPercent =
    annualEquivalent !== null &&
    yearlyAmount !== null &&
    annualEquivalent > 0 &&
    yearlyAmount < annualEquivalent
      ? Math.round(((annualEquivalent - yearlyAmount) / annualEquivalent) * 100)
      : null;
  const annualMonthlyEquivalentLabel =
    yearlyAmount !== null
      ? (yearlyAmount / 12).toLocaleString("fr-FR", {
          style: "currency",
          currency: "EUR",
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        })
      : "—";

  const handlePurchase = async (type: SubscriptionType) => {
    if (!type) return;

    if (platformSupported && connected) {
      // Achat réel via Google Play / App Store
      await purchaseSubscription(type);
    } else {
      // Fallback : mode test (web ou service non disponible)
      Alert.alert(
        "PhytoCheck Premium",
        platformSupported
          ? "Le service d'abonnement n'est pas disponible actuellement. Vérifiez votre connexion internet et réessayez."
          : "L'abonnement in-app n'est pas disponible sur cette plateforme. Utilisez l'application sur Android ou iOS pour souscrire à Premium.",
        [
          { text: "Annuler", style: "cancel" },
          ...(platformSupported
            ? []
            : [
                {
                  text: "Activer Premium (test)",
                  onPress: () => setPremium(true),
                },
              ]),
        ],
      );
    }
  };

  const handleRestore = async () => {
    if (platformSupported && connected) {
      await restorePurchases();
    } else {
      Alert.alert(
        "Restaurer l'abonnement",
        platformSupported
          ? "Le service d'abonnement n'est pas disponible actuellement. Vérifiez votre connexion internet."
          : "La restauration des abonnements n'est disponible que sur Android et iOS.",
        [{ text: "OK" }],
      );
    }
  };

  if (isPremium) {
    return (
      <ScreenContainer containerClassName="bg-primary" edges={["top", "left", "right", "bottom"]}>
        <ScrollView contentContainerStyle={{ flexGrow: 1 }}>
          <View style={styles.header}>
            <BackButton />
            <Text style={styles.headerTitle}>PhytoCheck Premium</Text>
            <Text style={styles.headerSubtitle}>
              Abonnement {subscriptionType === "monthly" ? "mensuel" : "annuel"}{" "}
              actif
            </Text>
          </View>
          <View style={styles.content}>
            <View style={styles.activeCard}>
              <IconSymbol
                name="checkmark.circle.fill"
                size={48}
                color="#22C55E"
              />
              <Text style={styles.activeTitle}>Premium actif</Text>
              <Text style={styles.activeSubtitle}>
                Toutes les fonctions Premium sont disponibles : recherches
                illimitées, stock illimité, photos, filtres, alertes et exports.
              </Text>
            </View>
            <Pressable
              style={({ pressed }) => [
                styles.notificationsButton,
                pressed && { opacity: 0.8 },
              ]}
              onPress={() => router.push("/deadline-notifications")}
              accessibilityRole="button"
            >
              <MaterialIcons name="notifications-active" size={24} color="#0a7ea4" />
              <View style={styles.notificationsButtonContent}>
                <Text style={styles.notificationsButtonText}>
                  Notifications d’échéance
                </Text>
                <Text style={styles.notificationsButtonSubtext}>
                  Choisir quand être prévenu
                </Text>
              </View>
              <MaterialIcons name="chevron-right" size={24} color="#0a7ea4" />
            </Pressable>
            <Text style={styles.manageText}>
              Gérez votre abonnement depuis les paramètres de votre compte{" "}
              {Platform.OS === "ios" ? "Apple" : "Google Play"}.
            </Text>
            {/* Bouton de désactivation uniquement en mode test (web) */}
            {!platformSupported && (
              <Pressable
                style={({ pressed }) => [
                  styles.deactivateButton,
                  pressed && { opacity: 0.7 },
                ]}
                onPress={() => setPremium(false)}
              >
                <Text style={styles.deactivateText}>
                  Désactiver Premium (test)
                </Text>
              </Pressable>
            )}
          </View>
        </ScrollView>
      </ScreenContainer>
    );
  }

  const purchasePriceLabel =
    selectedPlan === "yearly"
      ? yearlyAmount !== null && `${yearlyPrice} par an`
      : monthlyAmount !== null && `${monthlyPrice} par mois`;

  return (
    <ScreenContainer containerClassName="bg-primary" edges={["top", "left", "right", "bottom"]}>
      <ScrollView contentContainerStyle={{ flexGrow: 1 }}>
        {/* Header */}
        <View style={styles.header}>
          <BackButton />
          <Text style={styles.headerTitle}>PhytoCheck Premium</Text>
          <Text style={styles.headerSubtitle}>
            Débloquez toutes les fonctionnalités avancées
          </Text>
        </View>

        {/* Comparison table */}
        <View style={styles.content}>
          <View style={styles.comparisonCard}>
            <View style={[styles.comparisonRow, styles.comparisonHeaderRow]}>
              <Text style={styles.featureLabel}>Fonctionnalité</Text>
              <Text style={styles.freeValue}>Gratuit</Text>
              <Text style={styles.premiumValue}>Premium</Text>
            </View>
            {featureRows.map(([label, free, premium]) => (
              <View style={styles.comparisonRow} key={label}>
                <Text style={styles.featureLabel}>{label}</Text>
                <Text style={styles.freeValue}>{free}</Text>
                <Text style={styles.premiumValue}>{premium}</Text>
              </View>
            ))}
          </View>

          {/* Subscription options */}
          <View style={styles.subscriptionSection}>
            <Text style={styles.sectionTitle}>Choisissez votre abonnement</Text>

            {/* Monthly subscription */}
            <Pressable
              style={({ pressed }) => [
                styles.subscriptionCard,
                selectedPlan === "monthly" && styles.subscriptionCardSelected,
                pressed && { opacity: 0.8 },
              ]}
              onPress={() => setSelectedPlan("monthly")}
              disabled={purchasing}
              accessibilityRole="radio"
              accessibilityState={{ checked: selectedPlan === "monthly", disabled: purchasing }}
            >
              <View style={styles.subscriptionHeader}>
                <View style={styles.subscriptionTitleRow}>
                  <MaterialIcons
                    name={selectedPlan === "monthly" ? "radio-button-checked" : "radio-button-unchecked"}
                    size={24}
                    color={selectedPlan === "monthly" ? "#0a7ea4" : "#687076"}
                  />
                  <Text style={styles.subscriptionTitle}>Mensuel</Text>
                </View>
                <Text style={styles.subscriptionPrice}>{monthlyPrice}</Text>
              </View>
              <Text style={styles.subscriptionDescription}>
                Facturation mensuelle • Annulation à tout moment
              </Text>
            </Pressable>

            {/* Yearly subscription (recommended) */}
            <Pressable
              style={({ pressed }) => [
                styles.subscriptionCard,
                selectedPlan === "yearly" && styles.subscriptionCardSelected,
                pressed && { opacity: 0.8 },
              ]}
              onPress={() => setSelectedPlan("yearly")}
              disabled={purchasing}
              accessibilityRole="radio"
              accessibilityState={{ checked: selectedPlan === "yearly", disabled: purchasing }}
            >
              <View style={styles.recommendedBadge}>
                <Text style={styles.recommendedText}>RECOMMANDÉ</Text>
              </View>
              <View style={styles.subscriptionHeader}>
                <View style={styles.subscriptionTitleRow}>
                  <MaterialIcons
                    name={selectedPlan === "yearly" ? "radio-button-checked" : "radio-button-unchecked"}
                    size={24}
                    color={selectedPlan === "yearly" ? "#0a7ea4" : "#687076"}
                  />
                  <Text style={styles.subscriptionTitle}>Annuel</Text>
                </View>
                <View style={{ alignItems: "flex-end" }}>
                  <Text style={styles.subscriptionPrice}>{yearlyPrice}</Text>
                  <Text style={styles.subscriptionPriceEquiv}>
                    soit {annualMonthlyEquivalentLabel}/mois
                  </Text>
                </View>
              </View>
              <Text style={styles.subscriptionDescription}>
                {annualSavingPercent !== null
                  ? `Économisez ${annualSavingPercent} % • Facturation annuelle`
                  : "Facturation annuelle"}
              </Text>
            </Pressable>

            {/* Purchase button */}
            <Pressable
              style={({ pressed }) => [
                styles.purchaseButton,
                pressed && { transform: [{ scale: 0.97 }], opacity: 0.9 },
                purchasing && styles.purchaseButtonDisabled,
              ]}
              onPress={() => handlePurchase(selectedPlan)}
              disabled={purchasing}
              accessibilityRole="button"
            >
              <Text style={styles.purchaseButtonText}>
                {purchasing
                  ? "Traitement en cours..."
                  : selectedPlan === "yearly"
                    ? "Souscrire l’annuel"
                    : "Souscrire le mensuel"}
              </Text>
              {!purchasing && purchasePriceLabel && (
                <Text style={styles.purchaseButtonPrice}>{purchasePriceLabel}</Text>
              )}
            </Pressable>

            {/* Restore button */}
            <Pressable
              style={({ pressed }) => [
                styles.restoreButton,
                pressed && { opacity: 0.7 },
              ]}
              onPress={handleRestore}
              disabled={purchasing}
            >
              <Text style={styles.restoreText}>Restaurer mes achats</Text>
            </Pressable>
          </View>

          {/* Legal text */}
          <View style={styles.legalSection}>
            <Text style={styles.legalText}>
              {Platform.OS === "ios"
                ? "L'abonnement sera facturé sur votre compte Apple à la confirmation de l'achat. Il se renouvelle automatiquement sauf si vous l'annulez au moins 24 heures avant la fin de la période en cours. Gérez vos abonnements dans les Réglages de votre iPhone."
                : "L'abonnement sera facturé sur votre compte Google Play à la confirmation de l'achat. Il se renouvelle automatiquement sauf si vous l'annulez au moins 24 heures avant la fin de la période en cours. Gérez vos abonnements dans les paramètres Google Play."}
            </Text>
            <Pressable
              onPress={() =>
                Linking.openURL(
                  "https://elkaou.github.io/phytocheck-app/terms-of-service.html",
                )
              }
              style={({ pressed }) => [
                { opacity: pressed ? 0.7 : 1, marginTop: 8 },
              ]}
            >
              <Text
                style={[
                  styles.legalText,
                  { textDecorationLine: "underline", fontWeight: "600" },
                ]}
              >
                Conditions d'utilisation (CGU)
              </Text>
            </Pressable>
            <Pressable
              onPress={() =>
                Linking.openURL(
                  "https://elkaou.github.io/phytocheck-app/privacy-policy.html",
                )
              }
              style={({ pressed }) => [
                { opacity: pressed ? 0.7 : 1, marginTop: 4 },
              ]}
            >
              <Text
                style={[
                  styles.legalText,
                  { textDecorationLine: "underline", fontWeight: "600" },
                ]}
              >
                Politique de confidentialité
              </Text>
            </Pressable>
          </View>
        </View>
      </ScrollView>
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  header: {
    paddingHorizontal: 24,
    paddingTop: 8,
    paddingBottom: 24,
    backgroundColor: "#0a7ea4",
  },
  headerTitle: {
    fontSize: 32,
    fontWeight: "bold",
    color: "#ffffff",
    marginBottom: 8,
  },
  headerSubtitle: {
    fontSize: 16,
    color: "#ffffff",
    opacity: 0.9,
  },
  content: {
    flex: 1,
    paddingHorizontal: 24,
    paddingTop: 24,
    paddingBottom: 32,
  },
  comparisonCard: {
    backgroundColor: "#ffffff",
    borderRadius: 16,
    padding: 20,
    marginBottom: 24,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.1,
    shadowRadius: 8,
    elevation: 4,
  },
  comparisonRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: "#E5E7EB",
  },
  comparisonHeaderRow: {
    paddingTop: 0,
    borderBottomColor: "#CBD5E1",
  },
  featureLabel: {
    flex: 2,
    fontSize: 16,
    color: "#11181C",
    fontWeight: "500",
  },
  freeValue: {
    flex: 1,
    fontSize: 14,
    color: "#687076",
    textAlign: "center",
  },
  premiumValue: {
    flex: 1,
    fontSize: 14,
    color: "#0a7ea4",
    fontWeight: "600",
    textAlign: "center",
  },
  subscriptionSection: {
    marginTop: 8,
  },
  sectionTitle: {
    fontSize: 20,
    fontWeight: "bold",
    color: "#11181C",
    marginBottom: 16,
  },
  subscriptionCard: {
    backgroundColor: "#ffffff",
    borderRadius: 16,
    padding: 20,
    marginBottom: 16,
    borderWidth: 2,
    borderColor: "#E5E7EB",
  },
  subscriptionCardSelected: {
    borderColor: "#F97316",
    backgroundColor: "#F0F9FF",
  },
  subscriptionTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  recommendedBadge: {
    position: "absolute",
    top: -13,
    right: 20,
    backgroundColor: "#F97316",
    paddingHorizontal: 14,
    paddingVertical: 5,
    borderRadius: 8,
    shadowColor: "#F97316",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.5,
    shadowRadius: 4,
    elevation: 4,
  },
  recommendedText: {
    fontSize: 12,
    fontWeight: "bold",
    color: "#ffffff",
    letterSpacing: 0.5,
  },
  subscriptionPriceEquiv: {
    fontSize: 12,
    color: "#687076",
    marginTop: 2,
  },
  subscriptionHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 4,
  },
  subscriptionTitle: {
    fontSize: 20,
    fontWeight: "bold",
    color: "#11181C",
  },
  subscriptionPrice: {
    fontSize: 24,
    fontWeight: "bold",
    color: "#0a7ea4",
  },
  subscriptionSubtitle: {
    fontSize: 14,
    color: "#687076",
    marginBottom: 8,
  },
  subscriptionDescription: {
    fontSize: 14,
    color: "#687076",
  },
  purchaseButton: {
    // Le fond de l’écran est bleu : un bouton bleu y serait invisible.
    backgroundColor: "#C2410C",
    minHeight: 64,
    paddingVertical: 12,
    paddingHorizontal: 28,
    borderRadius: 999,
    borderWidth: 2,
    borderColor: "#ffffff",
    alignItems: "center",
    justifyContent: "center",
    marginTop: 12,
    marginBottom: 16,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.3,
    shadowRadius: 6,
    elevation: 6,
  },
  purchaseButtonDisabled: {
    opacity: 0.6,
  },
  purchaseButtonText: {
    fontSize: 20,
    fontWeight: "bold",
    color: "#ffffff",
    textAlign: "center",
  },
  purchaseButtonPrice: {
    fontSize: 15,
    fontWeight: "500",
    color: "#ffffff",
    textAlign: "center",
    marginTop: 2,
  },
  restoreButton: {
    paddingVertical: 12,
    alignItems: "center",
  },
  restoreText: {
    fontSize: 16,
    color: "#ffffff",
    fontWeight: "500",
  },
  legalSection: {
    marginTop: 8,
    paddingTop: 12,
    paddingHorizontal: 16,
    paddingVertical: 16,
    backgroundColor: "rgba(255, 255, 255, 0.15)",
    borderRadius: 12,
  },
  legalText: {
    fontSize: 12,
    color: "#FFFFFF",
    lineHeight: 18,
    textAlign: "center",
  },
  activeCard: {
    backgroundColor: "#ffffff",
    borderRadius: 16,
    padding: 32,
    alignItems: "center",
    marginBottom: 24,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.1,
    shadowRadius: 8,
    elevation: 4,
  },
  activeTitle: {
    fontSize: 24,
    fontWeight: "bold",
    color: "#11181C",
    marginTop: 16,
    marginBottom: 8,
  },
  activeSubtitle: {
    fontSize: 16,
    color: "#687076",
    textAlign: "center",
  },
  notificationsButton: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    backgroundColor: "#ffffff",
    borderRadius: 16,
    paddingVertical: 16,
    paddingHorizontal: 18,
    marginBottom: 24,
  },
  notificationsButtonContent: {
    flex: 1,
  },
  notificationsButtonSubtext: {
    fontSize: 14,
    color: "#687076",
    marginTop: 2,
  },
  notificationsButtonText: {
    fontSize: 16,
    fontWeight: "600",
    color: "#0a7ea4",
  },
  manageText: {
    fontSize: 14,
    color: "rgba(255,255,255,0.9)",
    textAlign: "center",
    marginBottom: 16,
  },
  deactivateButton: {
    paddingVertical: 12,
    paddingHorizontal: 24,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: "#E5E7EB",
    alignItems: "center",
  },
  deactivateText: {
    fontSize: 14,
    color: "#687076",
  },
});
