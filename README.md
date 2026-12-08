# PayDar

> Picking up this project? Start with [docs/HANDOFF.md](docs/HANDOFF.md): what PayDar does, how it's built, the owner's preferences, and open items.

<img src="public/icon-192.png" width="96" alt="PayDar icon">

A small self-hosted bill tracker and expense log with round-up savings, built for your phone.

- **Safe to spend:** your balance minus every bill due before your next paycheck, with a rough daily amount until payday.
- Accounts for checking, savings, cash, credit cards and loans; transfers; edit any transaction; your own categories. Logging suggests past purchases as you type and fills in the category and account; you type the amount.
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
docker compose up -d --build
docker compose logs paydar     # shows the one-time setup code
```

Then open `http://<your-server>:8080` and create your account with that setup code.

## Accounts and sign-in

- The first account is the admin. Under **More › People** the admin can add people; each person gets their own private budget.
- You stay signed in for 90 days on each device. Changing your password signs you out everywhere else.
- Passwords are stored as scrypt hashes and sessions as hashes, so copying the data folder doesn't reveal them.
- After 10 wrong passwords from one address, sign-in from there pauses for 15 minutes.
- Upgrading from an older version: if `APP_USER` / `APP_PASSWORD` were set, they become the admin account; otherwise you'll create one with the setup code. Either way your existing data becomes that account's budget.
- Behind HTTPS (recommended for use away from home), cookies are marked secure automatically when your proxy sends `X-Forwarded-Proto: https`; set `COOKIE_SECURE=1` to force it.

## Run on Unraid

PayDar's container image is built automatically from this repo and published as
`ghcr.io/z354prance/paydar:latest` (works on Intel/AMD and ARM).

1. **Add the template.** In Unraid, open a terminal (the `>_` icon at the top right) and run:
   ```sh
   wget -O /boot/config/plugins/dockerMan/templates-user/my-PayDar.xml \
     https://raw.githubusercontent.com/z354prance/paydar/main/unraid/paydar.xml
   ```
2. **Create the container.** Go to **Docker › Add Container**, pick **PayDar** from the *Template* list, check the
   port (8080) and data folder (`/mnt/user/appdata/paydar`), then **Apply**.
3. **Get your setup code.** On the **Docker** tab, click the PayDar icon › **Logs**. The first lines show the setup code.
   (Or type your own code in the template's *Setup code* field before step 2.)
4. **Create your account.** Click the PayDar icon › **WebUI**, enter the setup code, a username and a password.

**Moving existing data:** before step 2, copy the old `data/` folder's contents (`state.json`, `backup-*.json`,
and `users.json` / `sessions.json` / `users/` if you already had accounts) into `/mnt/user/appdata/paydar`.
On first start, data from before accounts existed becomes the first account's budget.

**Updating:** on the **Docker** tab, click **Check for Updates**, then **apply update** on PayDar.

**On your phone away from home:** install the **Tailscale** plugin on Unraid and open PayDar at your
server's Tailscale address (`tailscale serve` gives you HTTPS), or put it behind Nginx Proxy Manager or SWAG
with your own domain. HTTPS is needed for the home-screen app and keeps your password private.

## Run without Docker

```sh
node server.js     # Node 18+; prints the setup code on first run
```

| Setting | Default | |
|---|---|---|
| `PORT` | `8080` | |
| `DATA_DIR` | `./data` | where `state.json` and daily backups go |
| `SETUP_CODE` | random | the code for creating the first account (printed on first run) |
| `SESSION_DAYS` | `90` | how long you stay signed in |
| `COOKIE_SECURE` | auto | `1` forces secure cookies |

## Put it on your phone

1. Open the address in Safari (iPhone) or Chrome (Android).
2. **iPhone:** Share → *Add to Home Screen*. **Android:** ⋮ → *Install app*.
3. It opens full screen like a normal app.

To use it away from home, put it behind something that gives you HTTPS. The home-screen install and offline mode need HTTPS everywhere except `localhost`. Easy options:
- **Tailscale** (`tailscale serve 8080`): private, no ports opened.
- **Caddy** or **Nginx Proxy Manager** with your own domain.
- **Cloudflare Tunnel**.

## Bank feed (optional)

PayDar can read your transactions through [SimpleFIN Bridge](https://bridge.simplefin.org), a read-only service (about $15 a year). Nothing can move money, and PayDar never sees your bank password.

1. Sign up at SimpleFIN Bridge and connect your bank.
2. Under Apps, make a new connection and copy the **setup token**.
3. In PayDar, go to **Settings → Bank feed**, paste it, and pick which PayDar account each bank account is.

PayDar checks the bank when you open it (at most every 4 hours). New transactions wait under "New from your bank" for you to review. Ones you already typed in are matched instead of added twice, bill payments mark the bill paid, and payments between your own accounts (like a card payment) become one transfer.

The secret SimpleFIN link is kept only on your server, in `users/<id>/bank.json`. The server needs outbound internet access to reach SimpleFIN.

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

Pick your state under **Taxes › State** (it defaults to the state on your pay stub). The rules cover federal (single) and all 50 states plus DC. Local income taxes (city, county, school district) aren't included; states where that matters, or where a state rule is only approximated, say so on the Taxes page.

The brackets, standard deductions and state rates live in `public/tax-rules.json`, one entry per year. A state entry is either `{"name": "Texas", "none": true}` or `{"name": ..., "single": {"std", "exemption", "brackets"}}` (amounts in cents).
Each December your server checks this repo for next year's rules (and keeps checking through January until
they're there), then stops for the year. **Update tax rules** in the app does the same check on demand.
Set `RULES_URL` to use another location, or `RULES_AUTO=0` to turn the yearly check off.

## Debt payoff

**More › Debt payoff plan** plans from today using your bill and paycheck schedules, your recent
everyday spending and each debt's APR. Each payday it keeps your cushion plus the bills due before the
next payday, and sends the rest to the next debt (free up the most cash, highest APR, or smallest
balance). Fill in balances under **Balances**, or paste `name, balance, APR` lines.
