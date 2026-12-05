# PayDar

<img src="public/icon-192.png" width="96" alt="PayDar icon">

A small self-hosted bill tracker and expense log with round-up savings, built for your phone.

- **Safe to spend:** your balance minus every bill due before your next paycheck, with a rough daily amount until payday.
- Accounts for checking, savings, cash, credit cards and loans; transfers; edit any transaction; your own categories. Logging suggests past purchases as you type and fills in the category and usual amount.
- **Calendar** of bills and paydays with the projected balance for each day, and **reports**: money in vs out, spending by category, compared with last month.
- **Import from Neko** (CSV export): history, recurring bills, paychecks, and loans and cards as debts.
- **Debt payoff plan** and **tax estimator** from your pay stubs (see below).
- Every expense rounds up to the next dollar. The spare change collects in a **round-up bucket**, held out of your balance until you tap **Move to savings** or **Cancel** (returns it to your balance).
- Bills and paychecks can repeat weekly, every 2 weeks, monthly, every 3 months, yearly or one time. You can pay a different amount, skip one, turn on autopay, and see each bill's payment history.
- **Pay period** view: only what's due between now and your next paycheck, plus how much is left until payday. Only income marked *Counts as a paycheck* starts a new period; side income still counts in the money but doesn't split periods.
- The projected balance shows your balance after every upcoming bill and paycheck, plus the lowest point in the next 30 days.
- Works offline. Changes sync when you're back online, and a change made on two devices at the same time doesn't overwrite the other.

No database or dependencies, just Node. All your data lives in one file: `data/state.json` (a backup is kept for each day).

## Run with Docker (recommended)

```sh
# edit APP_PASSWORD in docker-compose.yml first
docker compose up -d --build
```

Then open `http://<your-server>:8080`.

## Run without Docker

```sh
APP_USER=me APP_PASSWORD=secret node server.js     # Node 18+
```

| Setting | Default | |
|---|---|---|
| `PORT` | `8080` | |
| `DATA_DIR` | `./data` | where `state.json` and daily backups go |
| `APP_USER` / `APP_PASSWORD` | not set | turns on a login prompt; leave unset if it's only reachable on your home network or Tailscale |

## Put it on your phone

1. Open the address in Safari (iPhone) or Chrome (Android).
2. **iPhone:** Share → *Add to Home Screen*. **Android:** ⋮ → *Install app*.
3. It opens full screen like a normal app.

To use it away from home, put it behind something that gives you HTTPS. The home-screen install and offline mode need HTTPS everywhere except `localhost`. Easy options:
- **Tailscale** (`tailscale serve 8080`): private, no ports opened.
- **Caddy** or **Nginx Proxy Manager** with your own domain.
- **Cloudflare Tunnel**.

## Backups

- *More → Download backup* saves everything as JSON.
- Or copy `data/state.json`. To restore, stop the app, put the file back and start it again.

## Files

```
server.js           tiny HTTP server + JSON API (GET/PUT /api/state, /api/export)
public/index.html   layout and styles
public/app.js       the app
public/sw.js        offline support
```

## Taxes

Upload a pay stub PDF under **More › Taxes**. It's read on your device; only the numbers are saved
(gross pay, taxes withheld, 401(k) and pre-tax deductions, current and year to date), never the file,
your name or your address. PayDar projects the rest of the year from your pay schedule and estimates
your federal and state refund or amount owed. It's tuned for Paycom stubs; other stubs that use the
same labels usually work.

The brackets, standard deductions and state rates live in `public/tax-rules.json`, one entry per year.
Each fall, when the IRS and your state publish the next year's numbers, add that year to the file and
push it. **Update tax rules** in the app downloads the latest file from this repo (set `RULES_URL` to
use another location), so every copy picks it up without reinstalling.

## Debt payoff

**More › Debt payoff plan** plans from today using your bill and paycheck schedules, your recent
everyday spending and each debt's APR. Each payday it keeps your cushion plus the bills due before the
next payday, and sends the rest to the next debt (free up the most cash, highest APR, or smallest
balance). Fill in balances under **Balances**, or paste `name, balance, APR` lines.
