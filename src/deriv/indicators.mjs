// Indicator math matching Crash 600 V2.00 Web.mq5.
// EMA: MT5 iMA, MODE_EMA, PRICE_CLOSE, shift 0.
// Stochastic: K=1, D=1, slowing=1, STO_LOWHIGH, MODE_SMA. With those periods
// %K is the raw bar stochastic and %D is unused.
// Trend ATR: MT5 iATR (Wilder). The stop uses the EA's spike-aware average,
// which is not Wilder ATR.

export function ema(values, period) {
  const out = new Array(values.length).fill(null);
  const p = Math.floor(period);
  if (p < 1 || values.length < p) return out;
  const k = 2 / (p + 1);
  let sum = 0;
  for (let i = 0; i < p; i += 1) sum += values[i];
  let prev = sum / p;
  out[p - 1] = prev;
  for (let i = p; i < values.length; i += 1) {
    prev = values[i] * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

// %K for each candle. Period 1 is (close-low)/(high-low)*100 of that bar.
// A zero range matches the EA's empty-buffer failure by yielding 0, so a
// doji does not look like an extreme.
export function stochasticK(candles, period = 1) {
  const out = new Array(candles.length).fill(null);
  const p = Math.max(1, Math.floor(period));
  for (let i = p - 1; i < candles.length; i += 1) {
    let high = -Infinity;
    let low = Infinity;
    for (let j = i - p + 1; j <= i; j += 1) {
      high = Math.max(high, candles[j].high);
      low = Math.min(low, candles[j].low);
    }
    const range = high - low;
    out[i] = range === 0 ? 0 : (100 * (candles[i].close - low)) / range;
  }
  return out;
}

export function wilderAtr(candles, period = 14) {
  const out = new Array(candles.length).fill(null);
  const p = Math.max(1, Math.floor(period));
  if (candles.length < p + 1) return out;
  const trs = [];
  for (let i = 1; i < candles.length; i += 1) {
    const prev = candles[i - 1].close;
    trs.push(Math.max(
      candles[i].high - candles[i].low,
      Math.abs(candles[i].high - prev),
      Math.abs(candles[i].low - prev),
    ));
  }
  let sum = 0;
  for (let i = 0; i < p; i += 1) sum += trs[i];
  let atr = sum / p;
  out[p] = atr;
  for (let i = p; i < trs.length; i += 1) {
    atr = (atr * (p - 1) + trs[i]) / p;
    out[i + 1] = atr;
  }
  return out;
}

// Spike-aware ATR from the EA. `candles` are closed bars, oldest first.
// Buy (Boom): downside only, so an up-spike does not widen the stop.
// Sell (Crash): upside only, so a down-spike does not widen the stop.
export function spikeAwareAtr(candles, period, side) {
  const p = Math.max(1, Math.floor(period));
  if (!candles || candles.length < p + 1) return null;
  const end = candles.length - 1;
  let sum = 0;
  for (let i = 0; i < p; i += 1) {
    const bar = candles[end - i];
    const prev = candles[end - i - 1].close;
    let tr;
    if (side === 'buy') tr = Math.max(bar.open, bar.close, prev) - bar.low;
    else tr = bar.high - Math.min(bar.open, bar.close, prev);
    if (tr < 0) tr = 0;
    sum += tr;
  }
  const atr = sum / p;
  return atr > 0 ? atr : null;
}
