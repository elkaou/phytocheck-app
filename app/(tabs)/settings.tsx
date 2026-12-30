import MaterialIcons from "@expo/vector-icons/MaterialIcons";
import { useFocusEffect, useRouter, type Href } from "expo-router";
import { useCallback, useState, type ComponentProps } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";

import { ScreenContainer } from "@/components/screen-container";
import { useApp } from "@/lib/app-context";
import type { DeadlineNotificationSettings } from "@/lib/deadline-notifications";
import { loadNotificationSettings } from "@/lib/deadline-notifications-service";
import { loadFarmCultures } from "@/lib/farm-cultures";
import { useIAPContext } from "@/lib/iap-context";
import { describeFarmCultures, describeNotifications, describeSharedStock, describeSubscription } from "@/lib/settings-summary";
import { useSharedStock } from "@/lib/shared-stock-context";

type RowProps = {
  icon: ComponentProps<typeof MaterialIcons>["name"];
  title: string;
  subtitle?: string;
  href: Href;
  premiumBadge?: boolean;
  first?: boolean;
};

function SettingsRow({ icon, title, subtitle, href, premiumBadge, first }: RowProps) {
  const router = useRouter();
  return (
    <Pressable
      style={({ pressed }) => [styles.row, !first && styles.rowSeparator, pressed && { opacity: 0.6 }]}
      onPress={() => router.push(href)}
      accessibilityRole="button"
      accessibilityLabel={[title, premiumBadge && "fonction Premium", subtitle].filter(Boolean).join(", ")}
    >
      <MaterialIcons name={icon} size={24} color="#0a7ea5" />
      <View style={styles.rowContent}>
        <Text style={styles.rowTitle}>{title}</Text>
        {premiumBadge ? (
          <View style={styles.premiumBadge}>
            <Text style={styles.premiumBadgeText}>PREMIUM</Text>
          </View>
        ) : null}
        {subtitle ? <Text style={styles.rowSubtitle}>{subtitle}</Text> : null}
      </View>
      <MaterialIcons name="chevron-right" size={24} color="#0a7ea5" />
    </Pressable>
  );
}

export default function SettingsScreen() {
  const router = useRouter();
  const { isPremium: appIsPremium } = useApp();
  const { isPremium: iapIsPremium, subscriptionType } = useIAPContext();
  const isPremium = appIsPremium || iapIsPremium;
  const { shared } = useSharedStock();
  const [cultures, setCultures] = useState<string[]>([]);
  const [notifications, setNotifications] = useState<DeadlineNotificationSettings | null>(null);

  // Les valeurs affichées changent dans les pages ouvertes depuis cet écran.
  useFocusEffect(
    useCallback(() => {
      let active = true;
      void loadFarmCultures().then((value) => active && setCultures(value)).catch(() => {});
      void loadNotificationSettings().then((value) => active && setNotifications(value)).catch(() => {});
      return () => {
        active = false;
      };
    }, []),
  );

  return (
    <ScreenContainer containerClassName="bg-primary">
      <View style={styles.header}>
        <Text style={styles.headerTitle}>Réglages</Text>
        <Text style={styles.headerSubtitle}>Votre exploitation et votre abonnement</Text>
      </View>

      <ScrollView style={styles.scrollView} contentContainerStyle={styles.content}>
        {!isPremium ? (
          <Pressable
            style={({ pressed }) => [styles.upgradeCard, pressed && { opacity: 0.8 }]}
            onPress={() => router.push("/premium")}
            accessibilityRole="button"
          >
            <MaterialIcons name="star" size={28} color="#C2410C" />
            <View style={styles.rowContent}>
              <Text style={styles.rowTitle}>Passer à Premium</Text>
              <Text style={[styles.rowSubtitle, styles.upgradeSubtitle]}>
                Recherches illimitées, photo, notifications, stock partagé
              </Text>
            </View>
            <MaterialIcons name="chevron-right" size={24} color="#92400E" />
          </Pressable>
        ) : null}

        <Text style={styles.sectionTitle}>Mon exploitation</Text>
        <View style={styles.card}>
          <SettingsRow first icon="eco" title="Cultures" subtitle={describeFarmCultures(cultures)} href="/farm-cultures" />
          <SettingsRow
            icon="group"
            title="Stock partagé"
            subtitle={describeSharedStock(shared, isPremium)}
            href="/shared-stock"
          />
          <SettingsRow icon="file-upload" title="Importer un stock" subtitle="Fichier CSV ou Excel" href="/import-stock" />
        </View>

        <Text style={styles.sectionTitle}>Alertes</Text>
        <View style={styles.card}>
          <SettingsRow
            first
            icon="notifications-active"
            title="Notifications d’échéance"
            subtitle={describeNotifications(isPremium, notifications)}
            premiumBadge={!isPremium}
            href="/deadline-notifications"
          />
        </View>

        {isPremium ? (
          <>
            <Text style={styles.sectionTitle}>Abonnement</Text>
            <View style={styles.card}>
              <SettingsRow
                first
                icon="star"
                title="Premium actif"
                subtitle={describeSubscription(subscriptionType)}
                href="/premium"
              />
            </View>
          </>
        ) : null}

        <Text style={styles.sectionTitle}>Informations</Text>
        <View style={styles.card}>
          <SettingsRow
            first
            icon="info"
            title="À propos"
            subtitle="Version, sources officielles, mise à jour des données"
            href="/about"
          />
          <SettingsRow icon="description" title="Politique de confidentialité" href="/privacy-policy" />
          <SettingsRow icon="description" title="Conditions d’utilisation" href="/terms-of-service" />
        </View>
      </ScrollView>
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  header: { backgroundColor: "#0a7ea5", paddingHorizontal: 24, paddingTop: 8, paddingBottom: 24 },
  headerTitle: { fontSize: 30, fontWeight: "bold", color: "#FFFFFF", marginBottom: 6 },
  headerSubtitle: { fontSize: 16, color: "rgba(255,255,255,0.85)", lineHeight: 22 },
  scrollView: { flex: 1, backgroundColor: "#F5F5F5" },
  content: { padding: 20, paddingBottom: 32 },
  sectionTitle: { fontSize: 14, fontWeight: "600", color: "#4F5B62", marginBottom: 8, marginLeft: 4 },
  card: { backgroundColor: "#FFFFFF", borderRadius: 16, marginBottom: 20 },
  row: { flexDirection: "row", alignItems: "center", gap: 14, minHeight: 60, paddingHorizontal: 16, paddingVertical: 12 },
  rowSeparator: { borderTopWidth: 1, borderTopColor: "#E8ECEE" },
  rowContent: { flex: 1 },
  rowTitle: { fontSize: 16, fontWeight: "600", color: "#11181C" },
  rowSubtitle: { fontSize: 14, lineHeight: 20, color: "#56636A", marginTop: 2 },
  premiumBadge: {
    alignSelf: "flex-start",
    backgroundColor: "#FDE68A",
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 3,
    marginVertical: 4,
  },
  premiumBadgeText: { color: "#92400E", fontSize: 10, fontWeight: "800", letterSpacing: 0.5 },
  upgradeCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    backgroundColor: "#FFF1D6",
    borderRadius: 16,
    padding: 16,
    marginBottom: 20,
  },
  upgradeSubtitle: { color: "#6B4A16" },
});
