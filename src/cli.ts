import "./warnings.js";

import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { ConfigError, loadConfig, type AppConfig } from "./config.js";
import { assertBusinessDate, businessDateOf, shiftDate, type BusinessDate } from "./domain/models.js";
import { loadVenueConfig, VenueConfigError, type VenueConfig } from "./domain/venue.js";
import { matchNight, summarizeMatches } from "./matching/engine.js";
import { buildNightlyReport } from "./reports/nightly.js";
import { renderMinimums, renderNightly, type OutputFormat } from "./reports/render.js";
import { buildMinimumsReport } from "./reports/tableMinimums.js";
import { createPosAdapter } from "./sources/pos/pos.js";
import { createTableListSource } from "./sources/tablelist/client.js";
import { openDatabase, type Database } from "./store/db.js";
import { listChecks, listMatches, listReservations, recordSyncRun, saveMatches } from "./store/repositories.js";
import { syncChecks } from "./sync/syncChecks.js";
import { syncReservations } from "./sync/syncReservations.js";

const USAGE = `venue-integration: reservations-to-POS reconciliation

Usage:
  sync    --venue <id> [--date YYYY-MM-DD]                     pull reservations and checks into SQLite
  match   --venue <id> [--date YYYY-MM-DD]                     score and assign reservations to checks
  report  nightly|minimums --venue <id> [--date ...] [--format text|json|csv]
  run     --venue <id> [--date ...] [--format ...]             sync, match, then both reports

--date defaults to the most recent completed business date (last night).
Sources read recorded fixtures unless TABLELIST_MODE / POS_MODE are set to "live". See .env.example.`;

export interface CliIo {
  stdout: (line: string) => void;
  stderr: (line: string) => void;
}

export interface CliDeps {
  env?: Record<string, string | undefined>;
  io?: CliIo;
  /** Override the database path (tests pass ":memory:"). */
  dbPath?: string;
}

interface ParsedArgs {
  command: string;
  sub: string | undefined;
  venue: string;
  date: string | undefined;
  format: OutputFormat;
}

function parse(argv: string[]): ParsedArgs {
  const { values, positionals } = parseArgs({
    args: argv,
    options: {
      venue: { type: "string", short: "v" },
      date: { type: "string", short: "d" },
      format: { type: "string", short: "f", default: "text" },
      help: { type: "boolean", short: "h", default: false },
    },
    allowPositionals: true,
    strict: true,
  });
  const command = positionals[0] ?? "";
  if (values.help || command === "" || command === "help") throw new UsageError(USAGE);
  if (!["sync", "match", "report", "run"].includes(command)) throw new UsageError(`Unknown command "${command}"\n\n${USAGE}`);
  if (!values.venue) throw new UsageError(`--venue is required\n\n${USAGE}`);
  const format = values.format as string;
  if (format !== "text" && format !== "json" && format !== "csv") throw new UsageError(`--format must be text, json, or csv`);
  return { command, sub: positionals[1], venue: values.venue, date: values.date, format };
}

export class UsageError extends Error {
  override name = "UsageError";
}

function resolveDate(input: string | undefined, venue: VenueConfig, now: Date = new Date()): BusinessDate {
  if (input) return assertBusinessDate(input);
  return shiftDate(businessDateOf(now.toISOString(), venue.timezone), -1);
}

interface Context {
  config: AppConfig;
  venue: VenueConfig;
  date: BusinessDate;
  db: Database;
  io: CliIo;
}

async function doSync(ctx: Context): Promise<void> {
  const source = createTableListSource(ctx.config, ctx.venue);
  const adapter = createPosAdapter(ctx.config, ctx.venue);
  const r = await syncReservations(ctx.db, source, ctx.venue, ctx.date);
  ctx.io.stdout(`sync reservations  ${source.name.padEnd(18)} fetched ${r.fetched}, inserted ${r.inserted}, updated ${r.updated} (${r.durationMs} ms)`);
  const c = await syncChecks(ctx.db, adapter, ctx.venue, ctx.date);
  ctx.io.stdout(`sync checks        ${adapter.name.padEnd(18)} fetched ${c.fetched}, inserted ${c.inserted}, updated ${c.updated} (${c.durationMs} ms)`);
}

function doMatch(ctx: Context): void {
  const startedAt = new Date();
  const reservations = listReservations(ctx.db, ctx.venue.id, ctx.date);
  const checks = listChecks(ctx.db, ctx.venue.id, ctx.date);
  const matches = matchNight({ reservations, checks, venue: ctx.venue });
  const finishedAt = new Date();
  const runId = recordSyncRun(ctx.db, {
    venueId: ctx.venue.id,
    businessDate: ctx.date,
    kind: "match",
    source: "engine",
    startedAt: startedAt.toISOString(),
    finishedAt: finishedAt.toISOString(),
    durationMs: finishedAt.getTime() - startedAt.getTime(),
    fetched: reservations.length + checks.length,
    inserted: matches.length,
    updated: 0,
    status: "ok",
    error: null,
  });
  saveMatches(ctx.db, ctx.venue.id, ctx.date, matches, runId);
  const s = summarizeMatches(matches);
  ctx.io.stdout(
    `match              ${reservations.length} reservations x ${checks.length} checks: ` +
      `${s.matched} matched, ${s.needsReview} needs review, ${s.unmatched} unmatched, ${s.noShow} no-show, ` +
      `${s.walkIns} walk-in, ${s.possibleSplits} possible split`,
  );
}

function doReport(ctx: Context, which: string | undefined, format: OutputFormat): void {
  if (which !== "nightly" && which !== "minimums") throw new UsageError(`report needs "nightly" or "minimums"\n\n${USAGE}`);
  const input = {
    venue: ctx.venue,
    businessDate: ctx.date,
    reservations: listReservations(ctx.db, ctx.venue.id, ctx.date),
    checks: listChecks(ctx.db, ctx.venue.id, ctx.date),
    matches: listMatches(ctx.db, ctx.venue.id, ctx.date),
  };
  if (input.matches.length === 0 && input.reservations.length + input.checks.length > 0) {
    ctx.io.stderr(`warning: no matches stored for ${ctx.venue.id} ${ctx.date}; run "match" first`);
  }
  if (which === "nightly") ctx.io.stdout(renderNightly(buildNightlyReport(input), format));
  else ctx.io.stdout(renderMinimums(buildMinimumsReport(input), format, ctx.venue.timezone));
}

/** Run one CLI invocation. Returns the process exit code instead of calling process.exit so tests can drive it. */
export async function main(argv: string[], deps: CliDeps = {}): Promise<number> {
  const io: CliIo = deps.io ?? { stdout: (l) => process.stdout.write(`${l}\n`), stderr: (l) => process.stderr.write(`${l}\n`) };
  let db: Database | undefined;
  try {
    const args = parse(argv);
    const config = loadConfig(deps.env ?? process.env);
    const venue = loadVenueConfig(args.venue, config.venuesDir);
    const date = resolveDate(args.date, venue);
    db = openDatabase(deps.dbPath ?? config.dbPath);
    const ctx: Context = { config, venue, date, db, io };

    switch (args.command) {
      case "sync":
        await doSync(ctx);
        break;
      case "match":
        doMatch(ctx);
        break;
      case "report":
        doReport(ctx, args.sub, args.format);
        break;
      case "run":
        await doSync(ctx);
        doMatch(ctx);
        io.stdout("");
        doReport(ctx, "nightly", args.format);
        io.stdout("");
        doReport(ctx, "minimums", args.format);
        break;
    }
    return 0;
  } catch (err) {
    if (err instanceof UsageError) {
      io.stderr(err.message);
      return 2;
    }
    if (err instanceof ConfigError || err instanceof VenueConfigError) {
      io.stderr(err.message);
      return 2;
    }
    if (err instanceof Error && String((err as { code?: string }).code ?? "").startsWith("ERR_PARSE_ARGS")) {
      io.stderr(`${err.message}\n\n${USAGE}`);
      return 2;
    }
    io.stderr(err instanceof Error ? `${err.name}: ${err.message}` : String(err));
    return 1;
  } finally {
    db?.close();
  }
}

function isEntrypoint(): boolean {
  const script = process.argv[1];
  if (!script) return false;
  try {
    return realpathSync(script) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntrypoint()) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err: unknown) => {
      process.stderr.write(`${err instanceof Error ? err.stack ?? err.message : String(err)}\n`);
      process.exit(1);
    },
  );
}
