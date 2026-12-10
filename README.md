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

- **Crash 600 V2.00** — Deriv, Crash 600 Index, magic number 26120301. Its bot id is `crash600`.
- **SMASH V3.00** — Space Markets, SMASH 500/800/1000, magic number 26121101. Its bot id is `smash`.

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

Check the bot link without MetaTrader:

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
