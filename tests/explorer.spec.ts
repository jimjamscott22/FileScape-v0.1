import { expect, test, type Page } from "@playwright/test";
import type { Node, Status } from "../src/explorer-api";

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

  await expect(page.getByRole("contentinfo").getByRole("status")).toHaveText("Completed with errors");
  await expect(page.getByRole("table").getByText(".preferences")).toHaveCount(0);
  await page.getByRole("button", { name: "Enter Projects" }).click();
  await page.getByRole("button", { name: "data.csv" }).click();
  const inspector = page.getByRole("complementary", { name: "Inspector" });
  await expect(inspector.getByText("/FileScape Demo/Projects/data.csv")).toBeVisible();
  await expect(inspector.getByText("9,007,199,254,740,993 B")).toBeVisible();
  await expect(inspector.getByText("134,217,728 B", { exact: true })).toBeVisible();
  await page.getByRole("complementary", { name: "Directory tree" }).getByRole("button", { name: "Projects", exact: true }).click();
  await expect(inspector.getByText("Descendant allocated bytes")).toBeVisible();
  await expect(inspector.getByText("134,221,824 B", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(page.getByRole("heading", { name: "FileScape Demo" })).toBeVisible();
  await page.getByRole("button", { name: "Forward", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Projects" })).toBeVisible();
  expect(problems).toEqual([]);
});

test("shows the last reported folder and average scan rate only while scanning", async ({ page }) => {
  await page.clock.install({ time: new Date("2026-01-01T00:00:00Z") });
  await page.clock.pauseAt(new Date("2026-01-01T00:01:00Z"));
  await chooseDemo(page);
  await page.getByRole("button", { name: "Start scan" }).click();
  const footer = page.getByRole("contentinfo");
  await expect(footer.getByText("— entries/s")).toBeVisible();
  await expect(footer.getByTitle("/FileScape Demo", { exact: true })).toBeVisible();
  await page.clock.fastForward(600);
  await expect(footer.getByText("10 entries/s")).toBeVisible();
  await expect(footer.getByTitle("/FileScape Demo/Projects", { exact: true })).toBeVisible();
  await page.clock.fastForward(1050);
  await expect(footer.getByRole("status")).toHaveText("Completed with errors");
  await expect(footer).not.toContainText("entries/s");
  await expect(footer).not.toContainText("Last reported folder");
});

test("ranks file types by logical bytes and opens a matching file in its folder", async ({ page }) => {
  await chooseDemo(page);
  await page.getByRole("button", { name: "Start scan" }).click();
  await page.getByRole("button", { name: "File types", exact: true }).click();
  const breakdown = page.getByRole("table", { name: "File type breakdown" });
  const firstGroup = breakdown.getByRole("row").nth(1);
  await expect(firstGroup.getByRole("button", { name: ".csv", exact: true })).toBeVisible();
  await expect(firstGroup.getByTitle("9,007,199,254,740,993 B", { exact: true })).toBeVisible();
  const txt = breakdown.getByRole("row").filter({ has: page.getByRole("button", { name: ".txt", exact: true }) });
  await expect(txt.getByRole("cell", { name: "3", exact: true })).toBeVisible();
  await expect(txt.getByTitle("16,696 B", { exact: true })).toBeVisible();
  await expect(page.getByText("Partial scan. Totals include the files indexed so far.")).toBeVisible();

  await breakdown.getByRole("button", { name: "No extension", exact: true }).click();
  const results = page.getByRole("list", { name: "Files in this group" });
  await expect(results.getByRole("button", { name: ".preferences", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Back to file types", exact: true }).click();
  await txt.getByRole("button", { name: ".txt", exact: true }).click();
  await expect(results.getByRole("listitem")).toHaveCount(3);
  await results.getByRole("button", { name: "Go to location of empty.txt", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Notes", exact: true })).toBeVisible();
  await expect(page.getByRole("complementary", { name: "Inspector" }).getByText("/FileScape Demo/Notes/empty.txt")).toBeVisible();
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
  await expect(page.getByRole("contentinfo").getByRole("status")).toHaveText("Completed with errors");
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
  await expect(page.getByRole("contentinfo").getByRole("status")).toHaveText("Completed with errors");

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
  await page.getByRole("button", { name: /Name/ }).click();
  await expect.poll(rowNames).toEqual(["README.md", "data.csv"]);
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect.poll(rowNames).toEqual(["Notes", "Projects", ".preferences"]);
  await page.getByRole("button", { name: "Forward", exact: true }).click();
  await expect.poll(rowNames).toEqual(["README.md", "data.csv"]);
});

test("keeps directory tree decoupled from table sort and supports direct sibling navigation", async ({ page }) => {
  await chooseDemo(page);
  await page.getByRole("button", { name: "Start scan" }).click();
  await expect(page.getByRole("contentinfo").getByRole("status")).toHaveText("Completed with errors");

  const tree = page.getByRole("complementary", { name: "Directory tree" });
  const treeEntries = () => tree.locator("button.entry").allTextContents();

  // Tree sorts directories alphabetically even while table defaults to size descending
  await expect.poll(treeEntries).toEqual(["FileScape Demo", "Notes", "Projects"]);

  // Enter Projects from the table, then jump directly to sibling Notes from the tree
  await page.getByRole("button", { name: "Enter Projects" }).click();
  await expect(page.getByRole("heading", { name: "Projects" })).toBeVisible();
  await expect(tree.getByRole("button", { name: "Projects" })).toHaveAttribute("aria-current", "location");
  await tree.getByRole("button", { name: "Notes", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Notes" })).toBeVisible();
  await expect(tree.getByRole("button", { name: "Notes", exact: true })).toHaveAttribute("aria-current", "location");

  // Collapse and re-expand the root branch in the tree
  await tree.getByRole("button", { name: "Collapse FileScape Demo" }).click();
  await expect.poll(treeEntries).toEqual(["FileScape Demo"]);
  await tree.getByRole("button", { name: "Expand FileScape Demo" }).click();
  await expect.poll(treeEntries).toEqual(["FileScape Demo", "Notes", "Archive", "Reference", "Projects"]);
});

test("combines scan-wide filters and opens a matching file in its folder", async ({ page }) => {
  await chooseDemo(page);
  await page.getByRole("button", { name: "Start scan" }).click();
  await expect(page.getByRole("contentinfo").getByRole("status")).toHaveText("Completed with errors");
  await page.getByRole("button", { name: "Search scan" }).click();
  const filters = page.getByRole("form", { name: "Search filters" });
  await filters.getByRole("searchbox", { name: "Name contains" }).fill("DATA");
  await filters.getByRole("textbox", { name: "Extension" }).fill(".CSV");
  await filters.getByRole("combobox", { name: "Kind" }).selectOption("file");
  const minimum = filters.getByRole("textbox", { name: "Minimum file bytes" });
  await minimum.fill("9007199254740994");
  await filters.getByRole("button", { name: "Search", exact: true }).click();
  await expect(page.getByText("No indexed entries match these filters.")).toBeVisible();

  await minimum.fill("9007199254740993");
  await filters.getByRole("button", { name: "Search", exact: true }).click();
  const results = page.getByRole("list", { name: "Search results" });
  await expect(results.getByRole("listitem")).toHaveCount(1);
  await results.getByRole("button", { name: "Go to location of data.csv" }).click();
  await expect(page.getByRole("heading", { name: "Projects" })).toBeVisible();
  await expect(page.getByRole("complementary", { name: "Inspector" })
    .getByText("9,007,199,254,740,993 B")).toBeVisible();
});

async function startReportsFixture(page: Page) {
  await page.addInitScript(() => {
    const root: Node = {
      id: 0, parentId: null, name: "Fixture", path: "/Fixture", kind: "directory",
      logicalBytes: null, allocatedBytes: null, allocatedPartial: false, descendantBytes: "101",
      modifiedSeconds: null, createdSeconds: null, accessedSeconds: null,
      permissions: "0755", fileIdentity: null, childCount: 1, hasSubdirectories: true, partial: false, error: null,
    };
    const folder: Node = {
      ...root, id: 1, parentId: 0, name: "Reports", path: "/Fixture/Reports", childCount: 101, hasSubdirectories: false,
    };
    const files: Node[] = Array.from({ length: 101 }, (_, index) => {
      const name = `report-${String(index + 1).padStart(3, "0")}.txt`;
      return {
        ...folder, id: index + 2, parentId: folder.id, name, path: `${folder.path}/${name}`,
        kind: "file", logicalBytes: "1", descendantBytes: null, childCount: 0,
      };
    });
    Object.assign(window, {
      isTauri: true,
      __TAURI_INTERNALS__: {
        async invoke(command: string, { nodeId, offset = 0, limit = 100, revealId }: {
          nodeId?: number; offset?: number; limit?: number; revealId?: number;
        }) {
          switch (command) {
            case "choose_scan_root": return { token: "fixture", path: root.path };
            case "start_scan": return "fixture";
            case "get_scan_status": return {
              phase: "completed", lastDirectory: null, rootId: root.id, elapsedMs: 1, error: null,
              progress: { entries: 103, logicalBytes: "101", errors: 0, excluded: 0, lastError: null },
            } satisfies Status;
            case "get_node_details": return root;
            case "get_directories": return { items: nodeId === root.id ? [folder] : [], offset, nextOffset: null };
            case "get_directory_trail": return [root, folder];
            case "query_index": return { items: files.slice(-1), nextCursor: null };
            case "get_children": {
              const children = nodeId === root.id ? [folder] : files;
              if (revealId !== undefined) {
                const rank = children.findIndex(({ id }) => id === revealId);
                if (rank < 0) throw new Error("Entry is outside this folder");
                offset = Math.floor(rank / limit) * limit;
              }
              const end = offset + limit;
              return { items: children.slice(offset, end), offset, nextOffset: end < children.length ? end : null };
            }
            default: throw new Error(`Unexpected command: ${command}`);
          }
        },
      },
    });
  });

  await page.goto("/");
  await page.getByRole("button", { name: "Choose folder" }).click();
  await page.getByRole("button", { name: "Start scan" }).click();
}

test("restores each visit's page, scroll and Inspector across history and query previews", async ({ page }) => {
  await startReportsFixture(page);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("Enter Reports").click();
  await button("Next").click();
  await button("report-101.txt").click();
  await button("Up one level").click();
  await button("Back").click();
  await expect(page.getByText("Page 2", { exact: true })).toBeVisible();
  await expect(button("report-101.txt")).toHaveAttribute("aria-pressed", "true");

  // Keep the Inspector on page two's file while browsing page one.
  await button("Previous").click();
  const scroller = page.locator(".table-scroll");
  await scroller.evaluate((element) => { element.scrollTop = 420; });
  await button("Back").click();
  await expect(button("Enter Reports")).toBeVisible();
  await button("Forward").click();
  await expect(page.getByText("Page 1", { exact: true })).toBeVisible();
  await expect(scroller).toHaveJSProperty("scrollTop", 420);
  const inspector = page.getByRole("complementary", { name: "Inspector" });
  await expect(inspector.getByText("/Fixture/Reports/report-101.txt")).toBeVisible();

  await button("report-010.txt").click();
  await button("Search scan").click();
  await page.getByRole("searchbox", { name: "Name contains" }).fill("101");
  await button("Search").click();
  await button("report-101.txt").click();
  await button("Back").click();
  await button("Forward").click();
  await expect(button("report-010.txt")).toHaveAttribute("aria-pressed", "true");
  await button("Up one level").click();
  await expect(button("Forward")).toBeDisabled();
});

test("reveals the table page containing an opened search result", async ({ page }) => {
  await startReportsFixture(page);
  await page.getByRole("button", { name: "Search scan" }).click();
  await page.getByRole("searchbox", { name: "Name contains" }).fill("report-101.txt");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await page.getByRole("button", { name: "Go to location of report-101.txt" }).click();

  const pagination = page.getByRole("navigation", { name: "Entry pages" });
  await expect(pagination.getByText("Page 2")).toBeVisible();
  await expect(page.getByRole("table").getByRole("button", { name: "report-101.txt", exact: true }))
    .toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("complementary", { name: "Inspector" }).getByText("/Fixture/Reports/report-101.txt")).toBeVisible();
  await pagination.getByRole("button", { name: "Previous" }).click();
  await expect(pagination.getByText("Page 1")).toBeVisible();
});

test("lists a diagnostic alongside its partial ancestors and opens the affected folder", async ({ page }) => {
  await chooseDemo(page);
  await page.getByRole("button", { name: "Start scan" }).click();
  await expect(page.getByRole("contentinfo").getByRole("status")).toHaveText("Completed with errors");
  await page.getByRole("button", { name: "Errors & skipped" }).click();
  const diagnostics = page.getByRole("list", { name: "Scan diagnostics" });
  await expect(diagnostics.getByText("Partial folder", { exact: true })).toHaveCount(2);
  const archive = diagnostics.getByRole("listitem").filter({ hasText: "Permission denied" });
  await archive.getByRole("button", { name: "Archive", exact: true }).click();
  const inspector = page.getByRole("complementary", { name: "Inspector" });
  await expect(inspector.getByText("Permission denied", { exact: true })).toBeVisible();
  await archive.getByRole("button", { name: "Go to location of Archive" }).click();
  await expect(page.getByRole("heading", { name: "Archive" })).toBeVisible();
});

test("resizes desktop panes and keeps the table header visible during scrolling", async ({ page }) => {
  await page.setViewportSize({ width: 1120, height: 740 });
  await page.emulateMedia({ colorScheme: "dark" });
  await chooseDemo(page);
  await page.getByRole("button", { name: "Start scan" }).click();
  const tree = page.getByRole("complementary", { name: "Directory tree" });
  const splitter = page.getByRole("separator", { name: "Resize directory tree" });
  const initialWidth = (await tree.boundingBox())!.width;
  await splitter.press("ArrowRight");
  await expect(splitter).toHaveAttribute("aria-valuenow", "21");
  expect((await tree.boundingBox())!.width).toBeGreaterThan(initialWidth);
  const rect = (await splitter.boundingBox())!;
  await page.mouse.move(rect.x + rect.width / 2, rect.y + 30);
  await page.mouse.down();
  await page.mouse.move(rect.x + rect.width / 2 + 55, rect.y + 30);
  await page.mouse.up();
  await expect(splitter).toHaveAttribute("aria-valuenow", "26");

  const table = page.getByRole("table");
  await expect(table).toBeVisible();
  const header = table.getByRole("columnheader", { name: "Name" });
  const headerY = (await header.boundingBox())!.y;
  // Extend the fixture's rendered rows to exercise vertical overflow without inflating the demo index.
  await table.locator("tbody").evaluate((body) => {
    const row = body.firstElementChild!;
    for (let index = 0; index < 30; index++) body.append(row.cloneNode(true));
  });
  await table.evaluate((element) => { element.parentElement!.scrollTop = 240; });
  expect(await table.evaluate((element) => element.parentElement!.scrollTop)).toBeGreaterThan(0);
  expect((await header.boundingBox())!.y).toBeCloseTo(headerY);
  expect(await page.locator("body").evaluate((body) => body.scrollHeight)).toBe(740);

  const theme = page.getByRole("combobox", { name: "Theme" });
  await theme.selectOption("light");
  await expect(page.locator(".app")).toHaveCSS("color-scheme", "light");
  await page.reload();
  await expect(theme).toHaveValue("light");
});

test("selects a full row and navigates by keyboard with exact size tooltips", async ({ page }) => {
  await chooseDemo(page);
  await page.getByRole("button", { name: "Start scan" }).click();
  const table = page.getByRole("table");
  await table.getByRole("row", { name: /Projects/ }).getByRole("cell", { name: "directory" }).click();
  await expect(table.getByRole("button", { name: "Projects", exact: true })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(table.getByRole("button", { name: "Notes", exact: true })).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Projects" })).toBeFocused();
  await expect(table.getByTitle(/9,007,199,254,740,993 B/)).toHaveText("8 PiB");
  await expect(table.getByRole("progressbar", { name: "100% of observed folder total" })).toBeVisible();
  await page.keyboard.press("Backspace");
  await expect(page.getByRole("heading", { name: "FileScape Demo" })).toBeFocused();
  await page.keyboard.press("Alt+ArrowLeft");
  await expect(page.getByRole("heading", { name: "Projects" })).toBeFocused();
  await page.keyboard.press("/");
  await expect(page.getByRole("searchbox", { name: "Name contains" })).toBeFocused();
  await page.getByRole("button", { name: "Up one level" }).click();
  await expect(page.getByRole("heading", { name: "FileScape Demo" })).toBeVisible();
});

test("dismisses re-scan options and keeps the current index through cancellation", async ({ page }) => {
  await chooseDemo(page);
  await page.getByRole("button", { name: "Start scan" }).click();
  await page.getByRole("button", { name: "Enter Projects" }).click();
  await page.getByRole("button", { name: "data.csv", exact: true }).click();

  const rescan = page.getByRole("button", { name: "Re-scan current root" });
  const exclusions = page.getByRole("textbox", { name: "Exclude names (one per line)" });
  await rescan.click();
  await page.getByRole("button", { name: ".git", exact: true }).click();
  await expect(exclusions).toHaveValue(".git");
  await page.getByRole("button", { name: "Dismiss" }).click();
  await rescan.click();
  await expect(exclusions).toHaveValue("");
  await exclusions.fill("Projects");
  await page.getByRole("button", { name: "Start scan" }).click();
  const status = page.getByRole("contentinfo").getByRole("status");
  await expect(status).toHaveText("Scanning · showing previous scan");
  const footer = page.getByRole("contentinfo");
  await expect(footer).toContainText("Last reported folder");
  await expect(footer).toContainText("entries/s");
  await expect(page.getByRole("heading", { name: "Projects" })).toBeVisible();
  await page.getByRole("button", { name: "Cancel scan" }).click();
  await expect(status).toHaveText("Canceled · showing previous scan");
  await expect(footer).not.toContainText("Last reported folder");
  await expect(footer).not.toContainText("entries/s");
  await expect(page.getByRole("complementary", { name: "Inspector" }).getByText("9,007,199,254,740,993 B")).toBeVisible();

  await rescan.click();
  await page.getByRole("button", { name: "Start scan" }).click();
  await expect(status).toHaveText("Completed with errors");
  await expect(page.getByRole("heading", { name: "FileScape Demo" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Enter Projects" })).toHaveCount(0);
});

test("maps storage proportionally and synchronizes map, table, tree, and Inspector", async ({ page }) => {
  await page.setViewportSize({ width: 1120, height: 740 });
  await chooseDemo(page);
  await page.getByRole("button", { name: "Start scan" }).click();
  await page.getByRole("button", { name: "Enter Notes" }).click();
  await page.getByRole("button", { name: "Storage map", exact: true }).click();
  const map = page.getByRole("region", { name: "Logical storage by entry" });
  const reference = map.getByRole("button", { name: /^Reference, directory/ });
  const draft = map.getByRole("button", { name: /^draft\.pdf, file/ });
  const table = page.getByRole("table");
  const tree = page.getByRole("complementary", { name: "Directory tree" });
  const inspector = page.getByRole("complementary", { name: "Inspector" });

  await expect(reference).toBeVisible();
  await expect(map.getByText("4 additional entries in the table.")).toBeVisible();
  await map.getByText("Other entries", { exact: true }).click();
  const small = map.getByRole("button", { name: /filesystem.txt.*312 B/ });
  await small.press("Enter");
  await expect(table.getByRole("button", { name: "filesystem.txt", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(inspector.getByText("/FileScape Demo/Notes/filesystem.txt")).toBeVisible();
  await table.getByRole("button", { name: "empty.txt", exact: true }).click();
  await expect(map.getByRole("button", { name: /empty.txt.*0 B/ })).toHaveAttribute("aria-pressed", "true");
  await map.getByText("Other entries", { exact: true }).click();
  const referenceBox = (await reference.boundingBox())!;
  const draftBox = (await draft.boundingBox())!;
  expect((referenceBox.width * referenceBox.height) / (draftBox.width * draftBox.height)).toBeCloseTo(12 / 7, 1);

  await table.getByRole("button", { name: /^Name/ }).click();
  await draft.press("Enter");
  await expect(table.getByRole("button", { name: "draft.pdf", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(inspector.getByText("7,340,032 B", { exact: true })).toBeVisible();
  await expect(table.getByRole("columnheader", { name: /Name/ })).toHaveAttribute("aria-sort", "ascending");
  await table.getByRole("button", { name: "field-recording.wav", exact: true }).click();
  await expect(map.getByRole("button", { name: /^field-recording\.wav, file/ })).toHaveAttribute("aria-pressed", "true");

  await reference.click();
  await expect(tree.getByRole("button", { name: "Reference", exact: true })).toHaveAttribute("data-selected", "true");
  await map.getByRole("button", { name: "Open Reference from storage map" }).click();
  await expect(tree.getByRole("button", { name: "Reference", exact: true })).toHaveAttribute("aria-current", "location");
  await expect(table.getByRole("button", { name: "atlas.pdf", exact: true })).toBeVisible();
  await expect(map.getByRole("button", { name: /^atlas\.pdf, file/ })).toBeVisible();
  await page.getByRole("button", { name: "Up one level" }).click();
  await expect(reference).toBeVisible();
  await tree.getByRole("button", { name: "Archive", exact: true }).click();
  await expect(map.getByText("No logical bytes were indexed in this folder.")).toBeVisible();
});

test("compares completed rescans and keeps changes visible when a replacement is canceled", async ({ page }) => {
  await chooseDemo(page);
  await page.getByRole("button", { name: "Start scan" }).click();
  const changes = page.getByRole("button", { name: "Changes", exact: true });
  const rescan = page.getByRole("button", { name: "Re-scan current root" });
  const status = page.getByRole("contentinfo").getByRole("status");
  await expect(status).toHaveText("Completed with errors");
  await changes.click();
  await expect(page.getByText("Rescan this folder with the same scan settings to compare.")).toBeVisible();

  await rescan.click();
  await page.getByRole("button", { name: "Start scan" }).click();
  await expect(status).toHaveText("Completed with errors");
  const panel = page.getByRole("region", { name: "Changes since previous scan" });
  if (!(await panel.isVisible())) await changes.click();
  const rows = panel.getByRole("list", { name: "File changes" }).getByRole("listitem");
  await expect(panel.getByText("Some folders could not be fully scanned. Only verified file changes are shown.")).toBeVisible();
  await expect(rows).toHaveCount(4);
  await expect(rows.first()).toContainText("data.csv");
  await panel.getByLabel("Sort by").selectOption("allocated");
  await expect(rows.first()).toContainText("field-recording.wav");
  await panel.getByLabel("Change type").selectOption("removed");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("empty.txt");
  await expect(rows.first().getByRole("button")).toHaveCount(0);

  await rescan.click();
  await page.getByRole("button", { name: "Start scan" }).click();
  await expect(status).toHaveText("Scanning · showing previous scan");
  await page.getByRole("button", { name: "Cancel scan" }).click();
  await expect(status).toHaveText("Canceled · showing previous scan");
  await expect(rows.first()).toContainText("empty.txt");
  await panel.getByLabel("Change type").selectOption("added");
  await rows.first().getByRole("button", { name: "Go to location" }).click();
  await expect(page.getByRole("heading", { name: "Projects", exact: true })).toBeVisible();
  await expect(page.getByRole("complementary", { name: "Inspector" })).toContainText("export.zip");
});

test("shows an exact logical delta and requires matching scan options", async ({ page }) => {
  await chooseDemo(page);
  const exclusions = page.getByRole("textbox", { name: "Exclude names (one per line)" });
  await exclusions.fill("Archive");
  const start = page.getByRole("button", { name: "Start scan" });
  const rescan = page.getByRole("button", { name: "Re-scan current root" });
  const status = page.getByRole("contentinfo").getByRole("status");
  await start.click();
  await expect(status).toHaveText("Completed");
  await rescan.click();
  await expect(exclusions).toHaveValue("Archive");
  await start.click();
  await expect(status).toHaveText("Completed");
  const changes = page.getByRole("button", { name: "Changes", exact: true });
  await changes.click();
  const panel = page.getByRole("region", { name: "Changes since previous scan" });
  await expect(panel.getByText("+4,194,304 B", { exact: true })).toBeVisible();

  await rescan.click();
  await exclusions.fill("Archive\nProjects");
  await start.click();
  await expect(status).toHaveText("Completed");
  if (!(await panel.isVisible())) await changes.click();
  await expect(panel.getByText("Rescan this folder with the same scan settings to compare.")).toBeVisible();
});

test("browses the Other group independently and reveals a selection on the second table page", async ({ page }) => {
  await startReportsFixture(page);
  await page.getByRole("button", { name: "Enter Reports" }).click();
  await page.getByRole("button", { name: "Storage map", exact: true }).click();
  const map = page.getByRole("region", { name: "Logical storage by entry" });
  await map.getByText("Other entries", { exact: true }).click();
  const next = map.getByRole("button", { name: "Next entries" });
  for (let i = 0; i < 6; i++) await next.click();
  await expect(next).toBeDisabled();
  await expect(map.getByText("97–101 of 101")).toBeVisible();
  await map.getByRole("button", { name: /report-101.txt/ }).click();
  await expect(page.getByRole("table").getByRole("button", { name: "report-101.txt" })).toHaveAttribute("aria-pressed", "true");
  await map.getByRole("button", { name: "Previous entries" }).click();
  await expect(map.getByRole("button", { name: /report-096.txt/ })).toBeVisible();
  await expect(page.getByText("Page 2", { exact: true })).toBeVisible();
});
