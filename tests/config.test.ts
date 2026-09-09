import { describe, expect, it } from "vitest";
import { assertPosCredentials, ConfigError, loadConfig } from "../src/config.js";
import { loadVenueConfig, parseVenueConfig, sameSection, sectionOf, VenueConfigError } from "../src/domain/venue.js";
import { createPosAdapter } from "../src/sources/pos/pos.js";
import { createFixtureTransport, FixtureNotFoundError } from "../src/sources/transport.js";

describe("loadConfig", () => {
  it("defaults to fixture mode with zero variables set", () => {
    const c = loadConfig({});
    expect(c.tablelist.mode).toBe("fixture");
    expect(c.pos.mode).toBe("fixture");
    expect(c.dbPath).toBe("./data/luna.db");
    expect(c.http).toEqual({ timeoutMs: 10_000, maxRetries: 3 });
  });

  it("requires the TableList key only in live mode", () => {
    expect(() => loadConfig({ TABLELIST_MODE: "live" })).toThrow(ConfigError);
    expect(loadConfig({ TABLELIST_MODE: "live", TABLELIST_API_KEY: "k" }).tablelist.apiKey).toBe("k");
  });

  it("collects every problem into one error", () => {
    const err = (() => {
      try {
        loadConfig({ TABLELIST_MODE: "sometimes", HTTP_TIMEOUT_MS: "-1", HTTP_MAX_RETRIES: "lots" });
      } catch (e) {
        return e as ConfigError;
      }
      return null;
    })();
    expect(err).toBeInstanceOf(ConfigError);
    expect(err?.problems).toHaveLength(3);
    expect(err?.message).toContain("TABLELIST_MODE");
    expect(err?.message).toContain("HTTP_TIMEOUT_MS");
  });

  it("treats blank values as unset", () => {
    expect(loadConfig({ DB_PATH: "   " }).dbPath).toBe("./data/luna.db");
  });

  it("validates POS credentials per adapter in live mode only", () => {
    const fixture = loadConfig({});
    expect(() => assertPosCredentials(fixture, "toast")).not.toThrow();
    const live = loadConfig({ POS_MODE: "live", UNION_API_KEY: "u" });
    expect(() => assertPosCredentials(live, "union")).not.toThrow();
    expect(() => assertPosCredentials(live, "toast")).toThrow(/TOAST_CLIENT_ID/);
  });
});

describe("venue config", () => {
  it("loads the shipped venue files and resolves sections", () => {
    const luna = loadVenueConfig("luna", "config/venues");
    expect(luna.posAdapter).toBe("union");
    expect(luna.tables.length).toBeGreaterThanOrEqual(12);
    expect(sectionOf(luna, "203")).toBe("Terrace");
    expect(sectionOf(luna, null)).toBe("Main Bar");
    expect(sameSection(luna, "101", "105")).toBe(true);
    expect(sameSection(luna, "101", "201")).toBe(false);
    expect(sameSection(luna, "101", "999")).toBe(false);
    const lobby = loadVenueConfig("lobby", "config/venues");
    expect(lobby.posAdapter).toBe("toast");
  });

  it("converts dollar minimums to cents", () => {
    const luna = loadVenueConfig("luna", "config/venues");
    expect(luna.tables.find((t) => t.number === "101")?.minimumCents).toBe(500000);
  });

  it("rejects bad shapes with specific messages", () => {
    const base = { id: "v", name: "V", timezone: "America/Chicago", posAdapter: "union", sections: [{ name: "A", hostStation: "H", tables: [{ number: "1", seats: 4, minimum: 100 }] }] };
    expect(() => parseVenueConfig({ ...base, posAdapter: "square" })).toThrow(/posAdapter/);
    expect(() => parseVenueConfig({ ...base, timezone: "Mars/Olympus" })).toThrow(/time zone/);
    expect(() => parseVenueConfig({ ...base, sections: [] })).toThrow(/sections/);
    const dup = { ...base, sections: [{ name: "A", hostStation: "H", tables: [{ number: "1", seats: 4, minimum: 100 }, { number: "1", seats: 4, minimum: 100 }] }] };
    expect(() => parseVenueConfig(dup)).toThrow(/appears twice/);
    expect(() => loadVenueConfig("nowhere", "config/venues")).toThrow(VenueConfigError);
  });

  it("picks the adapter from the venue file", () => {
    const config = loadConfig({});
    expect(createPosAdapter(config, loadVenueConfig("luna", "config/venues")).source).toBe("union");
    expect(createPosAdapter(config, loadVenueConfig("lobby", "config/venues")).source).toBe("toast");
  });
});

describe("fixture transport", () => {
  it("resolves requests to files and explains a miss", async () => {
    const transport = createFixtureTransport("fixtures", (req) => `tablelist/luna/${req.query["date"]}/page-${req.query["page"]}.json`);
    const page = await transport.getJson<{ pagination: { page: number } }>("/v1/reservations", { date: "2026-09-04", page: 2 });
    expect(page.pagination.page).toBe(2);
    await expect(transport.getJson("/v1/reservations", { date: "1999-01-01", page: 1 })).rejects.toBeInstanceOf(FixtureNotFoundError);
    await expect(transport.getJson("/v1/reservations", { date: "1999-01-01", page: 1 })).rejects.toThrow(/1999-01-01/);
  });
});
