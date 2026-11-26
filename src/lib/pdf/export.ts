import {
  PDFDocument,
  PDFFont,
  PDFImage,
  PDFName,
  PDFPage,
  PDFRef,
  StandardFonts,
  rgb,
  BlendMode,
  type RGB,
} from "pdf-lib";
import { getStroke } from "perfect-freehand";
import { db } from "@/lib/db/db";
import type { Block, Habit, HabitCheck, Page, PlannerEvent, SideButton, Stroke } from "@/lib/db/types";
import { PAGE_W, PAGE_H, SECTIONS, HABIT_REGION } from "@/lib/planner/constants";
import { DEFAULT_SIDE_BUTTONS } from "@/lib/planner/sideButtons";
import { MONTH_ABBR, MONTH_NAMES, DAY_ABBR, addDays, fromISO, toISO, daysInMonth, firstDowOfMonth } from "@/lib/planner/dates";
import { currentWeekPageIndex, preferOriginalIndex } from "@/lib/planner/navigation";
import { holidaysForYear } from "@/lib/calendar/holidays";
import { moonPhasesForYear } from "@/lib/calendar/moon";
import { PT_TO_UNITS, HIGHLIGHTER_OPACITY } from "@/lib/ink/tools";
import { formatTime } from "@/lib/settings";
import { sortDayEvents } from "@/lib/events/layout";
import { backgroundStrengthOf } from "@/lib/background";
import { remainingHolidayLabels } from "@/lib/calendar/holiday-labels";
import { eventColor, eventTextColor } from "@/lib/events/colors";
import type { TextRun } from "@/lib/blocks/rich-text";

/** US Letter — aspect 0.773 vs the logical page's 0.769: near-perfect fit. */
const PT_W = 612;
const PT_H = 792;
const S = PT_H / PAGE_H; // 0.6092 pt per logical unit
const OX = (PT_W - PAGE_W * S) / 2;

const px = (x: number) => OX + x * S;
const py = (y: number) => PT_H - y * S;

function hex(c: string): RGB {
  const v = c.replace("#", "");
  return rgb(
    parseInt(v.slice(0, 2), 16) / 255,
    parseInt(v.slice(2, 4), 16) / 255,
    parseInt(v.slice(4, 6), 16) / 255
  );
}

const INK_BLACK = hex("#1a1a1a");
const DATE_BLUE = hex("#3fa9f5");
const LABEL_BLUE = hex("#2b6fb3");
const GRID_BLUE = hex("#8fb8d0");

/**
 * Strip characters Helvetica/WinAnsi can't encode (emoji etc.). Control
 * characters are dropped too — pdf-lib THROWS on a carriage return, tab, DEL
 * or a C1 control (0x80–0x9F), and text pasted from another Windows program
 * carries CRLF line endings, so one such box used to kill the whole export
 * silently. Newlines survive (the block renderer splits on them).
 */
export function safe(text: string): string {
  return [...text.replace(/\r\n?/g, "\n").replace(/\t/g, " ")]
    .filter((ch) => {
      const c = ch.charCodeAt(0);
      return c === 10 || (c >= 32 && c <= 255 && c !== 127 && !(c >= 128 && c <= 159));
    })
    .join("");
}

interface Ctx {
  doc: PDFDocument;
  font: PDFFont;
  bold: PDFFont;
  italic: PDFFont;
  boldItalic: PDFFont;
  pages: Page[];
  pdfPages: PDFPage[];
  year: number;
  todayISO: string;
  strokesByPage: Map<string, Stroke[]>;
  blocksByPage: Map<string, Block[]>;
  eventsByDate: Map<string, PlannerEvent[]>;
  categoryColor: Map<string, string>;
  habits: Habit[];
  checks: Set<string>; // habitId|date
  /** Per-planner side buttons (falls back to the classic six). */
  sideButtons: SideButton[];
  /** Custom page background, embedded once and drawn on every page (Jo r15). */
  background?: { image: PDFImage; strength: number };
}

/* ---------------------------------- chrome --------------------------------- */

const TAB_H = 26; // logical units

/** Cover the page with the picture, cropped like CSS object-fit: cover. */
function drawBackground(ctx: Ctx, page: PDFPage) {
  if (!ctx.background) return;
  const { image, strength } = ctx.background;
  const s = Math.max(PT_W / image.width, PT_H / image.height);
  const w = image.width * s;
  const h = image.height * s;
  page.drawImage(image, { x: (PT_W - w) / 2, y: (PT_H - h) / 2, width: w, height: h, opacity: strength });
}

function drawGradient(page: PDFPage) {
  const strips = 40;
  const mint = [0xd9, 0xf5, 0xdc];
  const sky = [0xa9, 0xc6, 0xf7];
  for (let i = 0; i < strips; i++) {
    const t = i / (strips - 1);
    const c = rgb(
      (mint[0] + (sky[0] - mint[0]) * t) / 255,
      (mint[1] + (sky[1] - mint[1]) * t) / 255,
      (mint[2] + (sky[2] - mint[2]) * t) / 255
    );
    page.drawRectangle({
      x: (PT_W / strips) * i,
      y: 0,
      width: PT_W / strips + 1,
      height: PT_H,
      color: c,
    });
  }
}

interface LinkSpec {
  rect: [number, number, number, number]; // pdf pts [x1 y1 x2 y2]
  targetIndex: number;
}

function chromeLinks(ctx: Ctx): { draw: (page: PDFPage) => void; links: LinkSpec[] } {
  const links: LinkSpec[] = [];
  const tabW = (PAGE_W - 60) / 12;
  const monthTargets = MONTH_ABBR.map((_, m) =>
    preferOriginalIndex(ctx.pages, (p) => p.type === "month" && p.monthIndex === m)
  );
  // NOTE: a static PDF can't recompute dates — ✱ links to the week containing
  // the EXPORT date. The in-app button always recomputes live.
  const weekTarget = currentWeekPageIndex(ctx.pages, ctx.todayISO);
  const sectionTarget = (key: string) =>
    preferOriginalIndex(ctx.pages, (p) => p.type === "section" && p.meta.sectionKey === key);

  // Precompute link rects (same on every page).
  for (let m = 0; m < 12; m++) {
    links.push({
      rect: [px(m * tabW), py(TAB_H), px((m + 1) * tabW), py(0)],
      targetIndex: monthTargets[m],
    });
  }
  links.push({ rect: [px(12 * tabW), py(TAB_H), px(PAGE_W), py(0)], targetIndex: 0 });

  const BTN = 34;
  ctx.sideButtons.forEach((b, i) => {
    const top = TAB_H + 14 + i * (BTN + 8);
    links.push({
      rect: [px(PAGE_W - BTN - 4), py(top + BTN), px(PAGE_W - 4), py(top)],
      targetIndex:
        b.target === "current-week"
          ? weekTarget
          : b.target.startsWith("page:")
            ? ctx.pages.findIndex((p) => p.id === b.target.slice(5))
            : sectionTarget(b.target),
    });
  });

  const draw = (page: PDFPage) => {
    // month tabs
    for (let m = 0; m < 12; m++) {
      page.drawRectangle({
        x: px(m * tabW),
        y: py(TAB_H),
        width: tabW * S - 1,
        height: TAB_H * S - 2,
        color: hex("#eef0f3"),
        borderColor: hex("#9aa1ab"),
        borderWidth: 0.6,
      });
      const label = MONTH_ABBR[m];
      const size = 8;
      page.drawText(label, {
        x: px(m * tabW) + (tabW * S - ctx.bold.widthOfTextAtSize(label, size)) / 2,
        y: py(TAB_H) + 5,
        size,
        font: ctx.bold,
        color: INK_BLACK,
      });
    }
    const yearLabel = `'${String(ctx.year).slice(2)}`;
    page.drawText(yearLabel, {
      x: px(12 * tabW) + 6,
      y: py(TAB_H) + 5,
      size: 9,
      font: ctx.bold,
      color: INK_BLACK,
    });
    // side buttons — same per-planner rows the app renders; Helvetica can't
    // draw emoji, so those degrade to the label's first letter
    const BTN = 34;
    ctx.sideButtons.forEach((b, i) => {
      const top = TAB_H + 14 + i * (BTN + 8);
      page.drawRectangle({
        x: px(PAGE_W - BTN - 4),
        y: py(top + BTN),
        width: BTN * S,
        height: BTN * S,
        color: hex(b.colorHex),
        borderColor: rgb(1, 1, 1),
        borderWidth: 0.8,
        opacity: 0.95,
      });
      const classic: Record<string, string> = { "✱": "*", "🎂": "BD" };
      const g =
        safe(b.glyph) || classic[b.glyph] || safe(b.label).slice(0, 3).toUpperCase() || "•";
      const size = g.length >= 3 ? 5.5 : g.length > 1 ? 7 : 11;
      page.drawText(g, {
        x: px(PAGE_W - BTN - 4) + (BTN * S - ctx.bold.widthOfTextAtSize(g, size)) / 2,
        y: py(top + BTN) + (BTN * S - size) / 2 + 1,
        size,
        font: ctx.bold,
        color: INK_BLACK,
      });
    });
  };

  return { draw, links };
}

function applyLinks(ctx: Ctx, page: PDFPage, links: LinkSpec[]) {
  const refs: PDFRef[] = [];
  for (const l of links) {
    if (l.targetIndex < 0) continue;
    const target = ctx.pdfPages[l.targetIndex];
    const dest = ctx.doc.context.obj([target.ref, PDFName.of("XYZ"), null, null, null]);
    const annot = ctx.doc.context.obj({
      Type: PDFName.of("Annot"),
      Subtype: PDFName.of("Link"),
      Rect: l.rect,
      Border: [0, 0, 0],
      Dest: dest,
    });
    refs.push(ctx.doc.context.register(annot));
  }
  page.node.set(PDFName.of("Annots"), ctx.doc.context.obj(refs));
}

/* ------------------------------- day markings ------------------------------ */

function drawMoon(page: PDFPage, cx: number, cy: number, r: number, quarter: number) {
  if (quarter === 0) {
    page.drawCircle({ x: cx, y: cy, size: r, color: hex("#3b4252") });
  } else if (quarter === 2) {
    page.drawCircle({ x: cx, y: cy, size: r, color: rgb(1, 1, 0.85), borderColor: INK_BLACK, borderWidth: 0.5 });
  } else {
    page.drawCircle({ x: cx, y: cy, size: r, color: rgb(1, 1, 1), borderColor: INK_BLACK, borderWidth: 0.5 });
    // filled half: right for first quarter, left for last (y-down SVG semantics)
    const d =
      quarter === 1
        ? `M 0 ${-r} A ${r} ${r} 0 0 1 0 ${r} Z`
        : `M 0 ${-r} A ${r} ${r} 0 0 0 0 ${r} Z`;
    page.drawSvgPath(d, { x: cx, y: cy, color: hex("#3b4252") });
  }
}

function drawDayMarks(
  ctx: Ctx,
  page: PDFPage,
  iso: string,
  box: { x: number; y: number; w: number; h: number }, // logical, y = top
  compact: boolean,
  // Both templates now pass false: week pages print notices under the
  // REMINDERS pill instead (r10), and month pages don't show them at all
  // (r12). Kept as a parameter so a future template can opt back in.
  includeNotices = true
) {
  const year = Number(iso.slice(0, 4));
  const holidays = remainingHolidayLabels(holidaysForYear(year).get(iso) ?? [], ctx.eventsByDate.get(iso) ?? []);
  const moon = moonPhasesForYear(year).get(iso);
  let cursorRight = box.x + box.w - 6;
  if (moon) {
    const r = compact ? 4 : 5;
    drawMoon(page, px(cursorRight - r), py(box.y + 8), r * S * 1.4, moon.quarter);
    cursorRight -= r * 2 + 8;
  }
  if (holidays.length) {
    const size = compact ? 5 : 6.5;
    const text = safe(holidays.join(" - "));
    const w = ctx.bold.widthOfTextAtSize(text, size);
    page.drawText(text, {
      x: compact ? px(box.x + 3) : px(cursorRight) - w,
      y: compact ? py(box.y + box.h - 3) : py(box.y + 12),
      size,
      font: ctx.bold,
      color: LABEL_BLUE,
    });
  }
  // Jo r11: the SCREEN fades past-day events so "today" reads at a glance.
  // A PDF is a fixed snapshot with no live "today" — fading by export date
  // would mislead a reader later, so it's intentionally not reproduced here
  // (the done-strikethrough below IS, since that's a fact about the item).
  const events = sortDayEvents(
    (ctx.eventsByDate.get(iso) ?? []).filter((e) => includeNotices || e.kind !== "notice")
  );
  const max = compact ? 3 : 5;
  events.slice(0, max).forEach((e, i) => {
    // print size tracks the screen bump (Jo r14): 10pt-equivalent on week
    // pages, smaller in the month grid
    const size = compact ? 6 : 8;
    const rowH = size + 3;
    const yTop = compact ? box.y + 12 + i * rowH : box.y + box.h - (max - i) * rowH - 4;
    const color = eventColor(e, ctx.categoryColor.get(e.categoryId ?? ""));
    // Helvetica can't draw the 🎂/🔔 emoji — ASCII prefixes stand in.
    const prefix = e.kind === "birthday" ? "* " : e.kind === "notice" ? "! " : "";
    const label = safe(
      `${prefix}${e.startTime ? formatTime(e.startTime) + " " : ""}${e.title}`
    ).replace(/\s{2,}/g, " "); // stripped emoji leave doubled spaces
    const w = Math.min(ctx.font.widthOfTextAtSize(label, size) + 4, (box.w - 8) * S);
    page.drawRectangle({
      x: px(box.x + 3),
      y: py(yTop + rowH - 1),
      width: w,
      height: rowH - 1.5,
      color: hex(color),
      opacity: 0.9,
    });
    page.drawText(label, {
      x: px(box.x + 3) + 2,
      y: py(yTop + rowH - 1) + 2,
      size,
      font: ctx.font,
      color: hex(eventTextColor(e)),
      maxWidth: w,
    });
    if (e.done) {
      // checked-off items print crossed out, matching the screen (Jo r11)
      page.drawLine({
        start: { x: px(box.x + 3) + 1, y: py(yTop + rowH - 1) + 2 + size * 0.35 },
        end: { x: px(box.x + 3) + w - 1, y: py(yTop + rowH - 1) + 2 + size * 0.35 },
        thickness: 0.8,
        color: rgb(1, 1, 1),
      });
    }
  });
}

/* -------------------------------- templates -------------------------------- */

const INSET = 12; // logical page inset used by templates

function drawWeek(ctx: Ctx, page: PDFPage, p: Page) {
  const monday = fromISO(p.dateStart);
  const left = INSET;
  const top = TAB_H + 6;
  const right = PAGE_W - INSET;
  const bottom = PAGE_H - INSET;
  const splitX = left + (right - left) * 0.57;
  const rowH = (bottom - top) / 7;

  page.drawRectangle({
    x: px(left), y: py(bottom), width: (right - left) * S, height: (bottom - top) * S,
    borderColor: INK_BLACK, borderWidth: 1.1,
  });
  page.drawLine({ start: { x: px(splitX), y: py(top) }, end: { x: px(splitX), y: py(bottom) }, thickness: 1.1, color: INK_BLACK });

  for (let i = 0; i < 7; i++) {
    const rowTop = top + i * rowH;
    const d = addDays(monday, i);
    if (i > 0) {
      page.drawLine({ start: { x: px(left), y: py(rowTop) }, end: { x: px(splitX), y: py(rowTop) }, thickness: 1.1, color: INK_BLACK });
    }
    // date column
    const colW = 46;
    page.drawLine({ start: { x: px(left + colW), y: py(rowTop) }, end: { x: px(left + colW), y: py(rowTop + rowH) }, thickness: 1.1, color: INK_BLACK });
    page.drawText(String(d.getDate()), { x: px(left + 5), y: py(rowTop + 26), size: 16, font: ctx.bold, color: DATE_BLUE });
    const letters = DAY_ABBR[i];
    letters.split("").forEach((ch, j) => {
      page.drawText(ch, {
        x: px(left + colW / 2) - ctx.bold.widthOfTextAtSize(ch, 11) / 2,
        y: py(rowTop + rowH / 2 + 10 + (j - 1) * 22),
        size: 11, font: ctx.bold, color: INK_BLACK,
      });
    });
    drawDayMarks(ctx, page, toISO(d), { x: left + colW, y: rowTop, w: splitX - left - colW, h: rowH }, false, false);
  }

  // right column: TASKS / REMINDERS
  const cleanY = top + (bottom - top) * 0.52;
  page.drawLine({ start: { x: px(splitX), y: py(cleanY) }, end: { x: px(right), y: py(cleanY) }, thickness: 1.1, color: INK_BLACK });
  const pill = (text: string, x: number, yTop: number) => {
    const w = ctx.bold.widthOfTextAtSize(text, 10) + 12;
    page.drawRectangle({ x: px(x), y: py(yTop + 20), width: w, height: 14, color: hex("#a8c8ee"), opacity: 0.85 });
    page.drawText(text, { x: px(x) + 6, y: py(yTop + 20) + 3.5, size: 10, font: ctx.bold, color: INK_BLACK });
  };
  pill("TASKS", splitX + 8, top + 4);
  pill("REMINDERS", splitX + 8, cleanY + 4);

  // the week's 🔔/🎂 notices under the REMINDERS pill (screen parity)
  const weekNotices: PlannerEvent[] = [];
  for (let i = 0; i < 7; i++) {
    for (const e of ctx.eventsByDate.get(toISO(addDays(monday, i))) ?? []) {
      if (e.kind === "notice") weekNotices.push(e);
    }
  }
  weekNotices
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(0, 8)
    .forEach((n, i) => {
      const prefix = n.noticeKind === "birthday-lead" ? "* " : "! ";
      const label = safe(`${prefix}${n.leadLabel ?? n.title}`).replace(/\s{2,}/g, " ");
      page.drawText(label, {
        x: px(splitX + 8),
        y: py(cleanY + 40 + i * 12),
        size: 6.5,
        font: ctx.font,
        color: n.noticeKind === "birthday-lead" ? hex("#be5a83") : hex("#475569"),
      });
    });

  // habits grid with real data
  const gx = (HABIT_REGION.left / 100) * PAGE_W;
  const gw = (HABIT_REGION.width / 100) * PAGE_W;
  const gBottom = PAGE_H - (HABIT_REGION.bottom / 100) * PAGE_H;
  const gh = (HABIT_REGION.height / 100) * PAGE_H;
  const gTop = gBottom - gh;
  const rows = Math.max(9, ctx.habits.length) + 1;
  const gRowH = gh / rows;
  const nameW = gw * 0.3;
  const dayW = (gw - nameW) / 7;
  page.drawRectangle({ x: px(gx), y: py(gBottom), width: gw * S, height: gh * S, color: rgb(1, 1, 1), opacity: 0.45 });
  for (let r = 0; r <= rows; r++) {
    page.drawLine({ start: { x: px(gx), y: py(gTop + r * gRowH) }, end: { x: px(gx + gw), y: py(gTop + r * gRowH) }, thickness: 0.5, color: GRID_BLUE });
  }
  for (let c = 0; c <= 8; c++) {
    const x = c === 0 ? gx : gx + nameW + (c - 1) * dayW;
    page.drawLine({ start: { x: px(x), y: py(gTop) }, end: { x: px(x), y: py(gBottom) }, thickness: 0.5, color: GRID_BLUE });
  }
  page.drawText("HABITS", { x: px(gx + 4), y: py(gTop + gRowH) + 2, size: 6.5, font: ctx.bold, color: INK_BLACK });
  DAY_ABBR.forEach((dName, c) => {
    page.drawText(dName, {
      x: px(gx + nameW + c * dayW + dayW / 2) - ctx.font.widthOfTextAtSize(dName, 5.5) / 2,
      y: py(gTop + gRowH) + 2, size: 5.5, font: ctx.font, color: INK_BLACK,
    });
  });
  ctx.habits.forEach((h, r) => {
    const rowTop = gTop + (r + 1) * gRowH;
    page.drawText(safe(h.name).slice(0, 22), { x: px(gx + 4), y: py(rowTop + gRowH) + 2, size: 6, font: ctx.font, color: INK_BLACK });
    for (let c = 0; c < 7; c++) {
      const dayIso = toISO(addDays(monday, c));
      const key = h.cadence === "weekly" ? `${h.id}|${toISO(monday)}` : `${h.id}|${dayIso}`;
      if (ctx.checks.has(key)) {
        const cx0 = gx + nameW + c * dayW + dayW / 2;
        const cy0 = rowTop + gRowH / 2;
        page.drawLine({ start: { x: px(cx0 - 4), y: py(cy0 + 1) }, end: { x: px(cx0 - 1), y: py(cy0 + 4) }, thickness: 1, color: hex("#2b7a2b") });
        page.drawLine({ start: { x: px(cx0 - 1), y: py(cy0 + 4) }, end: { x: px(cx0 + 5), y: py(cy0 - 4) }, thickness: 1, color: hex("#2b7a2b") });
        if (h.cadence === "weekly") break; // one check spans the week
      }
    }
  });

}

function drawMonth(ctx: Ctx, page: PDFPage, p: Page) {
  const year = ctx.year;
  const m = p.monthIndex;
  const left = INSET;
  const top = TAB_H + 10;
  const right = PAGE_W - INSET;
  const bottom = PAGE_H - INSET;
  page.drawText(p.label, { x: px(left), y: py(top + 26), size: 20, font: ctx.bold, color: INK_BLACK });
  const gridTop = top + 40;
  const headH = 18;
  const lead = firstDowOfMonth(year, m);
  const count = daysInMonth(year, m);
  const rows = Math.ceil((lead + count) / 7);
  const colW = (right - left) / 7;
  const rowH = (bottom - gridTop - headH) / rows;
  // header
  page.drawRectangle({ x: px(left), y: py(gridTop + headH), width: (right - left) * S, height: headH * S, color: rgb(1, 1, 1), opacity: 0.4 });
  DAY_ABBR.forEach((d, c) => {
    page.drawText(d, {
      x: px(left + c * colW + colW / 2) - ctx.bold.widthOfTextAtSize(d, 9) / 2,
      y: py(gridTop + headH) + 4, size: 9, font: ctx.bold, color: INK_BLACK,
    });
  });
  for (let r = 0; r <= rows; r++) {
    page.drawLine({ start: { x: px(left), y: py(gridTop + headH + r * rowH) }, end: { x: px(right), y: py(gridTop + headH + r * rowH) }, thickness: 0.8, color: INK_BLACK });
  }
  for (let c = 0; c <= 7; c++) {
    page.drawLine({ start: { x: px(left + c * colW), y: py(gridTop) }, end: { x: px(left + c * colW), y: py(bottom) }, thickness: 0.8, color: INK_BLACK });
  }
  page.drawLine({ start: { x: px(left), y: py(gridTop) }, end: { x: px(right), y: py(gridTop) }, thickness: 0.8, color: INK_BLACK });
  for (let day = 1; day <= count; day++) {
    const idx = lead + day - 1;
    const r = Math.floor(idx / 7);
    const c = idx % 7;
    const cellTop = gridTop + headH + r * rowH;
    page.drawText(String(day), { x: px(left + c * colW + 4), y: py(cellTop + 16), size: 11, font: ctx.bold, color: DATE_BLUE });
    const iso = `${year}-${String(m + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    // no reminder chips in month cells, matching the screen (Jo r12)
    drawDayMarks(ctx, page, iso, { x: left + c * colW, y: cellTop, w: colW, h: rowH }, true, false);
  }
}

function drawYear(ctx: Ctx, page: PDFPage, p: Page) {
  const year = ctx.year;
  page.drawText(p.label, { x: px(INSET + 6), y: py(TAB_H + 40), size: 26, font: ctx.bold, color: INK_BLACK });
  const top = TAB_H + 56;
  const left = INSET + 4;
  const right = PAGE_W - INSET - 4;
  const bottom = PAGE_H - INSET - 4;
  const cellW = (right - left) / 3;
  const cellH = (bottom - top) / 4;
  const holidays = holidaysForYear(year);
  for (let m = 0; m < 12; m++) {
    const gx = left + (m % 3) * cellW;
    const gy = top + Math.floor(m / 3) * cellH;
    page.drawRectangle({ x: px(gx + 3), y: py(gy + cellH - 3), width: (cellW - 6) * S, height: (cellH - 6) * S, color: rgb(1, 1, 1), opacity: 0.35 });
    page.drawText(MONTH_NAMES[m], {
      x: px(gx + cellW / 2) - ctx.bold.widthOfTextAtSize(MONTH_NAMES[m], 8) / 2,
      y: py(gy + 16), size: 8, font: ctx.bold, color: LABEL_BLUE,
    });
    const lead = firstDowOfMonth(year, m);
    const count = daysInMonth(year, m);
    const dW = (cellW - 16) / 7;
    const dH = (cellH - 34) / 7;
    "MTWTFSS".split("").forEach((ch, c) => {
      page.drawText(ch, { x: px(gx + 8 + c * dW + dW / 2 - 2), y: py(gy + 28), size: 5.5, font: ctx.bold, color: hex("#5a6472") });
    });
    for (let day = 1; day <= count; day++) {
      const idx = lead + day - 1;
      const r = Math.floor(idx / 7) + 1;
      const c = idx % 7;
      const iso = `${year}-${String(m + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
      const x = gx + 8 + c * dW + dW / 2;
      const y = gy + 28 + r * dH;
      if (holidays.has(iso)) {
        page.drawCircle({ x: px(x) + 1, y: py(y) + 2, size: 4, color: hex("#7db8e8"), opacity: 0.5 });
      }
      const label = String(day);
      page.drawText(label, { x: px(x) - ctx.font.widthOfTextAtSize(label, 5.5) / 2 + 1, y: py(y), size: 5.5, font: ctx.font, color: INK_BLACK });
    }
  }
}

function drawSection(ctx: Ctx, page: PDFPage, p: Page) {
  if (p.meta.sectionKey === "birthdays") {
    drawBirthdays(ctx, page);
    return;
  }
  const text = safe(p.label);
  const w = ctx.bold.widthOfTextAtSize(text, 12) + 16;
  page.drawRectangle({ x: px(INSET), y: py(TAB_H + 30), width: w, height: 17, color: hex("#a8c8ee"), opacity: 0.85 });
  page.drawText(text, { x: px(INSET) + 8, y: py(TAB_H + 30) + 4, size: 12, font: ctx.bold, color: INK_BLACK });
}

/** Jo's fill-in-the-blanks birthdays layout: header + 3×4 ruled month grid. */
function drawBirthdays(ctx: Ctx, page: PDFPage) {
  const LINES = 9;
  const x0 = INSET;
  const y0 = TAB_H + 18; // logical top
  const x1 = PAGE_W - INSET;
  const y1 = PAGE_H - INSET;
  const headerH = 88;
  const line = (fx: number, fy: number, tx: number, ty: number, wpt: number, color = INK_BLACK) =>
    page.drawLine({ start: { x: px(fx), y: py(fy) }, end: { x: px(tx), y: py(ty) }, thickness: wpt, color });

  page.drawRectangle({
    x: px(x0), y: py(y1), width: (x1 - x0) * S, height: (y1 - y0) * S,
    color: rgb(1, 1, 1), opacity: 0.55,
  });
  // outer frame + header rule
  line(x0, y0, x1, y0, 1.6); line(x0, y1, x1, y1, 1.6);
  line(x0, y0, x0, y1, 1.6); line(x1, y0, x1, y1, 1.6);
  line(x0, y0 + headerH, x1, y0 + headerH, 1.6);
  page.drawText("Birthdays, etc.", {
    x: px(x0 + 18), y: py(y0 + headerH - 26), size: 22, font: ctx.bold, color: INK_BLACK,
  });
  const yearText = String(ctx.year);
  page.drawText(yearText, {
    x: px(x1 - 18) - ctx.bold.widthOfTextAtSize(yearText, 30),
    y: py(y0 + headerH - 22), size: 30, font: ctx.bold, color: INK_BLACK,
  });

  // birthdays grouped by month (already planner-scoped in ctx)
  const byMonth = new Map<number, { day: number; title: string }[]>();
  for (const [iso, events] of ctx.eventsByDate) {
    if (!iso.startsWith(String(ctx.year))) continue;
    for (const e of events) {
      if (e.kind !== "birthday") continue;
      const m = Number(iso.slice(5, 7)) - 1;
      const list = byMonth.get(m) ?? [];
      list.push({ day: Number(iso.slice(8, 10)), title: e.title });
      byMonth.set(m, list);
    }
  }
  for (const list of byMonth.values()) list.sort((a, b) => a.day - b.day);

  const gridTop = y0 + headerH;
  const cellW = (x1 - x0) / 3;
  const cellH = (y1 - gridTop) / 4;
  for (let m = 0; m < 12; m++) {
    const col = m % 3;
    const row = Math.floor(m / 3);
    const cx = x0 + col * cellW;
    const cy = gridTop + row * cellH;
    if (col > 0) line(cx, gridTop, cx, y1, 1.2);
    if (row > 0) line(x0, cy, x1, cy, 1.2);
    page.drawText(MONTH_NAMES[m], {
      x: px(cx + 10), y: py(cy + 22), size: 11, font: ctx.bold, color: INK_BLACK,
    });
    const linesTop = cy + 34;
    const step = (cellH - 40) / LINES;
    for (let i = 0; i < LINES; i++) {
      const ly = linesTop + (i + 1) * step;
      line(cx + 10, ly, cx + cellW - 10, ly, 0.5, hex("#64748b"));
      const entry = byMonth.get(m)?.[i];
      if (entry) {
        page.drawText(safe(`${entry.day} - ${entry.title}`).slice(0, 34), {
          x: px(cx + 12), y: py(ly) + 2, size: 8, font: ctx.font, color: INK_BLACK,
        });
      }
    }
  }
}

/* ----------------------------- ink & blocks ----------------------------- */

/**
 * pdf-lib only embeds PNG and JPEG. Anything else Jo inserted (a GIF, WebP,
 * BMP screenshot…) is rasterized to PNG through the browser first, so the
 * picture prints instead of silently vanishing. Returns null where the
 * browser can't help (Node/tests) or the bytes aren't an image at all.
 */
async function embedImage(ctx: Ctx, bytes: Uint8Array) {
  const isPng = bytes[0] === 0x89 && bytes[1] === 0x50;
  const isJpg = bytes[0] === 0xff && bytes[1] === 0xd8;
  if (isPng) return ctx.doc.embedPng(bytes);
  if (isJpg) return ctx.doc.embedJpg(bytes);
  if (typeof createImageBitmap !== "function" || typeof OffscreenCanvas !== "function") return null;
  const bitmap = await createImageBitmap(new Blob([bytes as BlobPart]));
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  canvas.getContext("2d")?.drawImage(bitmap, 0, 0);
  const png = new Uint8Array(await (await canvas.convertToBlob({ type: "image/png" })).arrayBuffer());
  return ctx.doc.embedPng(png);
}

function strokeToSvgPath(stroke: Stroke): string {
  const hasRealPressure = stroke.points.some((pt) => pt[2] !== 0.5);
  const outline = getStroke(stroke.points, {
    size: stroke.width * PT_TO_UNITS * (stroke.tool === "highlighter" ? 1 : 2.2),
    thinning: stroke.tool === "highlighter" ? 0 : 0.55,
    smoothing: 0.5,
    streamline: 0.35,
    simulatePressure: !hasRealPressure,
    last: true,
  });
  if (outline.length === 0) return "";
  return (
    `M ${outline[0][0].toFixed(1)} ${outline[0][1].toFixed(1)} ` +
    outline.slice(1).map(([x, y]) => `L ${x.toFixed(1)} ${y.toFixed(1)}`).join(" ") +
    " Z"
  );
}

/** Lay out formatted runs with the same list markers and box padding as the editor. */
function drawRichBlock(ctx: Ctx, page: PDFPage, b: Block) {
  const baseSize = (b.fontSize ?? 8) * 1.125;
  const defaultRun: TextRun = { text: "", bold: !!b.bold, italic: !!b.italic,
    underline: !!b.underline, strike: !!b.strike, color: b.color ?? "#0f172a", size: 1 };
  const fontFor = (r: TextRun) => r.bold ? r.italic ? ctx.boldItalic : ctx.bold : r.italic ? ctx.italic : ctx.font;
  type Piece = { text: string; run: TextRun; size: number; width: number };
  let top = b.y + 3;
  let number = 0;
  let first = true;
  for (const paragraph of b.richText ?? []) {
    number = paragraph.list === "number" ? number + 1 : 0;
    const marker = paragraph.list === "bullet" ? "- " : paragraph.list === "number" ? `${number}. ` : "";
    const checkbox = first && b.type === "task" ? b.checked ? "[x] " : "[ ] " : "";
    first = false;
    const runs = [{ ...defaultRun, text: checkbox + marker }, ...paragraph.runs];
    const indent = paragraph.list ? baseSize * 1.5 : 0;
    let continuation = false;
    let line: Piece[] = [];
    let used = 0;
    const limit = () => Math.max(1, (b.w - 12) * S - (continuation ? indent : 0));
    const flush = () => {
      const height = Math.max(baseSize, ...line.map((p) => p.size));
      if (top + height / S > b.y + b.h) return false;
      const slack = Math.max(0, limit() - used);
      let x = px(b.x + 6) + (continuation ? indent : 0) +
        (b.align === "center" ? slack / 2 : b.align === "right" ? slack : 0);
      const y = py(top) - height;
      for (const p of line) {
        page.drawText(p.text, { x, y, size: p.size, font: fontFor(p.run), color: hex(p.run.color) });
        const lines = [
          ...(p.run.underline ? [y - 1.5] : []),
          // strikethrough (Jo r17) and a checked task share the mid-height line
          ...(p.run.strike || (b.type === "task" && b.checked) ? [y + p.size * 0.35] : []),
        ];
        for (const lineY of lines) {
          page.drawLine({ start: { x, y: lineY }, end: { x: x + p.width, y: lineY }, thickness: 0.7, color: hex(p.run.color) });
        }
        x += p.width;
      }
      top += height * 1.375 / S;
      line = [];
      used = 0;
      continuation = !!paragraph.list;
      return true;
    };
    for (const run of runs) {
      const size = baseSize * Math.max(0.25, Math.min(6, run.size || 1));
      const font = fontFor(run);
      for (const token of safe(run.text).split(/(\n|[^\S\n]+)/).filter(Boolean)) {
        if (token === "\n") { if (!flush()) return; continue; }
        const width = font.widthOfTextAtSize(token, size);
        if (used + width > limit() && line.length) { if (!flush()) return; }
        if (width <= limit()) {
          line.push({ text: token, run, size, width });
          used += width;
        } else {
          for (const ch of token) {
            const w = font.widthOfTextAtSize(ch, size);
            if (used + w > limit() && line.length) { if (!flush()) return; }
            line.push({ text: ch, run, size, width: w });
            used += w;
          }
        }
      }
    }
    if (!flush()) return;
  }
}

async function drawBlocksAndInk(ctx: Ctx, page: PDFPage, p: Page) {
  for (const b of ctx.blocksByPage.get(p.id) ?? []) {
    if (b.type === "image" && b.imageBlob) {
      try {
        const bytes = new Uint8Array(await b.imageBlob.arrayBuffer());
        const img = await embedImage(ctx, bytes);
        if (img) page.drawImage(img, { x: px(b.x), y: py(b.y + b.h), width: b.w * S, height: b.h * S });
      } catch {
        // unsupported format — skip rather than fail the export
      }
      continue;
    }
    if (b.richText) {
      drawRichBlock(ctx, page, b);
      continue;
    }
    // Match the app's text styling: size, bold/italic variant, underline.
    const size = (b.fontSize ?? 8) * 1.125;
    const lineH = size * 1.78;
    const blockFont = b.bold
      ? b.italic ? ctx.boldItalic : ctx.bold
      : b.italic ? ctx.italic : ctx.font;
    const textColor = b.color ? hex(b.color) : INK_BLACK;
    const prefix = b.type === "task" ? (b.checked ? "[x] " : "[ ] ") : "";
    const drawLine = (line: string, yCursor: number) => {
      // Match the on-screen justification (Jo r13).
      const lineW = blockFont.widthOfTextAtSize(line, size);
      const slack = Math.max(0, (b.w - 10) * S - lineW);
      const x =
        px(b.x + 4) + (b.align === "center" ? slack / 2 : b.align === "right" ? slack : 0);
      page.drawText(line, { x, y: py(yCursor), size, font: blockFont, color: textColor });
      if (b.underline) {
        page.drawLine({
          start: { x, y: py(yCursor) - 1.5 },
          end: { x: x + lineW, y: py(yCursor) - 1.5 },
          thickness: 0.7,
          color: textColor,
        });
      }
      if (b.strike) {
        page.drawLine({
          start: { x, y: py(yCursor) + size * 0.35 },
          end: { x: x + lineW, y: py(yCursor) + size * 0.35 },
          thickness: 0.7,
          color: textColor,
        });
      }
    };
    // Preserve the user's line breaks; wrap each source line independently.
    let yCursor = b.y + size * 1.55;
    outer: for (const srcLine of safe(prefix + b.content).split("\n")) {
      let line = "";
      for (const word of srcLine.split(/[ \t]+/)) {
        const probe = line ? `${line} ${word}` : word;
        if (blockFont.widthOfTextAtSize(probe, size) > (b.w - 10) * S && line) {
          drawLine(line, yCursor);
          line = word;
          yCursor += lineH;
          if (yCursor > b.y + b.h) break outer;
        } else {
          line = probe;
        }
      }
      if (line) {
        drawLine(line, yCursor);
        yCursor += lineH;
        if (yCursor > b.y + b.h) break;
      }
    }
  }

  for (const s of ctx.strokesByPage.get(p.id) ?? []) {
    if (s.tool === "rect" || s.tool === "circle") {
      const [a, b2] = [s.points[0], s.points[s.points.length - 1]];
      const w = Math.abs(b2[0] - a[0]);
      const h = Math.abs(b2[1] - a[1]);
      const x0 = Math.min(a[0], b2[0]);
      const yBottom = Math.max(a[1], b2[1]); // logical y grows downward
      if (s.tool === "rect") {
        page.drawRectangle({
          x: px(x0),
          y: py(yBottom),
          width: w * S,
          height: h * S,
          borderColor: hex(s.color),
          borderWidth: s.width * PT_TO_UNITS * S,
        });
      } else {
        page.drawEllipse({
          x: px(x0 + w / 2),
          // PDF y of the logical vertical center (yBottom − h/2)
          y: py(yBottom) + (h / 2) * S,
          xScale: (w / 2) * S,
          yScale: (h / 2) * S,
          borderColor: hex(s.color),
          borderWidth: s.width * PT_TO_UNITS * S,
        });
      }
      continue;
    }
    const d = strokeToSvgPath(s);
    if (!d) continue;
    page.drawSvgPath(d, {
      x: px(0),
      y: py(0),
      scale: S,
      color: hex(s.color),
      opacity: s.tool === "highlighter" ? HIGHLIGHTER_OPACITY : s.opacity,
      blendMode: s.tool === "highlighter" ? BlendMode.Multiply : undefined,
    });
  }
}

/* --------------------------------- export --------------------------------- */

export interface ExportOptions {
  scope: "year" | "page" | "range";
  /** required when scope === "page" */
  pageId?: string;
  /** required when scope === "range": 0-based inclusive page indexes */
  fromIndex?: number;
  toIndex?: number;
  todayISO?: string;
  /** which year's planner to export (defaults to the first one found) */
  plannerId?: string;
}

/** Render the planner (or one page) to a hyperlinked, printable PDF. */
export async function exportPdf(opts: ExportOptions): Promise<Uint8Array> {
  const planner = opts.plannerId
    ? (await db.planners.get(opts.plannerId))!
    : (await db.planners.toCollection().first())!;
  const allPages = await db.pages
    .where("[plannerId+index]")
    .between([planner.id, -Infinity], [planner.id, Infinity])
    .toArray();
  const pages =
    opts.scope === "year"
      ? allPages
      : opts.scope === "range"
        ? allPages.filter((p) => p.index >= (opts.fromIndex ?? 0) && p.index <= (opts.toIndex ?? Infinity))
        : allPages.filter((p) => p.id === opts.pageId);
  if (pages.length === 0) throw new Error("Nothing to export");

  // Only the pages being exported: a one-page export must not haul a year of
  // ink plus every note's image bytes into memory.
  const pageIds = pages.map((p) => p.id);
  const [strokes, blocks, events, categories, habits, checks, sideButtonRows] = await Promise.all([
    db.strokes.where("pageId").anyOf(pageIds).toArray(),
    db.blocks.where("pageId").anyOf(pageIds).toArray(),
    // eventsByDate is keyed by date string, so events MUST be planner-scoped
    // (a restored backup can leave a second planner for the same year).
    db.events.where("plannerId").equals(planner.id).toArray(),
    db.categories.toArray(),
    db.habits.where("plannerId").equals(planner.id).sortBy("order"),
    db.habitChecks.toArray(),
    db.sideButtons.where("plannerId").equals(planner.id).sortBy("order"),
  ]);
  // Never lose PDF chrome on a planner that predates seeding (or a test DB).
  const sideButtons =
    sideButtonRows.length > 0
      ? sideButtonRows
      : DEFAULT_SIDE_BUTTONS.map((b, i) => ({
          ...b,
          id: `default-${i}`,
          plannerId: planner.id,
          order: i,
        }));

  const doc = await PDFDocument.create();
  doc.setTitle(`${planner.title} — Jo's Planner`);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const italic = await doc.embedFont(StandardFonts.HelveticaOblique);
  const boldItalic = await doc.embedFont(StandardFonts.HelveticaBoldOblique);

  const group = <T extends { pageId: string }>(rows: T[]) => {
    const m = new Map<string, T[]>();
    for (const r of rows) {
      const arr = m.get(r.pageId) ?? [];
      arr.push(r);
      m.set(r.pageId, arr);
    }
    return m;
  };
  const eventsByDate = new Map<string, PlannerEvent[]>();
  for (const e of events) {
    const arr = eventsByDate.get(e.date) ?? [];
    arr.push(e);
    eventsByDate.set(e.date, arr);
  }

  const ctx: Ctx = {
    doc,
    font,
    bold,
    italic,
    boldItalic,
    pages,
    pdfPages: [],
    year: planner.year,
    todayISO: opts.todayISO ?? toISO(new Date()),
    strokesByPage: group(strokes),
    blocksByPage: group(blocks),
    eventsByDate,
    categoryColor: new Map(categories.map((c) => [c.id, c.color])),
    habits: habits.filter((h) => h.active),
    checks: new Set(
      (checks as HabitCheck[]).filter((c) => c.checked).map((c) => `${c.habitId}|${c.date}`)
    ),
    sideButtons,
  };
  const bgRow = await db.assets.where("[plannerId+kind]").equals([planner.id, "background"]).first();
  if (bgRow) {
    try {
      const image = await embedImage(ctx, new Uint8Array(await bgRow.blob.arrayBuffer()));
      if (image) ctx.background = { image, strength: backgroundStrengthOf(planner.settings) };
    } catch {
      // an unreadable picture must not sink the export — pages print plain
    }
  }

  // pass 1: create pages so links can reference any target
  for (let i = 0; i < pages.length; i++) ctx.pdfPages.push(doc.addPage([PT_W, PT_H]));

  const chrome = chromeLinks(ctx);
  for (let i = 0; i < pages.length; i++) {
    const p = pages[i];
    const page = ctx.pdfPages[i];
    drawGradient(page);
    drawBackground(ctx, page);
    if (p.type === "week") drawWeek(ctx, page, p);
    else if (p.type === "month") drawMonth(ctx, page, p);
    else if (p.type === "year") drawYear(ctx, page, p);
    else drawSection(ctx, page, p);
    await drawBlocksAndInk(ctx, page, p);
    chrome.draw(page);
    if (opts.scope === "year") applyLinks(ctx, page, chrome.links);
  }

  return doc.save();
}
