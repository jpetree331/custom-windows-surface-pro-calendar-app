"use client";

import { useLiveQuery } from "dexie-react-hooks";
import { db } from "@/lib/db/db";
import { remainingHolidayLabels } from "@/lib/calendar/holiday-labels";
import { usePlannerUI } from "./ui-context";

export default function HolidayLabel({ dayISO, names, compact = false }: {
  dayISO: string; names: string[]; compact?: boolean;
}) {
  const { plannerId } = usePlannerUI();
  const events = useLiveQuery(() => db.events.where("[plannerId+date]")
    .equals([plannerId, dayISO]).toArray(), [plannerId, dayISO]);
  const remaining = remainingHolidayLabels(names, events ?? []);
  if (!remaining.length) return null;
  return <span data-holiday-label={dayISO}
    className={compact ? "mt-auto font-semibold leading-tight" : "absolute bottom-[0.3cqw] left-[0.5cqw] font-semibold"}
    style={{ fontSize: compact ? "1.15cqw" : "1.5cqw", color: "#2b6fb3" }}>
    {remaining.join(" · ")}
  </span>;
}
