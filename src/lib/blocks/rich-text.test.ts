import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db/db";
import { richTextHtml, richTextPlain, type TextParagraph, type TextRun } from "./rich-text";
import { makeTextBlock, updateBlockText, duplicatePage, copyBlockToClipboard, pasteClipboardBlock, recolorSelectionContents } from "./actions";
import { createBackup, restoreBackup } from "@/lib/backup";
import * as history from "@/lib/history";

const run: TextRun = { text: "Keep me", bold: true, italic: false, underline: true, color: "#7400b3", size: 1.2 };
const richText: TextParagraph[] = [
  { list: "number", runs: [run] }, { list: "number", runs: [{ ...run, text: "Second" }] },
  { list: "bullet", runs: [{ ...run, text: "Bullet" }] }, { runs: [{ ...run, text: "Plain" }] },
];

beforeEach(async () => { await Promise.all(db.tables.map((t) => t.clear())); });

describe("rich text persistence", () => {
  it("keeps readable list markers for note titles, plain clipboard and older readers", () => {
    expect(richTextPlain(richText)).toBe("1. Keep me\n2. Second\n• Bullet\nPlain");
    expect(richTextHtml(richText)).toContain("</ol><ul>");
  });

  it("strikethrough renders alone, with underline, and old runs stay undecorated (Jo r17)", () => {
    const plain = { ...run, underline: false };
    expect(richTextHtml([{ runs: [{ ...plain, strike: true }] }])).toContain("text-decoration:line-through;");
    expect(richTextHtml([{ runs: [{ ...run, strike: true }] }])).toContain("text-decoration:underline line-through;");
    // runs saved before strikethrough existed carry no `strike` key at all
    expect(richTextHtml([{ runs: [plain] }])).toContain("text-decoration:none;");
  });

  it("escapes markup and rejects style injection from restored text", () => {
    const html = richTextHtml([{ runs: [{ ...run, text: '<img src=x onerror="alert(1)">', color: 'red;position:fixed', size: Infinity }] }]);
    expect(html).toContain("&lt;img");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("position:");
    expect(html).toContain("font-size:6em");
  });

  it("autosaves text without overwriting geometry and cannot recreate a deleted box", async () => {
    const block = makeTextBlock("page", 20, 30, "old");
    await db.blocks.put(block);
    await db.blocks.update(block.id, { x: 400, w: 500 });
    await updateBlockText(block.id, { content: richTextPlain(richText), richText });
    expect(await db.blocks.get(block.id)).toMatchObject({ x: 400, w: 500, richText });
    await db.blocks.delete(block.id);
    await updateBlockText(block.id, { content: "late input", richText });
    expect(await db.blocks.get(block.id)).toBeUndefined();
  });

  it("round-trips formatting through undo/redo, block copy, page duplication and backup", async () => {
    await db.planners.add({ id: "p", year: 2026, title: "QA", settings: {}, createdAt: 1, updatedAt: 1 });
    await db.pages.add({ id: "page", plannerId: "p", type: "section", index: 0, label: "QA", monthIndex: -1, dateStart: "", dateEnd: "", meta: {}, updatedAt: 1 });
    const block = makeTextBlock("page", 20, 30, "old");
    await db.blocks.put(block);
    history.setActivePlanner("p");
    await updateBlockText(block.id, { content: richTextPlain(richText), richText });
    await history.undo();
    expect((await db.blocks.get(block.id))?.content).toBe("old");
    await history.redo();
    expect((await db.blocks.get(block.id))?.richText).toEqual(richText);
    copyBlockToClipboard((await db.blocks.get(block.id))!);
    expect((await pasteClipboardBlock("page"))?.richText).toEqual(richText);
    const page = await duplicatePage("page");
    expect((await db.blocks.where("pageId").equals(page!.id).first())?.richText).toEqual(richText);
    const backup = await (await createBackup()).text();
    await Promise.all(db.tables.map((t) => t.clear()));
    await restoreBackup(backup);
    expect((await db.blocks.get(block.id))?.richText).toEqual(richText);
  });

  it("coalesces autosaves into one undo step and recolors all formatted runs", async () => {
    const block = makeTextBlock("page", 20, 30, "before typing");
    await db.blocks.put(block);
    history.setActivePlanner("coalesce-test");
    for (const content of ["K", "Ke", "Keep"]) await updateBlockText(block.id, { content, richText }, "one-edit-session");
    await history.undo();
    expect((await db.blocks.get(block.id))?.content).toBe("before typing");
    await history.redo();
    expect((await db.blocks.get(block.id))?.content).toBe("Keep");
    await recolorSelectionContents({ pageId: "page", blockIds: [block.id], strokeIds: [] }, "#123456");
    const updated = (await db.blocks.get(block.id))!;
    expect(updated.richText?.flatMap((p) => p.runs).every((r) => r.color === "#123456")).toBe(true);
  });
});
