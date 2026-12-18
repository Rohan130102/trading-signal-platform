# Multi-instrument, options and returns: delivery report

Date: 18 December 2026. Branch `feature/multi-instrument-roi`, based on `main` at 50ad47a.

This report separates what is **implemented**, what is **tested** by automated tests, what was **checked by hand**
in a local preview, and what is **not verified**. Nothing in this change has been deployed, migrated or backfilled on
the production server.

## 1. "No trades available" and trades that would not open

There were two causes. Neither was the trade lookup itself: trades were already fetched by their stable id, behind
the subscriber's authorization.

**Cause 1: the active list ignored the membership rule (web and phone).** `GET /trades/active` listed every live
trade. The trade page (`GET /trades/:id`) correctly applies the membership rule: a member sees trades published
while they were subscribed. A member who joined after a trade was published, or who had a gap between memberships,
saw that trade in the list, tapped it, and got "not found". The list also showed that trade's levels.

- Fix: the active list now uses the same audience filter as the trade page (`TradesQueries.activeTrades`).
- Test: "lists only open trades the member may open" in `apps/api/test/returns.test.ts`. It fails on the old code
  and passes on the new.

**Cause 2: a push-token loop on Android flooded the server, and the phone gave up on busy answers.**
`getExpoPushTokenAsync` fires the token listener, which called the sync again, which fetched the token again, and
so on. Each turn was a `POST /push/devices`. That used up the per-session request limit, so the trade page's own
request was refused with 429. The phone did not retry a 429 and showed an error or empty state.

- Client fix (`apps/mobile/src/lib/push.ts`): the token is registered only when it changes, and one sync runs at a
  time.
- Server fix (`apps/api/src/common/rate-limit.ts`): device registrations count in their own small bucket (30 a
  minute), so they can no longer use up the limit that trade pages rely on.
- Both apps now retry reads that failed with 429 (honouring `Retry-After`), 5xx or no connection, and never retry
  404 or 403 (`packages/domain/src/request-retry.ts`). A busy server shows "Busy right now" with a retry button.
- A trade the account cannot see shows "This trade is not available on your account", never an empty list.
- Tests: `apps/mobile/test/push.test.ts` (the loop test fails on the old code), `packages/domain/test/
request-retry.test.ts`, and "a phone re-registering for alerts in a loop no longer blocks its own trade pages" in
  `apps/api/test/returns.test.ts` (it fails on the old server code).

## 2. What changed

| Area                                                                                                                                         | Where                                                                                       |
| -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Instrument types: crypto, commodity, forex, index and stock options, index, equity, future, other                                            | `packages/domain/src/returns.ts` (`INSTRUMENT_TYPES`)                                       |
| Instrument financial settings: return model, leverage, brokerage model, combined or entry and exit %, fixed charge, lot size, margin per lot | migration, `instruments.controller.ts`, admin instrument screens (web and phone)            |
| One return calculation for API, web and phone                                                                                                | `packages/domain/src/returns.ts` (`computeTradeReturns`, `explainReturns`, summaries)       |
| Settings copied onto each trade when it is published, never changed afterwards                                                               | `trades.financial_terms`, database trigger `trades_financial_terms_fixed`                   |
| Options contracts: expiry, strike, CE or PE; buy or sell is the direction                                                                    | `packages/domain/src/options.ts`, `trades.option_*`, trigger `trades_option_contract_fixed` |
| Options in the composer (web and phone), alerts, cards, history, trade pages                                                                 | composer screens, `optionSignalAlert`, `tradeName`                                          |
| Net ROI on closed trades, with the calculation behind a collapsed "How this return is calculated"                                            | trade pages, history, admin trade pages, public record                                      |
| Closing alert carries "+200 points \| +56.10% net ROI" when a return exists                                                                  | `trades.service.ts` (`closingResult`)                                                       |
| About Us: net return figures, coverage, kind-of-instrument filter, charts, richer records                                                    | `apps/web/src/components/public/*`                                                          |
| Admin Performance: net return figures and a net ROI column                                                                                   | web and phone Performance screens                                                           |

**Return model (A, leveraged price move).** Points are exit minus entry for BUY and entry minus exit for SELL.
Move % = points ÷ entry × 100. Gross = move % × leverage. Brokerage impact = brokerage % × leverage. Net = gross minus
impact. A combined round-trip rate is applied once; separate entry and exit rates are added together, and a setting
with both a combined and a split rate is refused.

**Options, buying (B).** Premium change % minus the brokerage %, or minus fixed charges for entry and exit as a share of
the premium paid for one lot. Leverage never applies to options and is refused on an options instrument.

**Options, selling (C).** (Premium change × lot size − charges) ÷ margin per lot × 100. Without a margin per lot, the
trade keeps its points and shows no percentage, with the reason.

**Exactness.** All arithmetic uses decimal.js at 50 significant digits, values are stored to 12 decimal places and
rounded only for display. Partial exits are weighted by the share each closed, superseded exits never count, and the
entry is the recorded entry (the activation price for trades that waited for entry).

**Losses are shown in full.** There is no −100% floor: a loss is shown as calculated. At 170×, a BTC sell from 51,000
to 51,300 shows −111.90% (−100.00% from the move, −11.90% brokerage). A per-instrument maximum loss was built and
then removed at the desk's request before it reached production.

**Points and percentage together.** Wherever a closed trade's points appear, its net ROI appears beside them:
trade cards and pages, history, the admin dashboard and trades list, admin Performance, and About Us (figures,
latest results, records). The alert that closes a trade also records the whole trade's result, so its feed card
shows "Trade result +200 pts +56.10% net ROI". Closing alerts sent before this change keep their original text.

**When there is no percentage.** A trade shows points and the reason instead of a percentage when: its instrument had
no settings when it was published, its leverage or brokerage is missing, a sold option has no margin, fixed charges
have no lot size, or it has no recorded entry. It is never shown as 0%.

**Public record rules kept.** Regular and positional trades stay separate. Points are only totalled per instrument.

**Total net ROI.** About Us also shows a total: every trade's net return added up, as if the same margin went into
each trade. It is never compounded, because a loss beyond -100% would wipe a compounded balance out, and the page says
it is not any account's return. A chart shows the total month by month or week by week (Monday to Sunday, in the
desk's time zone), with the average per trade and a running total in its tooltip and table. A month or week without a
trade with a net return is left out, never shown as 0%. The filters apply to the total like every other figure. Trial trades never appear. The outcome buttons narrow
the list of trades only; the figures always count every trade in the chosen filters, as before.

## 3. Database migration

`apps/api/prisma/migrations/20261218000000_multi_instrument_returns` only adds things:

- new enums and nullable columns;
- CHECK constraints that refuse negative, non-finite, zero-lot or 100%-and-above values;
- the two triggers above;
- one guarded UPDATE that sets BTC/USD to 170× and 0.07%, and GOLD and XAU/USD to 100× and 0.02%, only where nothing
  is set yet, each with an audit row.

Rollback: `apps/api/prisma/rollback/20261218000000_multi_instrument_returns.down.sql` refuses to run once any
published options trade exists.

Checked on a scratch PostgreSQL: the migration applies, rolls back cleanly and applies again. Run against a copy
shaped like production instruments, it configured BTC/USD, GOLD and XAU/USD and left other instruments unset.
`prisma migrate diff` shows no drift for the new columns.

## 4. Historical backfill (not run on production)

`apps/api/src/scripts/backfill-financial-terms.ts` gives already-closed BTC/USD, GOLD, XAU/USD and XAUT/USD trades the
reference settings, which are today's settings: 170× and 0.07% for BTC/USD; 100× and 0.02% for the gold listings.
Every such trade is labelled as using reference assumptions wherever its return appears.

The migration `20261219000100_xaut_usd_returns` gives XAUT/USD the gold settings (100×, 0.02%) when it has none,
with an audit row. Its rollback is `apps/api/prisma/rollback/20261219000100_xaut_usd_returns.down.sql`.

What the backfill does **not** touch:

- prices, exits and events;
- trial, cancelled and expired trades;
- trades on other instruments;
- trades that already have settings.

It writes no events and sends no notifications.

Runbook, on the server:

1. Take a database backup with the existing backup script and keep its file name.
2. Dry run, which writes nothing:
   `npm run data:backfill-terms -w @signaldesk/api -- --report backfill-report.json`
3. Read the reconciliation in the report. It flags:
   - trades without exits;
   - exits that do not add up to 100%;
   - exits without a recorded entry;
   - points that disagree with the recorded prices.

   Also check for prices that cannot be right for the instrument (for example a test trade typed with the wrong
   prices). The checks above cannot catch these, and About Us counts hidden trades in its figures.

4. Apply: `npm run data:backfill-terms -w @signaldesk/api -- --apply --backup-taken`. To leave trades out, add
   `--skip T-0001,T-0002`. They keep their points and show no percentage, and the audit entry lists them. A reference
   that matches no published trade stops the run before anything is written.
5. Run the dry run again: it should find nothing left to write, apart from any skipped trades.
6. To undo, run `apps/api/prisma/rollback/backfill-financial-terms.down.sql`. It clears only the backfilled
   settings and records an audit row.

Tested on the integration database: dry run, apply, a second run that changes nothing, the reference label, and
`--skip` (the named trade keeps no terms and is listed in the audit entry; an unknown reference writes nothing).

## 5. Tests

| Suite                                                            | Result                                                            |
| ---------------------------------------------------------------- | ----------------------------------------------------------------- |
| Shared package (`npm run test:unit`)                             | 338 pass in 16 files, including 38 return tests and 4 retry tests |
| API integration (`npm run test:integration`, real PostgreSQL)    | 369 pass in 22 files, including 24 in `returns.test.ts`           |
| Phone (`npm test -w @signaldesk/mobile`)                         | 141 pass in 18 suites                                             |
| Typecheck (API, web, phone, shared), lint, Prettier, secret scan | clean                                                             |

Three older integration tests needed changes, each explained in the test:

- The public-record guard refused the word "basis" in public data, so the margin field is named `marginPerLot`.
- An instrument round-trip test now leaves out the new read-only `financialConfigVersion`, as it already did for
  `tradeCount`.
- A test that assumed BTC/USD had no trades now compares the filtered report with that instrument's own row.

Four web end-to-end checks also changed, in `e2e/subscriber.spec.ts` and `e2e/notifications.spec.ts`. Each signs in a
brand-new member and looked for any heading containing "Signals". Before this change, that member's list showed
trades published before they joined, which is the bug fixed in section 1. Now the list is correctly empty and its
heading "No Signals Yet" matched as well. The checks now match the page title "Signals" exactly; what they check is
unchanged.

**Scenarios from the specification:**

| Scenario                       | Covered by                                                                                                                                                                               |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A: BTC/USD BUY 50,000 → 50,200 | API test: a member opens it and sees +200 points, 68% gross, 11.9% brokerage, 56.1% net, with the same figure in history. Checked by hand on the admin trade page and the public record. |
| B: GOLD SELL 2,000 → 1,990     | API test: 10 points, 50% gross, 2% brokerage, 48% net                                                                                                                                    |
| C: options buying              | API tests: contract required and validated, alert format, member can open it, 100 → 120 gives 19.9% net. Composer checked by hand.                                                       |
| D: options selling             | API test: 200 → 160 gives +40 points and no percentage without a margin. Shared tests: return on margin when a margin is set.                                                            |
| E: changing leverage later     | API test: the earlier trade keeps 56.1%, a new trade uses 100× (33%), and an audit row holds before and after.                                                                           |
| F: opening a trade under load  | Retry rules tested; the registration flood and the active-list cause have tests that fail on the old code. Not exercised on a device.                                                    |

## 6. Checked by hand

A local preview (website and API on a throwaway database, made-up trades) was opened in a browser at phone width:

- the About Us figures, charts and records, including a record's calculation;
- the admin instrument editor for BTC/USD (170×, 0.07%, showing the 11.90% brokerage impact);
- the composer with an options instrument, including the alert preview;
- the admin Performance page;
- an admin trade page with the BTC worked example.

The figures matched hand calculations.

When the maximum loss was removed again, the XAUT/USD migration and its rollback were rehearsed on a throwaway local
database with an unconfigured XAUT/USD, as production has it: the migration set 100× and 0.02% with one audit row, a
second run changed nothing, the rollback kept a leverage an administrator had changed, and otherwise cleared the
settings with its own audit row. The screens were not opened in a browser for that change, which only removes the
limit and its labels; it is covered by typecheck and tests. The phone screens were not opened in either round.

## 7. Not verified, and limitations

- **Not done:** the production deploy, production migration, production backfill, the phone over-the-air update,
  and app-store builds. Each needs an explicit go-ahead.
- **Phone screens:** they were not opened on an emulator or a device in this round. They are covered by typecheck
  and unit tests only.
- **About Us on the phone:** it opens the website's record, as before, so its new sections come from the website.
- **Option instruments:** none are created by the migration. An administrator adds them and sets their lot size and
  brokerage (and a margin per lot, to show returns on sold options). There are no live option prices; all prices are
  the ones the desk publishes.
- **Expiry:** on the phone it is typed as YYYY-MM-DD (there is no date picker in the app yet). It is checked against
  the desk's time zone on the server.
- **Chart thresholds:** the monthly chart appears once two months have returns, and the per-trade chart once two
  trades do.
- **Unset instruments:** an instrument without settings shows points only until an administrator sets them. Earlier
  trades on it stay without a percentage unless they are on the backfill list.
- **Push delivery:** alerts are sent only after the trade change is saved, as before. Delivery to devices is not
  guaranteed and was not tested here.
