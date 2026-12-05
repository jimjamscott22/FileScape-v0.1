import { expect, test, type Page } from "@playwright/test";

async function chooseDemo(page: Page) {
  await page.goto("/");
  await expect(page.getByText("Browser demo", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Choose demo folder" }).click();
}

test("browses a completed scan and inspects an exact 64-bit file size", async ({ page }) => {
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(error.message));
  await chooseDemo(page);
  await page.getByRole("checkbox", { name: "Include hidden entries" }).uncheck();
  await page.getByRole("button", { name: "Start scan" }).click();

  await expect(page.getByRole("contentinfo").getByRole("status")).toHaveText("Completed");
  await expect(page.getByRole("table").getByText(".preferences")).toHaveCount(0);
  await page.getByRole("button", { name: "Enter Projects" }).click();
  await page.getByRole("button", { name: "data.csv" }).click();
  const inspector = page.getByRole("complementary", { name: "Inspector" });
  await expect(inspector.getByText("/FileScape Demo/Projects/data.csv")).toBeVisible();
  await expect(inspector.getByText("9,007,199,254,740,993 B")).toBeVisible();
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(page.getByRole("heading", { name: "FileScape Demo" })).toBeVisible();
  await page.getByRole("button", { name: "Forward", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Projects" })).toBeVisible();
  expect(problems).toEqual([]);
});

test("cancels, shows partial results, and replaces the index on a subsequent scan", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 667 });
  await chooseDemo(page);
  await page.getByRole("button", { name: "Start scan" }).click();
  await page.getByRole("button", { name: "Cancel scan" }).click();
  await expect(page.getByRole("contentinfo").getByRole("status")).toHaveText("Canceled · partial results");
  await expect(page.getByText("Partial results · totals reflect observed entries.")).toBeVisible();

  await page.getByRole("button", { name: "Choose demo folder" }).click();
  await page.getByRole("textbox", { name: "Exclude names (one per line)" }).fill("Projects");
  await page.getByRole("button", { name: "Start scan" }).click();
  await expect(page.getByRole("contentinfo").getByRole("status")).toHaveText("Completed");
  await expect(page.getByRole("table").getByText("Projects")).toHaveCount(0);
  await page.getByRole("button", { name: "Enter Notes" }).click();
  await expect(page.getByRole("heading", { name: "Notes" })).toBeVisible();
  expect(await page.locator("body").evaluate((body) => body.scrollWidth)).toBe(375);
});

test("keeps the selected root when an exclusion is invalid", async ({ page }) => {
  await chooseDemo(page);
  const exclusions = page.getByRole("textbox", { name: "Exclude names (one per line)" });
  await exclusions.fill("Projects/data.csv");
  await page.getByRole("button", { name: "Start scan" }).click();
  await expect(page.getByRole("alert")).toContainText("without path separators");
  await expect(exclusions).toHaveValue("Projects/data.csv");
});
