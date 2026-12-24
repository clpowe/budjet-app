import { mockNuxtImport } from "@nuxt/test-utils/runtime";
import { flushPromises, mount } from "@vue/test-utils";
import { beforeEach, expect, it, vi } from "vite-plus/test";
import { BillEditor, PostedEditor } from "#components";
import { api } from "../../convex/_generated/api";
import type { Doc, Id } from "../../convex/_generated/dataModel";

const mutation = vi.hoisted(() => vi.fn());
mockNuxtImport("useConvexClient", () => () => ({ mutation }));
mockNuxtImport("useConnected", () => () => ref(true));
mockNuxtImport("useHousehold", () => () => ({ members: ref([]) }));

beforeEach(() => mutation.mockReset());

const today = "2026-12-12";

it("keeps the bill draft after invalid or failed saves and accepts a retry", async () => {
  const page = mount(BillEditor, { props: { today, defaultDate: today, balance: 1200n } });
  page.vm.open("save");
  await page.get("form").trigger("submit");
  expect(page.get('[role="alert"]').text()).toBe("Enter an amount greater than zero.");
  expect(mutation).not.toHaveBeenCalled();

  await page.get(".bill-editor__amount").setValue("9.25");
  const request = Promise.withResolvers<void>();
  mutation.mockReturnValueOnce(request.promise);
  await page.get("form").trigger("submit");
  expect(page.get('form [data-variant="primary"]').text()).toBe("Saving…");
  await page.get("form").trigger("submit");
  expect(mutation).toHaveBeenCalledTimes(1);
  request.reject(new Error("Backend details"));
  await flushPromises();
  expect(page.get('[role="alert"]').text()).toBe(
    "Couldn’t save. Check the amount and date or reopen the entry if it changed.",
  );
  expect(page.get<HTMLDialogElement>("dialog").element.open).toBe(true);
  expect(page.get<HTMLInputElement>(".bill-editor__amount").element.value).toBe("9.25");
  expect(page.get<HTMLButtonElement>('form [data-variant="primary"]').element.disabled).toBe(false);

  mutation.mockResolvedValueOnce(undefined);
  await page.get("form").trigger("submit");
  await flushPromises();
  expect(mutation).toHaveBeenCalledTimes(2);
  expect(page.get<HTMLDialogElement>("dialog").element.open).toBe(false);
  page.unmount();
});

it("sends the signed correction with the balance captured when the sheet opened", async () => {
  const page = mount(BillEditor, { props: { today, defaultDate: today, balance: 1200n } });
  page.vm.open("correct");
  await page.get("form").trigger("submit");
  expect(page.get('[role="alert"]').text()).toBe("The balance is already correct.");
  expect(mutation).not.toHaveBeenCalled();

  await page.setProps({ balance: 1500n });
  await page.get(".bill-editor__amount").setValue("-9.25");
  const request = Promise.withResolvers<null>();
  mutation.mockReturnValueOnce(request.promise);
  await page.get("form").trigger("submit");
  expect(page.get('form [data-variant="primary"]').text()).toBe("Saving…");
  await page.get("form").trigger("submit");
  expect(mutation).toHaveBeenCalledTimes(1);
  expect(mutation).toHaveBeenCalledWith(api.bills.correctBalance, {
    previous: 1200n,
    balance: -925n,
  });
  request.resolve(null);
  await flushPromises();
  expect(page.get<HTMLDialogElement>("dialog").element.open).toBe(false);
  page.unmount();
});

it("switches money direction in both bill and posted editors", async () => {
  mutation.mockResolvedValue(undefined);
  const billPage = mount(BillEditor, { props: { today, defaultDate: today, balance: 1200n } });
  billPage.vm.open("save");
  await billPage
    .findAll("button")
    .find((b) => b.text() === "Money in")!
    .trigger("click");
  await billPage.findAll("input")[0]!.setValue("Bonus");
  await billPage.get(".bill-editor__amount").setValue("25.00");
  await billPage.get("form").trigger("submit");
  await flushPromises();

  expect(mutation).toHaveBeenCalledWith(
    api.bills.change,
    expect.objectContaining({
      action: expect.objectContaining({
        type: "save",
        plan: expect.objectContaining({ name: "Bonus", amount: 2500n }),
      }),
    }),
  );
  billPage.unmount();

  const item: Doc<"billActivity"> = {
    _id: "act_1" as Id<"billActivity">,
    _creationTime: 1,
    householdId: "hh_1" as Id<"households">,
    name: "Refund",
    notes: "",
    amount: -1500n,
    date: today,
    revision: 2,
    included: false,
  };
  const postedPage = mount(PostedEditor, { props: { today } });
  postedPage.vm.open(item);
  await flushPromises();
  await postedPage
    .findAll("button")
    .find((b) => b.text() === "Money in")!
    .trigger("click");
  await postedPage.get("form").trigger("submit");
  await flushPromises();

  expect(mutation).toHaveBeenLastCalledWith(api.bills.revisePosted, {
    id: item._id,
    revision: 2,
    changes: { name: "Refund", notes: "", date: today, amount: 1500n },
  });
  postedPage.unmount();
});
