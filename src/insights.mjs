// Win stats, readable exit reasons, exit breakdown and the "closed too soon?"
// calculation. Pure functions over the trades table rows (bot_id, net,
// exit_reason, open/close price and time). Nothing here talks to a broker.

import { DERIV_IMPROVING_BOT, DERIV_LONG_BOT, isDerivBotId } from './deriv/constants.mjs';
import { jhbDate } from './stats.mjs';
import { pipsCaught } from './pips.mjs';

export const FOLLOW_WINDOW_SEC = 45 * 60;
export const TOO_SOON_MIN_PIPS = 5;

function finite(value) {
  if (value == null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function round2(value) {
  const r = Math.round(value * 100) / 100;
  return Object.is(r, -0) ? 0 : r;
}

function rate(part, whole) {
  return whole ? Math.round((part / whole) * 10000) / 10000 : null;
}

// A win is net > 0, a loss is net < 0, anything else is breakeven.
export function classify(net) {
  const n = finite(net) ?? 0;
  if (n > 0) return 'win';
  if (n < 0) return 'loss';
  return 'breakeven';
}

export function formatHold(sec) {
  if (sec == null || !Number.isFinite(sec)) return '—';
  const s = Math.max(0, Math.round(sec));
  if (s < 90) return s + 's';
  if (s < 5400) return Math.floor(s / 60) + 'm ' + (s % 60) + 's';
  return Math.floor(s / 3600) + 'h ' + Math.floor((s % 3600) / 60) + 'm';
}

function tradeBrief(row) {
  return {
    dealTicket: row.deal_ticket,
    botId: row.bot_id || '',
    side: row.side,
    net: round2(finite(row.net) ?? 0),
    closeTime: row.close_time,
    pips: pipsCaught(row.side, row.open_price, row.close_price),
  };
}

// rows: trades table rows. Returns counts, rates and averages.
export function summarize(rows) {
  const list = Array.isArray(rows) ? rows : [];
  let wins = 0; let losses = 0; let breakeven = 0;
  let grossProfit = 0; let grossLoss = 0; let net = 0;
  let holdSum = 0; let holdN = 0;
  let best = null; let worst = null;
  for (const row of list) {
    const value = finite(row.net) ?? 0;
    net += value;
    const kind = classify(value);
    if (kind === 'win') { wins += 1; grossProfit += value; }
    else if (kind === 'loss') { losses += 1; grossLoss += value; }
    else breakeven += 1;
    const hold = finite(row.duration_sec);
    if (hold != null && hold >= 0) { holdSum += hold; holdN += 1; }
    if (!best || value > best.net) best = { row, net: value };
    if (!worst || value < worst.net) worst = { row, net: value };
  }
  const trades = list.length;
  const profitFactor = grossLoss < 0 ? Math.round((grossProfit / -grossLoss) * 100) / 100 : null;
  const avgHoldSec = holdN ? Math.round(holdSum / holdN) : null;
  return {
    trades,
    wins,
    losses,
    breakeven,
    winRate: rate(wins, trades),
    avgWin: wins ? round2(grossProfit / wins) : null,
    avgLoss: losses ? round2(grossLoss / losses) : null,
    grossProfit: round2(grossProfit),
    grossLoss: round2(grossLoss),
    net: round2(net),
    profitFactor,
    profitFactorInfinite: grossLoss === 0 && grossProfit > 0,
    avgHoldSec,
    avgHoldLabel: formatHold(avgHoldSec),
    best: best && trades ? tradeBrief(best.row) : null,
    worst: worst && trades ? tradeBrief(worst.row) : null,
  };
}

// Today is the South African calendar day of the close time.
export function statsFor(rows, now = Date.now()) {
  const list = Array.isArray(rows) ? rows : [];
  const today = jhbDate(new Date(now));
  return {
    today: summarize(list.filter((row) => row.close_time && jhbDate(row.close_time) === today)),
    all: summarize(list),
  };
}

// Stats for each bot plus every bot together.
export function statsByBot(bots, rows, now = Date.now()) {
  const out = { all: statsFor(rows, now), bots: {} };
  for (const bot of bots) out.bots[bot.id] = statsFor(rows.filter((row) => row.bot_id === bot.id), now);
  return out;
}

// ---- Exit reasons in plain words --------------------------------------

const DERIV_REASONS = {
  'stoch exit': ['Stochastic exit: momentum turned', 'The M5 stochastic %K on the last closed bar fell to 10 or below, so the bot closed the sell.'],
  'in-profit spike at stoch exit': ['Spike exit: in profit at the stochastic exit zone', 'A Crash spike hit while the trade was in profit and the stochastic was at its exit level.'],
  'spike with fading stoch': ['Spike exit: 2+ spikes and the stochastic fading', 'At least two spikes against the trade while the stochastic was turning, so the bot got out.'],
  'hard spike cap': ['Spike exit: 5 spikes against the trade', 'The bot closes after 5 spikes against the sell, whatever the stochastic says.'],
  'max hold': ['Max hold: open for 45 minutes', 'The bot never keeps a trade longer than 45 minutes.'],
  'stop loss': ['Stop loss hit', 'Price rose to the stop placed above the swing high.'],
  'manual close': ['Closed by hand from the website', 'You pressed Close on the website.'],
  'daily loss cap': ['Daily loss cap reached', 'Losses for the day hit the cap, so the bot closed the trade and stopped until South African midnight.'],
  'daily loss cap (net)': ['Daily net loss cap reached', 'The day was down by the cap, so the bot closed the trade and stopped until South African midnight.'],
  'daily profit cap': ['Daily profit cap reached', 'The day hit the profit target, so the bot closed the trade and stopped until South African midnight.'],
};

const MT5_REASONS = {
  'stop loss': ['Stop loss hit', 'The broker closed the trade at its stop loss.'],
  'take profit': ['Take profit hit', 'The broker closed the trade at its take profit.'],
  'stop out': ['Margin stop-out', 'The broker closed the trade because margin ran too low.'],
  expert: ['Closed by the EA (rule not recorded)', 'The EA closed it from code (its stochastic, spike, max-hold or cap rules). MetaTrader does not say which rule.'],
  client: ['Closed by hand in MetaTrader (desktop)', 'You closed it in the desktop terminal.'],
  mobile: ['Closed by hand on the MetaTrader phone app', 'You closed it in the mobile app.'],
  web: ['Closed by hand in MetaTrader web', 'You closed it in the web terminal.'],
  rollover: ['Closed at contract rollover', 'The broker closed it when the contract rolled over.'],
  margin: ['Closed by the broker (margin)', 'The broker closed it for a margin reason.'],
  split: ['Closed by a broker split', 'The broker closed it for a split.'],
  other: ['Closed by the broker (other)', 'MetaTrader reported "other" as the reason.'],
};

// The Deriv bot records 'expert' when a contract ended and the bot had not
// asked to close it (src/deriv/session.mjs: recordClose fallback in onOpen and
// onSell). A loss that way is Deriv's own stop-loss limit closing the contract.
export function exitReasonInfo(rawReason, { botId = '', net = null } = {}) {
  const raw = String(rawReason || '').trim();
  const key = raw.toLowerCase();
  const deriv = isDerivBotId(botId);
  const long = botId === DERIV_LONG_BOT.id;
  const improving = botId === DERIV_IMPROVING_BOT.id;
  if (long && key === 'stoch exit') {
    return {
      key,
      raw,
      label: 'Stochastic exit: momentum turned on H1',
      detail: 'The H1 stochastic %K on the last closed bar fell to 10 or below, so the bot closed the sell. This bot has no time limit on a trade.',
    };
  }
  if (long && key === 'max hold') {
    return {
      key,
      raw,
      label: 'Closed by a time rule',
      detail: 'v2deriv long trader does not close a trade because of how long it has been open.',
    };
  }
  if (improving && key === 'stoch exit') {
    return {
      key,
      raw,
      label: 'Stochastic exit: %K turned up from oversold',
      detail: 'The M5 stochastic %K had been at 10 or below, and the next closed bar turned up, so the bot closed the sell. Touching 10 while price is still falling is not an exit on this bot. The 45-minute limit is unchanged.',
    };
  }
  if (!raw || key === 'not reported') {
    return { key: 'unknown', raw, label: 'Closed by the bot (rule not recorded)', detail: 'No exit reason was saved with this trade.' };
  }
  if (deriv && key === 'expert') {
    if ((finite(net) ?? 0) < 0) {
      return {
        key: 'deriv-expert-loss',
        raw,
        label: 'Stop loss, closed by Deriv (rule not recorded)',
        detail: 'The bot did not ask to close this trade. It ended in a loss, which fits Deriv closing it at the stop-loss the bot placed. The bot saved it as "expert" because it had no close request of its own.',
      };
    }
    return {
      key: 'deriv-expert',
      raw,
      label: 'Closed without a bot rule (rule not recorded)',
      detail: 'The contract ended without the bot asking to close it, for example closed on Deriv directly, or the server restarted while the bot was closing it.',
    };
  }
  const table = deriv ? DERIV_REASONS : MT5_REASONS;
  const hit = table[key] || DERIV_REASONS[key] || MT5_REASONS[key];
  if (hit) return { key, raw, label: hit[0], detail: hit[1] };
  return { key: 'unknown', raw, label: 'Closed by the bot (rule not recorded)', detail: 'The saved reason "' + raw.slice(0, 60) + '" is not one the site knows.' };
}

export function breakdownByReason(rows) {
  const groups = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    const info = exitReasonInfo(row.exit_reason, { botId: row.bot_id, net: row.net });
    const key = info.label;
    if (!groups.has(key)) groups.set(key, { label: info.label, detail: info.detail, rows: [] });
    groups.get(key).rows.push(row);
  }
  return Array.from(groups.values()).map((g) => {
    const s = summarize(g.rows);
    return { label: g.label, detail: g.detail, count: s.trades, wins: s.wins, losses: s.losses, winRate: s.winRate, net: s.net };
  }).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}

// ---- Rejected signals in plain words -----------------------------------

const REJECT_TEXT = {
  'switch off': 'The New trades switch is off.',
  'day stopped': 'A daily cap was hit earlier, so no new trades today.',
  'trade cap': 'The 10-trades-a-day limit was reached.',
  'position open': 'A trade is already open.',
  symbol: 'This symbol is not a Crash or Boom index.',
  trend: 'H1 and H4 trends do not agree.',
  'strong trend': 'The H1/H4 trend is not strong enough.',
  'crash sell only': 'Trend is up, and the bot only sells Crash.',
  'boom buy only': 'Trend is down, and the bot only buys Boom.',
  stoch: 'The stochastic did not give an entry.',
  alignment: 'The entry bar was not lined up with the trend.',
  'entry cross': 'No stochastic cross-back.',
  'direction blocked': 'The direction is blocked (never buy Crash).',
  'daily loss cap': 'The daily loss cap was reached.',
  'daily profit cap': 'The daily profit cap was reached.',
  'daily loss cap (net)': 'The daily net loss cap was reached.',
  'bot error': 'The bot has an error, so it did not trade.',
  'not enough bars': 'Not enough candle history yet.',
  'no stake': 'Deriv gave no minimum stake.',
};

export function rejectionText(reason, botId = '') {
  const key = String(reason || '').trim();
  if (botId === 'crash600-deriv-long') {
    if (key === 'trend') return 'H4 and D1 trends do not agree.';
    if (key === 'strong trend') return 'The H4/D1 trend is not strong enough.';
    if (key === 'stoch') return 'The H1 stochastic did not cross back below 90.';
    if (key === 'alignment') return 'On H1, EMA 10 was not below EMA 14.';
  }
  if (REJECT_TEXT[key]) return REJECT_TEXT[key];
  if (key.startsWith('stop:')) return 'The stop-loss could not be placed (' + key.slice(5).trim() + ').';
  return key ? 'Not traded: ' + key : 'Not traded.';
}

// ---- "Closed too soon?" ------------------------------------------------

// candles: [{time, open, high, low, close}] after the close (ascending).
// Favourable move for a sell is price going down; for a buy, up.
export function tooSoon({ side, closePrice, candles, windowComplete = true }) {
  const exit = finite(closePrice);
  const list = Array.isArray(candles) ? candles : [];
  if (exit == null || exit <= 0 || !list.length) {
    return { verdict: 'unknown', label: '—', missedPips: null, reversedPips: null, endPips: null, complete: windowComplete };
  }
  const dir = String(side).toLowerCase() === 'buy' ? 1 : -1;
  let best = 0; let worst = 0;
  for (const c of list) {
    const hi = finite(c.high); const lo = finite(c.low);
    if (hi == null || lo == null) continue;
    const up = dir === 1 ? hi - exit : exit - lo; // furthest move in favour
    const down = dir === 1 ? exit - lo : hi - exit; // furthest move against
    if (up > best) best = up;
    if (down > worst) worst = down;
  }
  const lastClose = finite(list[list.length - 1].close);
  const endPips = lastClose == null ? null : Math.round((lastClose - exit) * dir * 1000) / 1000;
  const missed = Math.round(best * 100) / 100;
  const reversed = Math.round(worst * 100) / 100;
  let verdict;
  let label;
  if (missed >= TOO_SOON_MIN_PIPS && (endPips ?? 0) > 0) {
    verdict = 'too_soon';
    label = 'Closed too soon? Missed +' + missed.toFixed(2) + ' pips';
  } else if (reversed > missed && reversed >= TOO_SOON_MIN_PIPS) {
    verdict = 'good_exit';
    label = 'Good exit: price reversed ' + reversed.toFixed(2) + ' pips against it';
  } else if (missed >= TOO_SOON_MIN_PIPS) {
    verdict = 'mixed';
    label = 'Went +' + missed.toFixed(2) + ' pips your way, then came back';
  } else {
    verdict = 'flat';
    label = 'Price barely moved after the exit';
  }
  return { verdict, label, missedPips: missed, reversedPips: reversed, endPips, complete: windowComplete };
}
