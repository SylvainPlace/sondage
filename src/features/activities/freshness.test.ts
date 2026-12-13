import { describe, expect, it } from "vitest";

import { deriveActivityFreshness } from "./freshness";

describe("activity freshness", () => {
  it("is recent exactly twelve calendar months after the latest snapshot", () => {
    expect(
      deriveActivityFreshness({
        isOpen: true,
        asOf: "2026-09-20",
        snapshots: [{ observedOn: "2025-09-20" }],
      }),
    ).toBe("recent");
  });

  it("needs confirmation one day after the twelve-month boundary", () => {
    expect(
      deriveActivityFreshness({
        isOpen: true,
        asOf: "2026-09-21",
        snapshots: [{ observedOn: "2025-09-20" }],
      }),
    ).toBe("needs_confirmation");
  });

  it("needs confirmation exactly thirty-six calendar months after the latest event", () => {
    expect(
      deriveActivityFreshness({
        isOpen: true,
        asOf: "2028-09-20",
        snapshots: [{ observedOn: "2025-09-20" }],
      }),
    ).toBe("needs_confirmation");
  });

  it("is historical one day after the thirty-six-month boundary", () => {
    expect(
      deriveActivityFreshness({
        isOpen: true,
        asOf: "2028-09-21",
        snapshots: [{ observedOn: "2025-09-20" }],
      }),
    ).toBe("historical");
  });

  it("uses the latest confirmation across snapshots and confirmations", () => {
    expect(
      deriveActivityFreshness({
        isOpen: true,
        asOf: "2026-09-20",
        snapshots: [{ observedOn: "2023-01-01" }],
        confirmations: [{ confirmedOn: "2026-06-20" }],
      }),
    ).toBe("recent");
  });

  it("uses the most recent event when confirmations are repeated", () => {
    expect(
      deriveActivityFreshness({
        isOpen: true,
        asOf: "2026-09-20",
        snapshots: [{ observedOn: "2023-01-01" }],
        confirmations: [{ confirmedOn: "2024-01-01" }, { confirmedOn: "2026-09-19" }],
      }),
    ).toBe("recent");
  });

  it("always treats a closed activity as historical", () => {
    expect(
      deriveActivityFreshness({
        isOpen: false,
        asOf: "2026-09-20",
        snapshots: [{ observedOn: "2026-09-19" }],
        confirmations: [{ confirmedOn: "2026-09-20" }],
      }),
    ).toBe("historical");
  });

  it("clamps month-end anniversaries for calendar thresholds", () => {
    expect(
      deriveActivityFreshness({
        isOpen: true,
        asOf: "2025-02-28",
        snapshots: [{ observedOn: "2024-02-29" }],
      }),
    ).toBe("recent");
    expect(
      deriveActivityFreshness({
        isOpen: true,
        asOf: "2025-03-01",
        snapshots: [{ observedOn: "2024-02-29" }],
      }),
    ).toBe("needs_confirmation");
  });

  it("ignores missing or invalid event dates and falls back to historical", () => {
    expect(
      deriveActivityFreshness({
        isOpen: true,
        asOf: "2026-09-20",
        snapshots: [
          { observedOn: "2025-09-20" },
          { observedOn: "2026-02-30" },
          { observedOn: null },
        ],
        confirmations: [{ confirmedOn: "not-a-date" }, {}],
      }),
    ).toBe("recent");

    expect(
      deriveActivityFreshness({
        isOpen: true,
        asOf: "2026-09-20",
        snapshots: [{ observedOn: null }],
        confirmations: [{ confirmedOn: "2026-02-30" }],
      }),
    ).toBe("historical");
  });

  it("falls back to historical when the reference date is absent or invalid", () => {
    expect(
      deriveActivityFreshness({
        isOpen: true,
        asOf: "2026-02-30",
        snapshots: [{ observedOn: "2026-02-20" }],
      }),
    ).toBe("historical");
    expect(
      deriveActivityFreshness({
        isOpen: true,
        asOf: "",
        snapshots: [{ observedOn: "2026-02-20" }],
      }),
    ).toBe("historical");
  });
});
