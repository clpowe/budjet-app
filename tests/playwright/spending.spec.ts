import { addLocalDays, getLocalDateKey, getLocalDayBounds } from "../../shared/utils/local-date";
import { test, expect, type Page } from "@playwright/test";

function randomId() {
  return globalThis.crypto.randomUUID();
}

async function register(page: Page, name: string) {
  const email = randomId() + "@example.com";
  const password = randomId();
  await page.goto("/auth/sign-up");
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await page.locator('[name="name"]').fill(name);
  await page.locator('[name="email"]').fill(email);
  await page.locator('[name="password"]').fill(password);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("heading", { name: "Set up your household" })).toBeVisible();
  return { email, password };
}

async function create(page: Page) {
  const credentials = await register(page, "Alex");
  await page.locator('[name="householdName"]').fill("Test family");
  await page.getByLabel("Daily budget").fill("100");
  await page.getByRole("button", { name: "Create household" }).click();
  await expect(page.locator(".balance")).toHaveText("$100.00");
  return credentials;
}

async function add(page: Page, amount: string, name = "", date?: string) {
  await page.getByRole("button", { name: "Add expense" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Amount in dollars").fill(amount);
  if (name) await dialog.getByLabel("Description").fill(name);
  if (date) await dialog.getByLabel("Date").fill(date);
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toBeHidden();
}

test("amount-only entry persists and overspending does not block purchases", async ({ page }) => {
  await create(page);
  await add(page, ".75");
  await expect(page.locator(".balance")).toHaveText("$99.25");
  await page.reload();
  await expect(page.locator(".rows")).toContainText("Alex");
  await add(page, "100", "Groceries");
  await expect(page.locator(".summary")).toContainText("Over budget");
  await expect(page.locator(".balance")).toHaveText("$0.75");
  await add(page, "1");
  await expect(page.locator(".balance")).toHaveText("$1.75");
});

test("both household members see additions, corrections, deletion and undo live", async ({
  page,
  browser,
}) => {
  await create(page);
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  await page.getByText("Invite someone").click();
  const code = await page.locator("output").innerText();
  await page.getByRole("link", { name: "Today" }).click();
  const partner = await browser.newPage();
  try {
    await register(partner, "Sam");
    await partner.getByRole("button", { name: "Join existing" }).click();
    await partner.locator('[name="inviteCode"]').fill(code);
    await partner.getByRole("button", { name: "Join household" }).click();
    await add(partner, "24.50", "Lunch");
    await expect(page.locator(".balance")).toHaveText("$75.50");
    await page.getByRole("button", { name: /Lunch.*Sam/ }).click();
    await page.getByLabel("Amount in dollars").fill("20");
    await page.getByRole("button", { name: "Save" }).click();
    await expect(partner.locator(".balance")).toHaveText("$80.00");
    await page.getByRole("button", { name: /Lunch.*Sam/ }).click();
    await page.getByRole("button", { name: "Delete expense" }).press("Enter");
    const undo = page.getByRole("button", { name: "Undo" });
    await expect(undo).toBeFocused();
    await expect(partner.locator(".balance")).toHaveText("$100.00");
    await expect(partner.locator(".rows")).toContainText("No expenses");
    await page.reload();
    await undo.press("Enter");
    await expect(page.getByRole("button", { name: /Lunch.*Sam/ })).toBeFocused();
    await expect(partner.getByRole("button", { name: /Lunch.*Sam/ })).toContainText("$20.00");
    await expect(page.locator(".balance")).toHaveText("$80.00");
  } finally {
    await partner.close();
  }
});

test("backdated spending stays on its own day when the budget changes", async ({ page }) => {
  await create(page);
  const today = getLocalDateKey(Date.now(), "America/New_York");
  const yesterday = addLocalDays(today, -1);
  const sameMonth = today.slice(0, 7) === yesterday.slice(0, 7);
  await add(page, "12.34", "Dinner", yesterday);
  await expect(page.locator(".balance")).toHaveText("$100.00");
  await page.getByRole("link", { name: "View in History" }).click();
  await expect(page.locator(".rows")).toContainText("Dinner");
  await expect(page.locator(".grid [aria-pressed=true]")).toContainText("$12.34");
  await page.getByRole("link", { name: "Today" }).click();
  await add(page, "5", "Coffee");
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  await expect(page.getByLabel("Daily budget in dollars")).toHaveValue("100.00");
  await page.getByLabel("Daily budget in dollars").fill("75");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Daily budget saved.")).toBeVisible();
  await page.getByRole("link", { name: "History" }).click();
  await expect(page.locator(".balance")).toHaveText("$70.00");
  await expect(page.locator(".calendar strong")).toHaveText(sameMonth ? "$17.34" : "$5.00");
  if (!sameMonth) await page.getByRole("button", { name: "Previous month" }).click();
  await page.locator(".grid button").filter({ hasText: "$12.34" }).click();
  await expect(page.locator(".balance")).toHaveText("$87.66");
  await expect(page.locator(".rows")).toContainText("Dinner");
  await expect(page.locator(".rows")).not.toContainText("Coffee");
});

test("invalid amounts and offline saves are blocked without discarding a draft", async ({
  page,
  context,
}) => {
  await create(page);
  await page.getByRole("button", { name: "Add expense" }).click();
  const dialog = page.getByRole("dialog");
  const save = dialog.getByRole("button", { name: "Save" });
  const amount = dialog.getByLabel("Amount in dollars");
  for (const value of ["0", "-2", "1.999"]) {
    await amount.fill(value);
    await save.click();
    await expect(dialog.getByRole("alert")).toContainText("greater than zero");
  }
  await amount.fill("2.25");
  await context.setOffline(true);
  await expect(save).toBeDisabled();
  await expect(dialog.getByRole("alert")).toContainText("Reconnect");
  await context.setOffline(false);
  await expect(save).toBeEnabled();
  await expect(amount).toHaveValue("2.25");
  await save.click();
  await expect(page.locator(".balance")).toHaveText("$97.75");
});

test("household midnight resets overspending even on a phone in another timezone", async ({
  page,
}) => {
  await create(page);
  await add(page, "110", "Dinner");
  await expect(page.locator(".summary")).toContainText("Over budget");
  const zone = "America/New_York";
  const today = getLocalDateKey(Date.now(), zone);
  const { endExclusiveTimestamp } = getLocalDayBounds(today, zone);
  await page.clock.setFixedTime(endExclusiveTimestamp - 1000);
  await expect(page.locator(".balance")).toHaveText("$10.00");
  // Simulate a suspended phone returning after the household crossed midnight.
  await page.clock.setFixedTime(endExclusiveTimestamp);
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(page.locator(".balance")).toHaveText("$100.00");
  await expect(page.locator(".rows")).toContainText("No expenses");
});

test("signing out protects shared spending and signing back in restores it", async ({ page }) => {
  const { email, password } = await create(page);
  await add(page, "16.99", "Books");
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  await page.getByRole("button", { name: "Sign out" }).click();
  const signIn = page.getByRole("button", { name: "Sign in", exact: true });
  await expect(signIn).toBeVisible();
  await page.goto("/home");
  await expect(signIn).toBeVisible();
  await expect(page.getByText("Books")).toHaveCount(0);
  await page.locator('[name="email"]').fill(email);
  await page.locator('[name="password"]').fill(password);
  await signIn.click();
  await expect(page.locator(".balance")).toHaveText("$83.01");
  await expect(page.locator(".rows")).toContainText("Books");
});

test("monthly pace updates on Home without blocking spending", async ({ page }) => {
  await create(page);
  const overview = page.getByRole("region", { name: /overview/ });
  await expect(overview).toContainText("On track");
  await add(page, "3200");
  await expect(overview).toContainText("Over budget");
  await expect(overview.locator(".daily dd")).toHaveText("$0.00");
  await add(page, "1");
  await expect(overview).toContainText("$3,201.00 spent");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("a rejected replacement clears the old bills and requires a deliberate skip", async ({
  page,
}) => {
  await create(page);
  await page.getByRole("link", { name: "Bills" }).click();
  await page.getByLabel("Current account balance").fill("100");
  const upload = (json: string) =>
    page.getByLabel("Load saved bills").setInputFiles({
      name: "bills.json",
      mimeType: "application/json",
      // @ts-ignore The Playwright runner provides Node Buffer; the app tsconfig omits Node types.
      buffer: Buffer.from(json),
    });
  await upload('[{"name":"Old bill","date":"","cents":2345,"notes":""}]');
  await expect(page.getByText("Old bill")).toBeVisible();
  await upload("[]");
  await expect(page.getByRole("alert")).toContainText("No bills loaded");
  await expect(page.getByText("Old bill")).toHaveCount(0);
  const start = page.getByRole("button", { name: "Start without bills" });
  await expect(start).toBeDisabled();
  await page.getByRole("button", { name: "Skip import" }).click();
  await start.click();
  await expect(page.locator(".balance")).toHaveText("$100.00");
  await expect(page.locator("main")).not.toContainText("Old bill");
});

test("Bills imports schedules, reconciles manually, and never changes Today", async ({ page }) => {
  await create(page);
  await page.getByRole("link", { name: "Bills" }).click();
  await page.getByLabel("Current account balance").fill("400");
  await page.locator("input[type=file]").setInputFiles({
    name: "bills.json",
    mimeType: "application/json",
    // @ts-ignore The Playwright runner provides Node Buffer; the app tsconfig omits Node types.
    buffer: Buffer.from(
      JSON.stringify([
        { name: "Phone", date: "", cents: 4000, notes: "Shared" },
        { name: "Water", date: "", cents: 3500, notes: "" },
      ]),
    ),
  });
  await page.getByRole("checkbox", { name: /Water/ }).check();
  await page.getByRole("button", { name: "Set up account" }).click();
  await expect(page.locator(".balance")).toHaveText("$400.00");
  const month = page.locator(".month-picker h2");
  const initial = await month.innerText();
  const deposits = await page.locator("article.deposit").count();
  const bill = (name: string) => page.locator(".entry .details").filter({ hasText: name });
  await expect(bill("Water")).toHaveCount(0);
  await page.getByRole("button", { name: "Next month" }).click();
  await expect(month).not.toHaveText(initial);
  await expect(page.locator(".account__top")).toContainText("Carryover");
  const carryover = (360 + deposits * 2700).toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
  });
  await expect(page.locator(".balance")).toHaveText(carryover);
  await expect(page.locator(".allowance-ruler--payday")).toContainText("PROJECTED LEFT");
  await expect(page.locator(".recommended")).toHaveText("$2,700.00");
  await expect(bill("Water")).toBeEnabled();
  await page.getByRole("button", { name: "Previous month" }).click();
  await expect(month).toHaveText(initial);
  await bill("Phone").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Mark paid" }).click();
  await dialog.getByLabel("Amount").fill("41.50");
  await dialog.getByRole("button", { name: "Mark paid" }).click();
  await expect(page.locator(".balance")).toHaveText("$358.50");
  await page.getByRole("button", { name: /Add entry/ }).click();
  await dialog.getByRole("button", { name: "Money in" }).click();
  await dialog.getByLabel("Name").fill("Wages");
  await dialog.getByLabel("Amount").fill("250");
  await dialog.getByLabel("Repeat").selectOption({ label: "Every two weeks" });
  await dialog.getByLabel("Use as payday").check();
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(page.locator(".account")).toContainText("Before payday");
  await expect(page.locator(".balance")).toHaveText("$358.50");
  await page.getByRole("button", { name: "Mark received · Wages" }).click();
  await dialog.getByRole("button", { name: "Mark received" }).click();
  await expect(page.locator(".balance")).toHaveText("$608.50");
  await page.getByRole("button", { name: "Correct balance" }).click();
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog.getByRole("alert")).toHaveText("The balance is already correct.");
  await dialog.getByLabel("Actual balance").fill("600");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(page.locator(".balance")).toHaveText("$600.00");
  await page.getByRole("button", { name: "Activity" }).click();
  await expect(page.locator(".entries")).toContainText("-$8.50");
  await page.getByRole("button", { name: "Previous month" }).click();
  await expect(page.locator(".entries")).toContainText("No posted entries this month");
  await page.getByRole("button", { name: "This month" }).click();
  await expect(page.locator(".details").filter({ hasText: "Balance correction" })).toContainText(
    "After $600.00",
  );
  await expect(page.locator(".details").filter({ hasText: "Phone" })).toContainText(
    "After $358.50",
  );
  await expect(page.locator(".details").filter({ hasText: /^Opening balance/ })).toContainText(
    "After $400.00",
  );
  await page.reload();
  await expect(page.locator(".balance")).toHaveText("$600.00");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByRole("link", { name: "Today" }).click();
  await expect(page.locator(".balance")).toHaveText("$100.00");
});

test("payday projections leave the actual balance unchanged until confirmation", async ({
  page,
}) => {
  await create(page);
  await page.getByRole("link", { name: "Bills" }).click();
  await page.getByLabel("Current account balance").fill("20");
  await page.getByRole("button", { name: "Start without bills" }).click();
  await expect(page.locator(".recommended")).toHaveText("$2,700.00");
  await page.getByRole("button", { name: "Payday settings" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Minimum balance").fill("125");
  await dialog.getByLabel("Expected deposit per payday").fill("1850.50");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(page.locator(".recommended")).toHaveText("$1,850.50");
  await expect(page.locator(".balance")).toHaveText("$20.00");
  await expect(page.locator(".allowance-ruler--warning")).toContainText("PROJECTED LEFT");
  await page.locator(".funding summary").click();
  await page.locator(".funding").getByRole("button", { name: "Confirm deposit" }).click();
  await expect(dialog).toContainText(/Projected deposit\s*\$1,850\.50/);
  await expect(dialog.getByLabel("Actual deposit")).toHaveValue("");
  await dialog.getByRole("button", { name: "Record deposit" }).click();
  await expect(dialog.getByLabel("Actual deposit")).toBeFocused();
  await dialog.getByLabel("Actual deposit").fill("110");
  await dialog.getByRole("button", { name: "Record deposit" }).click();
  await expect(page.locator(".balance")).toHaveText("$130.00");
  await expect(page.locator(".recommended")).toHaveText("$1,850.50");
  await page.reload();
  await expect(page.locator(".balance")).toHaveText("$130.00");
  await page.getByRole("button", { name: "Activity" }).click();
  await expect(page.locator(".entries")).toContainText("Payday deposit");
  await expect(page.locator(".entries")).toContainText("+$110.00");
});

test("Bills lets you correct and remove a posted payment without changing the schedule", async ({
  page,
}) => {
  await create(page);
  await page.getByRole("link", { name: "Bills" }).click();
  await page.getByLabel("Current account balance").fill("400");
  await page.getByRole("button", { name: "Start without bills" }).click();
  await page.getByRole("button", { name: /Add entry/ }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name").fill("Phone");
  await dialog.getByLabel("Amount").fill("50");
  await dialog.getByLabel("Repeat").selectOption({ label: "Monthly" });
  await dialog.getByLabel("Already paid").check();
  await dialog.getByRole("button", { name: "Save" }).click();
  const balance = page.locator(".balance");
  await expect(balance).toHaveText("$350.00");
  await page.getByRole("button", { name: "Activity" }).click();
  await page.getByRole("button", { name: /Phone.*Edit/ }).click();
  await dialog.getByLabel("Name").fill("Mobile");
  await dialog.getByLabel("Amount").fill("42.25");
  await dialog.getByLabel("Notes").fill("Corrected");
  const previousMonth = addLocalDays(
    getLocalDateKey(Date.now(), "America/New_York").slice(0, 7) + "-01",
    -1,
  );
  await dialog.getByLabel("Posting date").fill(previousMonth);
  await dialog.getByRole("button", { name: "Save changes" }).click();
  await expect(balance).toHaveText("$357.75");
  const posted = page.getByRole("button", { name: /Mobile.*Edit/ });
  await expect(posted).toContainText("Corrected");
  await posted.click();
  await dialog.getByRole("button", { name: "Remove transaction" }).click();
  await dialog.getByRole("button", { name: "Back" }).click();
  await expect(dialog.getByLabel("Amount")).toHaveValue("42.25");
  await dialog.getByRole("button", { name: "Remove transaction" }).click();
  await dialog.getByRole("button", { name: "Confirm removal" }).click();
  await expect(posted).toHaveCount(0);
  await expect(balance).toHaveText("$400.00");
  await page.reload();
  await expect(balance).toHaveText("$400.00");
  await page.getByRole("button", { name: "Next month" }).click();
  await expect(page.locator(".entry .details").filter({ hasText: "Phone" })).toBeEnabled();
});

test("narrow screens keep focused actions above navigation and amounts readable at 200%", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 720 });
  await create(page);
  await add(page, "22", "Lunch");
  await page.evaluate(() => {
    document.documentElement.style.fontSize = "200%";
  });
  const checkLayout = async () => {
    await expect(page.locator(".balance")).toBeVisible();
    expect(
      await page.locator(".balance").evaluate((el) => {
        const height = parseFloat(getComputedStyle(el).lineHeight);
        return (
          el.scrollWidth <= el.clientWidth &&
          el.clientHeight <= Math.ceil(height) &&
          document.documentElement.scrollWidth <= innerWidth
        );
      }),
    ).toBe(true);
    const links = page.locator("nav a");
    expect(
      await links.evaluateAll((items) =>
        items.every((link) => link.scrollWidth <= link.clientWidth && link.clientHeight >= 44),
      ),
    ).toBe(true);
  };
  await checkLayout();
  await page.evaluate(() => {
    document.documentElement.style.fontSize = "";
  });
  const checkTabs = async () => {
    await page.locator("main button").first().focus();
    for (let i = 0; i < 45; i++) {
      await page.keyboard.press("Tab");
      if (await page.locator("nav a:focus").count()) {
        await page.keyboard.press("Shift+Tab");
        await expect(page.locator("main :focus")).toBeInViewport({ ratio: 1 });
        return;
      }
      const focused = page.locator("main :focus");
      await expect(focused).toBeVisible();
      expect(
        await focused.evaluate(
          (el) =>
            el.getBoundingClientRect().bottom <=
            document.querySelector("nav")!.getBoundingClientRect().top,
        ),
        await focused.evaluate((el) => el.getAttribute("aria-label") ?? el.textContent ?? ""),
      ).toBe(true);
    }
    throw Error("Tab did not reach navigation");
  };
  await page.getByRole("link", { name: "History", exact: true }).tap();
  await page.getByRole("button", { name: "Previous month" }).tap();
  await expect(page.locator(".balance")).toBeVisible();
  await checkTabs();
  await page.getByRole("link", { name: "Bills" }).tap();
  await page.getByLabel("Current account balance").fill("1250");
  await page.getByRole("button", { name: "Start without bills" }).tap();
  await expect(page.locator(".balance")).toBeVisible();
  await checkTabs();
  await page.evaluate(() => {
    document.documentElement.style.fontSize = "200%";
  });
  await checkLayout();
  expect(
    await page.locator(".month-picker h2").evaluate((el) => {
      const range = document.createRange();
      range.setStart(el.firstChild!, 0);
      range.setEnd(el.firstChild!, el.textContent!.indexOf(" "));
      return range.getClientRects().length;
    }),
  ).toBe(1);
});

test("the password toggle stays on one line without changing the field label", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto("/auth/sign-up");
  const password = page.getByLabel("Password", { exact: true });
  await password.fill("example only");
  for (const action of ["Show", "Hide"]) {
    const button = page.getByRole("button", { name: action + " password" });
    expect(
      await button.evaluate((el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        return range.getClientRects().length;
      }),
    ).toBe(1);
    await button.tap();
    await expect(password).toHaveAttribute("type", action === "Show" ? "text" : "password");
  }
});
