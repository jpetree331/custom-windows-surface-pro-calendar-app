import { describe, expect, it } from "vitest";
import { remainingHolidayLabels } from "./holiday-labels";
import type { PlannerEvent } from "@/lib/db/types";

const event: PlannerEvent = { id: "e", plannerId: "p", googleId: "g", title: "Christmas Day", kind: "event", date: "2026-12-25", allDay: true, updatedAt: 1 };
describe("holiday labels", () => {
  it("hides just the duplicate label, including Google's alternate naming", () => {
    expect(remainingHolidayLabels(["Christmas", "Unrelated holiday"], [event])).toEqual(["Unrelated holiday"]);
    expect(remainingHolidayLabels(["MLK Day"], [{ ...event, title: "Martin Luther King Jr. Day" }])).toEqual([]);
  });
  it("keeps offline holidays and ignores appointments, local items and notices", () => {
    expect(remainingHolidayLabels(["Christmas"], [])).toEqual(["Christmas"]);
    for (const other of [{ ...event, title: "Christmas party" }, { ...event, googleId: undefined }, { ...event, kind: "notice" as const }])
      expect(remainingHolidayLabels(["Christmas"], [other])).toEqual(["Christmas"]);
  });
});
