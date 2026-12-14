// One definition of "pips caught" for the whole site (dashboard, charts, history).
//
// Pips = the price move in the trade's favour, in the instrument's price points:
//   sell: open price - current (or close) price
//   buy:  current (or close) price - open price
// Positive means the trade is in profit on price, negative means against it.
// For the Crash / Boom / SMASH indices, 1 pip here = 1.00 of the index price.

export const PIPS_TOOLTIP = "Pips = price move in the trade's favour, in index points (1 pip = 1.00 of price). Sell: open price − current/close price. Buy: current/close price − open price.";

function finite(value) {
  if (value == null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function round3(value) {
  const r = Math.round(value * 1000) / 1000;
  return Object.is(r, -0) ? 0 : r;
}

export function pipsCaught(side, openPrice, exitPrice) {
  const open = finite(openPrice);
  const exit = finite(exitPrice);
  if (open == null || exit == null || open === 0 || exit === 0) return null;
  const dir = String(side || '').toLowerCase() === 'buy' ? 1 : -1;
  return round3((exit - open) * dir);
}
