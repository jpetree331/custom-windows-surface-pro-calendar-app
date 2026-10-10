import { test, expect, type Page, type Locator } from "@playwright/test";

async function createText(page: Page, text: string, x = 180, y = 230) {
  await page.locator('[data-tool="text"]').click();
  await page.locator("[data-blocks-layer]").click({ position: { x, y } });
  const editor = page.locator('[data-block-editing="true"] [contenteditable="true"]');
  await expect(editor).toBeFocused();
  await editor.pressSequentially(text);
  return editor;
}

async function selectWord(editor: Locator, word: string) {
  await editor.evaluate((root, word) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node: Node | null;
    while ((node = walker.nextNode())) {
      const start = node.textContent!.indexOf(word);
      if (start < 0) continue;
      const range = document.createRange();
      range.setStart(node, start);
      range.setEnd(node, start + word.length);
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      root.focus();
      document.dispatchEvent(new Event("selectionchange"));
      return;
    }
    throw new Error(`Missing word: ${word}`);
  }, word);
}

async function wordStyle(editor: Locator, word: string) {
  return editor.evaluate((root, word) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node: Node | null;
    while ((node = walker.nextNode())) {
      if (!node.textContent?.includes(word)) continue;
      const style = getComputedStyle(node.parentElement!);
      let underline = false;
      for (let el = node.parentElement; el && root.contains(el); el = el.parentElement)
        underline ||= getComputedStyle(el).textDecorationLine.includes("underline");
      return { bold: Number(style.fontWeight) >= 600, underline, color: style.color, size: parseFloat(style.fontSize) };
    }
    return null;
  }, word);
}

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("[data-blocks-layer]")).toBeVisible();
});

test("word formatting survives Done and reload; typing is saved before blur", async ({ page }) => {
  const editor = await createText(page, "Alpha Bravo Charlie");
  await selectWord(editor, "Bravo");
  await page.locator('[data-font-action="bold"]').click();
  await page.locator('[data-font-action="underline"]').click();
  await page.locator('[data-font-action="larger"]').click();
  await page.locator('[data-font-action="smaller"]').click();
  expect((await wordStyle(editor, "Bravo"))!.size).toBeCloseTo((await wordStyle(editor, "Alpha"))!.size, 1);
  await page.locator('[data-font-action="larger"]').click();
  await page.locator('[data-text-color="#7400B3"]').click();
  expect(await wordStyle(editor, "Alpha")).toMatchObject({ bold: false, underline: false });
  expect(await wordStyle(editor, "Bravo")).toMatchObject({ bold: true, underline: true, color: "rgb(116, 0, 179)" });
  expect((await wordStyle(editor, "Bravo"))!.size).toBeGreaterThan((await wordStyle(editor, "Alpha"))!.size);
  await page.locator('[data-block-action="done"]').click();
  await page.reload();
  const saved = page.locator("[data-block-id] .planner-rich-text");
  await expect(saved).toHaveText("Alpha Bravo Charlie");
  expect(await wordStyle(saved, "Bravo")).toMatchObject({ bold: true, underline: true, color: "rgb(116, 0, 179)" });
  await page.locator('[data-tool="text"]').click();
  await saved.dblclick();
  await saved.press("End");
  await saved.pressSequentially(" saved immediately");
  // Reload without Done or blur. This used to lose the edit.
  await page.reload();
  await expect(page.locator("[data-block-id] .planner-rich-text")).toContainText("saved immediately");
});

test("bulleted and numbered lists persist with text and markers", async ({ page }) => {
  const editor = await createText(page, "First");
  await page.locator('[data-font-action="bullets"]').click();
  await editor.press("End");
  await editor.press("Enter");
  await editor.pressSequentially("Second");
  await expect(editor.locator("ul > li")).toHaveCount(2);
  await editor.press("Control+a");
  await page.locator('[data-font-action="numbers"]').click();
  await expect(editor.locator("ol > li")).toHaveCount(2);
  await page.locator('[data-block-action="done"]').click();
  await page.reload();
  await expect(page.locator("[data-block-id] ol > li")).toHaveText(["First", "Second"]);
});

test("wheel never flips an open editor, resumes after Done, and keeps text", async ({ page }) => {
  const editor = await createText(page, "Keep this text");
  const counter = page.locator("[data-page-counter]");
  const before = await counter.textContent();
  const host = page.locator("[data-single-feed]");
  await host.hover({ position: { x: 40, y: 400 } });
  await page.mouse.wheel(0, 400);
  await expect(counter).toHaveText(before!);
  await expect(editor).toHaveText("Keep this text");
  await page.locator('[data-block-action="done"]').click();
  await host.hover({ position: { x: 40, y: 400 } });
  await page.mouse.wheel(0, 400);
  await expect(counter).not.toHaveText(before!);
  await page.getByTitle("Previous page (PageUp)").click();
  await expect(page.locator("[data-block-id] .planner-rich-text")).toHaveText("Keep this text");
});

test("toolbar stays clickable over another high-z text box", async ({ page }) => {
  await createText(page, "Lower box", 180, 190);
  await page.locator('[data-block-action="done"]').click();
  await createText(page, "Active box", 180, 290);
  // Put the older box directly under the real toolbar, retaining its stored
  // high z-index. Use DOM geometry only to arrange this overlap fixture.
  const bold = page.locator('[data-font-action="bold"]');
  const button = (await bold.boundingBox())!;
  await page.locator("[data-block-id]").first().evaluate((el, button) => {
    const parent = el.parentElement!.getBoundingClientRect();
    el.style.left = `${button.x - parent.left - 5}px`;
    el.style.top = `${button.y - parent.top - 5}px`;
    el.style.width = "200px";
    el.style.height = "80px";
    el.style.zIndex = "99999";
  }, button);
  const editor = page.locator('[data-block-editing="true"] .planner-rich-text');
  await selectWord(editor, "Active");
  await bold.click();
  expect(await wordStyle(editor, "Active")).toMatchObject({ bold: true });
  expect(await editor.evaluate((el) => parseFloat(getComputedStyle(el).paddingLeft))).toBeGreaterThan(2);
});

test("long notes menu remains inside the viewport and scrolls to the last note", async ({ page }) => {
  // Seed only this test's fresh browser database; no user profile is opened.
  await page.evaluate(async () => {
    const request = indexedDB.open("jotter");
    const db = await new Promise<IDBDatabase>((resolve) => request.onsuccess = () => resolve(request.result));
    const tx = db.transaction(["notes", "sideButtons", "planners"], "readwrite");
    for (let i = 0; i < 40; i++) tx.objectStore("notes").put({
      id: `qa-note-${i}`, title: `QA Note ${String(i).padStart(2, "0")}`, x: 0.1, y: 0.1, w: 0.3, h: 0.4,
      z: 100, open: false, createdAt: i + 1, updatedAt: i + 1,
    });
    const planners = tx.objectStore("planners").getAll();
    planners.onsuccess = () => {
      for (let i = 0; i < 8; i++) tx.objectStore("sideButtons").put({ id: `qa-side-${i}`,
        plannerId: planners.result[0].id, order: i + 10, glyph: "Q", label: "QA button", colorHex: "#aabbcc", target: "current-week" });
    };
    await new Promise<void>((resolve) => tx.oncomplete = () => resolve());
    db.close();
  });
  await page.reload();
  await page.locator('[data-side-button="notepad"]').hover();
  const menu = page.locator("[data-notepad-menu]");
  await expect(menu).toBeVisible();
  const bounds = (await menu.boundingBox())!;
  expect(bounds.y).toBeGreaterThanOrEqual(0);
  expect(bounds.y + bounds.height).toBeLessThanOrEqual(1000);
  await menu.hover();
  await page.mouse.wheel(0, 2200);
  await expect.poll(() => menu.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  await expect(menu.locator('[data-note-row="qa-note-0"]')).toBeInViewport();
  await page.setViewportSize({ width: 1000, height: 600 });
  await page.locator('[data-side-button="notepad"]').hover();
  const resized = (await menu.boundingBox())!;
  expect(resized.y).toBeGreaterThanOrEqual(0);
  expect(resized.y + resized.height).toBeLessThanOrEqual(600);
});

test("legacy box formatting can be removed from one word without changing its neighbors", async ({ page }) => {
  await createText(page, "Alpha Bravo Charlie");
  await page.locator('[data-block-action="done"]').click();
  await page.evaluate(async () => {
    const request = indexedDB.open("jotter");
    const db = await new Promise<IDBDatabase>((resolve) => request.onsuccess = () => resolve(request.result));
    const tx = db.transaction("blocks", "readwrite");
    const rows = tx.objectStore("blocks").getAll();
    rows.onsuccess = () => {
      const b = rows.result[0];
      delete b.richText;
      tx.objectStore("blocks").put({ ...b, bold: true, underline: true });
    };
    await new Promise<void>((resolve) => tx.oncomplete = () => resolve());
    db.close();
  });
  await page.reload();
  await page.locator('[data-tool="text"]').click();
  const text = page.locator("[data-block-id] .planner-rich-text");
  await text.dblclick();
  await selectWord(text, "Bravo");
  await page.locator('[data-font-action="bold"]').click();
  await page.locator('[data-font-action="underline"]').click();
  expect(await wordStyle(text, "Bravo")).toMatchObject({ bold: false, underline: false });
  expect(await wordStyle(text, "Alpha")).toMatchObject({ bold: true, underline: true });
  await page.locator('[data-block-action="done"]').click();
  await page.reload();
  expect(await wordStyle(text, "Bravo")).toMatchObject({ bold: false, underline: false });
});

test("Google-colored chips suppress duplicate holiday labels on month and week pages", async ({ page }) => {
  await page.evaluate(async () => {
    const request = indexedDB.open("jotter");
    const db = await new Promise<IDBDatabase>((resolve) => request.onsuccess = () => resolve(request.result));
    const tx = db.transaction(["planners", "events"], "readwrite");
    const planners = tx.objectStore("planners").getAll();
    planners.onsuccess = () => {
      const p = planners.result[0];
      tx.objectStore("events").put({ id: "qa-holiday", plannerId: p.id,
        googleId: "qa-google", calendarId: "holidays", title: "Christmas Day", kind: "event",
        date: `${p.year}-12-25`, allDay: true, googleColor: "#ffff00", googleTextColor: "#000000", updatedAt: Date.now() });
    };
    await new Promise<void>((resolve) => tx.oncomplete = () => resolve());
    db.close();
  });
  await page.reload();
  await page.locator('[data-month-tab="11"]').click();
  const chip = page.locator('[data-event-chip="Christmas Day"]');
  await expect(chip).toHaveCSS("background-color", "rgb(255, 255, 0)");
  await expect(chip).toHaveCSS("color", "rgb(0, 0, 0)");
  await expect(page.locator('[data-holiday-label$="12-25"]')).toHaveCount(0);
  await expect(page.locator('[data-holiday-label$="12-24"]')).toBeVisible();
  await page.locator('[data-day-jump$="12-25"]').click();
  await expect(chip).toBeVisible();
  await expect(page.locator('[data-holiday-label$="12-25"]')).toHaveCount(0);
});

test("floating notes support word formatting and keep text after reload", async ({ page }) => {
  await page.locator('[data-side-button="notepad"]').hover();
  await page.locator('[data-notepad-action="new-note"]').click();
  const editor = page.locator('[data-note-page] [contenteditable="true"]');
  await expect(editor).toBeFocused();
  await editor.pressSequentially("Note important words");
  await selectWord(editor, "important");
  await page.locator('[data-font-action="bold"]').click();
  expect(await wordStyle(editor, "important")).toMatchObject({ bold: true });
  await page.reload();
  await expect(editor).toContainText("Note important words");
  expect(await wordStyle(editor, "important")).toMatchObject({ bold: true });
  await page.screenshot({ path: ".test-output/browser/note-rich-text.png" });
});

test("size controls work before typing and lists can start from a selected closed box", async ({ page }) => {
  const editor = await createText(page, "");
  await page.locator('[data-font-action="larger"]').click();
  await expect(page.locator("[data-font-size]")).toHaveText("11");
  await editor.pressSequentially("Sized text");
  const size = (await wordStyle(editor, "Sized"))!.size;
  expect(size).toBeLessThan(25);
  await page.locator('[data-block-action="done"]').click();
  await page.locator("[data-block-id]").click();
  await page.locator('[data-font-action="bullets"]').click();
  await expect(page.locator("[data-block-id] ul > li")).toHaveText("Sized text");
});
