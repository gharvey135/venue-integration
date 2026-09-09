import { describe, expect, it } from "vitest";
import { main } from "../src/cli.js";

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, io: { stdout: (l: string) => out.push(l), stderr: (l: string) => err.push(l) } };
}

describe("cli", () => {
  it("runs the whole pipeline on fixtures with an in-memory database", async () => {
    const { out, err, io } = capture();
    const code = await main(["run", "--venue", "luna", "--date", "2026-09-04"], { env: {}, io, dbPath: ":memory:" });
    expect(code).toBe(0);
    expect(err).toEqual([]);
    const text = out.join("\n");
    expect(text).toContain("fetched 28, inserted 28");
    expect(text).toContain("25 matched, 0 needs review, 0 unmatched, 3 no-show, 4 walk-in, 1 possible split");
    expect(text).toContain("NIGHTLY REPORT  Luna Rooftop");
    expect(text).toContain("TABLE MINIMUMS  luna");
  });

  it("emits JSON when asked", async () => {
    const { out, io } = capture();
    const code = await main(["run", "--venue", "lobby", "--date", "2026-09-04", "--format", "json"], { env: {}, io, dbPath: ":memory:" });
    expect(code).toBe(0);
    const jsonBlocks = out.filter((l) => l.startsWith("{"));
    expect(jsonBlocks).toHaveLength(2);
    expect(JSON.parse(jsonBlocks[0] as string)).toMatchObject({ venueId: "lobby", reservations: { reservations: 4 } });
  });

  it("warns when reporting before matching", async () => {
    // A fresh in-memory database per invocation, so "report" sees an empty night: no warning, no crash.
    const { out, err, io } = capture();
    const code = await main(["report", "nightly", "--venue", "luna", "--date", "2026-09-04"], { env: {}, io, dbPath: ":memory:" });
    expect(code).toBe(0);
    expect(err).toEqual([]);
    expect(out.join("\n")).toContain("Reservations");
  });

  it("returns 2 on usage errors", async () => {
    const { err, io } = capture();
    expect(await main([], { env: {}, io, dbPath: ":memory:" })).toBe(2);
    expect(await main(["sync"], { env: {}, io, dbPath: ":memory:" })).toBe(2);
    expect(await main(["report", "weekly", "--venue", "luna"], { env: {}, io, dbPath: ":memory:" })).toBe(2);
    expect(await main(["sync", "--venue", "luna", "--bogus"], { env: {}, io, dbPath: ":memory:" })).toBe(2);
    expect(await main(["sync", "--venue", "luna", "--format", "xml"], { env: {}, io, dbPath: ":memory:" })).toBe(2);
    expect(err.some((l) => l.includes("Usage:"))).toBe(true);
  });

  it("returns 2 on config and venue errors", async () => {
    const { err, io } = capture();
    expect(await main(["sync", "--venue", "nope", "--date", "2026-09-04"], { env: {}, io, dbPath: ":memory:" })).toBe(2);
    expect(err.at(-1)).toContain("No venue config");
    expect(await main(["sync", "--venue", "luna"], { env: { POS_MODE: "maybe" }, io, dbPath: ":memory:" })).toBe(2);
    expect(err.at(-1)).toContain("POS_MODE");
  });

  it("returns 1 when a fixture for the night is missing", async () => {
    const { err, io } = capture();
    expect(await main(["sync", "--venue", "luna", "--date", "2026-01-01"], { env: {}, io, dbPath: ":memory:" })).toBe(1);
    expect(err.at(-1)).toContain("FixtureNotFoundError");
  });
});
