# Field notes: working inside a messy system

These are notes from connecting a reservation system to two point-of-sale systems so a bottle-service table's booking can be checked against its bill. They cover what was unclear, how I found the behavior the vendors don't document, what I'd change, and how I explain the tool to a general manager.

Paths without a prefix refer to this repo. Paths prefixed `spend-demo:` refer to [venue-table-spend-demo](https://github.com/gharvey135/venue-table-spend-demo).

## The job

TableList knows who booked a bottle-service table and what deposit they paid. The POS knows who paid what: Union at one venue, Toast at the other. Neither system knows about the other. Before this tool, a host matched them by hand from two printouts.

**What runs live:** the TableList and Toast adapters run against the real APIs, and Toast is where the bottle-service revenue lives. The Union adapter is built and tested against recorded fixtures only.

## What was unclear

Every quirk in the first three rows showed up in real data. None of them came from reading the docs.

| Question | What I found | Evidence |
|---|---|---|
| Which night does a check belong to? | Every vendor answers this differently. TableList labels a 12:30am booking with whatever calendar date the person entering it picked. Union stamps times in UTC. Toast rolls its business date over at 4am. The service ignores every vendor date field and works out the night from the timestamp in venue time, using a 6am cutoff. | `docs/ARCHITECTURE.md` "The business-date rule"; `businessDateOf` in `src/domain/models.ts`; `tests/businessDate.test.ts` |
| What does a booking's `date` field mean? | Nothing reliable. In the recorded night, nine reservations carry `date: 2026-09-05` with an arrival after midnight, but all nine belong to the night of 09-04. | `fixtures/tablelist/*/2026-09-04/` |
| When is a check final? | Sometimes hours after close. A check can be edited after the nightly run has already counted it. | `docs/ARCHITECTURE.md` "Running this on a schedule" |
| What timestamp format does Toast use? | Toast writes offsets as `+0000`, with no colon. The code fixes that before parsing. | `normalizeToastTimestamp` in `src/sources/pos/toast/normalize.ts`; `tests/normalizers.test.ts` |
| What unit is money in? | It depends on the vendor. TableList and Toast send decimal dollars; Union sends integer cents. The Union path rejects any non-integer amount instead of guessing. | `dollarsToCents`, `requireInt` |
| What is a check? | One Toast order can hold several checks when a bill is split. The table, the server and the guest count sit on the order, while the money sits on each check. Guests are counted on the first check only, so a split doesn't count them twice. Voided orders, voided selections and checks that never closed are dropped. | `normalizeToastOrder`; `tests/normalizers.test.ts` |
| How is a reservation tied to a check? | There's no shared ID. The match is scored on four things: table label, time, party size and deposit amount. Parties move tables within a section, a group can open a second tab, and bar tabs have no table at all. | `src/matching/engine.ts`; `docs/ARCHITECTURE.md` worked example; `tests/engine.test.ts` |
| Where does a deposit appear on the POS? | Each system records it differently. Union has a `DEPOSIT` payment type. Toast records it as an `OTHER` payment whose name matches `/deposit/i`. | `TENDER_MAP` in `union/normalize.ts`; `tenderType` in `toast/normalize.ts` |

## How I found the undocumented behavior

I didn't trust the docs. Before any Toast number went into a report, I checked every money identity against every check on one real night (`spend-demo:docs/case-study.md`, "Verification: never trust the docs"). That check found four things:

- `check.amount` includes the card surcharge that isn't a gratuity.
- `check.totalAmount` leaves that surcharge out.
- `payment.amount` is the amount authorized before the tip.
- A check can carry a VOIDED payment and a CAPTURED payment for the same amount, from a card that was re-run.

Each finding is reproduced in a generated fixture and pinned by a test (`spend-demo:tests/test_fixture.py`, `tests/test_table_spend.py`, `tests/test_reconcile.py`).

This repo takes the same approach. Its fixture night is built around the hard cases: a table move, a late arrival, a second tab, an unapplied deposit and a forfeited no-show (`tests/reports.test.ts`). The fixtures run through the real client code (`src/sources/transport.ts`), so the retry and pagination paths get tested too, not only the matcher.

## What I'd change

**In my own code**

1. **Port the Toast findings into this adapter. (Done.)** This was the most urgent item, because the Toast adapter is the live one and Toast carries the bottle-service revenue. `toast/normalize.ts` was written before the verification pass and made three choices that pass showed were wrong:
   - It used `check.amount` as net sales. That figure includes the card surcharge, so table minimums could read high.
   - It added up tips and tenders across every payment without filtering on payment status, so a voided payment and its re-run counted twice.
   - It added every applied service charge whether or not it was a gratuity, so the surcharge was counted again in the total.

   The fixtures couldn't catch any of this, because the Toast fixture had no surcharge and no voided payments. The adapter now applies the same rules as `spend-demo:table_spend/table_spend.py`:
   - Net sales is `check.amount` minus the non-gratuity charges.
   - Only gratuity-flagged charges count as service charges.
   - Payments count only with a status that took money, and a payment with no status is rejected instead of guessed at.

   The recorded night now carries a card surcharge and a re-run card. A test checks that every check ties out (money taken plus tips equals the total), and all four new tests fail against the old adapter. Still to do on the business side: re-check recent Toast minimums against the corrected numbers.
2. **Query reservations by window, not by label.** TableList is queried with `date=<business date>`, and the label is exactly the field that proved unreliable. The safer approach is to fetch the night before and the night after, then keep only the rows that land on the right night under the 6am rule. Toast's 4am rollover has the same seam.
3. **Tighten deposit matching.** Right now a deposit counts as applied if any tender has the same amount, including an ordinary card payment (`engine.ts`, `nightly.ts`). It should require a deposit-type tender.
4. **Normalize table labels.** Table matching uses exact string equality (`findTable`, `src/domain/venue.ts`). A POS label of "Table 11" against a venue-map entry of "11" would quietly stop scoring the table.

**In the vendors' APIs**

- A reservation ID that can be attached to a POS check at seating, so the match can be exact instead of scored.
- A query by arrival-time range instead of a free-text date label.
- In Toast, a payment-status filter and a field for item sales on their own. The "Spend basis" table in `spend-demo:README.md` shows four different defensible numbers for "what did this table spend".

## Open questions I'd still verify

- **Late close at the Toast venue:** if a check closes after 4am, does Toast's business-date rollover put it on the wrong night?
- **Comps:** how are comps recorded on Toast, as a discount, a payment or a voided selection? Only Union has an explicit `COMP` tender.
- **Deposit states:** `pending` and `forfeited` deposits are currently treated as collected. Does that match how the venues actually handle them?

## How I'd explain it to a GM

The reservation system and the register don't talk to each other, so every Saturday someone was matching tables to tabs by hand. This tool does the matching each morning. For each table it checks where the party was booked, what time they arrived, how many people were in it, and whether their deposit showed up on the bill. When the match is clear, it tells you whether the table hit its minimum. When it isn't sure, like a second tab on the same table, it puts that table on a short review list instead of guessing. It counts the night from 6pm to 6am, so a 1:30am bottle lands on Friday, where it belongs.
