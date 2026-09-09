import type { BusinessDate } from "../domain/models.js";
import type { VenueConfig } from "../domain/venue.js";
import type { PosAdapter } from "../sources/pos/pos.js";
import type { Database } from "../store/db.js";
import { recordSyncRun, upsertChecks } from "../store/repositories.js";
import type { SyncResult } from "./syncReservations.js";

/**
 * Pull -> normalize -> upsert for POS checks. The adapter already applied
 * the business-date rule from open time, so a POS that reports "business
 * date" differently from the venue (Toast rolls at 4am by default) cannot
 * push a 1:30am check onto the wrong night.
 */
export async function syncChecks(
  db: Database,
  adapter: PosAdapter,
  venue: VenueConfig,
  businessDate: BusinessDate,
): Promise<SyncResult> {
  const startedAt = new Date();
  try {
    const all = await adapter.listClosedChecks(businessDate);
    const checks = all.filter((c) => c.businessDate === businessDate);
    const counts = upsertChecks(db, checks);
    const finishedAt = new Date();
    const durationMs = finishedAt.getTime() - startedAt.getTime();
    const runId = recordSyncRun(db, {
      venueId: venue.id,
      businessDate,
      kind: "checks",
      source: adapter.name,
      startedAt: startedAt.toISOString(),
      finishedAt: finishedAt.toISOString(),
      durationMs,
      fetched: all.length,
      inserted: counts.inserted,
      updated: counts.updated,
      status: "ok",
      error: null,
    });
    return { fetched: all.length, ...counts, durationMs, runId };
  } catch (err) {
    const finishedAt = new Date();
    recordSyncRun(db, {
      venueId: venue.id,
      businessDate,
      kind: "checks",
      source: adapter.name,
      startedAt: startedAt.toISOString(),
      finishedAt: finishedAt.toISOString(),
      durationMs: finishedAt.getTime() - startedAt.getTime(),
      fetched: 0,
      inserted: 0,
      updated: 0,
      status: "error",
      error: err instanceof Error ? err.message : String(err),
    });
    throw err;
  }
}
