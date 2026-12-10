export function downtrend({ n, start, drift, step, epoch0, wick = 0.2 }) {
  const out = [];
  let price = start;
  for (let i = 0; i < n; i += 1) {
    const open = price;
    const close = price + drift;
    const high = Math.max(open, close) + wick;
    const low = Math.min(open, close) - wick * 0.25;
    out.push({
      epoch: epoch0 + i * step,
      open,
      high,
      low,
      close,
    });
    price = close;
  }
  return out;
}

// Force a bar's %K without moving its close, so the EMA path stays put.
// High and low are solved from the close, then expanded just enough to
// contain the open.
export function withStoch(candle, k) {
  const frac = Math.min(0.99, Math.max(0.01, k / 100));
  const open = candle.open;
  const close = candle.close;
  const eps = 0.01;
  let high;
  let low;
  if (frac >= 0.5) {
    high = Math.max(open, close) + eps;
    low = (close - frac * high) / (1 - frac);
  } else {
    low = Math.min(open, close) - eps;
    high = (close - (1 - frac) * low) / frac;
  }
  high = Math.max(high, open, close);
  low = Math.min(low, open, close);
  return { ...candle, high, low };
}
