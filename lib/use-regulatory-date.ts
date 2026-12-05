import { useCallback, useEffect, useState } from "react";
import { AppState } from "react-native";
import { useFocusEffect } from "expo-router";
import { getTodayIsoDate } from "./usage-regulatory";

/** Trouve le prochain changement de date à Paris, y compris les jours de changement d'heure. */
export function millisecondsUntilRegulatoryMidnight(now = Date.now()): number {
  const today = getTodayIsoDate(new Date(now));
  let low = now;
  let high = now + 26 * 60 * 60 * 1000;
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2);
    if (getTodayIsoDate(new Date(middle)) === today) low = middle;
    else high = middle;
  }
  return Math.max(1, high - now + 20);
}

/** Pas de requête réseau, pas de parcours de catalogue, pas de compteur de recherche. */
export function useRegulatoryDate(): string {
  const [today, setToday] = useState(() => getTodayIsoDate());
  const refresh = useCallback(() => setToday(getTodayIsoDate()), []);
  useFocusEffect(useCallback(() => { refresh(); }, [refresh]));
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      clearTimeout(timer);
      refresh();
      timer = setTimeout(schedule, millisecondsUntilRegulatoryMidnight());
    };
    schedule();
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") schedule();
    });
    return () => { clearTimeout(timer); subscription.remove(); };
  }, [refresh]);
  return today;
}
