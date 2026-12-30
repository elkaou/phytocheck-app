import { CameraView, useCameraPermissions } from "expo-camera";
import { useEffect, useRef } from "react";
import { Linking, Modal, Pressable, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { readQrContent } from "@/lib/shared-stock-messages";

type Props = { onCode: (code: string) => void; onClose: () => void };

/** À monter seulement pendant la lecture : la caméra s'arrête au démontage. */
export function InvitationScanner({ onCode, onClose }: Props) {
  const [permission, requestPermission] = useCameraPermissions();
  const found = useRef(false);

  useEffect(() => {
    if (permission && !permission.granted && permission.canAskAgain) void requestPermission();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [permission === null]);

  return (
    <Modal visible animationType="slide" onRequestClose={onClose}>
      <SafeAreaView style={styles.screen}>
        <Text style={styles.title}>Scannez le QR code du responsable</Text>
        {permission?.granted ? (
          <CameraView
            style={styles.camera}
            facing="back"
            barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
            onBarcodeScanned={({ data }) => {
              const code = readQrContent(data);
              if (!code || found.current) return;
              found.current = true;
              onCode(code);
            }}
          />
        ) : (
          <View style={[styles.camera, styles.permission]}>
            <Text style={styles.text}>
              {permission ? "Autorisez l’appareil photo, ou saisissez le code à la main." : "Ouverture de l’appareil photo…"}
            </Text>
            {permission ? (
              <Pressable
                style={styles.button}
                onPress={() => void (permission.canAskAgain ? requestPermission() : Linking.openSettings())}
                accessibilityRole="button"
              >
                <Text style={styles.buttonText}>Autoriser</Text>
              </Pressable>
            ) : null}
          </View>
        )}
        <Pressable style={styles.button} onPress={onClose} accessibilityRole="button">
          <Text style={styles.buttonText}>Fermer</Text>
        </Pressable>
      </SafeAreaView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: "#11181C", padding: 20, gap: 20 },
  title: { color: "#FFFFFF", fontSize: 18, fontWeight: "600", textAlign: "center" },
  camera: { flex: 1, borderRadius: 16, overflow: "hidden" },
  permission: { alignItems: "center", justifyContent: "center", gap: 20 },
  text: { color: "#FFFFFF", fontSize: 16, lineHeight: 24, textAlign: "center" },
  button: { minHeight: 48, borderRadius: 24, backgroundColor: "#FFFFFF", alignItems: "center", justifyContent: "center", paddingHorizontal: 28 },
  buttonText: { color: "#11181C", fontSize: 16, fontWeight: "600" },
});
