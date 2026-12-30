import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Alert, AppState } from "react-native";

import { MAX_OPERATIONS_PER_SYNC, type SharedStockError } from "@/shared/shared-stock";
import { useApp } from "./app-context";
import { getPremiumProof } from "./premium-proof";
import type { RejectedOperation, SharedStockState } from "./shared-stock-state";
import { applySharedStockSync, endSharedStock, getSharedStock, startSharedStock } from "./store";
import { trpc } from "./trpc";

const REFRESH_MS = 60_000;
/** Regroupe les saisies rapprochées en un seul envoi. */
const SEND_DELAY_MS = 1000;

export type SharedStockActionError = SharedStockError | "network";
type ActionResult<T = object> = ({ ok: true } & T) | { ok: false; error: SharedStockActionError };
/** Que faire du stock déjà présent sur le téléphone. */
export type LocalStockChoice = "add" | "set_aside";
type EndReason = "removed" | "left";

interface SharedStockContextType {
  shared: SharedStockState | null;
  /** Le dernier échange avec le serveur a échoué. */
  offline: boolean;
  create: (stockName: string, memberName: string) => Promise<ActionResult>;
  recover: (localStock: LocalStockChoice) => Promise<ActionResult>;
  join: (code: string, memberName: string, localStock: LocalStockChoice) => Promise<ActionResult>;
  invite: () => Promise<ActionResult<{ code: string; expiresAt: number }>>;
  removeMember: (memberId: string) => Promise<ActionResult>;
  leave: () => Promise<ActionResult>;
  syncNow: () => Promise<void>;
}

const SharedStockContext = createContext<SharedStockContextType | null>(null);

function showEnd(reason: EndReason, outcome: "copy_kept" | "personal_restored") {
  Alert.alert(
    "Partage terminé",
    [
      reason === "removed" ? "Vous n’avez plus accès à ce stock partagé." : "Ce téléphone n’est plus relié au stock partagé.",
      outcome === "copy_kept" ? "Il en garde une copie." : "Votre stock personnel est de nouveau affiché.",
    ].join(" "),
  );
}

function showRejected(rejected: RejectedOperation[]) {
  const names = (reason: RejectedOperation["reason"]) =>
    [...new Set(rejected.filter((item) => item.reason === reason).map((item) => item.productName))].join(", ");
  const units = names("unit_mismatch");
  const limit = names("too_many_products");
  Alert.alert(
    "Modification non enregistrée",
    [
      units && `${units} : déjà enregistré par votre équipe dans une autre unité (L ou Kg). Vérifiez sa quantité.`,
      limit && `${limit} : le stock partagé contient trop de produits.`,
    ]
      .filter(Boolean)
      .join("\n\n"),
  );
}

export function SharedStockProvider({ children }: { children: ReactNode }) {
  const { stock, refreshStock, isPremium } = useApp();
  const { client } = trpc.useUtils();
  const [shared, setShared] = useState<SharedStockState | null>(null);
  const [offline, setOffline] = useState(false);
  const running = useRef<Promise<void> | null>(null);

  const reload = useCallback(async () => {
    const state = await getSharedStock().catch(() => null);
    setShared(state);
    return state;
  }, []);

  const end = useCallback(
    async (token: string, reason: EndReason) => {
      const outcome = await endSharedStock(token);
      if (!outcome) return;
      setShared(null);
      setOffline(false);
      await refreshStock();
      showEnd(reason, outcome);
    },
    [refreshStock],
  );

  const exchange = useCallback(async () => {
    const rejected: RejectedOperation[] = [];
    let state = await getSharedStock();
    let remaining = true;
    while (state && remaining) {
      const { token, version, pending } = state;
      const operations = pending.slice(0, MAX_OPERATIONS_PER_SYNC);
      let response;
      try {
        // Le serveur n'utilise la preuve que si ce membre est le responsable.
        response = await client.sharedStock.sync.mutate({ token, since: version, operations, proof: getPremiumProof() });
      } catch {
        setOffline(true);
        break;
      }
      setOffline(false);
      if (!response.ok) {
        if (response.error === "not_member") await end(token, "removed");
        break;
      }
      const applied = await applySharedStockSync(token, response);
      if (!applied) break;
      state = applied.state;
      setShared(state);
      rejected.push(...applied.rejected);
      if (applied.stockChanged) await refreshStock();
      // En pause, le serveur ne prend rien : les mouvements attendent. Sinon,
      // continuer s'il en reste, y compris ceux saisis pendant l'échange.
      const progressed = operations.length === 0 || response.results.length > 0;
      remaining = state.status === "active" && state.pending.length > 0 && progressed;
    }
    if (rejected.length > 0) showRejected(rejected);
  }, [client, end, refreshStock]);

  /** Un seul échange à la fois, pour recevoir les versions dans l'ordre. */
  const syncNow = useCallback(async () => {
    running.current ??= exchange()
      .catch((error: unknown) => console.warn("Synchronisation du stock partagé impossible:", error))
      .finally(() => {
        running.current = null;
      });
    await running.current;
  }, [exchange]);

  // À l'ouverture, au retour dans l'application, puis chaque minute.
  const active = shared !== null;
  useEffect(() => {
    if (!active) return;
    void syncNow();
    const timer = setInterval(() => {
      if (AppState.currentState === "active") void syncNow();
    }, REFRESH_MS);
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") void syncNow();
    });
    return () => {
      clearInterval(timer);
      subscription.remove();
    };
    // isPremium : la preuve d'achat du responsable vient d'être reçue.
  }, [active, isPremium, syncNow]);

  // Chaque modification du stock ajoute un mouvement à envoyer.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let current = true;
    void reload().then((state) => {
      if (current && state && state.pending.length > 0) timer = setTimeout(() => void syncNow(), SEND_DELAY_MS);
    });
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [stock, reload, syncNow]);

  const value = useMemo<SharedStockContextType>(() => {
    async function attempt<T>(run: () => Promise<ActionResult<T>>): Promise<ActionResult<T>> {
      try {
        return await run();
      } catch {
        return { ok: false, error: "network" };
      }
    }
    async function begin(token: string, stockName: string, localStock: LocalStockChoice) {
      await startSharedStock(token, stockName, localStock);
      await refreshStock();
      await reload();
      await syncNow();
    }
    const token = shared?.token ?? "";

    return {
      shared,
      offline,
      syncNow,
      create: (stockName, memberName) =>
        attempt(async () => {
          const proof = getPremiumProof();
          if (!proof) return { ok: false, error: "premium_required" };
          const result = await client.sharedStock.create.mutate({ stockName, memberName, proof });
          if (result.ok) await begin(result.token, stockName, "add");
          return result;
        }),
      recover: (localStock) =>
        attempt(async () => {
          const proof = getPremiumProof();
          if (!proof) return { ok: false, error: "premium_required" };
          const result = await client.sharedStock.recover.mutate({ proof });
          if (result.ok) await begin(result.token, "", localStock);
          return result;
        }),
      join: (code, memberName, localStock) =>
        attempt(async () => {
          const result = await client.sharedStock.join.mutate({ code, memberName });
          if (result.ok) await begin(result.token, result.stockName, localStock);
          return result;
        }),
      invite: () => attempt(() => client.sharedStock.invite.mutate({ token })),
      removeMember: (memberId) =>
        attempt(async () => {
          const result = await client.sharedStock.removeMember.mutate({ token, memberId });
          await syncNow();
          return result;
        }),
      leave: () =>
        attempt<object>(async () => {
          // Envoyer d'abord les derniers mouvements à l'équipe.
          await syncNow();
          const result = await client.sharedStock.leave.mutate({ token });
          if (result.ok || result.error === "not_member") {
            await end(token, "left");
            return { ok: true };
          }
          return result;
        }),
    };
  }, [shared, offline, client, end, refreshStock, reload, syncNow]);

  return <SharedStockContext.Provider value={value}>{children}</SharedStockContext.Provider>;
}

export function useSharedStock() {
  const context = useContext(SharedStockContext);
  if (!context) throw new Error("useSharedStock must be used within a SharedStockProvider");
  return context;
}
