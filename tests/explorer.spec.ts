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

test("sorts entries by size by default and supports column sorting and folders-first", async ({ page }) => {
  await chooseDemo(page);
  await page.getByRole("button", { name: "Start scan" }).click();
  await expect(page.getByRole("contentinfo").getByRole("status")).toHaveText("Completed");

  const rowNames = () => page.locator("tbody tr td:first-child button").allTextContents();
  await expect.poll(rowNames).toEqual(["Projects", "Notes", ".preferences"]);

  // Toggle Logical size to ascending: smallest (.preferences) first
  await page.getByRole("button", { name: /Logical size/ }).click();
  await expect.poll(rowNames).toEqual([".preferences", "Notes", "Projects"]);

  // Enable Folders first while still sorting by Logical size ascending
  await page.getByRole("checkbox", { name: "Folders first" }).check();
  await expect.poll(rowNames).toEqual(["Notes", "Projects", ".preferences"]);

  // Sort by Name ascending, then verify sort persists when entering Projects
  await page.getByRole("button", { name: /Name/ }).click();
  await expect.poll(rowNames).toEqual(["Notes", "Projects", ".preferences"]);
  await page.getByRole("button", { name: "Enter Projects" }).click();
  await expect.poll(rowNames).toEqual(["data.csv", "README.md"]);
});

test("keeps directory tree decoupled from table sort and supports direct sibling navigation", async ({ page }) => {
  await chooseDemo(page);
  await page.getByRole("button", { name: "Start scan" }).click();
  await expect(page.getByRole("contentinfo").getByRole("status")).toHaveText("Completed");

  const tree = page.getByRole("complementary", { name: "Directory tree" });
  const treeEntries = () => tree.locator("button.entry").allTextContents();

  // Tree sorts directories alphabetically even while table defaults to size descending
  await expect.poll(treeEntries).toEqual(["FileScape Demo", "Notes", "Projects"]);

  // Enter Projects from the table, then jump directly to sibling Notes from the tree
  await page.getByRole("button", { name: "Enter Projects" }).click();
  await expect(page.getByRole("heading", { name: "Projects" })).toBeVisible();
  await expect(tree.getByRole("button", { name: "Projects" })).toHaveAttribute("aria-current", "location");
  await tree.getByRole("button", { name: "Notes" }).click();
  await expect(page.getByRole("heading", { name: "Notes" })).toBeVisible();
  await expect(tree.getByRole("button", { name: "Notes" })).toHaveAttribute("aria-current", "location");

  // Collapse and re-expand the root branch in the tree
  await tree.getByRole("button", { name: "Collapse FileScape Demo" }).click();
  await expect.poll(treeEntries).toEqual(["FileScape Demo"]);
  await tree.getByRole("button", { name: "Expand FileScape Demo" }).click();
  await expect.poll(treeEntries).toEqual(["FileScape Demo", "Notes", "Projects"]);
});


