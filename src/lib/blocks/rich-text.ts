/** Structured rich text: no stored HTML is ever trusted or executed. */
export interface TextRun {
  text: string;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  /** Optional so runs saved before strikethrough existed (Jo r17) stay valid. */
  strike?: boolean;
  color: string;
  /** Relative to the box's font size, so resizing a selection still scales. */
  size: number;
}

export interface TextParagraph {
  runs: TextRun[];
  list?: "bullet" | "number";
}

const escape = (s: string) => s.replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export function textColor(value: string): string {
  if (/^#[0-9a-f]{6}$/i.test(value)) return value;
  const rgb = /^rgba?\(\s*(\d+)[, ]+\s*(\d+)[, ]+\s*(\d+)/i.exec(value);
  return rgb ? `#${rgb.slice(1, 4).map((n) => Math.min(255, Number(n)).toString(16).padStart(2, "0")).join("")}` : "#0f172a";
}

/** CSS text-decoration for a run or a whole box — both lines can apply. */
export function textDecoration(r: { underline?: boolean; strike?: boolean }): string {
  return [r.underline && "underline", r.strike && "line-through"].filter(Boolean).join(" ") || "none";
}

export function richTextHtml(paragraphs: TextParagraph[]): string {
  let html = "";
  let list: TextParagraph["list"];
  for (const p of paragraphs) {
    if (p.list !== list) {
      if (list) html += list === "bullet" ? "</ul>" : "</ol>";
      if (p.list) html += p.list === "bullet" ? "<ul>" : "<ol>";
      list = p.list;
    }
    const tag = list ? "li" : "div";
    html += `<${tag}>${p.runs.map((r) =>
      `<span style="font-weight:${r.bold ? 700 : 500};font-style:${r.italic ? "italic" : "normal"};text-decoration:${textDecoration(r)};color:${textColor(r.color)};font-size:${Math.max(0.25, Math.min(6, Number(r.size) || 1))}em">${escape(r.text)}</span>`
    ).join("") || "<br>"}</${tag}>`;
  }
  if (list) html += list === "bullet" ? "</ul>" : "</ol>";
  return html;
}

export function richTextPlain(paragraphs: TextParagraph[]): string {
  let number = 0;
  return paragraphs.map((p) => {
    number = p.list === "number" ? number + 1 : 0;
    return `${p.list === "bullet" ? "• " : p.list === "number" ? `${number}. ` : ""}${p.runs.map((r) => r.text).join("")}`;
  }).join("\n");
}

/** Read the browser's editing DOM without retaining arbitrary markup/attributes. */
export function readRichText(root: HTMLElement): TextParagraph[] {
  const paragraphs: TextParagraph[] = [];
  let current: TextParagraph = { runs: [] };
  const baseSize = parseFloat(getComputedStyle(root).fontSize) || 16;
  const flush = () => {
    paragraphs.push(current);
    current = { runs: [], list: current.list };
  };
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const value = node.textContent ?? "";
      if (!value) return;
      const parent = node.parentElement!;
      const style = getComputedStyle(parent);
      // Text decoration propagates visually, although it isn't inherited in CSS.
      let underlined = false;
      let struck = false;
      for (let el: HTMLElement | null = parent; el; el = el.parentElement) {
        const line = getComputedStyle(el).textDecorationLine;
        underlined ||= line.includes("underline");
        // Stop BEFORE the box itself: a checked task strikes its whole box
        // through with CSS, which must not be saved into every word (Jo r17).
        if (el === root) break;
        struck ||= line.includes("line-through");
      }
      current.runs.push({ text: value, bold: Number(style.fontWeight) >= 600,
        italic: style.fontStyle === "italic", underline: underlined,
        ...(struck ? { strike: true } : {}),
        color: textColor(style.color), size: Math.round(parseFloat(style.fontSize) / baseSize * 1000) / 1000 });
      return;
    }
    if (!(node instanceof HTMLElement)) return;
    if (["SCRIPT", "STYLE", "IFRAME", "OBJECT"].includes(node.tagName)) return;
    if (node.tagName === "BR") {
      // An otherwise empty paragraph's placeholder BR is not another line.
      if (node.parentElement?.childNodes.length !== 1 || current.runs.length) flush();
      return;
    }
    if (node.tagName === "UL" || node.tagName === "OL") {
      if (current.runs.length) flush();
      const previous = current.list;
      current.list = node.tagName === "UL" ? "bullet" : "number";
      node.childNodes.forEach(walk);
      if (current.runs.length) flush();
      current.list = previous;
      return;
    }
    const block = ["DIV", "P", "LI"].includes(node.tagName);
    if (block && current.runs.length) flush();
    node.childNodes.forEach(walk);
    if (block) flush();
  };
  root.childNodes.forEach(walk);
  if (current.runs.length || !paragraphs.length) paragraphs.push(current);
  return paragraphs;
}
