# PayDar: project handoff

Written December 8, 2026, when the owner moved to a new Claude account. It's meant for the owner and for whoever (or whichever Claude) picks the project up next. Read this first, then `README.md` for setup.

## What PayDar is

PayDar is a self-hosted money app for living paycheck to paycheck, modeled on the feature set of Neko Money (not its name or look). It runs as one small Node server in Docker on the owner's Unraid server, and is used mostly from an iPhone, with tablet and desktop layouts too.

What it does:

- **Safe to spend:** the lowest the main checking balance will get over the next 60 days, counting every bill and paycheck. This is how Neko describes it ("how much you can spend without coming up short on a bill"). It is not "balance minus bills".
- **Bills and paychecks:** repeating bills of any frequency, autopay, skip, payment history, overdue tracking and an end date. Only income marked as a **paycheck** starts a new pay period. Other income doesn't.
- **Home is the hub.** Top to bottom:
  - "Did you pay?" cards for overdue bills
  - safe to spend, with a status tag (Short, Tight or 60-day cushion)
  - the checking balance, with when it was last set by hand
  - the lowest point, with an optional 3-week chart
  - the round-ups card
  - every pay period listed **down the page**, with a tick box on each bill and "After $X" for each bill
- **Round-ups:** each purchase rounds up to the next dollar into a bucket. The bucket only moves when the user taps **Save to savings** or **To checking**. Never automatic. It shows "$X saved this year".
- **Quick add:** amount first, then the name. PayDar learns the usual category and account for each name. Suggestions show name, category and account, **never an amount**.
- **Accounts:** checking, savings, cash, credit cards, loans, and pay-in-parts plans (Klarna, Affirm). There are You have / You owe / Net totals, and loans show a "% paid off" bar and an end date. A loan or plan that reaches $0 moves to **Paid off** and its bill stops.
- **Loans from bills:** adding a bill that pays off a loan or a pay-in-parts plan creates the loan with its end date. Plans have no APR. If the last payment is left blank, PayDar works it out.
- **Planner tab:**
  - **Debt payoff:** fastest payoff that keeps a cushion in checking. Avalanche, snowball or "free up cash" order, with a debt-free date.
  - **Taxes:** a federal + state refund estimate from pay stub PDFs, for a single filer, wages only. **No tax credits**, by the owner's choice.
- **Activity:** transactions, search and monthly reports.
- **Bank feed (optional):** read-only, through SimpleFIN Bridge. New transactions wait for review:
  - ones already typed in are matched instead of added twice
  - bill payments mark the bill paid
  - payments between your own accounts become one transfer
  - categories are guessed from history or from keywords in the bank's description
- **Settings page** (behind the gear):
  - You: password, people
  - App: Appearance (Automatic, Light or Dark, saved per device)
  - Budget: categories, cushion, main account
  - Taxes: state, estimate
  - Data: bank feed, Neko CSV import, backup download, restore, start over
- **Logins:** multiple people, each with their own data. The first account is created with a setup code.
- **Offline:** an installable web app that works offline and syncs when back online.

## Where things are

| Path | What |
|---|---|
| `server.js` | The whole server. Node 18+, **no dependencies**. Logins (scrypt), sessions, JSON storage with atomic writes and daily backups, the API, the bank-feed proxy, and the yearly tax-rules check. |
| `public/index.html` | All screens and all CSS. Light and dark come from `light-dark()` colors. |
| `public/app.js` | All app logic, about 1,700 lines. Screens are drawn by `render()`, `renderBills()`, `renderPay()`, `renderMore()` (Accounts), `renderSettings()`, `renderDebt()`, `renderTax()`, `renderHist()`. Pop-up sheets live in the `SHEETS` object. |
| `public/stub.js` | Reads pay stub PDFs (Paycom layout). Uses `public/vendor/pdfjs` (Apache-2.0). |
| `public/tax-rules.json` | Federal + 50 states + DC tax rules by year (2026 and 2027 so far). The format is described in its `note` field and the README "Taxes" section. |
| `public/theme.js` | Applies Light/Dark/Automatic before the page draws. |
| `public/sw.js` | Offline cache. **Bump the cache name (`paydar-vNN`) whenever front-end files change.** |
| `public/login.html` | Sign-in and first-account setup. |
| `tests/` | Playwright tests plus made-up sample data (`sample-neko.csv`, `sample-stub.pdf`) and a fake SimpleFIN server (`mock-simplefin.js`). |
| `unraid/paydar.xml` | Unraid template. |
| `Dockerfile`, `docker-compose.yml`, `.github/workflows/docker.yml` | GitHub Actions builds `ghcr.io/z354prance/paydar:latest` (amd64 + arm64) on every push to `main`. |
| `docs/tax-rules-task.md` | The yearly tax-rules update instructions, to recreate the scheduled task. |

### Data model (in each user's `state.json`)

- Money is stored in **cents**. A debt's `start` is the amount owed, as a positive number.
- `accounts`: `{id, name, type: checking|savings|cash|credit|loan, primary, start, apr, min, end, plan (pay-in-parts), orig, setOn (date the balance was set by hand), adj (balance corrections), archived, paidOff, needsBalance}`.
- `tx`: `{id, type: exp|inc|xfer, amt, cat, note, date, acct | from/to, bill, ru (round-up save), bank (SimpleFIN id), stub}`.
- `bills`: `{id, kind: bill|income, name, amt, freq, next, anchor, auto, paycheck, acct, debt (linked loan/card account), end, history, done, snooze}`.
- `bucket` (round-ups waiting), `cats`, `cushion`, `tax` (`stubs`, `state`), `bank` (`on`, `map`, `ignored`, `last`).
- Sync: each save carries a revision number. The server answers 409 on a mismatch, and the app replays pending changes.

## Running and deploying

See `README.md` for full steps. In short:

- **Unraid:** use the template in `unraid/paydar.xml`. Port 8080, and appdata `/mnt/user/appdata/paydar` mapped to `/data`. Settings: `SETUP_CODE`, `SESSION_DAYS`, `COOKIE_SECURE`, `RULES_AUTO`.
- **Updates:** every push to `main` rebuilds the image. In Unraid, use "Check for updates" or "Force update" on the container. The GHCR package must be **public** for Unraid to pull it without logging in. GitHub → your profile → Packages → paydar → Package settings → Change visibility.
- **Bank feed:** the server needs outbound internet. The secret SimpleFIN link is stored only on the server, in `users/<id>/bank.json`.
- **iPhone home screen icon:** served at `/apple-touch-icon.png`. If the icon doesn't appear, delete the shortcut and remove the site under Settings → Apps → Safari → Advanced → Website Data, then add it again. If the site uses HTTPS with an untrusted (self-signed) certificate, the iPhone won't fetch the icon.

## Testing

Tests use **made-up data only**. Never put real transactions, pay stubs or balances in the repo; it is public.

```
DATA_DIR=/tmp/pd-t PORT=8099 SETUP_CODE=TEST RULES_AUTO=0 BANK_ALLOW_HTTP=1 node server.js &
python3 tests/<name>_test.py /tmp/out        # most tests
python3 tests/tax_test.py tests/sample-neko.csv tests/sample-stub.pdf /tmp/out
python3 tests/states_math_test.py tests/sample-stub.pdf /tmp/out
python3 tests/import_test.py tests/sample-neko.csv /tmp/out
node tests/mock-simplefin.js &               # needed by bank_test (restart it each run)
```

Start each test with an empty `DATA_DIR`. Every test prints `ok | errors []` or `errors []` when it passes. All 15 tests passed at commit `4db52d5`.

## What lived in the old Claude account (doesn't move with it)

1. **The scheduled task "PayDar yearly tax rules update".** It ran on November 15 and January 15 at 2:17 PM Central. It researches next year's federal, Kansas and other state rules from official sources, tests them, updates `public/tax-rules.json`, logs the changes in `docs/tax-rules-log.md`, and **pushes straight to `main` with no review**, by the owner's choice. Its full instructions are in `docs/tax-rules-task.md`; paste them into a new scheduled task on the new account. Even without it, each PayDar server checks the repo for the next year's rules every December (and January) on its own. Without the task, though, nobody updates the file in the repo.
2. **Design mockups.** These were made on the old account and won't be visible from the new one:
   - "PayDar redesign": Home, Bills, Add, Activity, Accounts, Settings, plus the "Home as the hub" row.
   - "PayDar logo options".
   The app itself is now the reference for the design.
3. **The chat history.** The decisions below capture what matters from it.

## Owner preferences and decisions (please keep these)

- **Name and logo:** PayDar. Logo "7a-2": sunset rings over a horizon line (pink, orange, yellow on a dark plum tile). **Pink (`#d8326e`) is the accent color**; a sage green version was considered and turned down.
- **Look:** calm and uncluttered. Off-white background `#faf8f6`, dark text `#1e1a1d`, soft gray `#6b6269`, lines `#ece5e8`, mint `#12805c` for money in, amber for "Did you pay?", Inter or system font. The owner dislikes busy, boxed-in screens and settings scattered through lists.
- **Pay periods scroll down the page, one column, on phone and desktop alike.** Not sideways, and not two side by side on desktop (the owner found both confusing).
- **Round-ups are always the owner's choice.** No automatic saving. Keep the round-up card above the bills.
- **Suggestions never show amounts.**
- **Credit cards can't receive deposits.** Money in only goes to checking, savings or cash.
- **No tax credits** in the estimator. The yearly tax update pushes with **no review step**.
- **Safe to spend works like Neko's** (lowest balance ahead over 60 days). Overdue bills ask "Did you pay?". Resolve asks whether it was paid before or after the balance was last set by hand, so nothing is subtracted twice.
- **Neko CSV import** exists, but the owner chose to start over and enter data by hand, because imported due dates and debt balances didn't match Neko.
- **Turned down:** a setup checklist, bill reminder notifications, spending limits per pay period, automatic round-ups.
- **Privacy:** the owner's real CSV, pay stub and balances were never committed and must never be. The repo is public.

## Open items

- **iPhone icon:** the fix was pushed in `4db52d5`, but nobody has confirmed it on the owner's iPhone yet.
- **Bank feed:** only tested against the fake SimpleFIN server, not a real bank. Expect some tuning of matching, the description cleanup (`tidy()`) and category keywords (`CAT_WORDS`) once real data flows.
- **Safe to spend vs. Neko:** if the numbers still differ once real bills and paychecks are entered, compare the two numbers and adjust the horizon (`SAFE_DAYS`) or the rules in `safeFrom()`.
- **Paid-off bars** only appear for loans with a known original balance (`orig`, or the starting balance).
- **Unused leftovers:** `SHEETS.savings` and a few old CSS classes. They're harmless.
- **Ideas the owner liked but hasn't asked for yet:** cashflow chart polish, and category filter chips on Activity (from the prototype the owner shared).

## How the work was done (for the next Claude)

- Work on `main` and push. The owner wants changes live, not pull requests.
- After any front-end change: bump the cache name in `public/sw.js`, run the affected tests, and take screenshots at 390px (phone) and 1280px (desktop) to check the layout.
- End commit messages with a `Co-Authored-By` line.
- Explain things in plain language. The owner isn't a developer and has little tax knowledge.
