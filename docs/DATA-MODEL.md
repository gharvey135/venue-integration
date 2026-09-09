# Data model

One SQLite file per deployment (`DB_PATH`, default `./data/luna.db`), WAL mode, schema applied by the in-code migrations in `src/store/db.ts` and tracked with `PRAGMA user_version`. All money is integer cents. All timestamps are ISO 8601 text with an explicit offset. `business_date` is the venue-local night (`YYYY-MM-DD`, 6pm to 6am) derived by the normalizer, never copied from a vendor.

## reservations

One row per TableList reservation. Rewritten on every sync.

| Column | Type | Notes |
|---|---|---|
| `venue_id` | TEXT | venue config id (`luna`, `lobby`) |
| `id` | TEXT | TableList reservation id |
| `business_date` | TEXT | derived from `reserved_at` |
| `table_number` | TEXT | as TableList names it; must match the venue map to be scored on section |
| `guest_name` | TEXT | |
| `party_size` | INTEGER | |
| `reserved_at` | TEXT | arrival time with offset |
| `deposit_cents` | INTEGER | 0 when none or refunded |
| `minimum_cents` | INTEGER, nullable | TableList's minimum; null means "use the venue table default" |
| `status` | TEXT | `confirmed`, `seated`, `completed`, `cancelled`, `no_show` (vendor's own flag, not ours) |
| `host_name` | TEXT, nullable | who booked it |
| `raw_json` | TEXT | vendor payload verbatim |
| `first_seen_at` | TEXT | set on insert, preserved on update |
| `last_synced_at` | TEXT | bumped on every upsert |

Natural key: `PRIMARY KEY (venue_id, id)`. Index on `(venue_id, business_date)` for the nightly read.

## checks

One row per closed POS check, whichever POS produced it. Open and voided checks are never stored.

| Column | Type | Notes |
|---|---|---|
| `venue_id` | TEXT | |
| `id` | TEXT | Union `check_id` or Toast check `guid` |
| `source` | TEXT | `union` or `toast` |
| `business_date` | TEXT | derived from `opened_at` |
| `table_number` | TEXT, nullable | null for bar tabs and anything not seated at a numbered table |
| `opened_at`, `closed_at` | TEXT | |
| `covers` | INTEGER | guest count; for a Toast order split across checks only the first check carries it |
| `subtotal_cents` | INTEGER | net sales after discounts, before tax and service charge. This is what counts toward a minimum |
| `tax_cents`, `service_charge_cents`, `tip_cents`, `total_cents` | INTEGER | |
| `server_name` | TEXT, nullable | |
| `items_json` | TEXT | `[{name, quantity, unitPriceCents, totalCents, category}]` |
| `tenders_json` | TEXT | `[{type, amountCents, label}]`, type in `deposit`, `card`, `cash`, `comp`, `other` |
| `raw_json` | TEXT | vendor payload verbatim (for Toast: the order minus sibling checks, plus this check) |
| `first_seen_at`, `last_synced_at` | TEXT | as above |

Natural key: `PRIMARY KEY (venue_id, id)`. Index on `(venue_id, business_date)`.

## matches

The engine's output for one night. Rewritten as a set: `saveMatches` deletes the night's rows and inserts the new ones in one transaction.

| Column | Type | Notes |
|---|---|---|
| `venue_id`, `business_date` | TEXT | |
| `subject_key` | TEXT | `r:<reservation_id>` when the row is about a reservation, else `c:<check_id>` |
| `reservation_id` | TEXT, nullable | null for walk-in and possible-split rows |
| `check_id` | TEXT, nullable | null for no-show and unmatched rows |
| `status` | TEXT | `matched`, `needs_review`, `unmatched`, `no_show`, `walk_in` |
| `score` | REAL | one decimal; 0 when there is no pair |
| `reasons_json` | TEXT | `[{reason, points, detail}]` in the order they were awarded |
| `flags_json` | TEXT | subset of `late_arrival`, `table_moved`, `possible_split` |
| `arrival_delta_minutes` | REAL, nullable | check open minus reserved time |
| `run_id` | INTEGER, nullable | the `sync_runs.id` of the match pass that wrote it |
| `computed_at` | TEXT | |

Natural key: `PRIMARY KEY (venue_id, business_date, subject_key)`. Every active reservation appears exactly once; every leftover check on a mapped table appears exactly once; a matched pair is one row keyed by its reservation.

## sync_runs

Append-only audit trail. One row per sync or match attempt, success or failure.

| Column | Type | Notes |
|---|---|---|
| `id` | INTEGER | autoincrement |
| `venue_id`, `business_date` | TEXT | |
| `kind` | TEXT | `reservations`, `checks`, `match` |
| `source` | TEXT | `tablelist(live)`, `union(fixture)`, `engine`, ... |
| `started_at`, `finished_at` | TEXT | |
| `duration_ms` | INTEGER | |
| `fetched` | INTEGER | rows the source returned after normalization (for `match`: reservations + checks read) |
| `inserted`, `updated` | INTEGER | upsert outcome (for `match`: rows written, 0) |
| `status` | TEXT | `ok` or `error` |
| `error` | TEXT, nullable | message when `status = error` |

## Why matches live in their own table

The obvious shortcut is a `reservation_id` column on `checks`. It was rejected for four reasons:

1. **A match is a derived fact with its own lifecycle.** Reservations and checks are copies of what vendors said; matches are what this service concluded. Re-running the engine after a rule change must be able to rewrite every conclusion without touching the copies, and a sync must be able to refresh the copies without disturbing conclusions a human has already reviewed.
2. **Not every outcome has both sides.** No-shows have a reservation and no check; walk-ins have a check and no reservation. A foreign key on one table cannot represent rows that only exist on the other side, and the reports need both.
3. **The reasons are the product.** Score, per-signal points, and flags are what a host reads when the engine says `needs_review`. That is match data, not check data, and it would be awkward and lossy to hang it off either source row.
4. **Idempotency is simpler as a set.** "Replace the night" is one delete and N inserts inside a transaction. Updating a column across two source tables, then hunting for rows that should have been cleared, is where stale state creeps in.

The cost is one join in the report queries, which at nightclub volumes (tens of rows per night) is not a cost.
