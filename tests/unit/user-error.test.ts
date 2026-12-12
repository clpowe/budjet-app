import { expect, it } from "vite-plus/test";
import { userErrorMessage } from "../../app/utils/user-error";

it("keeps only the thrown message from a Convex server error", () => {
  const error = new Error(
    "[CONVEX M(savingsTransfers:add)] [Request ID: 9652c770623fa499] Server Error\nUncaught Error: Savings can't go below $0\n    at assertSavingsNotNegative (../convex/lib/savings_account.ts:97:4)",
  );

  expect(userErrorMessage(error, "Try again.")).toBe("Savings can't go below $0");
});

it("keeps RangeError messages and plain errors", () => {
  expect(
    userErrorMessage(
      new Error("Server Error\nUncaught RangeError: Deposit amount must be greater than zero"),
      "x",
    ),
  ).toBe("Deposit amount must be greater than zero");
  expect(userErrorMessage(new Error("Offline"), "x")).toBe("Offline");
});

it("falls back for non-errors", () => {
  expect(userErrorMessage("nope", "Try again.")).toBe("Try again.");
});
