import type { Check, Reservation } from "../src/domain/models.js";
import { parseVenueConfig, type VenueConfig } from "../src/domain/venue.js";

/** A compact venue: two sections, two tables each, plus one bar table. */
export function testVenue(): VenueConfig {
  return parseVenueConfig({
    id: "test",
    name: "Test Venue",
    timezone: "America/Chicago",
    posAdapter: "union",
    unmappedSection: "Bar",
    sections: [
      { name: "Skyline", hostStation: "Skyline host", tables: [
        { number: "101", seats: 8, minimum: 3000 },
        { number: "102", seats: 8, minimum: 2500 },
      ] },
      { name: "Lounge", hostStation: "Lounge host", tables: [
        { number: "201", seats: 6, minimum: 1000 },
        { number: "202", seats: 6, minimum: 1000 },
      ] },
    ],
  });
}

/** "22:00" on the fixture night (Sep 4, 2026, CDT). Minutes past midnight roll to Sep 5. */
export function at(hhmm: string, dayOffset = 0): string {
  const [h, m] = hhmm.split(":").map(Number) as [number, number];
  const day = 4 + dayOffset + (h < 6 ? 1 : 0);
  return `2026-09-${String(day).padStart(2, "0")}T${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:00-05:00`;
}

/** Shift an ISO timestamp by minutes, preserving the -05:00 offset. */
export function plusMinutes(iso: string, minutes: number): string {
  const ms = Date.parse(iso) + minutes * 60_000;
  const d = new Date(ms - 5 * 3_600_000);
  return `${d.toISOString().slice(0, 19)}-05:00`;
}

let seq = 0;

export function reservation(overrides: Partial<Reservation> = {}): Reservation {
  seq += 1;
  return {
    id: `r${seq}`,
    venueId: "test",
    businessDate: "2026-09-04",
    tableNumber: "101",
    guestName: `Guest ${seq}`,
    partySize: 6,
    reservedAt: at("22:00"),
    depositCents: 0,
    minimumCents: null,
    status: "confirmed",
    hostName: null,
    raw: {},
    ...overrides,
  };
}

export function check(overrides: Partial<Check> = {}): Check {
  seq += 1;
  const openedAt = overrides.openedAt ?? at("22:05");
  return {
    id: `c${seq}`,
    venueId: "test",
    source: "union",
    businessDate: "2026-09-04",
    tableNumber: "101",
    openedAt,
    closedAt: overrides.closedAt ?? plusMinutes(openedAt, 90),
    covers: 6,
    subtotalCents: 320000,
    taxCents: 26400,
    serviceChargeCents: 64000,
    tipCents: 0,
    totalCents: 410400,
    serverName: "Dana W.",
    items: [],
    tenders: [{ type: "card", amountCents: 410400, label: "VISA 1234" }],
    raw: {},
    ...overrides,
  };
}
