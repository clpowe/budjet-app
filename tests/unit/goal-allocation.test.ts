import { describe, expect, it } from "vite-plus/test";
import { allocateSavings, calculatePurchaseFunding } from "../../shared/utils/goal-allocation";

const camera = { _id: "camera", name: "Camera", estimatedCostCents: 10_000n };
const trip = { _id: "trip", name: "Trip", estimatedCostCents: 8_000n };

describe("allocateSavings", () => {
  it("funds goals in order and keeps each goal attached", () => {
    expect(allocateSavings(15_000n, [camera, trip])).toEqual([
      {
        goal: camera,
        allocatedCents: 10_000n,
        remainingCents: 0n,
        progressBasisPoints: 10_000,
      },
      {
        goal: trip,
        allocatedCents: 5_000n,
        remainingCents: 3_000n,
        progressBasisPoints: 6_250,
      },
    ]);
  });

  it("preserves every cent over hundreds of allocations", () => {
    const goals = Array.from({ length: 250 }, (_, index) => ({
      _id: `goal-${index}`,
      estimatedCostCents: 1n,
    }));

    for (let available = 0n; available <= 250n; available += 1n) {
      const total = allocateSavings(available, goals).reduce(
        (sum, allocation) => sum + allocation.allocatedCents,
        0n,
      );

      expect(total).toBe(available);
    }
  });
});

describe("calculatePurchaseFunding", () => {
  it("uses available savings before the daily budget", () => {
    expect(calculatePurchaseFunding(12_000n, 10_000n)).toEqual({
      fromSavingsCents: 10_000n,
      fromDailyBudgetCents: 2_000n,
    });
    expect(calculatePurchaseFunding(4_000n, 10_000n)).toEqual({
      fromSavingsCents: 4_000n,
      fromDailyBudgetCents: 0n,
    });
    expect(calculatePurchaseFunding(4_000n, 0n)).toEqual({
      fromSavingsCents: 0n,
      fromDailyBudgetCents: 4_000n,
    });
  });
});
