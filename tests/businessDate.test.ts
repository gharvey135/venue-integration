import { describe, expect, it } from "vitest";
import { assertBusinessDate, businessDateOf, isBusinessDate, localParts, minutesBetween, shiftDate } from "../src/domain/models.js";

const TZ = "America/Chicago";

describe("businessDateOf", () => {
  it("keeps an evening timestamp on its calendar date", () => {
    expect(businessDateOf("2026-09-04T22:00:00-05:00", TZ)).toBe("2026-09-04");
  });

  it("attributes 1:30am to the prior calendar day", () => {
    expect(businessDateOf("2026-09-05T01:30:00-05:00", TZ)).toBe("2026-09-04");
  });

  it("rolls over exactly at 6:00am local", () => {
    expect(businessDateOf("2026-09-05T05:59:59-05:00", TZ)).toBe("2026-09-04");
    expect(businessDateOf("2026-09-05T06:00:00-05:00", TZ)).toBe("2026-09-05");
  });

  it("applies the rule in venue-local time, not UTC", () => {
    // 03:00 UTC on Sep 5 is 22:00 CDT on Sep 4.
    expect(businessDateOf("2026-09-05T03:00:00Z", TZ)).toBe("2026-09-04");
    // 09:00 UTC on Sep 5 is 04:00 CDT: still the Sep 4 night.
    expect(businessDateOf("2026-09-05T09:00:00Z", TZ)).toBe("2026-09-04");
    // 11:30 UTC on Sep 5 is 06:30 CDT: the new business day.
    expect(businessDateOf("2026-09-05T11:30:00Z", TZ)).toBe("2026-09-05");
  });

  it("crosses month and year boundaries", () => {
    expect(businessDateOf("2026-10-01T02:00:00-05:00", TZ)).toBe("2026-09-30");
    expect(businessDateOf("2027-01-01T01:00:00-06:00", TZ)).toBe("2026-12-31");
  });

  it("handles a venue in another zone with the same instant", () => {
    const instant = "2026-09-05T05:30:00Z"; // 00:30 CDT Sep 5, 01:30 EDT Sep 5, 06:30 BST Sep 5.
    expect(businessDateOf(instant, "America/Chicago")).toBe("2026-09-04");
    expect(businessDateOf(instant, "America/New_York")).toBe("2026-09-04");
    expect(businessDateOf(instant, "Europe/London")).toBe("2026-09-05");
  });

  it("rejects an invalid timestamp", () => {
    expect(() => businessDateOf("not a date", TZ)).toThrow(/Invalid timestamp/);
  });
});

describe("date helpers", () => {
  it("localParts reports wall clock in the zone with h23 hours", () => {
    expect(localParts("2026-09-05T05:05:00Z", TZ)).toEqual({ year: 2026, month: 9, day: 5, hour: 0, minute: 5 });
  });

  it("shiftDate does calendar arithmetic across month ends", () => {
    expect(shiftDate("2026-09-01", -1)).toBe("2026-08-31");
    expect(shiftDate("2026-12-31", 1)).toBe("2027-01-01");
    expect(shiftDate("2028-02-28", 1)).toBe("2028-02-29");
  });

  it("isBusinessDate validates shape and calendar validity", () => {
    expect(isBusinessDate("2026-09-04")).toBe(true);
    expect(isBusinessDate("2026-02-30")).toBe(false);
    expect(isBusinessDate("2026-9-4")).toBe(false);
    expect(isBusinessDate("20260904")).toBe(false);
    expect(() => assertBusinessDate("2026-13-01")).toThrow(/Invalid business date/);
  });

  it("minutesBetween is signed and fractional", () => {
    expect(minutesBetween("2026-09-04T22:00:00-05:00", "2026-09-04T22:42:30-05:00")).toBe(42.5);
    expect(minutesBetween("2026-09-04T22:00:00-05:00", "2026-09-04T21:45:00-05:00")).toBe(-15);
  });
});
