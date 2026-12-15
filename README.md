# RVT Trading desk

A private website for Ruben's MetaTrader 5 bot, Crash 600 V2.00, on the Crash 600 Index. The trading rules are the same as v2.00. The website adds a sign-in page, an on/off switch, live numbers, and trade history.

The moving candles in the background are decoration. They are not your live chart. Your real trades are in the cards and the history table.

## Create your login

1. Open the website address on your phone or laptop.
2. The first time, the page says **Create your login**.
3. Type your email and a password (at least 8 characters), then tap **Create my login**.
4. That login is the only one. Nobody else can create an account or see the page.
5. Next time, use **Sign in** with the same email and password.

The site does not have a forgotten-password email. If you forget the password, the person who hosts the site can delete the site's data file and you create the login again. That clears the history stored on the website. MetaTrader still has the broker history. The bot sends closed trades again the next time it connects (about the last 6 months).

## Choose a bot

Open **Bots** in the menu. Two bots are already there:

- **Crash 600 V2.00** — the MetaTrader bot, Deriv Crash 600 Index, magic number 26120301. Its bot id is `crash600`.
- **SMASH V3.00** — Space Markets, SMASH 500/800/1000, magic number 26121101. Its bot id is `smash`.
- **v2deriv scalper** — the same Crash 600 rules, running on this website through Deriv, with no MetaTrader. Its bot id is `crash600-deriv` and its magic number is 26120302. It stays quiet until the host is given a demo token. The display name used to be Crash 600 V2 (Deriv). The id and the magic number did not change, so older trades stay on this bot.
- **v2deriv long trader** — the same rules on higher timeframes, also on Deriv, with no MetaTrader. Its bot id is `crash600-deriv-long` and its magic number is 26120303. It uses the same demo account as v2deriv scalper. Its trades, daily caps, and open-position check are its own.
- **v2deriv scalper improving** — a copy of the scalper where the next exit idea is tried first. Its bot id is `crash600-deriv-improving` and its magic number is 26120304. It does not change the scalper or the long trader. Its stochastic exit waits until %K turns up out of oversold. The stop, the spike rules, and the 45-minute limit stay the same.

Tap a bot to view it. The dashboard, the on/off switch, the open trades, the history, and the chat then belong to that bot. You can also ask the chat about all of your bots.

Each bot has its own secret key. On the bot’s card, or on Settings while that bot is open, copy the **bot id** and the **key**. In the EA inputs, paste the id into **Bot id** and the key into **Bot secret key**.

To add another bot later, open **Bots**, fill in **Add a bot** (name, broker, symbol, magic number), and tap **Add bot**. The page shows the new bot id and key to paste into that bot’s EA.

## What you see

- **Dashboard.** A green tick means the bot is on and MetaTrader is connected: **Bot ON - trading**. A red cross means **Bot OFF**. An amber mark means **Bot offline - MT5 not connected**. A green tick never shows when MetaTrader is not connected. Offline means no update for 2 minutes.
- The big **ON / OFF** switch controls new trades only. **OFF** means the bot will not open new trades. Trades that are already open are still managed and can still close, using the same rules as before. If the website cannot be reached, the bot keeps the last choice. If it has never reached the website, it keeps trading under its own rules.
- Balance, equity, open trades, and today's result against the daily caps (usually +$80 profit and $15 of losses). The loss cap counts losing trades. Winners do not reduce it. The caps are set inside the bot, not on the website.
- **History.** Its own page, next to Bots. It is not part of the dashboard. Filter by one bot or all bots, a date range, a symbol, and wins or losses. Each trade shows open and close time, symbol, buy or sell, lots, entry, exit, profit, and time held. Each day shows profit, loss, net, win rate, and average time held, plus running totals. **Download CSV** saves the filtered list. Times are South Africa (Johannesburg).
- **Chat.** Ask things like "How much did I make this week?" or "What was my worst day?". Chat can only read your numbers. It cannot turn the bot on or off. Until an AI key is added on the host, the box says **Add your AI key to enable chat**.

## Connect the bot

Use the new file, not the old one. If both are on the chart, they can both trade.

1. Sign in, open **Settings**, and tap **Download the bot file**. The file is `Crash 600 V2.00 Web.mq5`.
2. On the same page, tap **Copy URL** and **Copy key**. You will paste both into the bot.
3. In MetaTrader, open the **Tools** menu and choose **MetaQuotes Language Editor**.
4. In MetaEditor, open the **File** menu, then **Open**, and open `Crash 600 V2.00 Web.mq5`. Click the **Compile** button in the toolbar. It should finish with 0 errors.
5. Close MetaEditor. On the Crash 600 Index chart (M5), remove the old bot. In the Navigator window, under Expert Advisors, drag **Crash 600 V2.00 Web** onto the chart.
6. Open the **Inputs** tab. Paste the website address into **Website URL**. Paste the bot id into **Bot id** (for this bot it is `crash600`). Paste the key into **Bot secret key**. Leave the other inputs as they are. Click **OK**.
7. In MetaTrader, open the **Tools** menu, then **Options**, then **Expert Advisors**.
8. Tick **Allow algorithmic trading**.
9. Tick **Allow WebRequest for listed URL**.
10. Add the website address (the same one you pasted, with `https://` and nothing after the domain). Click **OK**.

The bot checks the website about every 12 seconds. On the dashboard, **Bot ON - trading** with a green tick means it is connected and allowed to open trades.

## Crash 600 on Deriv, without MetaTrader

**v2deriv scalper** (`crash600-deriv`, magic 26120302) uses the same rules as `ea/Crash 600 V2.00 Web.mq5` (v2.00) and sends the orders to Deriv itself, so it can run when the laptop and MetaTrader are off. It only sells Crash. It never buys Crash. Boom is not traded. If a Boom symbol were added later, the same guard would refuse a Boom sell.

**v2deriv long trader** (`crash600-deriv-long`, magic 26120303) is a second Deriv bot on the same demo account. It does not change the scalper. It starts when the scalper is enabled, with the same `DERIV_API_TOKEN` and `DERIV_APP_ID`. Leave `DERIV_LONG_BOT_ENABLED` unset for that. Set it to `false` to keep this bot idle. `DERIV_ALLOW_LIVE` stays false, and this bot never buys.

The long trader uses the same safety: Crash sells only, the minimum stake, the daily caps (reset at South African midnight), the trading switch, and the day-stop. Those counters count only its own trades. A trade or a cap on the scalper does not block it, and the other way around.

Timeframes, chosen so the v2.00 “two higher timeframes must agree” rule moves up with the entry:

- **Entry, on H1.** Stochastic %K crosses back below 90, and EMA 10 is below EMA 14.
- **Trend and strength, on H4 and on D1.** Both must be a downtrend, and both must pass the strong-trend check. v2.00 asks for that pair on the two timeframes above the entry (H1 and H4 when the entry is M5). The entry is now H1, so the pair above it is H4 and the daily candle. H4 on its own would drop the second confirmation.
- **Stop, on H1.** The same ATR cap (1.5 × spike-aware ATR) and the same 10-bar swing, measured on H1 bars. The bot waits for 60 closed bars on H1, H4, and D1, the same count v2.00 waits for on M5, H1, and H4.
- **No maximum hold.** A trade stays open until the stop, the spike rules, or the H1 stochastic exit (%K at or below 10 on a later closed H1 bar). There is no 45-minute exit on this bot.

All three cards show the demo account balance. The overview counts that balance once and adds each bot’s own open profit for the shared equity. Do not add the card balances together.

The scalper is unchanged: entry on M5, trend on H1 and H4, stop on M5, and a 45-minute maximum hold.

**v2deriv scalper improving** (`crash600-deriv-improving`, magic 26120304) is a third Deriv bot on the same demo account. It is the testbed. It starts when the scalper is enabled, with the same `DERIV_API_TOKEN` and `DERIV_APP_ID`. Leave `DERIV_IMPROVING_BOT_ENABLED` unset for that. Set it to `false` to keep this bot idle. `DERIV_ALLOW_LIVE` stays false, and this bot never buys. Its settings live in `src/deriv/improving.mjs`, so the next change goes there and not into the scalper.

It uses the scalper’s entry (M5), trend (H1 and H4), stop, spike rules, daily caps, and 45-minute maximum hold. The one difference is the stochastic exit: a sell closes when %K has been at or below 10 and the next closed M5 bar turns up. Touching 10 while price is still falling is not an exit. Its trades, daily caps, and open-position check are its own.

**Compare** (`#/compare`) puts the two scalpers side by side: trades, wins and losses, win rate, total and average P&L, average pips, average hold, exit reasons, best and worst trade, and a cumulative P&L chart. Until the improving bot has closed a trade, that side says so.

The Deriv bots do nothing until the host has all three of these:

- `DERIV_API_TOKEN` — a personal access token from a **demo** account
- `DERIV_APP_ID` — the app id of your own Deriv app. A personal access token is rejected without it. There is no public app id, so this bot does not invent one.
- `DERIV_BOT_ENABLED=true`

Leave `DERIV_ALLOW_LIVE` unset or `false`. On startup the bot reads the accounts for that token. A demo account (`account_type: demo`, which is the virtual account) is the only one it will trade. A real account is refused and the dashboard shows **Bot error**. The old `authorize` / `is_virtual` check is the same rule: `is_virtual` of 1 is a demo, anything else is not, and a real account type wins if the two disagree. The trading socket must be the demo socket. The token is not written to the log or the page.

The on/off switch on this bot stops **new** entries. A trade that is already open is still managed and can still close. The green tick means the bot is on and the Deriv connection is up. A red cross means the switch is off, or Deriv refused the account. Amber means it is not connected yet.

The bot remembers the open contract and the day's counters in the database. A restart continues that contract instead of opening a second one. The day's counters reset at midnight in South Africa (Africa/Johannesburg, UTC+2, no daylight saving).

### How a MetaTrader sell becomes a Deriv contract

MetaTrader sells the Crash 600 Index with the minimum lot and a stop at a price. Deriv's options API does not take that order. The closest contract is a **Down multiplier** (`MULTDOWN`) on the Crash 600 symbol returned by `active_symbols` (the usual code is `CRASH600`, and the bot checks the live list rather than assuming it).

| MetaTrader | Deriv |
| --- | --- |
| Sell, minimum lot | `MULTDOWN` at the **minimum stake** and the **lowest multiplier** `contracts_for` allows |
| Stop at a price, capped at 1.5 × spike-aware ATR and placed beyond the 10-bar high | `limit_order.stop_loss` in **account currency**. Loss ≈ stake × multiplier × (stop price − entry spot) / entry spot. If that amount is below Deriv's minimum, the trade is skipped so the stop is not widened past the ATR cap. If it is above Deriv's maximum, it is tightened to that maximum. |
| Close the position (spike, stochastic, 45 minutes, daily cap) | `sell` with `price: 0` (market). For multipliers Deriv ignores that price. |
| Broker stop if the price is touched while the terminal is open | The currency stop stays on Deriv's side, so it can still close the trade if this website is asleep. The other exits run only while the bot is connected. |

The stake is taken from the balance when the contract is bought. Open profit on the dashboard is the contract profit Deriv reports. Equity is the balance plus the current value of the open contract. There is no separate commission line: Deriv's multiplier commission is already inside that profit. There is no partial close and no trailing stop. Trailing is off in the EA as well.

These are the differences that matter:

- The stop is an amount of money, not a price on the index. A fast tick can make the fill a little different from the price used to size it. The bot prices the contract, then sends one corrected price if Deriv's spot moved, and does not send a third.
- A dropped connection does not retry a buy or a sell blindly. It looks at the open contracts first, so a lost reply cannot open a second trade.
- Spike memory needs 100 tick moves before it will count a spike. A restart keeps the open contract and the saved spike count. If that buffer was not saved yet, it fills again before the next spike exit. The stochastic exit, the 45-minute limit, and the daily caps still run.
- Daily profit is closed results plus the open contract's profit. The loss cap is losing closes plus the loss on a losing open trade. Winners do not reduce it. The caps are +$80 and $15, and the day allows 10 entries, same as the EA.
- The bot will not trade a symbol whose name is not Crash, and it will not send `MULTUP` on Crash.

### Keeping the free site awake

Render's free web service sleeps after 15 minutes with no **inbound** traffic. Sleeping stops this bot, because the process is gone. The Deriv price stream is an outbound connection, so those messages do not count as visitors.

Two different things keep it awake:

1. **An outside pinger.** Use a free monitor (UptimeRobot, cron-job.org, or similar) to request `https://your-site.onrender.com/api/health` every 5 to 10 minutes. This is the one that can **wake** a site that has already slept. A sleeping process cannot wake itself.
2. **A self-ping, only while the process is already running.** If Render has set `RENDER_EXTERNAL_URL`, the site requests its own `/api/health` every 8 minutes. That request leaves the service and comes back through Render's proxy, so it counts as a visitor and stops a running copy from going idle. It does not run in local development, and it cannot start a copy that has already shut down. The outside pinger is still required.

The health check is only `{ "ok": true }`. It does not touch the token or the database.

## Change the name or the logo

The words on the site come from one file: `public/brand.json`. Change `name` (for example from `RVT Trading` to your own name) and save. Refresh the site.

The picture is `public/mark.svg`. The browser tab icon is `public/favicon.svg`. Replace those two files with your own picture, keeping the same file names. `public/logo.svg` is a spare full logo with the words drawn in. The site does not use that file for the name, so changing `brand.json` does not change the words inside `logo.svg`.

## Where to put the AI key

The key stays on the computer that runs the website. Do not paste it into the chat box, and do not put it in the bot.

1. Create a key at the xAI site: [https://console.x.ai](https://console.x.ai).
2. On the host, set an environment variable named `AI_API_KEY` to that key.
3. Leave these as they are for Grok (xAI):
   - `AI_BASE_URL` = `https://api.x.ai/v1`
   - `AI_MODEL` = `grok-4` (if the xAI site shows a different model name, use that name)
4. Restart the website. Open chat again. The notice goes away.

To use OpenAI instead, set:

- `AI_API_KEY` to the OpenAI key
- `AI_BASE_URL` to `https://api.openai.com/v1`
- `AI_MODEL` to the model name OpenAI shows you, for example `gpt-4o-mini`

On Render, paste the key into the environment variable named `AI_API_KEY` (see the hosting steps below) and save. Render restarts the site. The key is not written into the pages.

A copy of the variable names is in `.env.example`. On your own computer, copy that file to `.env` and fill in `AI_API_KEY`. Do not send the `.env` file to anyone.

## Run it on a computer you control

You need Node.js 22 or newer.

```bash
npm start
```

Then open `http://127.0.0.1:8787`. With no Turso settings, the database file is created at `data/app.db`.

Check the bot link without MetaTrader, including a mocked Deriv open, manage, and close. This does not place a real trade:

```bash
npm test
```

## Put it on the internet for free

The website runs on Render’s free plan. The trades and your login are stored on Turso’s free database, so they stay put when Render restarts. You do not pay for either one.

The free Render site goes to sleep after about 15 minutes with no visitors. While MetaTrader is open, the bot checks in about every 12 seconds, which keeps the site awake. If you have had MetaTrader closed for a while, the first check can take up to a minute while the site wakes up. The bot keeps its last on/off choice until that check succeeds. It does not stop trading just because the site was asleep.

### 1. Turso database

1. Create a free account at [https://turso.tech](https://turso.tech).
2. Create a database. The name can be `rvt-trading`.
3. Create a token for that database.
4. Copy two things and keep them somewhere safe:
   - the database URL (it starts with `libsql://`)
   - the token

You will paste the URL into `TURSO_DATABASE_URL` and the token into `TURSO_AUTH_TOKEN`.

### 2. GitHub

Render deploys from GitHub. Put this project in a GitHub repository you can open. If it is only on Origin, use GitHub’s website to create a new repository and upload the files, or ask someone to push the `main` branch to GitHub for you.

### 3. Render

1. Create a free account at [https://render.com](https://render.com).
2. In the dashboard, choose **New**, then **Blueprint**.
3. Connect the GitHub repository. Render reads `render.yaml` from it.
4. When it asks for environment variables, paste:
   - `TURSO_DATABASE_URL` = the Turso database URL
   - `TURSO_AUTH_TOKEN` = the Turso token
   - `AI_API_KEY` = your xAI key, or leave it blank until you have one
   - `DERIV_API_TOKEN` and `DERIV_APP_ID` = leave blank until the Deriv bot should run. `DERIV_BOT_ENABLED` stays `false` and `DERIV_ALLOW_LIVE` stays `false`
5. Leave `AI_BASE_URL` as `https://api.x.ai/v1` and `AI_MODEL` as `grok-4` unless you were given different names.
6. `SESSION_SECRET` is filled in by Render. Do not invent one and do not share it.
7. Confirm the deploy. The region in the blueprint is Frankfurt, which is the closest free region to South Africa.
8. Open the `https://` address Render shows. Create your login there.

Copy that `https://` address into the bot's **Website URL**, and add the same address under **Allow WebRequest for listed URL**.

The names of the settings, for whoever is filling in the host, are:

- `TURSO_DATABASE_URL`
- `TURSO_AUTH_TOKEN`
- `AI_API_KEY`
- `AI_BASE_URL`
- `AI_MODEL`
- `SESSION_SECRET`
- `PORT` (Render sets this itself. Do not change it.)
- `DERIV_API_TOKEN` (demo personal access token; leave blank until you want the server bot)
- `DERIV_APP_ID` (your Deriv app id; required with the token; no public default)
- `DERIV_BOT_ENABLED` (`false` until the token is set, then `true`)
- `DERIV_ALLOW_LIVE` (leave `false`)
- `DERIV_LONG_BOT_ENABLED` (optional; leave unset so v2deriv long trader follows `DERIV_BOT_ENABLED`)
- `DERIV_IMPROVING_BOT_ENABLED` (optional; leave unset so v2deriv scalper improving follows `DERIV_BOT_ENABLED`)

## Live charts

Open **Charts** (`#/charts`) after signing in. It shows a candlestick chart for each bot's symbol (M1, M5, M15, H1), refreshed every 4 seconds. A gold full-screen button opens the price chart, and the same kind of button opens the Compare P&L chart. On a phone, swiping over an inline chart scrolls the page. Full screen is where pan, zoom, and pinch work, in portrait or landscape. Close it with the X, the Escape key, or the browser back button. Desktop charts keep mouse pan and zoom as well as the button. Candles come from Deriv's public price socket through `GET /api/chart?bot=<id>&tf=M5`, which needs your login and caches for 3 seconds. No token is used. The chart overlays EMA 10/14/50 and the raw-bar stochastic (10/90 lines), entry arrows and exit results from the trades table, and the open position's entry and stop-loss lines. Bots whose symbol has no free Deriv feed (such as SMASH) show a short note instead. The chart library is lightweight-charts 4.2.3 (Apache 2.0), served from `public/vendor/`.
