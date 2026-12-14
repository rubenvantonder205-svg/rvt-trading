// Symbol discovery and multiplier order shaping.
// Request shapes were checked against the live Deriv schemas for
// active_symbols, contracts_for, proposal, buy, sell, ticks, ticks_history,
// balance, portfolio, proposal_open_contract, and ping.
// https://developers.deriv.com/llms/proposal.md
// https://developers.deriv.com/llms/buy.md
// https://developers.deriv.com/llms/sell.md

import { clampStopLoss, computeStop, stopLossCurrency } from './strategy.mjs';

export const GRANULARITY = Object.freeze({ M5: 300, H1: 3600, H4: 14400, D1: 86400 });
export const CANDLE_COUNT = 250;

export function resolveCrash600(symbols) {
  const list = Array.isArray(symbols) ? symbols : [];
  const matches = list.filter((row) => {
    const code = String(row?.underlying_symbol || '');
    const name = String(row?.underlying_symbol_name || '');
    const codeOk = /^crash_?600$/i.test(code);
    const nameOk = /crash/i.test(name) && /600/.test(name);
    return codeOk || nameOk;
  });
  if (!matches.length) return null;
  return matches.find((row) => /crash 600 index/i.test(row.underlying_symbol_name || ''))
    || matches.find((row) => String(row.underlying_symbol).toUpperCase() === 'CRASH600')
    || matches[0];
}

export function multiplierTerms(available, contractType = 'MULTDOWN') {
  const rows = (Array.isArray(available) ? available : []).filter((row) => row && row.contract_type === contractType);
  if (!rows.length) return null;
  const multipliers = rows.flatMap((row) => (Array.isArray(row.multiplier_range) ? row.multiplier_range : []))
    .map(Number)
    .filter((n) => Number.isFinite(n) && n > 0);
  if (!multipliers.length) return null;
  const stakes = rows.map((row) => Number(row.min_stake)).filter((n) => Number.isFinite(n) && n > 0);
  const defaults = rows.map((row) => Number(row.default_stake)).filter((n) => Number.isFinite(n) && n > 0);
  return {
    multiplier: Math.min(...multipliers),
    minStake: stakes.length ? Math.min(...stakes) : null,
    defaultStake: defaults.length ? Math.min(...defaults) : null,
  };
}

// The minimum stake is the broker minimum from contracts_for, replaced by the
// proposal's validation minimum when that is present.
export function chooseStake(terms, validationMin) {
  const vmin = Number(validationMin);
  if (Number.isFinite(vmin) && vmin > 0) return vmin;
  if (terms?.minStake > 0) return terms.minStake;
  if (terms?.defaultStake > 0) return terms.defaultStake;
  return null;
}

export function buildProposal({
  symbol,
  currency,
  stake,
  multiplier,
  stopLoss,
  gen,
}) {
  const payload = {
    proposal: 1,
    amount: stake,
    basis: 'stake',
    contract_type: 'MULTDOWN',
    currency,
    underlying_symbol: symbol,
    multiplier,
    passthrough: { gen },
  };
  if (stopLoss > 0) payload.limit_order = { stop_loss: stopLoss };
  return payload;
}

export function buildBuy(proposalId, price, gen) {
  return {
    buy: String(proposalId),
    price: Number(price),
    passthrough: { gen },
  };
}

export function buildSell(contractId, reason) {
  return {
    sell: Number(contractId),
    price: 0,
    passthrough: { reason },
  };
}

export function candleHistoryRequest(symbol, granularity) {
  return {
    ticks_history: symbol,
    end: 'latest',
    style: 'candles',
    granularity,
    count: CANDLE_COUNT,
    subscribe: 1,
    passthrough: { stream: 'candles', granularity },
  };
}

export function tickRequest(symbol) {
  return {
    ticks: symbol,
    subscribe: 1,
    passthrough: { stream: 'ticks' },
  };
}

export function stopForQuote({ side, entry, candles, stake, multiplier, limits, cfg }) {
  const stop = computeStop(candles, side, entry, cfg);
  if (!stop) return { ok: false, reason: 'no stop' };
  const amount = stopLossCurrency({ side, entry, slPrice: stop.sl, stake, multiplier });
  const clamped = clampStopLoss(amount, limits);
  if (!clamped.ok) return { ok: false, reason: clamped.reason };
  return {
    ok: true,
    sl: stop.sl,
    atr: stop.atr,
    distance: stop.distance,
    stopLoss: clamped.amount,
    clamped: clamped.clamped,
  };
}
