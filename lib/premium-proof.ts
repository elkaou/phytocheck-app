import { Platform } from "react-native";
import type { PremiumProof } from "@/shared/premium";

/**
 * Dernière preuve d'achat remise par le store, transmise au serveur pour qu'il
 * vérifie l'abonnement lui-même. Gardée en mémoire seulement : le store la
 * redonne à chaque démarrage.
 */
let current: PremiumProof | undefined;

export function rememberPremiumProof(purchase: { purchaseToken?: string | null } | null): void {
  const token = purchase?.purchaseToken;
  current =
    token && (Platform.OS === "ios" || Platform.OS === "android")
      ? { platform: Platform.OS, token }
      : undefined;
}

export function getPremiumProof(): PremiumProof | undefined {
  return current;
}
