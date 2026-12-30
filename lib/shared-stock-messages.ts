import type { SharedStockActionError } from "./shared-stock-context";
import type { SharedStockState } from "./shared-stock-state";

/** En majuscules : le QR code est alors plus simple, donc plus facile à lire. */
const QR_PREFIX = "PHYTOCHECK-PARTAGE:";

export const SHARED_STOCK_ERRORS: Record<SharedStockActionError, string> = {
  network: "Le serveur est injoignable. Vérifiez votre connexion internet, puis réessayez.",
  premium_required:
    "Votre abonnement Premium n’a pas pu être vérifié. Ouvrez la page Premium, touchez « Restaurer mes achats », puis réessayez.",
  premium_unavailable: "Votre abonnement n’a pas pu être vérifié pour le moment. Réessayez dans quelques minutes.",
  already_exists: "Un stock partagé existe déjà avec votre abonnement.",
  not_found: "Aucun stock partagé n’a été trouvé.",
  invalid_code: "Ce code n’est pas valable. Il ne sert qu’une fois et expire après 24 heures : demandez-en un nouveau.",
  full: "Ce stock partagé compte déjà 5 personnes, le maximum.",
  paused: "Ce partage est en pause : l’abonnement Premium du responsable doit être actif.",
  too_many_attempts: "Trop d’essais. Réessayez dans une heure.",
  not_member: "Vous n’avez plus accès à ce stock partagé.",
  not_owner: "Seul le responsable peut faire cela.",
};

export const toQrContent = (code: string) => `${QR_PREFIX}${code}`;

/** Lit uniquement nos propres QR codes ; ignore ceux des étiquettes. */
export function readQrContent(content: string): string | null {
  const code = content.startsWith(QR_PREFIX) ? content.slice(QR_PREFIX.length) : "";
  return /^[A-Z0-9]{8}$/.test(code) ? code : null;
}

export const formatCode = (code: string) => `${code.slice(0, 4)} ${code.slice(4)}`;

export function describeSync(
  shared: Pick<SharedStockState, "status" | "pending" | "lastSyncAt">,
  offline: boolean,
): { label: string; tone: "ok" | "waiting" | "paused" } {
  if (shared.status === "paused") return { label: "En pause", tone: "paused" };
  const count = shared.pending.length;
  if (offline) {
    return {
      label: count > 0 ? `Hors ligne, ${count} modification${count > 1 ? "s" : ""} à envoyer` : "Hors ligne",
      tone: "waiting",
    };
  }
  if (count > 0 || !shared.lastSyncAt) return { label: "Synchronisation…", tone: "waiting" };
  return { label: "À jour", tone: "ok" };
}
