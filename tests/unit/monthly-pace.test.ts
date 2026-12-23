import { expect, it } from "vite-plus/test";
import { monthlyPace } from "../../shared/utils/monthly-pace";

const december = Array<bigint>(31).fill(5000n);
it("projects the current pace and rounds the recovery target down to whole cents", () => {
  expect(monthlyPace(december, 12, 68000n)).toMatchObject({
    budget: 155000n,
    expected: 60000n,
    difference: 8000n,
    remaining: 87000n,
    projected: 175667n,
    daily: 4578n,
    reduction: 422n,
    status: "Off track",
  });
});
it.each([
  [60000n, "On track"],
  [60001n, "Watch spending"],
  [66000n, "Watch spending"],
  [66001n, "Off track"],
  [155000n, "Budget used"],
  [155001n, "Over budget"],
] as const)("classifies %s cents", (spent, status) => {
  const pace = monthlyPace(december, 12, spent);
  expect(pace.status).toBe(status);
  if (spent >= pace.budget) expect(pace.daily).toBe(0n);
});
it("uses the remaining balance on the last day of a leap February", () => {
  expect(monthlyPace(december.slice(0, 29), 29, 144500n)).toMatchObject({
    daily: 500n,
    projected: 144500n,
    daysLeft: 0,
    budget: 145000n,
  });
});
