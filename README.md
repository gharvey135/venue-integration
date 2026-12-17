# venue-integration

Reservations-to-POS reconciliation for a nightclub group. Pulls TableList reservations and POS checks (Union at Luna Rooftop, Toast at The Lobby Social Bar), matches each reservation to its check with a deterministic scoring engine, and produces the four reports the owners actually read: table minimums, no-show and late-arrival rates, revenue by section and host station, and deposit reconciliation.

**Run it:** `npm ci && npm run demo` (Node 22.13+, no API keys, no other services). **What it proves:** a full integration pipeline (retrying HTTP client, two POS adapters behind one interface, SQLite store with idempotent upserts, explainable matcher, 121 offline tests) in TypeScript with zero runtime dependencies.

Status: in active use at the author's venues. POS adapters run against real APIs where credentials exist, and against recorded fixtures in this repo so the whole pipeline runs offline. The fixture night is synthetic (fictional guests, plausible numbers).

## The problem

Every Saturday morning the two of us want to know whether last night's bottle-service tables hit their minimums, who no-showed on a deposit, and which section made the money. TableList knows who booked; the POS knows who paid; neither knows about the other, so a host used to reconcile them by hand from two printouts.

## Running in production at The Lobby

This repo answers the morning-after questions. Alongside it, The Lobby Social Bar in Austin runs three tools I built and host, which guests and staff use during service.

| Tool | Live | Code |
|---|---|---|
| Table booking | [lobby-booking…/book](https://lobby-booking.plain-wood-cd17.workers.dev/book) | [lobby-booking](https://github.com/gharvey135/lobby-booking) |
| Waitlist (guests) | [lobby-booking…/waitlist](https://lobby-booking.plain-wood-cd17.workers.dev/waitlist) | same repo |
| Waitlist (staff, passcode) | [lobby-booking…/waitlist-staff](https://lobby-booking.plain-wood-cd17.workers.dev/waitlist-staff) | same repo |
| Live table spend (managers) | Not linked: it shows live sales and staff names | [lobby-closeout-notifier](https://github.com/gharvey135/lobby-closeout-notifier) (`worker/`) |

> The booking and waitlist pages are live and write to the venue's real systems. Browse freely, but please don't confirm a booking or join the waitlist. To click all the way through, run `npm run dev:mock` in the `lobby-booking` repo, which uses a pretend TableList.

<img src="docs/img/lobby-booking.jpg" alt="The Lobby table booking page, step 1: pick a night and tables on the floor map" width="300" align="right">

**Table booking (guests).** A phone page a guest opens from a text: pick a night, tap one or more tables on the real floor map, enter name, phone and party size, and the reservation is created directly in TableList. There's no app, no login and no online payment, and staff don't re-type anything. Things the TableList API forced into the design:
- TableList doesn't prevent double bookings (the venue's own history has two reservations on one table on the same night), so the page checks the night's reservations before creating a booking and again after.
- TableList has no endpoint that lists a venue's tables, and each table has two sets of IDs, so the floor plan lives in config and the page works out which IDs a night uses from that night's existing reservations.
- There's no sandbox, so the mode switch fails safe: any value other than `live` means mock, and a missing setting can never write to the real account.
- Several tables can be booked as one reservation. If one is taken mid-booking, nothing is booked, the guest is told which one, and everything they typed is kept.

**Waitlist (guests and staff).** On a sold-out night a guest joins the waitlist for that night. Staff see tonight's list and future nights, with a live wait timer and remove-with-undo, behind a passcode. Entries are never deleted, only marked, so the history survives.

**Live table spend (managers).** A phone page used during service that shows what each bottle-service table has spent so far from Toast: table, server, bottles and total, refreshed every minute, with arrows to change the night. It applies the same Toast money rules as this repo's adapter: the subtotal on an open tab leaves out the card surcharge, and the page says so.

All three run on Cloudflare Workers, with D1 for storage. API keys are Worker secrets and never reach the browser. The booking page has 34 automated tests, run against the mock.

<br clear="right">

## Demo output

`npm run demo` runs sync, match, and both reports for the recorded Friday night at Luna (business date 2026-09-04: 28 reservations, 40 checks). Pasted verbatim:

```
> venue-integration@0.1.0 demo
> tsx src/cli.ts run --venue luna --date 2026-09-04 --format text

sync reservations  tablelist(fixture) fetched 28, inserted 28, updated 0 (3 ms)
sync checks        union(fixture)     fetched 40, inserted 40, updated 0 (3 ms)
match              28 reservations x 40 checks: 25 matched, 0 needs review, 0 unmatched, 3 no-show, 4 walk-in, 1 possible split

NIGHTLY REPORT  Luna Rooftop (luna)  business date 2026-09-04

Reservations     Matched  Review  Unmatched    No-show  Late  Moved  Walk-ins  Splits
------------  ----------  ------  ---------  ---------  ----  -----  --------  ------
          28  25 (89.3%)       0          0  3 (10.7%)     1      2         4       1

Checks: 40 closed, 174 covers (30 on mapped tables, 10 bar/unmapped)

Revenue by section
Section   Host station  Checks  Covers   Net sales  Svc charge       Total
--------  ------------  ------  ------  ----------  ----------  ----------
Skyline   Skyline host       9      58  $31,209.00   $6,241.80  $40,025.55
Terrace   Terrace host       9      44  $16,602.00   $3,320.40  $21,292.07
Lounge    Lounge host        7      34   $7,883.00   $1,576.60  $10,109.95
Bar Rail  Bar host           5      19   $2,859.00     $571.80   $3,666.67
Main Bar                    10      19   $1,109.00       $0.00   $1,422.68
TOTAL                       40     174  $59,662.00  $11,710.60  $76,516.92

Deposits
Collected  Applied on check  Not applied  Forfeited (no-show)  Unresolved
---------  ----------------  -----------  -------------------  ----------
$7,250.00         $6,500.00      $250.00              $500.00       $0.00

Deposit  Table  Guest         Outcome      Check
-------  -----  ------------  -----------  -------------
$250.00  303    Mateo Ibarra  not_applied  un_53dde9fbc3
$500.00  104    Chen Wei      forfeited    -

TABLE MINIMUMS  luna  business date 2026-09-04

Section   Table    Time   Guest               Party    Minimum      Spend  Shortfall  Status   Flags
--------  -------  -----  ------------------  -----  ---------  ---------  ---------  -------  ------------
Skyline   101      22:00  Marcus Delgado          8  $5,000.00  $5,628.00             met
Skyline   101      00:30  Priya Natarajan        10  $5,000.00  $5,196.00             met
Skyline   102      21:30  Trevor Okafor           6  $4,000.00  $4,139.00             met
Skyline   102      23:45  Simone Bertrand         8  $4,000.00  $3,286.00    $714.00  short
Skyline   103      20:30  Hannah Lindqvist        5  $1,500.00  $1,547.00             met
Skyline   103      22:30  Jae-won Park            6  $3,500.00  $3,889.00             met      late_arrival
Skyline   104>105  22:00  Alessia Romano          8  $3,500.00  $3,739.00             met      table_moved
Skyline   104      00:30  Chen Wei                6  $3,500.00          -             no_show
Skyline   105      00:00  Dominic Achebe          4  $3,000.00  $3,364.00             met
Terrace   201      21:00  Beatriz Camacho         6  $2,500.00  $2,614.00             met
Terrace   201      23:30  Kwame Mensah            8  $2,500.00  $1,972.00    $528.00  short
Terrace   202      22:00  Yuki Tanaka             4  $2,000.00  $2,024.00             met
Terrace   202      00:15  Oliver Brennan          6  $2,000.00  $2,389.00             met
Terrace   203      21:30  Fatima El-Amin          5  $2,000.00  $2,160.00             met
Terrace   203>204  23:45  Lucas Ferreira          6  $2,000.00  $2,332.00             met      table_moved
Terrace   204      21:00  Ingrid Solberg          4  $1,500.00  $1,847.00             met
Lounge    301      21:30  Nadia Kowalczyk         6  $1,500.00  $1,649.00             met
Lounge    301      00:00  Elias Vandenberg        8  $1,500.00  $1,783.00             met
Lounge    302      22:00  Rosa Quintanilla        4  $1,200.00  $1,203.00             met
Lounge    302      00:30  Tomasz Nowak            5  $1,200.00          -             no_show
Lounge    303      21:00  Grace Adeyemi           4  $1,000.00  $1,053.00             met
Lounge    303      23:30  Mateo Ibarra            6  $1,000.00  $1,061.00             met
Lounge    304      22:30  Sofia Papadopoulos      4  $1,000.00  $1,020.00             met
Lounge    304      00:15  Henrik Lund             4  $1,000.00          -             no_show
Bar Rail  401      22:00  Leo Marchetti           4    $500.00    $640.00             met
Bar Rail  401      00:00  Isabela Duarte          6    $500.00    $797.00             met
Bar Rail  402      21:30  Amara Osei              2    $500.00    $559.00             met
Bar Rail  403      23:00  Declan Murphy           4    $500.00    $704.00             met

28 reserved tables: 23 met, 2 short ($1,242.00 total shortfall), 3 no-show, 0 needs review, 0 unmatched. Minimums $58,900.00, spend $56,595.00.

Needs review (spend not credited above)
Check          Table  Opened    Spend  Note
-------------  -----  ------  -------  ------------------------------------------------------------------------------------------------------------
un_583449edc4  202    23:20   $632.00  opened while check un_6f91df1fcf (matched to reservation tl_de13ae9f6889, Yuki Tanaka) was on the same table
```

The fixture night was built to exercise the hard cases: two parties moved within their section (`104>105`, `203>204`), one late arrival, one reservation whose group opened a second tab (surfaced as "needs review" rather than silently credited), a deposit the server forgot to apply, and a no-show who forfeits a $500 deposit.

## Architecture

```mermaid
flowchart LR
    TL[TableList] --> HC
    UN[Union POS] --> HC
    TO[Toast] --> HC
    FX[(fixtures)] --> FT
    HC[HttpClient<br/>retry, timeout, auth] --> N
    FT[FixtureTransport] --> N
    N[normalize<br/>Reservation / Check] -->|upsert| DB[(SQLite<br/>reservations, checks,<br/>matches, sync_runs)]
    DB --> E[matching engine<br/>score, assign, flag]
    E -->|replace night| DB
    DB --> R[reports<br/>nightly, minimums]
    R --> O[text / json / csv]
```

Both POS clients implement one `PosAdapter` interface (`listClosedChecks(businessDate) -> Check[]`); the venue file picks which one runs. Sources depend only on a `JsonTransport`, so pagination, auth and normalization code is exercised identically against recorded fixtures and live APIs. Details, the business-date rule, a worked matching example, and the failure-mode table are in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md); tables and keys in [docs/DATA-MODEL.md](docs/DATA-MODEL.md). What was unclear about the vendors' systems, how the undocumented behavior was found, and what I'd change are in [docs/field-notes.md](docs/field-notes.md).

## Quickstart

```bash
git clone https://github.com/gharvey135/venue-integration && cd venue-integration
npm ci
npm run demo                  # sync + match + both reports on the recorded night
npm test                      # 121 offline tests
npm run typecheck
```

Individual stages, any venue, any format:

```bash
npm start -- sync   --venue luna --date 2026-09-04
npm start -- match  --venue luna --date 2026-09-04
npm start -- report minimums --venue luna --date 2026-09-04 --format csv
npm start -- run    --venue lobby --date 2026-09-04 --format json   # the Toast venue
```

`--date` defaults to last night. State lives in `./data/luna.db` (gitignored).

**Pointing at real APIs.** Copy `.env.example` to `.env`, set `TABLELIST_MODE=live` and `POS_MODE=live`, fill in the keys for the adapter your venue uses, and run the same commands. Missing credentials fail fast with every missing variable listed. Node 22.13 or newer is required for `node:sqlite`; the CLI filters its ExperimentalWarning.

## Matching algorithm

Candidates: checks on the same business date at the reserved table, or another table in the same section, that opened between 60 minutes before and 180 minutes after the reserved time.

| Signal | Points |
|---|---|
| Check on the reserved table | 50 |
| Check on another table in the same section | 20 |
| Check opened near the reserved time (full at 0, linear to 0 at 15 min early / 90 min late) | up to 30 |
| Party size within 2 of check covers | 10 |
| Reservation deposit appears as a tender line | 25 |

60 or more is `matched`, 40 to 59 is `needs_review`, under 40 is never assigned. Pairs are assigned greedily by score with a stable tie-break; a check backs at most one reservation. Leftover reservations become `no_show`; leftover checks on mapped tables become `walk_in`, or `needs_review` with `possible_split` when they opened while the table's matched check was still open. Late arrivals (over 30 minutes) and table moves are flagged. Every row stores the reasons and points behind it.

## Venue config

`config/venues/luna.json` (abridged). Minimums in dollars; a reservation's own TableList minimum overrides the table default.

```json
{
  "id": "luna",
  "name": "Luna Rooftop",
  "timezone": "America/Chicago",
  "posAdapter": "union",
  "unmappedSection": "Main Bar",
  "sections": [
    {
      "name": "Skyline",
      "hostStation": "Skyline host",
      "tables": [
        { "number": "101", "seats": 10, "minimum": 5000 },
        { "number": "102", "seats": 8, "minimum": 4000 }
      ]
    }
  ]
}
```

## Repo layout

```
src/
  cli.ts                 sync | match | report nightly|minimums | run
  config.ts              env parsing with a small schema, all variables in .env.example
  http/client.ts         fetch wrapper: auth, timeout, retry with backoff + jitter, Retry-After
  sources/transport.ts   JsonTransport interface and the fixture-file transport
  sources/tablelist/     client (paginated), raw types, normalize -> Reservation
  sources/pos/           PosAdapter interface; union/ and toast/ each with client, types, normalize
  domain/                models (Reservation, Check, Match, business-date helpers), venue config
  store/                 node:sqlite database, in-code migrations, idempotent repositories
  sync/                  pull -> normalize -> upsert, with run accounting
  matching/engine.ts     scoring, greedy assignment, flags
  reports/               tableMinimums, nightly, render (text / json / csv)
fixtures/                recorded-style pages for luna (TableList + Union) and lobby (TableList + Toast)
config/venues/           luna.json, lobby.json
tests/                   121 vitest tests, all offline, SQLite in memory
docs/                    ARCHITECTURE.md, DATA-MODEL.md, field-notes.md
```

## Design decisions

- **SQLite, not Postgres.** Two venues, a few hundred rows a night, one writer. `node:sqlite` ships with Node 22, needs no service, and the file is the backup. WAL mode lets a report read while a sync writes. The repositories are plain SQL, so moving to Postgres is a driver swap, not a redesign.
- **Score-based matcher, not rules.** Rules ("same table and within 30 minutes") shatter on real nights: tables get moved, parties arrive 45 minutes late, two seatings share a table. Independent weighted signals degrade gracefully, tie-break deterministically, and produce a number a host can argue with. Thresholds put the ambiguous middle in front of a human instead of guessing.
- **A business date is 6pm to 6am.** Every vendor has a different idea of "the date" (TableList's label, Union's UTC stamp, Toast's 4am rollover). Deriving the night from the instant in venue time, in the normalizer, means the rest of the system never reasons about time zones and a 1:30am check lands on Friday's report.
- **Store raw payloads.** Every reservation and check row keeps the vendor JSON verbatim. When a normalizer is wrong (it will be), the fix is re-normalizing stored data, not re-pulling a night that the vendor may have already purged. It is also the audit trail when a guest disputes a charge.
- **Adapters behind one interface.** The venue file names the POS; nothing downstream knows which one it was. The Toast adapter took an afternoon because the engine, store and reports did not change. That is the same reason the fixture transport exists: recorded pages exercise the real client code, so "runs offline" and "runs against the API" are the same code path.

## Roadmap (not built)

- **WhatsApp inquiry intake:** parse table inquiries from the venue WhatsApp line into TableList holds.
- **SMS reminders:** day-of confirmation texts for deposit reservations, with reply-to-cancel.
- **Cross-venue owner rollup:** one morning summary across both venues from the two SQLite files.
- **7shifts labor join:** attach scheduled labor cost per section to the nightly revenue table.

## License

MIT
