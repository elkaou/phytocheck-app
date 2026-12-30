import MaterialIcons from "@expo/vector-icons/MaterialIcons";
import { useRouter } from "expo-router";
import { useState, type ReactNode } from "react";
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";

import { BackButton } from "@/components/back-button";
import { InvitationScanner } from "@/components/invitation-scanner";
import { QrCode } from "@/components/qr-code";
import { ScreenContainer } from "@/components/screen-container";
import { SYNC_ICONS } from "@/components/shared-stock-banner";
import { useApp } from "@/lib/app-context";
import { useSharedStock, type LocalStockChoice, type SharedStockActionError } from "@/lib/shared-stock-context";
import { describeSync, formatCode, SHARED_STOCK_ERRORS, toQrContent } from "@/lib/shared-stock-messages";
import type { SharedStockState } from "@/lib/shared-stock-state";
import { MAX_SHARED_STOCK_MEMBERS } from "@/shared/shared-stock";

const showError = (error: SharedStockActionError) => Alert.alert("Action impossible", SHARED_STOCK_ERRORS[error]);

type ButtonProps = {
  label: string;
  onPress: () => void;
  icon?: "qr-code-2" | "qr-code-scanner" | "share";
  secondary?: boolean;
  disabled?: boolean;
  busy?: boolean;
};

function Button({ label, onPress, icon, secondary, disabled, busy }: ButtonProps) {
  const color = secondary ? "#0a7ea5" : "#FFFFFF";
  return (
    <Pressable
      style={({ pressed }) => [
        styles.button,
        secondary && styles.buttonSecondary,
        disabled && styles.buttonDisabled,
        pressed && { opacity: 0.8 },
      ]}
      onPress={onPress}
      disabled={disabled || busy}
      accessibilityRole="button"
      accessibilityState={{ disabled: disabled || busy, busy }}
    >
      {busy ? <ActivityIndicator color={color} /> : icon ? <MaterialIcons name={icon} size={22} color={color} /> : null}
      <Text style={[styles.buttonText, { color }]}>{label}</Text>
    </Pressable>
  );
}

function Field({ label, ...props }: { label: string } & React.ComponentProps<typeof TextInput>) {
  return (
    <View>
      <Text style={styles.fieldLabel}>{label}</Text>
      <TextInput style={styles.input} placeholderTextColor="#6B777D" autoCorrect={false} accessibilityLabel={label} {...props} />
    </View>
  );
}

function StartView() {
  const router = useRouter();
  const { isPremium, stock } = useApp();
  const { create, join, recover } = useSharedStock();
  const [memberName, setMemberName] = useState("");
  const [stockName, setStockName] = useState("");
  const [code, setCode] = useState("");
  const [scanning, setScanning] = useState(false);
  const [busy, setBusy] = useState<"create" | "join" | null>(null);

  const name = memberName.trim();
  const count = stock.length;
  const products = `${count} produit${count > 1 ? "s" : ""}`;

  /** Le stock déjà présent n'est jamais effacé : l'utilisateur choisit. */
  const chooseLocalStock = (then: (choice: LocalStockChoice) => void) => {
    if (count === 0) {
      then("set_aside");
      return;
    }
    Alert.alert(
      "Votre stock actuel",
      `Vous avez déjà ${products} sur ce téléphone.\n\nMettre de côté : votre stock reste enregistré sur ce téléphone et revient quand vous quittez l’équipe.\n\nAjouter à l’équipe : vos produits rejoignent le stock partagé.`,
      [
        { text: "Mettre de côté", onPress: () => then("set_aside") },
        { text: "Ajouter à l’équipe", onPress: () => then("add") },
        { text: "Annuler", style: "cancel" },
      ],
    );
  };

  const runRecover = async (localStock: LocalStockChoice) => {
    setBusy("create");
    const result = await recover(localStock);
    setBusy(null);
    if (!result.ok) showError(result.error);
  };

  const askRecover = () =>
    Alert.alert(
      "Stock partagé déjà créé",
      "Votre abonnement a déjà un stock partagé. Voulez-vous le reprendre sur ce téléphone ? L’autre téléphone du responsable n’y aura plus accès.",
      [
        { text: "Annuler", style: "cancel" },
        { text: "Reprendre", onPress: () => chooseLocalStock((choice) => void runRecover(choice)) },
      ],
    );

  const handleCreate = async () => {
    setBusy("create");
    const result = await create(stockName.trim(), name);
    setBusy(null);
    if (result.ok) return;
    if (result.error === "already_exists") askRecover();
    else showError(result.error);
  };

  const runJoin = async (value: string, localStock: LocalStockChoice) => {
    setBusy("join");
    const result = await join(value, name, localStock);
    setBusy(null);
    if (!result.ok) showError(result.error);
  };

  const handleJoin = (value: string) => chooseLocalStock((choice) => void runJoin(value, choice));

  return (
    <>
      <Text style={styles.intro}>
        Plusieurs personnes gèrent le même stock, chacune sur son téléphone. Les modifications faites sans réseau sont
        envoyées dès que la connexion revient.
      </Text>
      <Field label="Votre prénom" value={memberName} onChangeText={setMemberName} maxLength={40} autoCapitalize="words" />

      <Text style={styles.sectionTitle}>Rejoindre une équipe</Text>
      <View style={styles.card}>
        <Text style={styles.cardText}>
          Demandez une invitation au responsable. C’est gratuit pour les personnes invitées.
        </Text>
        <Button
          label="Scanner le QR code"
          icon="qr-code-scanner"
          onPress={() => setScanning(true)}
          disabled={!name || busy !== null}
          busy={busy === "join"}
        />
        <Field
          label="Ou saisir le code"
          value={code}
          onChangeText={setCode}
          placeholder="ABCD 2345"
          autoCapitalize="characters"
          maxLength={12}
        />
        <Button
          label="Rejoindre avec ce code"
          secondary
          onPress={() => handleJoin(code)}
          disabled={!name || code.replace(/[^a-z0-9]/gi, "").length !== 8 || busy !== null}
        />
        {!name ? <Text style={styles.hint}>Indiquez d’abord votre prénom.</Text> : null}
      </View>

      <Text style={styles.sectionTitle}>Créer une équipe</Text>
      <View style={styles.card}>
        {isPremium ? (
          <>
            <Text style={styles.cardText}>
              Vous serez le responsable et pourrez inviter jusqu’à {MAX_SHARED_STOCK_MEMBERS - 1} personnes.
              {count > 0 ? ` Vos ${products} seront partagés.` : ""}
            </Text>
            <Field
              label="Nom de l’exploitation"
              value={stockName}
              onChangeText={setStockName}
              placeholder="EARL Exemple"
              maxLength={60}
            />
            <Button
              label="Créer le stock partagé"
              onPress={() => void handleCreate()}
              disabled={!name || !stockName.trim() || busy !== null}
              busy={busy === "create"}
            />
          </>
        ) : (
          <>
            <Text style={styles.cardText}>
              Avec Premium, partagez votre stock avec {MAX_SHARED_STOCK_MEMBERS - 1} personnes. Un seul abonnement suffit
              pour l’équipe.
            </Text>
            <Button label="Découvrir Premium" onPress={() => router.push("/premium")} />
          </>
        )}
      </View>

      {scanning ? (
        <InvitationScanner
          onClose={() => setScanning(false)}
          onCode={(value) => {
            setScanning(false);
            // Laisser la caméra se fermer : iOS n'affiche pas une alerte sous une fenêtre.
            setTimeout(() => handleJoin(value), 600);
          }}
        />
      ) : null}
    </>
  );
}

function InvitationModal({ code, stockName, onClose }: { code: string; stockName: string; onClose: () => void }) {
  const share = () =>
    Share.share({
      message: `Rejoignez le stock « ${stockName} » sur PhytoCheck. Dans l’application, ouvrez Réglages, puis Stock partagé, et saisissez le code ${formatCode(code)}. Il est valable 24 heures, pour une seule personne.`,
    }).catch(() => undefined);
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <ScrollView style={styles.modal} contentContainerStyle={styles.modalContent}>
          <Text style={styles.modalTitle}>Inviter une personne</Text>
          <Text style={styles.modalText}>Sur son téléphone : Réglages, Stock partagé, puis Scanner le QR code.</Text>
          <QrCode value={toQrContent(code)} size={220} />
          <Text style={styles.code} selectable accessibilityLabel={`Code ${code.split("").join(" ")}`}>
            {formatCode(code)}
          </Text>
          <Text style={styles.modalText}>Pour une seule personne, valable 24 heures.</Text>
          <View style={styles.modalButtons}>
            <Button label="Envoyer le code" icon="share" onPress={() => void share()} />
            <Button label="Fermer" secondary onPress={onClose} />
          </View>
        </ScrollView>
      </View>
    </Modal>
  );
}

function TeamView({ shared }: { shared: SharedStockState }) {
  const { offline, invite, removeMember, leave, syncNow } = useSharedStock();
  const [code, setCode] = useState<string | null>(null);
  const [busy, setBusy] = useState<"invite" | "leave" | null>(null);
  const isOwner = shared.members.some((member) => member.id === shared.memberId && member.role === "owner");
  const sync = describeSync(shared, offline);
  const icon = SYNC_ICONS[sync.tone];
  const full = shared.members.length >= MAX_SHARED_STOCK_MEMBERS;
  const setAside = shared.personalStock?.length ?? 0;

  const handleInvite = async () => {
    setBusy("invite");
    const result = await invite();
    setBusy(null);
    if (result.ok) setCode(result.code);
    else showError(result.error);
  };

  const handleRemove = (id: string, name: string) =>
    Alert.alert("Retirer de l’équipe", `${name} n’aura plus accès au stock partagé.`, [
      { text: "Annuler", style: "cancel" },
      {
        text: "Retirer",
        style: "destructive",
        onPress: () => void removeMember(id).then((result) => !result.ok && showError(result.error)),
      },
    ]);

  const handleLeave = () =>
    Alert.alert(
      isOwner ? "Arrêter le partage" : "Quitter l’équipe",
      isOwner
        ? `Le stock partagé sera supprimé du serveur pour toute l’équipe. ${
            setAside > 0 ? "Votre stock personnel sera de nouveau affiché." : "Votre téléphone en garde une copie."
          }`
        : shared.personalStock
          ? "Vous n’aurez plus accès à ce stock. Votre stock personnel sera de nouveau affiché."
          : "Vous n’aurez plus accès à ce stock. Votre téléphone en garde une copie.",
      [
        { text: "Annuler", style: "cancel" },
        {
          text: isOwner ? "Arrêter" : "Quitter",
          style: "destructive",
          onPress: async () => {
            setBusy("leave");
            const result = await leave();
            setBusy(null);
            if (!result.ok) showError(result.error);
          },
        },
      ],
    );

  return (
    <>
      {shared.status === "paused" ? (
        <View style={styles.pausedCard}>
          <Text style={styles.pausedTitle}>Partage en pause</Text>
          <Text style={styles.pausedText}>
            {isOwner
              ? "Votre abonnement Premium n’est plus actif. Réabonnez-vous pour reprendre."
              : "Le responsable doit ouvrir PhytoCheck avec un abonnement Premium actif."}{" "}
            Rien n’est effacé : vos modifications restent sur ce téléphone et seront envoyées à la reprise.
          </Text>
        </View>
      ) : null}

      {setAside > 0 ? (
        <View style={styles.setAsideCard}>
          <MaterialIcons name="inventory-2" size={24} color="#0a7ea5" />
          <View style={styles.rowContent}>
            <Text style={styles.rowTitle}>Votre stock personnel est mis de côté</Text>
            <Text style={styles.rowSubtitle}>
              {setAside > 1 ? `Vos ${setAside} produits restent enregistrés` : "Votre produit reste enregistré"} sur ce
              téléphone. {setAside > 1 ? "Ils reviendront" : "Il reviendra"} quand{" "}
              {isOwner ? "vous arrêterez le partage" : "vous quitterez l’équipe"}. Ne désinstallez pas l’application
              avant.
            </Text>
          </View>
        </View>
      ) : null}

      <View style={styles.listCard}>
        {shared.members.map((member, index) => (
          <View key={member.id} style={[styles.row, index > 0 && styles.rowSeparator]}>
            <MaterialIcons name="person" size={24} color="#0a7ea5" />
            <View style={styles.rowContent}>
              <Text style={styles.rowTitle}>
                {member.name}
                {member.id === shared.memberId ? " (vous)" : ""}
              </Text>
              <Text style={styles.rowSubtitle}>{member.role === "owner" ? "Responsable" : "Peut modifier le stock"}</Text>
            </View>
            {isOwner && member.role !== "owner" ? (
              <Pressable
                style={({ pressed }) => [styles.iconButton, pressed && { opacity: 0.6 }]}
                onPress={() => handleRemove(member.id, member.name)}
                accessibilityRole="button"
                accessibilityLabel={`Retirer ${member.name}`}
              >
                <MaterialIcons name="person-remove" size={22} color="#B42318" />
              </Pressable>
            ) : null}
          </View>
        ))}
      </View>

      {isOwner ? (
        <>
          <Button
            label="Inviter une personne"
            icon="qr-code-2"
            onPress={() => void handleInvite()}
            disabled={full || shared.status === "paused"}
            busy={busy === "invite"}
          />
          <Text style={styles.note}>
            {full
              ? `L’équipe compte ${MAX_SHARED_STOCK_MEMBERS} personnes, le maximum.`
              : "Un QR code et un code court s’affichent, valables 24 heures."}
          </Text>
        </>
      ) : null}

      <View style={styles.listCard}>
        <Pressable
          style={({ pressed }) => [styles.row, pressed && { opacity: 0.6 }]}
          onPress={() => void syncNow()}
          accessibilityRole="button"
          accessibilityHint="Synchronise maintenant"
        >
          <MaterialIcons name="sync" size={24} color="#0a7ea5" />
          <View style={styles.rowContent}>
            <Text style={styles.rowTitle}>Synchronisation</Text>
            <Text style={styles.rowSubtitle}>{sync.label}</Text>
          </View>
          <MaterialIcons name={icon.name} size={22} color={icon.color} />
        </Pressable>
      </View>

      <Pressable
        style={({ pressed }) => [styles.leaveButton, pressed && { opacity: 0.6 }]}
        onPress={handleLeave}
        disabled={busy !== null}
        accessibilityRole="button"
      >
        <Text style={styles.leaveText}>
          {busy === "leave" ? "Un instant…" : isOwner ? "Arrêter le partage" : "Quitter l’équipe"}
        </Text>
      </Pressable>

      {code ? <InvitationModal code={code} stockName={shared.stockName} onClose={() => setCode(null)} /> : null}
    </>
  );
}

function Page({ subtitle, children }: { subtitle?: string; children: ReactNode }) {
  return (
    <ScreenContainer containerClassName="bg-primary" edges={["top", "left", "right", "bottom"]}>
      <View style={styles.header}>
        <BackButton />
        <Text style={styles.headerTitle}>Stock partagé</Text>
        {subtitle ? <Text style={styles.headerSubtitle}>{subtitle}</Text> : null}
      </View>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === "ios" ? "padding" : "height"}>
        <ScrollView style={styles.scrollView} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          {children}
        </ScrollView>
      </KeyboardAvoidingView>
    </ScreenContainer>
  );
}

export default function SharedStockScreen() {
  const { shared } = useSharedStock();
  return (
    <Page subtitle={shared?.stockName}>{shared ? <TeamView shared={shared} /> : <StartView />}</Page>
  );
}

const styles = StyleSheet.create({
  header: { backgroundColor: "#0a7ea5", paddingHorizontal: 24, paddingTop: 8, paddingBottom: 20 },
  headerTitle: { fontSize: 30, fontWeight: "bold", color: "#FFFFFF" },
  headerSubtitle: { fontSize: 16, color: "rgba(255,255,255,0.85)", lineHeight: 22, marginTop: 4 },
  scrollView: { flex: 1, backgroundColor: "#F5F5F5" },
  content: { padding: 20, paddingBottom: 40 },
  intro: { fontSize: 15, lineHeight: 22, color: "#38464D", marginBottom: 20 },
  sectionTitle: { fontSize: 18, fontWeight: "700", color: "#11181C", marginTop: 28, marginBottom: 10 },
  card: { backgroundColor: "#FFFFFF", borderRadius: 16, padding: 16, gap: 16 },
  cardText: { fontSize: 15, lineHeight: 22, color: "#38464D" },
  hint: { fontSize: 14, color: "#92400E" },
  fieldLabel: { fontSize: 14, fontWeight: "600", color: "#38464D", marginBottom: 6 },
  input: {
    minHeight: 48,
    borderWidth: 1,
    borderColor: "#A9B4BA",
    borderRadius: 12,
    paddingHorizontal: 14,
    fontSize: 17,
    color: "#11181C",
    backgroundColor: "#FFFFFF",
  },
  button: {
    minHeight: 52,
    borderRadius: 26,
    paddingHorizontal: 20,
    paddingVertical: 10,
    backgroundColor: "#0a7ea5",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
  },
  buttonSecondary: { backgroundColor: "#FFFFFF", borderWidth: 1.5, borderColor: "#0a7ea5" },
  buttonDisabled: { opacity: 0.45 },
  buttonText: { fontSize: 17, fontWeight: "600", textAlign: "center", flexShrink: 1 },
  listCard: { backgroundColor: "#FFFFFF", borderRadius: 16, marginBottom: 20 },
  setAsideCard: {
    flexDirection: "row",
    gap: 14,
    backgroundColor: "#E6F4F9",
    borderRadius: 16,
    padding: 16,
    marginBottom: 20,
  },
  row: { flexDirection: "row", alignItems: "center", gap: 14, minHeight: 64, paddingHorizontal: 16, paddingVertical: 10 },
  rowSeparator: { borderTopWidth: 1, borderTopColor: "#E8ECEE" },
  rowContent: { flex: 1 },
  rowTitle: { fontSize: 16, fontWeight: "600", color: "#11181C" },
  rowSubtitle: { fontSize: 14, lineHeight: 20, color: "#56636A", marginTop: 2 },
  iconButton: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  note: { fontSize: 14, lineHeight: 20, color: "#56636A", textAlign: "center", marginTop: 10, marginBottom: 20 },
  leaveButton: { minHeight: 48, alignItems: "center", justifyContent: "center" },
  leaveText: { fontSize: 16, fontWeight: "600", color: "#B42318" },
  pausedCard: { backgroundColor: "#FEF3E2", borderRadius: 16, padding: 16, marginBottom: 20 },
  pausedTitle: { fontSize: 16, fontWeight: "700", color: "#7A2E0E", marginBottom: 4 },
  pausedText: { fontSize: 15, lineHeight: 22, color: "#7A2E0E" },
  backdrop: { flex: 1, backgroundColor: "rgba(15,23,42,0.62)", justifyContent: "center", padding: 20 },
  modal: { backgroundColor: "#FFFFFF", borderRadius: 24, flexGrow: 0, width: "100%", maxWidth: 420, alignSelf: "center" },
  modalContent: { padding: 24, alignItems: "center", gap: 14 },
  modalTitle: { fontSize: 21, fontWeight: "700", color: "#11181C", textAlign: "center" },
  modalText: { fontSize: 15, lineHeight: 22, color: "#38464D", textAlign: "center" },
  modalButtons: { alignSelf: "stretch", gap: 10, marginTop: 4 },
  code: { fontSize: 30, fontWeight: "700", letterSpacing: 2, color: "#11181C" },
});
