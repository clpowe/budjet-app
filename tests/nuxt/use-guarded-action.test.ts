import { expect, it } from "vite-plus/test";
import { useGuardedAction } from "../../app/composables/use-guarded-action";

it("tracks the pending operation until completion and keeps instances independent", async () => {
  const first = useGuardedAction<"save" | "delete">();
  const second = useGuardedAction();
  first.error.value = "Previous error";
  const mutation = Promise.withResolvers<void>();

  const completion = first.run("delete", () => mutation.promise);
  expect(first.pending.value).toBe("delete");
  expect(first.busy.value).toBe(true);
  expect(first.error.value).toBe("");
  expect(second.busy.value).toBe(false);

  mutation.resolve();
  await expect(completion).resolves.toBe(true);
  expect(first.pending.value).toBeUndefined();
  expect(first.busy.value).toBe(false);
});

it("reports returned failures and uses the caller's message for a rejection", async () => {
  const { run, busy, error } = useGuardedAction();

  expect(await run(true, async () => ({ success: false, error: "Plan changed." }))).toBe(false);
  expect(error.value).toBe("Plan changed.");
  expect(busy.value).toBe(false);

  expect(
    await run(true, () => Promise.reject(new Error("Internal details")), "Couldn’t save."),
  ).toBe(false);
  expect(error.value).toBe("Couldn’t save.");
  expect(busy.value).toBe(false);
});

it("clears busy on an early return and before propagating unexpected errors", async () => {
  const { run, busy, error } = useGuardedAction();

  await run(true, async () => {
    error.value = "Enter an amount.";
  });
  expect(error.value).toBe("Enter an amount.");
  expect(busy.value).toBe(false);

  await expect(run(true, () => Promise.reject(new Error("Unexpected")))).rejects.toThrow(
    "Unexpected",
  );
  expect(error.value).toBe("");
  expect(busy.value).toBe(false);
});
