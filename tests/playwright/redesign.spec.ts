import { test, expect, type Page } from "@playwright/test";

async function createHousehold(page: Page) {
  const email = `${globalThis.crypto.randomUUID()}@example.com`;
  const password = globalThis.crypto.randomUUID();
  await page.goto("/auth/sign-up");
  await page.locator('[name="name"]').fill("Alex");
  await page.locator('[name="email"]').fill(email);
  await page.locator('[name="password"]').fill(password);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("heading", { name: "Set up your household" })).toBeVisible();
  await page.locator('[name="householdName"]').fill("Test family");
  await page.getByLabel("Daily budget").fill("100");
  await page.getByRole("button", { name: "Create household" }).click();
  await expect(page.locator(".balance")).toHaveText("$100.00");
}

test("Plan and Savings flow funds goals and records purchases without touching Today", async ({
  page,
}) => {
  await createHousehold(page);

  await page.getByRole("link", { name: "Plan", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Plan", exact: true })).toBeVisible();
  await expect(page.locator(".pool-hero__amount")).toHaveText("$0.00");

  // Create a new active goal (Start saving now defaults to true)
  await page.getByRole("button", { name: "+ New plan" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name").fill("Espresso machine");
  await dialog.getByLabel("Estimated cost ($)").fill("200");
  await expect(dialog.getByLabel(/Start saving now/)).toBeChecked();
  await dialog.getByRole("button", { name: "Create plan" }).click();
  await expect(dialog).toBeHidden();

  const queue = page.getByRole("region", { name: "Saving for" });
  await expect(queue).toContainText("Espresso machine");
  await expect(queue).toContainText("$0 SAVED · $200 LEFT");

  // Deposit a windfall and verify the pool updates and funds the goal
  await page.getByRole("button", { name: "+ Add / Windfall" }).click();
  await dialog.getByLabel("Amount in dollars").fill("300");
  await dialog.getByLabel("Label").fill("Tax refund");
  await dialog.getByRole("button", { name: "Add deposit" }).click();
  await expect(dialog).toBeHidden();

  await expect(page.locator(".pool-hero__amount")).toHaveText("$300.00");
  await expect(queue).toContainText("READY");
  await expect(queue).toContainText("$200 / $200 FUNDED");

  // Withdraw part of the savings pool
  await page.getByRole("button", { name: "Withdraw", exact: true }).click();
  await dialog.getByLabel("Amount in dollars").fill("50");
  await dialog.getByLabel("Label").fill("Emergency repair");
  await dialog.getByRole("button", { name: "Record withdrawal" }).click();
  await expect(dialog).toBeHidden();

  await expect(page.locator(".pool-hero__amount")).toHaveText("$250.00");

  // Verify entries appear on the Savings tab
  await page.getByRole("button", { name: "Savings", exact: true }).click();
  await expect(page.locator(".savings-hero__amount")).toHaveText("$250.00");
  await expect(page.getByRole("region", { name: "Savings activity" })).toContainText("Tax refund");
  await expect(page.getByRole("region", { name: "Savings activity" })).toContainText(
    "Emergency repair",
  );

  // Return to Goals tab and open Goal Detail (/plan/[id])
  await page.getByRole("button", { name: "Goals", exact: true }).click();
  await queue.getByRole("link", { name: "Espresso machine", exact: true }).click();
  await expect(page).toHaveURL(/\/plan\/.+/);
  await expect(page.getByRole("heading", { name: "Espresso machine" })).toBeVisible();

  // Record the purchase from the independent savings pool
  await page.getByRole("button", { name: "Record purchase" }).click();
  await dialog.getByLabel("Actual purchase amount in dollars").fill("195");
  await dialog.getByRole("button", { name: "Record $195 purchase" }).click();
  await expect(dialog).toBeHidden();

  await expect(page.locator(".detail-hero__paid")).toHaveText("$195.00");
  await expect(page.locator(".plan-detail")).toContainText("PURCHASED");

  // Return to Plan and confirm pool decreased by $195 ($250 -> $55)
  await page.getByRole("link", { name: /ALL PLANS/ }).click();
  await expect(page.locator(".pool-hero__amount")).toHaveText("$55.00");

  // Verify Today's daily spending ledger is completely untouched
  await page.getByRole("link", { name: "Today", exact: true }).click();
  await expect(page.locator(".balance")).toHaveText("$100.00");
  await expect(page.locator(".rows")).toContainText("No expenses");
});

test("appearance theme switches between Dark, Light, and System with persistence", async ({
  page,
}) => {
  await createHousehold(page);
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  const themeGroup = page.getByRole("group", { name: "Color theme" });

  await themeGroup.getByRole("button", { name: "Dark" }).click();
  await expect
    .poll(() => page.evaluate(() => document.documentElement.dataset.modeTheme))
    .toBe("dark");

  await page.reload();
  await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => document.documentElement.dataset.modeTheme))
    .toBe("dark");

  await page
    .getByRole("group", { name: "Color theme" })
    .getByRole("button", { name: "Light" })
    .click();
  await expect
    .poll(() => page.evaluate(() => document.documentElement.dataset.modeTheme))
    .toBe("light");

  await page
    .getByRole("group", { name: "Color theme" })
    .getByRole("button", { name: "System" })
    .click();
  await expect
    .poll(() => page.evaluate(() => document.documentElement.dataset.modeTheme))
    .toBeUndefined();
});

test("responsive 3-tier navigation renders cleanly with zero horizontal overflow", async ({
  page,
}) => {
  await createHousehold(page);

  const routes = ["/home", "/history", "/bills", "/plan", "/household"] as const;
  const tiers = [
    { name: "mobile", width: 390, height: 844, expectNav: "bottom" },
    { name: "tablet", width: 1194, height: 834, expectNav: "rail" },
    { name: "desktop", width: 1440, height: 900, expectNav: "sidebar" },
  ] as const;

  for (const tier of tiers) {
    await page.setViewportSize({ width: tier.width, height: tier.height });

    for (const route of routes) {
      await page.goto(route);
      const nav = page.locator("nav.app-nav");
      await expect(nav).toBeVisible();
      await expect(nav.locator("a")).toHaveCount(5);

      const metrics = await page.evaluate(() => {
        const navEl = document.querySelector("nav.app-nav")!;
        const rect = navEl.getBoundingClientRect();
        const wordmark = navEl.querySelector(".app-nav__brand-full");
        return {
          scrollWidth: document.documentElement.scrollWidth,
          clientWidth: document.documentElement.clientWidth,
          navWidth: Math.round(rect.width),
          navLeft: Math.round(rect.left),
          navBottom: Math.round(rect.bottom),
          viewportHeight: window.innerHeight,
          wordmarkVisible: wordmark ? wordmark.getBoundingClientRect().width > 0 : false,
        };
      });

      expect(
        metrics.scrollWidth,
        `${tier.name} overflow on ${route}: ${metrics.scrollWidth} > ${metrics.clientWidth}`,
      ).toBeLessThanOrEqual(metrics.clientWidth);

      if (tier.expectNav === "bottom") {
        expect(metrics.navBottom).toBe(metrics.viewportHeight);
        expect(metrics.wordmarkVisible).toBe(false);
      } else if (tier.expectNav === "rail") {
        expect(metrics.navLeft).toBe(0);
        expect(metrics.navWidth).toBe(104);
        expect(metrics.wordmarkVisible).toBe(false);
      } else {
        expect(metrics.navLeft).toBe(0);
        expect(metrics.navWidth).toBe(248);
        expect(metrics.wordmarkVisible).toBe(true);
        await expect(nav).toContainText("the money talk");
      }
    }
  }
});
