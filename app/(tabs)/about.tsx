import {
  ScrollView,
  Text,
  View,
  Pressable,
  TouchableOpacity,
  StyleSheet,
  ActivityIndicator,
  Alert,
  Linking,
} from "react-native";
import { useRouter } from "expo-router";
import Constants from "expo-constants";
import MaterialIcons from "@expo/vector-icons/MaterialIcons";
import { useState } from "react";
import { ScreenContainer } from "@/components/screen-container";
import { IconSymbol } from "@/components/ui/icon-symbol";
import { useData } from "@/lib/data-context";
import {
  clearDataCache,
  checkAndUpdateInBackground,
} from "@/lib/data-update-service";

export default function AboutScreen() {
  const router = useRouter();
  const { products, updateDate } = useData();
  const appVersion = Constants.expoConfig?.version ?? "1.0.0";
  const [checking, setChecking] = useState(false);
  const [checkStatus, setCheckStatus] = useState<
    "idle" | "uptodate" | "updated"
  >("idle");

  const openOfficialSource = async (url: string) => {
    try {
      await Linking.openURL(url);
    } catch {
      Alert.alert(
        "Lien indisponible",
        "La source officielle ne peut pas être ouverte pour le moment. Vérifiez votre connexion internet.",
      );
    }
  };

  const handleCheckUpdate = async () => {
    if (checking) return;
    setChecking(true);
    setCheckStatus("idle");
    let updated = false;
    try {
      // Vider le cache de vérification pour forcer la re-vérification
      await clearDataCache();
      // Lancer la vérification avec timeout
      await new Promise<void>((resolve) => {
        checkAndUpdateInBackground((manifest) => {
          updated = true;
          setCheckStatus("updated");
          Alert.alert(
            "Mise à jour appliquée",
            `Nouvelles données téléchargées (${manifest.products_count?.toLocaleString("fr-FR") ?? "?"} produits). Relancez l'application pour voir les changements.`,
            [{ text: "OK" }],
          );
          resolve();
        });
        // Timeout de 15s pour détecter l'absence de mise à jour
        setTimeout(resolve, 15000);
      });
      if (!updated) {
        setCheckStatus("uptodate");
      }
    } catch {
      Alert.alert(
        "Erreur",
        "Impossible de vérifier les mises à jour. Vérifiez votre connexion internet.",
      );
      setCheckStatus("idle");
    } finally {
      setChecking(false);
    }
  };

  return (
    <ScreenContainer containerClassName="bg-primary">
      {/* Header */}
      <View style={styles.header}>
        <Text style={styles.headerTitle}>À propos</Text>
        <Text style={styles.headerSubtitle}>
          PhytoCheck - Vérifiez l'homologation de vos produits
        </Text>
      </View>

      <View style={styles.content}>
        <ScrollView
          contentContainerStyle={{ flexGrow: 1, paddingBottom: 32 }}
          showsVerticalScrollIndicator={false}
        >
          {/* Version card */}
          <View style={styles.card}>
            <Text style={styles.cardLabel}>VERSION</Text>
            <Text style={styles.versionText}>Version {appVersion}</Text>
          </View>

          <Pressable
            style={({ pressed }) => [
              styles.farmCulturesShortcut,
              pressed && { opacity: 0.85, transform: [{ scale: 0.98 }] },
            ]}
            onPress={() => router.push({ pathname: "/farm-cultures" })}
            accessibilityRole="button"
            accessibilityLabel="Configurer les cultures de l’exploitation"
            accessibilityHint="Ouvre la page Quelles cultures pratiquez-vous ?"
          >
            <MaterialIcons name="agriculture" size={24} color="#166534" />
            <View style={styles.farmCulturesShortcutContent}>
              <Text style={styles.farmCulturesShortcutTitle}>
                Cultures de l’exploitation
              </Text>
              <Text style={styles.farmCulturesShortcutText}>
                Quelles cultures pratiquez-vous ?
              </Text>
            </View>
            <MaterialIcons name="chevron-right" size={24} color="#166534" />
          </Pressable>

          <Pressable
            style={({ pressed }) => [
              styles.farmCulturesShortcut,
              styles.notificationsShortcut,
              pressed && { opacity: 0.85, transform: [{ scale: 0.98 }] },
            ]}
            onPress={() => router.push("/deadline-notifications")}
            accessibilityRole="button"
            accessibilityLabel="Régler les notifications d’échéance, fonctionnalité Premium"
          >
            <MaterialIcons name="notifications-active" size={24} color="#075985" />
            <View style={styles.farmCulturesShortcutContent}>
              <Text style={[styles.farmCulturesShortcutTitle, { color: "#075985" }]}>
                Notifications d’échéance (Premium)
              </Text>
              <Text style={[styles.farmCulturesShortcutText, { color: "#0369A1" }]}>
                Choisir quand être prévenu
              </Text>
            </View>
            <MaterialIcons name="chevron-right" size={24} color="#075985" />
          </Pressable>

          {/* Legal documents */}
          <Text style={styles.sectionTitle}>DOCUMENTS LÉGAUX</Text>

          <Pressable
            style={({ pressed }) => [
              styles.legalButton,
              pressed && { opacity: 0.85, transform: [{ scale: 0.97 }] },
            ]}
            onPress={() => router.push("/privacy-policy")}
          >
            <IconSymbol name="doc.text.fill" size={20} color="#FFFFFF" />
            <Text style={styles.legalButtonText}>
              Politique de Confidentialité
            </Text>
          </Pressable>

          <Pressable
            style={({ pressed }) => [
              styles.legalButton,
              pressed && { opacity: 0.85, transform: [{ scale: 0.97 }] },
            ]}
            onPress={() => router.push("/terms-of-service")}
          >
            <IconSymbol name="doc.text.fill" size={20} color="#FFFFFF" />
            <Text style={styles.legalButtonText}>Conditions d'Utilisation</Text>
          </Pressable>

          {/* Regulatory data sources */}
          <View style={[styles.card, { marginTop: 24 }]}>
            <Text style={styles.dbTitle}>
              Sources de données réglementaires
            </Text>
            <Text style={styles.dbText}>
              Les données sur les produits, leurs autorisations, usages et
              phrases de risque proviennent du catalogue public E‑Phy de
              l&apos;Anses, mis à jour le {updateDate}.
            </Text>
            <Text style={styles.dbText}>
              {products.length.toLocaleString("fr-FR")} produits phytosanitaires
              référencés.
            </Text>
            <Text style={[styles.dbText, { marginTop: 12 }]}>
              Les autorisations d&apos;urgence d&apos;une durée maximale de 120
              jours (article 53) proviennent de la page officielle du ministère
              de l&apos;Agriculture et de la Souveraineté alimentaire. Elles
              sont affichées séparément des autorisations E‑Phy.
            </Text>
            <Text style={[styles.disclaimerText, { marginTop: 14 }]}>
              PhytoCheck est une application indépendante. Elle n&apos;est pas
              affiliée au gouvernement français, à l&apos;Anses ni au ministère
              de l&apos;Agriculture. Elle reproduit et organise des informations
              publiques à titre informatif et ne remplace pas les décisions
              officielles, les étiquettes ou les conditions d&apos;emploi.
            </Text>

            <Text style={[styles.sourceHeading, { marginTop: 14 }]}>
              Consulter les sources officielles
            </Text>
            <Pressable
              style={({ pressed }) => [
                styles.sourceLink,
                pressed && { opacity: 0.65 },
              ]}
              onPress={() =>
                void openOfficialSource("https://ephy.anses.fr/")
              }
              accessibilityRole="link"
              accessibilityLabel="Ouvrir le catalogue officiel E-Phy de l’Anses"
            >
              <MaterialIcons name="open-in-new" size={17} color="#075985" />
              <Text style={styles.sourceLinkText}>
                Catalogue officiel E‑Phy — ephy.anses.fr
              </Text>
            </Pressable>
            <Pressable
              style={({ pressed }) => [
                styles.sourceLink,
                pressed && { opacity: 0.65 },
              ]}
              onPress={() =>
                void openOfficialSource(
                  "https://agriculture.gouv.fr/produits-phytopharmaceutiques-autorisations-de-mise-sur-le-marche-dune-duree-maximale-de-120-jours",
                )
              }
              accessibilityRole="link"
              accessibilityLabel="Ouvrir la page officielle du ministère sur les autorisations de 120 jours"
            >
              <MaterialIcons name="open-in-new" size={17} color="#075985" />
              <Text style={styles.sourceLinkText}>
                Ministère — autorisations Article 53 de 120 jours
              </Text>
            </Pressable>

            {/* Bouton vérification mise à jour */}
            <TouchableOpacity
              style={[
                styles.updateButton,
                checking && styles.updateButtonDisabled,
              ]}
              onPress={handleCheckUpdate}
              disabled={checking}
              activeOpacity={0.75}
            >
              {checking ? (
                <>
                  <ActivityIndicator size="small" color="#0a7ea5" />
                  <Text style={styles.updateButtonText}>
                    Vérification en cours...
                  </Text>
                </>
              ) : checkStatus === "uptodate" ? (
                <>
                  <IconSymbol
                    name="checkmark.circle.fill"
                    size={18}
                    color="#22C55E"
                  />
                  <Text style={[styles.updateButtonText, { color: "#22C55E" }]}>
                    Données à jour
                  </Text>
                </>
              ) : checkStatus === "updated" ? (
                <>
                  <IconSymbol
                    name="checkmark.circle.fill"
                    size={18}
                    color="#22C55E"
                  />
                  <Text style={[styles.updateButtonText, { color: "#22C55E" }]}>
                    Mise à jour appliquée
                  </Text>
                </>
              ) : (
                <>
                  <IconSymbol
                    name="arrow.clockwise"
                    size={18}
                    color="#0a7ea5"
                  />
                  <Text style={styles.updateButtonText}>
                    Vérifier les mises à jour
                  </Text>
                </>
              )}
            </TouchableOpacity>
          </View>

          {/* Credits */}
          <View style={[styles.card, { marginTop: 16 }]}>
            <Text style={styles.dbTitle}>Crédits</Text>
            <Text style={styles.dbText}>
              PhytoCheck est une application indépendante destinée aux
              professionnels et particuliers souhaitant vérifier le statut
              d'homologation de leurs produits phytosanitaires.
            </Text>
            <Text style={[styles.dbText, { marginTop: 8 }]}>
              Sources réglementaires : catalogue E‑Phy de l&apos;Anses et page
              des autorisations d&apos;urgence du ministère de
              l&apos;Agriculture et de la Souveraineté alimentaire.
            </Text>
          </View>
        </ScrollView>
      </View>
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  header: {
    backgroundColor: "#0a7ea5",
    paddingHorizontal: 24,
    paddingTop: 8,
    paddingBottom: 24,
  },
  headerTitle: {
    fontSize: 30,
    fontWeight: "bold",
    color: "#FFFFFF",
    marginBottom: 6,
  },
  headerSubtitle: {
    fontSize: 16,
    color: "rgba(255,255,255,0.85)",
    lineHeight: 22,
  },
  content: {
    flex: 1,
    backgroundColor: "#F5F5F5",
    paddingHorizontal: 20,
    paddingTop: 20,
  },
  card: {
    backgroundColor: "#FFFFFF",
    borderRadius: 16,
    padding: 20,
  },
  cardLabel: {
    fontSize: 13,
    fontWeight: "600",
    color: "#687076",
    letterSpacing: 0.5,
    marginBottom: 6,
  },
  versionText: {
    fontSize: 26,
    fontWeight: "bold",
    color: "#1A1A1A",
  },
  farmCulturesShortcut: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    marginTop: 14,
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderRadius: 14,
    backgroundColor: "#DCFCE7",
    borderWidth: 1,
    borderColor: "#86EFAC",
  },
  notificationsShortcut: {
    backgroundColor: "#E0F2FE",
    borderColor: "#7DD3FC",
  },
  farmCulturesShortcutContent: {
    flex: 1,
  },
  farmCulturesShortcutTitle: {
    color: "#166534",
    fontSize: 15,
    fontWeight: "800",
  },
  farmCulturesShortcutText: {
    color: "#15803D",
    fontSize: 13,
    lineHeight: 18,
    marginTop: 2,
  },
  sectionTitle: {
    fontSize: 14,
    fontWeight: "bold",
    color: "#1A1A1A",
    letterSpacing: 0.5,
    marginTop: 24,
    marginBottom: 12,
  },
  legalButton: {
    backgroundColor: "#0a7ea5",
    borderRadius: 12,
    paddingVertical: 16,
    paddingHorizontal: 20,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    marginBottom: 10,
  },
  legalButtonText: {
    fontSize: 16,
    fontWeight: "600",
    color: "#FFFFFF",
  },
  dbTitle: {
    fontSize: 18,
    fontWeight: "bold",
    color: "#1A1A1A",
    marginBottom: 8,
  },
  dbText: {
    fontSize: 15,
    color: "#687076",
    lineHeight: 22,
  },
  sourceText: {
    fontSize: 13,
    color: "#475569",
    fontWeight: "600",
    lineHeight: 20,
  },
  disclaimerText: {
    fontSize: 13,
    color: "#334155",
    lineHeight: 19,
    backgroundColor: "#FFF7ED",
    borderLeftWidth: 3,
    borderLeftColor: "#F59E0B",
    padding: 10,
  },
  sourceHeading: {
    fontSize: 14,
    color: "#1A1A1A",
    fontWeight: "700",
    lineHeight: 20,
  },
  sourceLink: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    paddingVertical: 9,
  },
  sourceLinkText: {
    flex: 1,
    color: "#075985",
    fontSize: 14,
    fontWeight: "700",
    lineHeight: 20,
    textDecorationLine: "underline",
  },
  updateButton: {
    marginTop: 16,
    borderWidth: 1.5,
    borderColor: "#0a7ea5",
    borderRadius: 10,
    paddingVertical: 12,
    paddingHorizontal: 16,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    backgroundColor: "#F0F9FF",
  },
  updateButtonDisabled: {
    borderColor: "#CBD5E1",
    backgroundColor: "#F8FAFC",
  },
  updateButtonText: {
    fontSize: 15,
    fontWeight: "600",
    color: "#0a7ea5",
  },
});
