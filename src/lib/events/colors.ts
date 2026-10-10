import type { PlannerEvent } from "@/lib/db/types";

export function eventColor(event: PlannerEvent, categoryColor?: string): string {
  return event.googleColor ?? categoryColor ??
    (event.kind === "birthday" ? "#f2599a" : event.kind === "notice" ? "#64748b" : "#3fa9f5");
}

export function eventTextColor(event: PlannerEvent): string {
  if (event.googleTextColor) return event.googleTextColor;
  const hex = event.googleColor?.replace("#", "");
  if (!hex || !/^[\da-f]{6}$/i.test(hex)) return "#ffffff";
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return (r * 299 + g * 587 + b * 114) / 1000 > 150 ? "#1a1a1a" : "#ffffff";
}
