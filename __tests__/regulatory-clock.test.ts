import { describe, expect, it, vi } from "vitest";
vi.mock("react-native", () => ({ AppState: { addEventListener: vi.fn() } }));
vi.mock("expo-router", () => ({ useFocusEffect: vi.fn() }));
import { millisecondsUntilRegulatoryMidnight } from "@/lib/use-regulatory-date";
import { getTodayIsoDate } from "@/lib/usage-regulatory";

describe("horloge réglementaire française", () => {
  it.each([
    ["2026-12-10T22:59:00Z", "2026-12-10T23:00:00Z"],
    ["2026-06-10T21:59:00Z", "2026-06-10T22:00:00Z"],
    ["2026-03-28T23:00:00Z", "2026-03-29T22:00:00Z"],
    ["2026-10-24T22:00:00Z", "2026-10-25T23:00:00Z"],
  ])("programme le changement de date depuis %s", (nowValue, midnightValue) => {
    const now = Date.parse(nowValue);
    const midnight = Date.parse(midnightValue);
    const delay = millisecondsUntilRegulatoryMidnight(now);
    expect(now + delay).toBe(midnight + 20);
    expect(getTodayIsoDate(new Date(midnight - 1))).toBe(getTodayIsoDate(new Date(now)));
    expect(getTodayIsoDate(new Date(now + delay))).not.toBe(getTodayIsoDate(new Date(now)));
  });
});
