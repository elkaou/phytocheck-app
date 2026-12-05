import { Modal, ScrollView, Text, View, Pressable, StyleSheet, Image } from "react-native";
import { useState } from "react";
import { useRouter } from "expo-router";
import { ScreenContainer } from "@/components/screen-container";
import { IconSymbol } from "@/components/ui/icon-symbol";
import { useApp } from "@/lib/app-context";
import { useData } from "@/lib/data-context";
import { useIAPContext } from "@/lib/iap-context";

type PremiumPrompt = "scanner" | "multiple";

function PremiumUpgradeModal({
  visible,
  prompt,
  monthlyPrice,
  yearlyPrice,
  onClose,
  onDiscover,
}: {
  visible: boolean;
  prompt: PremiumPrompt | null;
  monthlyPrice: string;
  yearlyPrice: string;
  onClose: () => void;
  onDiscover: () => void;
}) {
  const isScanner = prompt === "scanner";
  const monthlyLabel = monthlyPrice === "—" ? "Voir le tarif" : monthlyPrice;
  const yearlyLabel = yearlyPrice === "—" ? "Voir le tarif" : yearlyPrice;

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.modalBackdrop}>
        <View style={styles.premiumModal}>
          <Pressable
            style={({ pressed }) => [styles.modalClose, pressed && { opacity: 0.6 }]}
            onPress={onClose}
            accessibilityRole="button"
            accessibilityLabel="Fermer la présentation Premium"
          >
            <IconSymbol name="xmark.circle.fill" size={28} color="#94A3B8" />
          </Pressable>

          <View style={styles.modalHeroIcon}>
            <IconSymbol name={isScanner ? "camera.fill" : "plus.circle.fill"} size={30} color="#FFFFFF" />
            <View style={styles.modalStarBadge}>
              <IconSymbol name="star.fill" size={12} color="#92400E" />
            </View>
          </View>
          <Text style={styles.modalTitle}>Passez à PhytoCheck Premium</Text>
          <Text style={styles.modalSubtitle}>
            {isScanner
              ? "Identifiez un produit à partir de son étiquette en quelques secondes."
              : "Photographiez plusieurs produits et préparez leur ajout au stock en une seule fois."}
          </Text>

          <View style={styles.benefitList}>
            <View style={styles.benefitRow}>
              <IconSymbol name="checkmark.circle.fill" size={20} color="#16A34A" />
              <Text style={styles.benefitText}>Recherches illimitées</Text>
            </View>
            <View style={styles.benefitRow}>
              <IconSymbol name="checkmark.circle.fill" size={20} color="#16A34A" />
              <Text style={styles.benefitText}>Reconnaissance photo et ajout multiple</Text>
            </View>
            <View style={styles.benefitRow}>
              <IconSymbol name="checkmark.circle.fill" size={20} color="#16A34A" />
              <Text style={styles.benefitText}>Stock illimité, filtres et alertes</Text>
            </View>
          </View>

          <View style={styles.priceRow}>
            <View style={styles.priceCard}>
              <Text style={styles.priceCaption}>Mensuel</Text>
              <Text style={styles.priceValue}>{monthlyLabel}</Text>
            </View>
            <View style={[styles.priceCard, styles.priceCardFeatured]}>
              <Text style={styles.savingsLabel}>Le plus choisi</Text>
              <Text style={styles.priceCaption}>Annuel</Text>
              <Text style={styles.priceValue}>{yearlyLabel}</Text>
            </View>
          </View>

          <Pressable
            style={({ pressed }) => [styles.modalPrimaryButton, pressed && { opacity: 0.85 }]}
            onPress={onDiscover}
          >
            <Text style={styles.modalPrimaryButtonText}>Découvrir Premium</Text>
          </Pressable>
          <Text style={styles.freePlanNote}>
            L’offre Gratuite reste disponible indéfiniment avec 50 recherches par mois.
          </Text>
          <Pressable onPress={onClose} hitSlop={12}>
            <Text style={styles.modalLater}>Plus tard</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

export default function HomeScreen() {
  const router = useRouter();
  const { isPremium } = useApp();
  const { products, updateDate } = useData();
  const { monthlyPrice, yearlyPrice } = useIAPContext();
  const [premiumPrompt, setPremiumPrompt] = useState<PremiumPrompt | null>(null);

  const handlePremiumFeaturePress = (feature: PremiumPrompt) => {
    if (isPremium) {
      router.push(feature === "scanner" ? "/scan" : "/inventory-scan" as any);
      return;
    }
    setPremiumPrompt(feature);
  };

  return (
    <ScreenContainer containerClassName="" style={{ backgroundColor: '#0a7ea5' }}>
      <ScrollView
        contentContainerStyle={{ flexGrow: 1 }}
        showsVerticalScrollIndicator={false}
      >
        {/* Header */}
        <View style={styles.header}>
          <Text style={styles.headerTitle}>PhytoCheck</Text>
          <Text style={styles.headerSubtitle}>
            Vérifiez l'homologation de vos produits
          </Text>
          <Image
            source={require("@/assets/images/header-illustration.jpg")}
            style={styles.headerImage}
            resizeMode="contain"
          />
        </View>

        {/* Content */}
        <View style={styles.content}>
          {/* Manual search button */}
          <Pressable
            style={({ pressed }) => [
              styles.actionButton,
              { backgroundColor: "#16a34a" },
              pressed && { opacity: 0.85, transform: [{ scale: 0.97 }] },
            ]}
            onPress={() => router.push("/search")}
          >
            <IconSymbol name="magnifyingglass" size={24} color="#FFFFFF" />
            <Text style={styles.actionButtonText}>Recherche manuelle</Text>
          </Pressable>

          {/* Scanner button */}
          <Pressable
            style={({ pressed }) => [
              styles.actionButton,
              { backgroundColor: "#0a7ea5" },
              pressed && { opacity: 0.85, transform: [{ scale: 0.97 }] },
            ]}
            onPress={() => handlePremiumFeaturePress("scanner")}
            accessibilityRole="button"
            accessibilityLabel="Scanner un produit, fonctionnalité Premium"
            accessibilityHint={
              isPremium
                ? "Ouvre la reconnaissance d’étiquette"
                : "Affiche les informations sur l’offre Premium"
            }
          >
            <IconSymbol name="camera.fill" size={24} color="#FFFFFF" />
            <View style={styles.actionButtonLabelGroup}>
              <Text style={styles.actionButtonText}>Scanner un produit</Text>
              {!isPremium && (
                <View style={styles.premiumBadge}>
                  <IconSymbol name="lock.fill" size={12} color="#92400E" />
                  <Text style={styles.premiumBadgeText}>PREMIUM</Text>
                </View>
              )}
            </View>
          </Pressable>

          {/* Multi-product stock scan button */}
          <Pressable
            style={({ pressed }) => [
              styles.actionButton,
              { backgroundColor: "#2563EB" },
              pressed && { opacity: 0.85, transform: [{ scale: 0.97 }] },
            ]}
            onPress={() => handlePremiumFeaturePress("multiple")}
            accessibilityRole="button"
            accessibilityLabel="Ajout multiple au stock"
            accessibilityHint="Photographie plusieurs bidons et prépare leur ajout au stock"
          >
            <IconSymbol name="plus.circle.fill" size={24} color="#FFFFFF" />
            <View style={styles.actionButtonLabelGroup}>
              <Text style={styles.actionButtonText}>Ajout multiple</Text>
              {!isPremium && (
                <View style={styles.premiumBadge}>
                  <IconSymbol name="lock.fill" size={12} color="#92400E" />
                  <Text style={styles.premiumBadgeText}>PREMIUM</Text>
                </View>
              )}
            </View>
          </Pressable>

          {/* Stock button */}
          <Pressable
            style={({ pressed }) => [
              styles.actionButton,
              { backgroundColor: "#F4830B" },
              pressed && { opacity: 0.85, transform: [{ scale: 0.97 }] },
            ]}
            onPress={() => router.push("/stock")}
          >
            <IconSymbol name="archivebox.fill" size={24} color="#FFFFFF" />
            <Text style={styles.actionButtonText}>Gestion du stock</Text>
          </Pressable>

          {/* Database info card */}
          <View style={styles.infoCard}>
            <Text style={styles.infoCardTitle}>BASE DE DONNÉES E-PHY</Text>
            <Text style={styles.infoCardDate}>
              Mise à jour le {updateDate}
            </Text>
            <Text style={styles.infoCardCount}>
              {products.length.toLocaleString("fr-FR")} produits référencés
            </Text>
          </View>
        </View>
      </ScrollView>
      <PremiumUpgradeModal
        visible={premiumPrompt !== null}
        prompt={premiumPrompt}
        monthlyPrice={monthlyPrice}
        yearlyPrice={yearlyPrice}
        onClose={() => setPremiumPrompt(null)}
        onDiscover={() => {
          setPremiumPrompt(null);
          router.push("/premium" as any);
        }}
      />
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  header: {
    backgroundColor: "#0a7ea5",
    paddingHorizontal: 24,
    paddingTop: 12,
    paddingBottom: 16,
    flexDirection: "column",
    alignItems: "flex-start",
    overflow: "hidden",
  },
  headerTitle: {
    fontSize: 28,
    fontWeight: "bold",
    color: "#FFFFFF",
    marginBottom: 4,
  },
  headerSubtitle: {
    fontSize: 14,
    color: "rgba(255,255,255,0.85)",
    lineHeight: 20,
    marginBottom: 12,
  },
  headerImage: {
    width: "100%",
    height: 160,
    alignSelf: "center",
  },
  content: {
    flex: 1,
    backgroundColor: "#F5F5F5",
    paddingHorizontal: 20,
    paddingTop: 24,
    paddingBottom: 32,
    gap: 16,
  },
  actionButton: {
    backgroundColor: "#0a7ea5",
    borderRadius: 16,
    paddingVertical: 24,
    paddingHorizontal: 24,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 12,
  },
  actionButtonText: {
    fontSize: 20,
    fontWeight: "600",
    color: "#FFFFFF",
  },
  actionButtonLabelGroup: {
    alignItems: "center",
    gap: 4,
  },
  premiumBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    backgroundColor: "#FDE68A",
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  premiumBadgeText: {
    color: "#92400E",
    fontSize: 10,
    fontWeight: "800",
    letterSpacing: 0.5,
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: "rgba(15, 23, 42, 0.62)",
    alignItems: "center",
    justifyContent: "center",
    padding: 20,
  },
  premiumModal: {
    width: "100%",
    maxWidth: 430,
    backgroundColor: "#FFFFFF",
    borderRadius: 26,
    padding: 24,
    alignItems: "center",
    shadowColor: "#000000",
    shadowOpacity: 0.2,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 8 },
    elevation: 10,
  },
  modalClose: {
    position: "absolute",
    top: 14,
    right: 14,
    zIndex: 2,
  },
  modalHeroIcon: {
    width: 68,
    height: 68,
    borderRadius: 34,
    backgroundColor: "#0A7EA5",
    alignItems: "center",
    justifyContent: "center",
    marginTop: 4,
    marginBottom: 14,
  },
  modalStarBadge: {
    position: "absolute",
    right: -4,
    bottom: -2,
    width: 25,
    height: 25,
    borderRadius: 13,
    backgroundColor: "#FDE68A",
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 2,
    borderColor: "#FFFFFF",
  },
  modalTitle: {
    color: "#0F172A",
    fontSize: 22,
    fontWeight: "800",
    textAlign: "center",
    marginBottom: 8,
  },
  modalSubtitle: {
    color: "#475569",
    fontSize: 15,
    lineHeight: 22,
    textAlign: "center",
    marginBottom: 18,
  },
  benefitList: {
    width: "100%",
    gap: 10,
    marginBottom: 18,
  },
  benefitRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  benefitText: {
    color: "#1E293B",
    fontSize: 14,
    fontWeight: "600",
    flex: 1,
  },
  priceRow: {
    width: "100%",
    flexDirection: "row",
    gap: 10,
    marginBottom: 18,
  },
  priceCard: {
    flex: 1,
    minHeight: 72,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: "#CBD5E1",
    padding: 10,
    justifyContent: "center",
  },
  priceCardFeatured: {
    borderColor: "#0A7EA5",
    backgroundColor: "#EFF6FF",
  },
  priceCaption: {
    color: "#64748B",
    fontSize: 12,
    fontWeight: "600",
  },
  priceValue: {
    color: "#0F172A",
    fontSize: 17,
    fontWeight: "800",
    marginTop: 3,
  },
  savingsLabel: {
    color: "#0A7EA5",
    fontSize: 10,
    fontWeight: "800",
    textTransform: "uppercase",
    marginBottom: 2,
  },
  modalPrimaryButton: {
    width: "100%",
    backgroundColor: "#16A34A",
    borderRadius: 14,
    paddingVertical: 15,
    alignItems: "center",
  },
  modalPrimaryButtonText: {
    color: "#FFFFFF",
    fontSize: 16,
    fontWeight: "800",
  },
  freePlanNote: {
    color: "#64748B",
    fontSize: 11,
    lineHeight: 16,
    textAlign: "center",
    marginTop: 12,
  },
  modalLater: {
    color: "#64748B",
    fontSize: 14,
    fontWeight: "600",
    paddingTop: 12,
  },
  infoCard: {
    backgroundColor: "#FFFFFF",
    borderRadius: 16,
    padding: 20,
    marginTop: 8,
  },
  infoCardTitle: {
    fontSize: 14,
    fontWeight: "bold",
    color: "#0a7ea5",
    letterSpacing: 0.5,
    marginBottom: 8,
  },
  infoCardDate: {
    fontSize: 18,
    fontWeight: "600",
    color: "#1A1A1A",
    marginBottom: 4,
  },
  infoCardCount: {
    fontSize: 14,
    color: "#687076",
  },
});
