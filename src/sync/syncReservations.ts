import type { BusinessDate } from "../domain/models.js";
import type { VenueConfig } from "../domain/venue.js";
import type { ReservationSource } from "../sources/tablelist/client.js";
import type { Database } from "../store/db.js";
import { recordSyncRun, upsertReservations } from "../store/repositories.js";

export interface SyncResult {
  fetched: number;
  inserted: number;
  updated: number;
  durationMs: number;
  runId: number;
}

/**
 * Pull -> normalize -> upsert for reservations. Every attempt, successful or
 * not, is recorded in sync_runs so a missing night is visible rather than
 * silently empty.
 */
export async function syncReservations(
  db: Database,
  source: ReservationSource,
  venue: VenueConfig,
  businessDate: BusinessDate,
): Promise<SyncResult> {
  const startedAt = new Date();
  try {
    const all = await source.listReservations(businessDate);
    // A source may return bookings the venue labeled with this date but that
    // fall on a different business date once the 6am rule is applied. Keep
    // only the night that was asked for so counts stay honest.
    const reservations = all.filter((r) => r.businessDate === businessDate);
    const counts = upsertReservations(db, reservations);
    const finishedAt = new Date();
    const durationMs = finishedAt.getTime() - startedAt.getTime();
    const runId = recordSyncRun(db, {
      venueId: venue.id,
      businessDate,
      kind: "reservations",
      source: source.name,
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
      kind: "reservations",
      source: source.name,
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
