import type { PlannerEvent } from "@/lib/db/types";

const aliases: Record<string, string> = {
  christmasday: "christmas", eastersunday: "easter", thanksgivingday: "thanksgiving",
  martinlutherkingjrday: "mlkday", martinlutherkingday: "mlkday",
  washingtonsbirthday: "presidentsday", juneteenthnationalindependenceday: "juneteenth",
  columbusday: "indigenouspeoplesday",
};
function holidayKey(title: string): string {
  const key = title.toLowerCase().replace(/[^a-z]/g, "");
  return aliases[key] ?? key;
}

/** Display-only deduplication. Never delete the imported event or local data. */
export function remainingHolidayLabels(names: string[], dayEvents: PlannerEvent[]): string[] {
  const imported = new Set(dayEvents.filter((e) => e.googleId && e.kind !== "notice")
    .map((e) => holidayKey(e.title)));
  return names.filter((name) => !imported.has(holidayKey(name)));
}
