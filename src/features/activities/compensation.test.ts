import { describe, expect, it } from "vitest";

import {
  amountToMinor,
  convertMinorToEur,
  deriveWorkSchedule,
  fullTimeEquivalent,
  remoteDaysToScaled,
} from "./compensation";

describe("compensation normalization", () => {
  it("stores declarations in the minor unit of their original currency", () => {
    expect(amountToMinor(52_345.67, "EUR")).toBe(5_234_567);
    expect(amountToMinor(8_500_000, "JPY")).toBe(8_500_000);
    expect(() => amountToMinor(100.123, "EUR")).toThrowError(/minor unit/i);
    expect(() => amountToMinor(100, "ZZZ")).toThrowError(/currency/i);
  });

  it("converts minor units with an auditable millionths rate and explicit rounding", () => {
    expect(convertMinorToEur(10_001, 920_000)).toBe(9_201);
    expect(convertMinorToEur(1, 500_000)).toBe(1);
    expect(() => convertMinorToEur(10_000, 0)).toThrowError(/rate/i);
  });

  it("keeps perceived compensation separate from its full-time equivalent", () => {
    expect(fullTimeEquivalent(4_600_000, 8_000)).toBe(5_750_000);
    expect(fullTimeEquivalent(4_600_000, 10_000)).toBe(4_600_000);
    expect(() => fullTimeEquivalent(4_600_000, 0)).toThrowError(/work ratio/i);
  });

  it("derives a coherent schedule from percentage or weekly hours", () => {
    expect(deriveWorkSchedule({ weeklyHours: 39, workRatioPercent: 100 })).toEqual({
      workRatioBasisPoints: 10000,
      weeklyMinutes: 2340,
    });
    expect(deriveWorkSchedule({ weeklyHours: 40 }).workRatioBasisPoints).toBe(10000);
    expect(deriveWorkSchedule({ workRatioPercent: 80 })).toEqual({
      workRatioBasisPoints: 8_000,
      weeklyMinutes: 1_680,
    });
    expect(deriveWorkSchedule({ weeklyHours: 28 })).toEqual({
      workRatioBasisPoints: 8_000,
      weeklyMinutes: 1_680,
    });
    expect(() => deriveWorkSchedule({ workRatioPercent: 80, weeklyHours: 35 })).toThrowError(
      /inconsistent/i,
    );
  });

  it("normalizes remote days and refuses impossible values", () => {
    expect(remoteDaysToScaled(2.5)).toBe(25);
    expect(() => remoteDaysToScaled(5.5)).toThrowError(/remote days/i);
  });
});
