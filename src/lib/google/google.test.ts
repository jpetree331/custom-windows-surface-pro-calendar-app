import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db/db";
import { listInstances, insertEvent, type GEvent } from "./api";
import { importYear, mapGoogleEvent } from "./import";
import { eventColor, eventTextColor } from "@/lib/events/colors";

const PLANNER_ID = "p1";

/** Routes by URL substring; unmatched URLs 404 (so sources degrade, not lie). */
function routeFetch(routes: [string, unknown][]): typeof fetch {
  return vi.fn(async (url: RequestInfo | URL) => {
    const u = decodeURIComponent(String(url));
    const hit = routes.find(([frag]) => u.includes(frag));
    if (!hit) return new Response("not found", { status: 404 });
    return new Response(JSON.stringify(hit[1]), { status: 200 });
  }) as unknown as typeof fetch;
}

/** Standard happy-path routing: primary calendar only, no tasks lists. */
function basicRoutes(events: GEvent[], birthdays: GEvent[]): [string, unknown][] {
  return [
    ["/users/me/calendarList", { items: [{ id: "primary", primary: true }] }],
    ["eventTypes=birthday", { items: birthdays }],
    ["/calendars/primary/events", { items: events }],
    ["/users/@me/lists", { items: [] }],
  ];
}

const WEEKLY_INSTANCES: GEvent[] = [0, 1, 2].map((i) => ({
  id: `rec_inst_${i}`,
  summary: "Yoga",
  recurringEventId: "rec_master",
  start: { dateTime: `2026-07-${String(6 + i * 7).padStart(2, "0")}T09:00:00-05:00` },
  end: { dateTime: `2026-07-${String(6 + i * 7).padStart(2, "0")}T10:00:00-05:00` },
  eventType: "default",
}));

const SINGLE: GEvent = {
  id: "single_1",
  summary: "Dentist",
  start: { dateTime: "2026-07-08T14:00:00-05:00" },
  end: { dateTime: "2026-07-08T15:00:00-05:00" },
  eventType: "default",
  reminders: { useDefault: false, overrides: [{ method: "popup", minutes: 30 }] },
};

const BIRTHDAY: GEvent = {
  id: "bday_1",
  summary: "Sam's birthday",
  start: { date: "2026-07-10" },
  end: { date: "2026-07-11" },
  eventType: "birthday",
};

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
});

describe("mapGoogleEvent", () => {
  it("maps timed, all-day, birthday, and recurring-instance events", () => {
    const single = mapGoogleEvent(PLANNER_ID, SINGLE)!;
    expect(single).toMatchObject({
      googleId: "single_1", kind: "event", date: "2026-07-08",
      startTime: "14:00", endTime: "15:00", allDay: false,
    });
    const bday = mapGoogleEvent(PLANNER_ID, BIRTHDAY)!;
    expect(bday).toMatchObject({ kind: "birthday", date: "2026-07-10", allDay: true });
    const inst = mapGoogleEvent(PLANNER_ID, WEEKLY_INSTANCES[1])!;
    expect(inst.rrule).toBe("instance-of:rec_master");
    expect(inst.date).toBe("2026-07-13");
    expect(mapGoogleEvent(PLANNER_ID, { ...SINGLE, status: "cancelled" })).toBeNull();
  });
});

describe("importYear", () => {
  it("refreshes calendar colors and event overrides while preserving positions, done flags and birthdays", async () => {
    await db.categories.bulkAdd([
      { id: "appointments", plannerId: PLANNER_ID, name: "Appointments", color: "#3DC9FD", order: 0 },
      { id: "birthdays", plannerId: PLANNER_ID, name: "Birthdays", color: "#FF9B24", order: 1 },
    ]);
    const routes = (backgroundColor: string, override = true): [string, unknown][] => [
      ["/users/me/calendarList", { items: [{ id: "stephie-jo", selected: true, backgroundColor, foregroundColor: "#000000" }] }],
      ["/colors", { event: { "5": { background: "#fbd75b", foreground: "#1d1d1d" } } }],
      ["eventTypes=birthday", { items: [BIRTHDAY] }],
      ["/calendars/stephie-jo/events", { items: [SINGLE, { ...SINGLE, id: "override", colorId: override ? "5" : undefined }] }],
      ["/users/@me/lists", { items: [] }],
    ];
    await importYear(PLANNER_ID, 2026, "tok", routeFetch(routes("#0000ff")));
    const original = (await db.events.where("googleId").equals(SINGLE.id).first())!;
    await db.events.update(original.id, { offsetX: 30, offsetY: 40, done: true });
    await importYear(PLANNER_ID, 2026, "tok", routeFetch(routes("#ffff00")));
    const updated = (await db.events.get(original.id))!;
    expect(updated).toMatchObject({ googleColor: "#ffff00", offsetX: 30, offsetY: 40, done: true, categoryId: "appointments" });
    expect(eventColor(updated, "#3DC9FD")).toBe("#ffff00");
    expect(eventTextColor(updated)).toBe("#000000");
    expect((await db.events.where("googleId").equals("override").first())?.googleColor).toBe("#fbd75b");
    const birthday = (await db.events.where("googleId").equals(BIRTHDAY.id).first())!;
    expect(birthday.googleColor).toBeUndefined();
    expect(eventColor(birthday, "#FF9B24")).toBe("#FF9B24");
    // Removing a per-event override returns to the newly selected calendar color.
    await importYear(PLANNER_ID, 2026, "tok", routeFetch(routes("#ffff00", false)));
    expect((await db.events.where("googleId").equals("override").first())?.googleColor).toBe("#ffff00");
    expect(await db.events.count()).toBe(3);
  });

  it("preserves known event colors if Google's palette request fails", async () => {
    const existing = mapGoogleEvent(PLANNER_ID, SINGLE, "primary")!;
    await db.events.put({ ...existing, googleColor: "#123456", googleTextColor: "#ffffff" });
    const result = await importYear(PLANNER_ID, 2026, "tok", routeFetch(basicRoutes([{ ...SINGLE, colorId: "5" }], [])));
    expect(result.warnings.join(" ")).toContain("colors");
    expect((await db.events.get(existing.id))?.googleColor).toBe("#123456");
  });

  it("imports events + birthdays; repeating event lands on every instance day", async () => {
    const f = routeFetch(basicRoutes([SINGLE, ...WEEKLY_INSTANCES], [BIRTHDAY]));
    const r = await importYear(PLANNER_ID, 2026, "tok", f);
    expect(r).toMatchObject({ added: 5, updated: 0, total: 5, calendars: 1, tasks: 0 });
    const dates = (await db.events.toArray()).filter((e) => e.rrule).map((e) => e.date).sort();
    expect(dates).toEqual(["2026-07-06", "2026-07-13", "2026-07-20"]);
  });

  it("repeated syncs never duplicate (upsert by googleId)", async () => {
    const routes = basicRoutes([SINGLE, ...WEEKLY_INSTANCES], [BIRTHDAY]);
    await importYear(PLANNER_ID, 2026, "tok", routeFetch(routes));
    const r2 = await importYear(PLANNER_ID, 2026, "tok", routeFetch(routes));
    expect(r2).toMatchObject({ added: 0, updated: 5, total: 5 });
    // 5 Google rows, no derived rows: r12 dropped the app's own birthday
    // leads, and SINGLE's only reminder is 30 min (< 24h → never a chip)
    expect(await db.events.count()).toBe(5);
    // title update flows through on re-import
    const renamed = { ...SINGLE, summary: "Dentist (moved)" };
    await importYear(PLANNER_ID, 2026, "tok", routeFetch(basicRoutes([renamed], [])));
    const row = await db.events.where("googleId").equals("single_1").first();
    expect(row?.title).toBe("Dentist (moved)");
    expect(await db.events.count()).toBe(5);
  });

  it("imports appointments from SECONDARY calendars too (Jo's missing appointments)", async () => {
    const appt: GEvent = {
      id: "appt_1",
      summary: "Hair appointment",
      start: { dateTime: "2026-07-20T10:00:00-05:00" },
      end: { dateTime: "2026-07-20T11:00:00-05:00" },
      eventType: "default",
    };
    const f = routeFetch([
      ["/users/me/calendarList", { items: [
        { id: "primary", primary: true },
        { id: "appointments@group.calendar.google.com", selected: true },
        { id: "ignored@group.calendar.google.com" }, // not selected → skipped
      ] }],
      ["eventTypes=birthday", { items: [] }],
      ["/calendars/primary/events", { items: [SINGLE] }],
      ["/calendars/appointments@group.calendar.google.com/events", { items: [appt] }],
      ["/users/@me/lists", { items: [] }],
    ]);
    const r = await importYear(PLANNER_ID, 2026, "tok", f);
    expect(r).toMatchObject({ total: 2, calendars: 2, warnings: [] });
    const hair = await db.events.where("googleId").equals("appt_1").first();
    expect(hair?.title).toBe("Hair appointment");
    expect(hair?.date).toBe("2026-07-20");
  });

  it("imports Google Tasks as To-Do-categorized reminders on their due dates", async () => {
    await db.categories.add({ id: "cat-todo", plannerId: PLANNER_ID, name: "To-Do List", color: "#7400B3", order: 1 });
    const f = routeFetch([
      ["/users/me/calendarList", { items: [{ id: "primary", primary: true }] }],
      ["eventTypes=birthday", { items: [] }],
      ["/calendars/primary/events", { items: [] }],
      ["/users/@me/lists", { items: [{ id: "list1", title: "My Tasks" }] }],
      ["/lists/list1/tasks", { items: [
        { id: "t1", title: "Renew registration", due: "2026-08-03T00:00:00.000Z", status: "needsAction" },
        { id: "t2", title: "", due: "2026-08-04T00:00:00.000Z" }, // untitled → skipped
        { id: "t3", title: "Someday item" }, // no due date → skipped
      ] }],
    ]);
    const r = await importYear(PLANNER_ID, 2026, "tok", f);
    expect(r).toMatchObject({ tasks: 1, total: 1, warnings: [] });
    const task = await db.events.where("googleId").equals("task:t1").first();
    expect(task).toMatchObject({ kind: "reminder", title: "Renew registration", date: "2026-08-03", categoryId: "cat-todo" });
    // re-import: no duplicates
    await importYear(PLANNER_ID, 2026, "tok", f);
    expect(await db.events.count()).toBe(1);
  });

  it("degrades gracefully when calendar-list/tasks scopes are missing (old token)", async () => {
    // Only the original endpoints exist; calendarList + tasks 404.
    const f = routeFetch([
      ["eventTypes=birthday", { items: [BIRTHDAY] }],
      ["/calendars/primary/events", { items: [SINGLE] }],
    ]);
    const r = await importYear(PLANNER_ID, 2026, "tok", f);
    expect(r).toMatchObject({ total: 2, calendars: 1, tasks: 0 });
    expect(r.warnings.length).toBe(2); // calendar-list + tasks warnings
    expect(r.warnings.join(" ")).toContain("reconnect");
  });
});

describe("api layer", () => {
  it("listInstances requests singleEvents expansion and follows pageTokens", async () => {
    const f = vi.fn(async (url: RequestInfo | URL) => {
      const u = String(url);
      expect(u).toContain("https://www.googleapis.com/calendar/v3/calendars/primary/events");
      expect(u).toContain("singleEvents=true");
      if (!u.includes("pageToken")) {
        return new Response(JSON.stringify({ items: [SINGLE], nextPageToken: "p2" }));
      }
      return new Response(JSON.stringify({ items: [BIRTHDAY] }));
    }) as unknown as typeof fetch;
    const items = await listInstances("tok", { timeMin: "2026-01-01T00:00:00Z", timeMax: "2027-01-01T00:00:00Z" }, f);
    expect(items.map((i) => i.id)).toEqual(["single_1", "bday_1"]);
    expect(f).toHaveBeenCalledTimes(2);
  });

  it("insertEvent posts RRULE + attendees and requests invite emails", async () => {
    let captured: { url: string; body: Record<string, unknown> } | null = null;
    const f = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      captured = { url: String(url), body: JSON.parse(String(init?.body)) };
      return new Response(JSON.stringify({ id: "new_1" }));
    }) as unknown as typeof fetch;
    await insertEvent("tok", {
      summary: "Coffee",
      start: { dateTime: "2026-07-10T10:00:00", timeZone: "America/Chicago" },
      end: { dateTime: "2026-07-10T11:00:00", timeZone: "America/Chicago" },
      recurrence: ["RRULE:FREQ=WEEKLY"],
      attendees: [{ email: "friend@example.com" }],
      reminders: { useDefault: false, overrides: [{ method: "popup", minutes: 30 }] },
    }, f);
    expect(captured!.url).toContain("sendUpdates=all"); // attendee gets the invite
    expect(captured!.body.recurrence).toEqual(["RRULE:FREQ=WEEKLY"]);
    expect((captured!.body.attendees as { email: string }[])[0].email).toBe("friend@example.com");
  });
});
