import { describe, expect, it } from "vite-plus/test";
import { allocateSavings, previewPurchase } from "../../shared/utils/goal-allocation";

const camera = { _id: "camera", name: "Camera", estimatedCostCents: 10_000n };
const trip = { _id: "trip", name: "Trip", estimatedCostCents: 8_000n };
const desk = { _id: "desk", name: "Desk", estimatedCostCents: 6_000n };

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
});

describe("previewPurchase", () => {
  it("compares by goal, not by position, when a middle goal is bought", () => {
    // Before: camera 10_000, trip 5_000, desk 0. Buying the trip for 9_000 leaves 6_000 for [camera, desk].
    const preview = previewPurchase(15_000n, [camera, trip, desk], "trip", 9_000n);

    expect(preview.funding).toEqual({ fromSavings: 9_000n, fromAllowance: 0n });
    expect(preview.losses).toEqual([
      { goal: camera, lostCents: 4_000n, allocatedCentsAfter: 6_000n },
    ]);
  });
});
