import MaterialIcons from "@expo/vector-icons/MaterialIcons";
import { useRouter } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, AppState, Linking, Pressable, ScrollView, StyleSheet, Switch, Text, View } from "react-native";

import { ScreenContainer } from "@/components/screen-container";
import { useApp } from "@/lib/app-context";
import { useData } from "@/lib/data-context";
import {
  NOTIFICATION_DELAYS,
  type DeadlineNotificationSettings,
  type NotificationDelay,
} from "@/lib/deadline-notifications";
import {
  loadNotificationSettings,
  requestNotificationPermission,
  saveNotificationSettings,
  syncDeadlineNotifications,
  type NotificationSyncResult,
} from "@/lib/deadline-notifications-service";

function formatFireDate(fireAt: number): string {
  return new Date(fireAt).toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric" });
}

export default function DeadlineNotificationsScreen() {
  const router = useRouter();
  const { isPremium, stock } = useApp();
  const { products, usages } = useData();
  const [settings, setSettings] = useState<DeadlineNotificationSettings | null>(null);
  const [result, setResult] = useState<NotificationSyncResult | null>(null);
  const [error, setError] = useState(false);

  const sync = useCallback(async () => {
    try {
      setResult(await syncDeadlineNotifications(products, usages));
      setError(false);
    } catch (cause) {
      console.warn("Notifications d’échéance impossibles à programmer:", cause);
      setError(true);
    }
  }, [products, usages]);

  useEffect(() => {
    void loadNotificationSettings().then(setSettings);
  }, []);

  useEffect(() => {
    void sync();
    // Au retour des réglages du téléphone, l'autorisation a pu changer.
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") void sync();
    });
    return () => subscription.remove();
  }, [sync, isPremium, stock]);

  const applySettings = async (next: DeadlineNotificationSettings) => {
    const previous = settings;
    setSettings(next);
    try {
      await saveNotificationSettings(next);
      if (next.enabled && !previous?.enabled) await requestNotificationPermission();
    } catch {
      setSettings(previous);
      setError(true);
      return;
    }
    await sync();
  };

  const next = result?.status === "scheduled" ? result.notifications[0] : undefined;
  const count = result?.status === "scheduled" ? result.notifications.length : 0;

  return (
    <ScreenContainer edges={["top", "left", "right", "bottom"]}>
      <View style={styles.header}>
        <Pressable
          onPress={() => router.back()}
          style={({ pressed }) => [styles.backButton, pressed && { opacity: 0.65 }]}
          accessibilityRole="button"
          accessibilityLabel="Retour"
        >
          <MaterialIcons name="arrow-back" size={25} color="#FFFFFF" />
        </Pressable>
        <Text style={styles.headerTitle}>Notifications d’échéance</Text>
        <View style={styles.backButton} />
      </View>

      <ScrollView style={styles.scrollView} contentContainerStyle={styles.content}>
        <Text style={styles.introText}>
          Soyez prévenu sur votre téléphone avant la fin d’utilisation des produits de votre stock, même
          lorsque PhytoCheck est fermé.
        </Text>

        {!isPremium ? (
          <View style={styles.card}>
            <Text style={styles.cardTitle}>🔒 Fonction Premium</Text>
            <Text style={styles.cardText}>
              Les notifications et le choix du délai sont réservés aux abonnés Premium.
            </Text>
            <Pressable
              style={({ pressed }) => [styles.primaryButton, pressed && { opacity: 0.8 }]}
              onPress={() => router.navigate("/premium")}
              accessibilityRole="button"
            >
              <Text style={styles.primaryButtonText}>Découvrir Premium</Text>
            </Pressable>
          </View>
        ) : !settings ? (
          <ActivityIndicator color="#0a7ea4" />
        ) : (
          <>
            <View style={[styles.card, styles.switchRow]}>
              <Text style={[styles.cardTitle, { flex: 1 }]}>Recevoir les notifications</Text>
              <Switch
                value={settings.enabled}
                onValueChange={(enabled) => void applySettings({ ...settings, enabled })}
                trackColor={{ false: "#CBD5E1", true: "#0a7ea4" }}
                thumbColor="#FFFFFF"
                accessibilityLabel="Recevoir les notifications d’échéance"
              />
            </View>

            {settings.enabled ? (
              <View style={styles.card}>
                <Text style={styles.cardTitle}>Me prévenir</Text>
                <View accessibilityRole="radiogroup">
                  {NOTIFICATION_DELAYS.map((delay: NotificationDelay) => {
                    const selected = settings.delayDays === delay;
                    return (
                      <Pressable
                        key={delay}
                        style={({ pressed }) => [styles.delayRow, pressed && { opacity: 0.65 }]}
                        onPress={() => void applySettings({ ...settings, delayDays: delay })}
                        accessibilityRole="radio"
                        accessibilityState={{ checked: selected }}
                      >
                        <MaterialIcons
                          name={selected ? "radio-button-checked" : "radio-button-unchecked"}
                          size={24}
                          color={selected ? "#0a7ea4" : "#687076"}
                        />
                        <Text style={styles.delayText}>{delay} jours avant</Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>
            ) : null}

            {settings.enabled && result?.status === "permission_denied" ? (
              <View style={[styles.card, styles.warningCard]}>
                <Text style={styles.cardTitle}>Notifications bloquées</Text>
                <Text style={styles.cardText}>
                  Votre téléphone n’autorise pas PhytoCheck à envoyer des notifications. Autorisez-les dans
                  les réglages pour être prévenu.
                </Text>
                <Pressable
                  style={({ pressed }) => [styles.primaryButton, pressed && { opacity: 0.8 }]}
                  onPress={() => void Linking.openSettings()}
                  accessibilityRole="button"
                >
                  <Text style={styles.primaryButtonText}>Ouvrir les réglages</Text>
                </Pressable>
              </View>
            ) : null}

            {settings.enabled && result?.status === "scheduled" ? (
              <View style={styles.card}>
                <Text style={styles.cardTitle}>
                  {count === 0 ? "Aucune notification à prévoir" : `${count} notification${count > 1 ? "s" : ""} prévue${count > 1 ? "s" : ""}`}
                </Text>
                <Text style={styles.cardText}>
                  {next
                    ? `Prochaine le ${formatFireDate(next.fireAt)} :\n${next.body}`
                    : "Aucune nouvelle notification n’est à programmer pour les produits de votre stock. Vous n’avez rien à faire."}
                </Text>
              </View>
            ) : null}
          </>
        )}

        {error ? (
          <Text style={styles.errorText} accessibilityRole="alert">
            Les notifications n’ont pas pu être mises à jour. Réessayez dans un instant.
          </Text>
        ) : null}

        <Text style={styles.noteText}>
          Les dates proviennent des données E‑Phy enregistrées dans l’application. Ouvrez PhytoCheck
          régulièrement pour prendre en compte les nouvelles décisions. L’absence de notification ne garantit
          pas qu’un produit est utilisable : vérifiez toujours les sources officielles et l’étiquette.
        </Text>
      </ScrollView>
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 12,
    paddingVertical: 12,
    backgroundColor: "#0a7ea4",
  },
  backButton: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  headerTitle: { flex: 1, color: "#FFFFFF", fontSize: 19, fontWeight: "800", textAlign: "center" },
  scrollView: { flex: 1, backgroundColor: "#F8FAFC" },
  content: { padding: 20, gap: 16 },
  introText: { color: "#475569", fontSize: 15, lineHeight: 22 },
  card: {
    backgroundColor: "#FFFFFF",
    borderRadius: 14,
    borderWidth: 1,
    borderColor: "#E2E8F0",
    padding: 16,
    gap: 8,
  },
  warningCard: { backgroundColor: "#FFFBEB", borderColor: "#FCD34D" },
  switchRow: { flexDirection: "row", alignItems: "center" },
  cardTitle: { color: "#11181C", fontSize: 16, fontWeight: "700" },
  cardText: { color: "#475569", fontSize: 14, lineHeight: 21 },
  delayRow: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 46 },
  delayText: { color: "#11181C", fontSize: 16 },
  primaryButton: {
    backgroundColor: "#0a7ea4",
    borderRadius: 12,
    paddingVertical: 14,
    alignItems: "center",
    marginTop: 4,
  },
  primaryButtonText: { color: "#FFFFFF", fontSize: 16, fontWeight: "600" },
  errorText: { color: "#B91C1C", fontSize: 14 },
  noteText: { color: "#64748B", fontSize: 13, lineHeight: 19 },
});
