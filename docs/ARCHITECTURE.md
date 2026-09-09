# Architecture

## Data flow

```mermaid
flowchart LR
    subgraph Sources
        TL[TableList API<br/>reservations]
        UN[Union POS API<br/>Luna Rooftop]
        TO[Toast API<br/>The Lobby]
        FX[(fixtures/<br/>recorded JSON)]
    end

    subgraph Transport["http/ + sources/transport"]
        HC[HttpClient<br/>auth, timeout,<br/>retry + backoff]
        FT[FixtureTransport<br/>path -> file]
    end

    subgraph Normalize["sources/*/normalize"]
        NR[Reservation]
        NC[Check]
    end

    subgraph Store["store/ (SQLite, WAL)"]
        R[(reservations)]
        C[(checks)]
        M[(matches)]
        S[(sync_runs)]
    end

    E[matching/engine<br/>score, assign, flag]
    RP[reports/<br/>nightly, minimums]
    OUT[text / json / csv]

    TL --> HC
    UN --> HC
    TO --> HC
    FX --> FT
    HC --> NR
    FT --> NR
    HC --> NC
    FT --> NC
    NR -->|upsert| R
    NC -->|upsert| C
    R --> E
    C --> E
    E -->|replace night| M
    R --> RP
    C --> RP
    M --> RP
    RP --> OUT
    NR -.->|counts, duration| S
    NC -.-> S
    E -.-> S
```

Three passes, each independently re-runnable for a venue and business date:

| Pass | Command | Reads | Writes | Idempotent because |
|---|---|---|---|---|
| sync | `sync` | vendor APIs or fixtures | `reservations`, `checks`, `sync_runs` | upsert on `(venue_id, id)` |
| match | `match` | `reservations`, `checks` | `matches`, `sync_runs` | the night's match set is replaced in one transaction |
| report | `report nightly` / `report minimums` | all three | stdout | read-only |

`run` chains all three. Every stage is a plain function over domain objects; the CLI only wires config, database and output together.

## The business-date rule

A nightclub's "Friday" ends at closing time on Saturday morning. TableList labels a 12:30am booking with the calendar date the guest picked (sometimes Friday, sometimes Saturday, depending on who entered it), Union stamps checks in UTC, and Toast rolls its own business date at 4am by default. None of these agree, so the service never trusts a vendor's date field.

Instead `businessDateOf(instant, venueTimeZone)` converts the instant to the venue's wall clock and, if the local hour is before 6, attributes it to the previous calendar day. The rule is applied to `arrival_at` for reservations and `opened_at` for checks, in the normalizer, before anything is stored. A sync then keeps only rows whose derived business date equals the one requested, so a vendor's off-by-one cannot leak a 5:50am check into the wrong night.

The 6am boundary (not midnight, not 4am) is what the owners use when they talk about "last night's numbers", and it is safely past the latest close at either venue.

## The matching algorithm

Input: the night's active reservations (cancelled ones are dropped), the night's closed checks, the venue's table map.

**1. Candidate generation.** A check is a candidate for a reservation when it sits at the reserved table, or at another table in the same section (parties get moved), and it opened between 60 minutes before and 180 minutes after the reserved time. Outside that window it is a different party. Checks without a table (bar tabs) are never candidates.

**2. Scoring.** Each candidate pair is scored on four independent signals:

| Signal | Points | Notes |
|---|---|---|
| Check on the reserved table | 50 | |
| Check on another table in the same section | 20 | mutually exclusive with the line above |
| Check opened near the reserved time | up to 30 | full credit at 0 minutes, linear decay to 0 at 15 minutes early or 90 minutes late |
| Party size within 2 of check covers | 10 | |
| Reservation deposit appears as a tender line | 25 | amount match against any tender |

Maximum 115. Thresholds: 60 or more is `matched`, 40 to 59 is `needs_review`, below 40 is never assigned.

**3. Assignment.** All scored pairs at or above 40 are sorted by score, then by reserved time, then by reservation id, then by check id. Walking down that list, a pair is taken when neither its reservation nor its check is already taken. This is greedy, deterministic, and one-to-one: a check backs at most one reservation.

**4. Outcomes.** Each active reservation gets exactly one row, each leftover check on a mapped table gets one row:

| Row | Status | When |
|---|---|---|
| reservation | `matched` | assigned pair scored 60 or more |
| reservation | `needs_review` | assigned pair scored 40 to 59 |
| reservation | `no_show` | no candidate at all, or every candidate went to a different reservation with higher confidence |
| reservation | `unmatched` | an unassigned candidate existed but scored under 40 (the best one's reasons are attached) |
| check | `needs_review` + `possible_split` | the check's best reservation (40+) is already matched to another check on the same table, and this check opened while that one was open (30 minute grace) |
| check | `walk_in` | anything else on a mapped table |

Flags on matched rows: `late_arrival` when the check opened more than 30 minutes after the reserved time, `table_moved` when the check's table differs from the reserved one.

Every row carries its reasons with the points each contributed, so a host can read why the engine decided what it did.

### Worked example: the fixture night, table 202

Reservations:

| id | table | party | time | deposit |
|---|---|---|---|---|
| Yuki Tanaka | 202 | 4 | 22:00 | $250 |
| Oliver Brennan | 202 | 6 | 00:15 | $250 |

Checks on 202:

| check | opened | closed | covers | deposit tender |
|---|---|---|---|---|
| A | 22:02 | 00:05 | 4 | $250 |
| B | 23:20 | 00:02 | 2 | none |
| C | 00:21 | 01:57 | 6 | $250 |

Scores (table, time, party, deposit):

| pair | table | time | party | deposit | total |
|---|---|---|---|---|---|
| Yuki, A | 50 | 30 x (1 - 2/90) = 29.3 | 10 | 25 | 114.3 |
| Yuki, B | 50 | 30 x (1 - 80/90) = 3.3 | 10 (4 vs 2) | 0 | 63.3 |
| Yuki, C | 50 | 0 (141 min, outside 90) | 10 (4 vs 6) | 25 ($250 matches) | 85 |
| Oliver, A | not a candidate: opened 133 minutes before the reservation, past the 60-minute early bound | | | | |
| Oliver, B | 50 | 0 (55 min early) | 0 (6 vs 2) | 0 | 50 |
| Oliver, C | 50 | 30 x (1 - 6/90) = 28 | 10 | 25 | 113 |

Greedy walk: (Yuki, A) 114.3 taken. (Oliver, C) 113 taken. (Yuki, C) 85 skip, both sides used. (Yuki, B) 63.3 skip, Yuki taken. (Oliver, B) 50 skip, Oliver taken.

Check B is left over. Its best pair is Yuki at 63.3; Yuki is matched to A on the same table, and B opened at 23:20 while A was open (22:02 to 00:05). B becomes `needs_review` with reason `possible_split`. The minimums report credits Yuki with A's $2,024 (minimum met) and lists B's $632 under "needs review" rather than silently adding it.

Note what the deposit signal did for (Yuki, C): it pushed a check that opened 141 minutes late to 85 points. Deposits are the same round number for both seatings of a table, which is exactly why the deposit signal is worth 25 and not 50: it must lose to a good time match.

## Failure modes

| Failure | Where it shows | Handling |
|---|---|---|
| Vendor API rate limits (429) | `HttpClient` | wait for `Retry-After` if sent, else exponential backoff with jitter; up to `HTTP_MAX_RETRIES` |
| Vendor 5xx, connection reset, DNS | `HttpClient` | same retry budget; `RetriesExhaustedError` wraps the last error |
| Vendor 4xx (bad key, unknown venue) | `HttpClient` | fail immediately with `HttpError` carrying status and a 200-char body snippet; never retried |
| Slow vendor | `HttpClient` | `AbortController` timeout per attempt (`HTTP_TIMEOUT_MS`), counted as retryable |
| Sync fails mid-way | `sync/*` | the run is recorded in `sync_runs` with `status = error` and the message; already-upserted rows are kept (they are still true), the CLI exits 1 |
| Vendor returns a shape we do not expect | normalizers | `NormalizeError` names the record and field; the whole sync fails rather than storing a partial night |
| Vendor returns rows for the wrong night | `sync/*` | rows whose derived business date differs from the requested one are dropped, the fetched count still shows them |
| Re-running sync after a reservation was edited upstream | `store` | upsert replaces every column and bumps `last_synced_at`; `first_seen_at` is preserved |
| Re-running match | `store` | the night's match rows are deleted and rewritten in one transaction, so stale rows never survive |
| Report before match | `cli` | prints a warning to stderr and an empty report, exit 0 |
| Missing fixture in fixture mode | `FixtureTransport` | `FixtureNotFoundError` names the expected file path and the request that needed it |
| Missing live credentials | `config` | `ConfigError` lists every missing variable at once, exit 2 |
| Bad venue file | `domain/venue` | `VenueConfigError` names the venue, section, table and field |
| Two reservations tie for one check | engine | deterministic tie-break by reserved time then ids; the loser is reported `no_show` with reason `candidates_assigned_elsewhere`, which a human will recognize as "the other party took the table" |

## Running this on a schedule

The CLI is already shaped for it: one invocation per venue per night, idempotent, exit code reflects success. What would change:

1. **Trigger.** A cron entry or GitHub Actions `schedule` at 7:00am venue time (after the 6am rollover) running `npm start run --venue luna` and `npm start run --venue lobby` with `--date` omitted, which resolves to last night. Environment carries `TABLELIST_MODE=live`, `POS_MODE=live` and the credentials from the job's secret store.
2. **Late-closing checks.** POS systems sometimes finalize checks hours after close. A second run at noon re-syncs and re-matches; upserts and the replace-the-night match write make that free.
3. **Persistence.** `DB_PATH` on a mounted volume, or run the job on the box that owns the volume. SQLite in WAL mode is fine for one writer per venue; if the two venues ever need to run concurrently, point them at separate files or serialize the jobs.
4. **Delivery.** `report ... --format json` piped to whatever sends the morning message. The roadmap items in the README (owner rollup, SMS) sit on top of that JSON.
5. **Alerting.** Non-zero exit fails the job; the `sync_runs` table is the audit trail when a night looks thin.

## Adding a third POS

Square, for example:

1. `src/sources/pos/square/types.ts`: the raw order shape, only the fields read.
2. `src/sources/pos/square/client.ts`: pagination and auth over `JsonTransport`, plus a `squareFixturePath` resolver.
3. `src/sources/pos/square/normalize.ts`: raw order to `Check`. Money to integer cents, business date from open time via `businessDateOf`, tenders classified into `deposit | card | cash | comp | other`, voided and open checks dropped.
4. `src/sources/pos/pos.ts`: add a branch in `createPosAdapter`; `PosSource` in `domain/models.ts` gains `"square"`; `parseVenueConfig` accepts it.
5. `fixtures/square/<venue>/<date>/page-1.json` and a normalizer test asserting the same `Check` key set as the other two (see `tests/normalizers.test.ts`, "fixture shape parity").

Nothing in `store/`, `matching/` or `reports/` changes. That boundary is the point of the adapter interface.
