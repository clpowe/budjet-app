/// <reference types="node" />
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test, expect, type Page } from "@playwright/test";
import { addLocalDays, getLocalDateKey } from "../../shared/utils/local-date";

// Households are activated only on the harness's disposable local backend.
function convex(...args: string[]) {
  const { cwd } = JSON.parse(readFileSync(join(tmpdir(), "daily-funds-pw-4109.json"), "utf8")) as {
    cwd: string;
  };
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !/^(CONVEX_|NUXT_|BETTER_AUTH_|SITE_URL$)/.test(key),
    ),
  );
  return execFileSync(resolve("node_modules/.bin/convex"), args, {
    cwd,
    env: { ...env, CONVEX_AGENT_MODE: "anonymous" },
    encoding: "utf8",
  });
}

const run = (name: string, args: object) =>
  JSON.parse(convex("run", name, JSON.stringify(args)) || "null") as Record<string, unknown>;

async function register(page: Page, name: string) {
  await page.goto("/auth/sign-up");
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await page.locator('[name="name"]').fill(name);
  await page.locator('[name="email"]').fill(`${crypto.randomUUID()}@example.com`);
  await page.locator('[name="password"]').fill(crypto.randomUUID());
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("heading", { name: "Set up your household" })).toBeVisible();
}

async function addBill(page: Page, name: string, amount: string, date: string) {
  await page.getByRole("button", { name: "+ Add entry" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name").fill(name);
  await dialog.getByLabel("Amount").fill(amount);
  await dialog.getByLabel("Date").fill(date);
  await dialog.getByLabel("Repeat").selectOption("Monthly");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toBeHidden();
}

async function fits(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

test("a household reviews, resolves, survives a conflict and undoes across a correction", async ({
  page,
  browser,
}, info) => {
  test.setTimeout(240_000);
  const shot = (target: Page, name: string) =>
    target.screenshot({ path: info.outputPath(`${name}.png`), fullPage: true });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));

  await register(page, "Alex");
  await page.locator('[name="householdName"]').fill("Bills family");
  await page.getByLabel("Daily budget").fill("100");
  await page.getByRole("button", { name: "Create household" }).click();
  await expect(page.locator(".balance")).toBeVisible();
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  await page.getByText("Invite someone").click();
  const code = await page.locator("output").innerText();

  await page.getByRole("link", { name: "Bills", exact: true }).click();
  await page.getByLabel("Current account balance").fill("500.00");
  await page.getByRole("button", { name: "Start without bills" }).click();
  const today = getLocalDateKey(Date.now(), "America/New_York");
  // Far enough back to leave several monthly occurrences unpaid.
  await addBill(page, "Internet", "65", addLocalDays(today, -100));
  await addBill(page, "Rent", "900", addLocalDays(today, 9));

  const raw = convex("data", "households", "--format", "jsonl");
  // The CLI prints int64 money as `10000n`, which is not JSON; only the id is needed.
  const row = raw.split("\n").find((line) => line.includes('"Bills family"'))!;
  const householdId = /"_id": "(\w+)"/.exec(row)![1]!;
  run("billMigration:startMigration", { householdId });
  for (let i = 0; i < 20; i++) {
    const batch = run("billMigration:runMigrationBatch", { householdId });
    if (batch.status === "review") break;
  }

  await expect(page.getByRole("heading", { name: "Review before switching" })).toBeVisible();
  await expect(page.locator(".account__top")).toContainText("ESTIMATE INCOMPLETE");
  await expect(page.getByRole("button", { name: "+ Add entry" })).toHaveCount(0);
  await fits(page);
  await shot(page, "1-review-mobile");
  await page.getByRole("button", { name: "Confirm", exact: true }).click();
  await expect(page.getByText("Everything is reviewed.")).toBeVisible();

  for (let i = 0; i < 20; i++) {
    const check = run("billMigration:verifyMigration", { householdId });
    if (check.done ?? check.isDone ?? check.ok !== undefined) break;
  }
  run("billMigration:activateRollout", { householdId });

  await expect(page.getByRole("heading", { name: "Overdue" })).toBeVisible();
  await expect(page.locator(".balance")).toHaveText("$500.00");
  // Rent falls after the next payday, so only the overdue Internet bills come out first.
  await expect(page.locator(".status")).toHaveAttribute("data-status", "funded");
  const owed = await page.locator(".overdue__item").count();
  expect(owed).toBeGreaterThanOrEqual(3);
  await fits(page);
  await shot(page, "2-overdue-mobile");

  await page.setViewportSize({ width: 320, height: 700 });
  await fits(page);
  await shot(page, "3-narrow");
  await page.setViewportSize({ width: 1280, height: 900 });
  await fits(page);
  await shot(page, "4-desktop");
  await page.setViewportSize({ width: 412, height: 839 });

  // Keyboard: open the oldest bill, leave, and come back to where focus was.
  const oldest = page.locator(".overdue__row").first();
  await oldest.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("button", { name: /Mark paid/ })).toBeVisible();
  await shot(page, "5-resolve-mobile");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(oldest).toBeFocused();

  // Two members act on overlapping selections.
  const partnerContext = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const partner = await partnerContext.newPage();
  try {
    await register(partner, "Sam");
    await partner.getByRole("button", { name: "Join existing" }).click();
    await partner.locator('[name="inviteCode"]').fill(code);
    await partner.getByRole("button", { name: "Join household" }).click();
    await expect(partner.locator(".balance")).toBeVisible();
    await partner.getByRole("link", { name: "Bills", exact: true }).click();
    await expect(partner.locator(".overdue__item")).toHaveCount(owed);

    await page.getByRole("button", { name: "Select several" }).click();
    await page.getByRole("button", { name: /Select oldest/ }).click();
    // The bulk bar must sit above the app's bottom navigation, not under it.
    const bar = page.getByRole("button", { name: `Resolve ${owed} selected` });
    await expect(bar).toBeInViewport({ ratio: 1 });
    await bar.click({ trial: true });
    await page.screenshot({ path: info.outputPath("5b-bulk-viewport.png") });
    await page.getByRole("button", { name: `Resolve ${owed} selected` }).click();
    await expect(dialog.getByText(`${owed} selected · total`)).toBeVisible();

    await partner.locator(".overdue__row").first().click();
    await partner.getByRole("dialog").getByRole("button", { name: /^Skip/ }).click();
    await expect(partner.locator(".overdue__item")).toHaveCount(owed - 1);

    await expect(dialog.getByText("Nothing was saved.")).toBeVisible();
    await expect(
      dialog.getByText(/Internet \(due .+\) was already resolved by Sam\./),
    ).toBeVisible();
    await expect(dialog.getByRole("button", { name: /Mark paid/ })).toBeDisabled();
    await shot(page, "6-conflict-mobile");
    await dialog.getByRole("button", { name: "I’ve reviewed this" }).click();
    await dialog.getByRole("button", { name: /Mark paid/ }).click();
    await expect(dialog).toBeHidden();
    await expect(page.locator(".overdue__item")).toHaveCount(0);
    const paid = 500 - 65 * (owed - 1);
    await expect(page.locator(".balance")).toHaveText(`$${paid.toFixed(2)}`);
    await expect(partner.locator(".balance")).toHaveText(`$${paid.toFixed(2)}`);

    // A later correction makes undo ask which balance to keep.
    await page.getByRole("button", { name: "Correct balance" }).click();
    await dialog.getByLabel("Actual balance").fill("1000");
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.locator(".balance")).toHaveText("$1,000.00");

    await page.getByRole("button", { name: "Activity", exact: true }).click();
    await page.locator(".history summary").first().click();
    await page.getByRole("button", { name: "Undo · Internet" }).first().click();
    await expect(dialog.getByText("Keep current balance")).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Undo" })).toBeDisabled();
    await shot(page, "7-checkpoint-mobile");
    await dialog.getByRole("radio", { name: /Keep current balance/ }).check();
    await dialog.getByRole("button", { name: "Undo" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.locator(".balance")).toHaveText("$1,000.00");
    await shot(page, "8-activity-mobile");
    await page.getByRole("button", { name: "Upcoming", exact: true }).click();
    await expect(page.locator(".overdue__item")).toHaveCount(1);

    // Payday planning previews first and leaves the default alone.
    await page.locator(".disclose summary").filter({ hasText: "Next payday" }).click();
    await page.getByRole("button", { name: "Plan deposit" }).click();
    await dialog.getByLabel("Expected deposit ($)").fill("1800");
    await expect(dialog.getByText(/Recommended/)).toBeVisible();
    await shot(page, "9-payday-mobile");
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(dialog).toBeHidden();
    await expect(
      page.locator(".disclose summary").filter({ hasText: "Next payday" }),
    ).toContainText("$1,800.00");
  } finally {
    await partnerContext.close();
  }
  expect(errors).toEqual([]);
});
