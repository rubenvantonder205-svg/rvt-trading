// Candle book. History and OHLC updates come from ticks_history.
// The response schema's msg_type includes "ohlc" but does not declare an
// `ohlc` property, so a live update is accepted only when it carries
// open/high/low/close/epoch as numbers (or numeric strings). Ticks fill a
// forming bar when that update has not arrived yet. Indicators read closed
// bars only: epoch strictly before the current bucket.

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

// Live OHLC updates carry epoch = time of the latest tick (mid-bar) and
// open_time = the candle start. Key every candle by its start, so updates to
// the current bar replace it in place. History candles have epoch = start and
// no open_time. Without open_time, floor epoch to the timeframe.
export function candleStart(raw, granularity, epochFallback) {
  const openTime = num(raw?.open_time);
  const base = openTime != null ? openTime : num(raw?.epoch ?? epochFallback);
  if (base == null) return null;
  const g = Number(granularity);
  return Number.isFinite(g) && g > 0 ? bucketEpoch(base, g) : base;
}

export function normaliseCandle(raw, epochFallback, granularity) {
  if (!raw || typeof raw !== 'object') return null;
  const epoch = granularity ? candleStart(raw, granularity, epochFallback) : num(raw.epoch ?? raw.open_time ?? epochFallback);
  const open = num(raw.open);
  const high = num(raw.high);
  const low = num(raw.low);
  const close = num(raw.close);
  if (epoch == null || open == null || high == null || low == null || close == null) return null;
  if (epoch < 0 || high < low) return null;
  return { epoch, open, high, low, close };
}

export function bucketEpoch(epochSec, granularity) {
  return Math.floor(epochSec / granularity) * granularity;
}

export function createBook(granularities) {
  const map = new Map();
  const tickGranularities = Array.isArray(granularities) && granularities.length
    ? granularities.slice()
    : [300, 3600, 14400];

  function list(granularity) {
    return map.get(granularity) || [];
  }

  function write(granularity, candles) {
    const sorted = candles.slice().sort((a, b) => a.epoch - b.epoch);
    const deduped = [];
    for (const candle of sorted) {
      if (deduped.length && deduped[deduped.length - 1].epoch === candle.epoch) {
        deduped[deduped.length - 1] = candle;
      } else {
        deduped.push(candle);
      }
    }
    if (deduped.length > 400) deduped.splice(0, deduped.length - 400);
    map.set(granularity, deduped);
  }

  return {
    reset() {
      map.clear();
    },
    replace(granularity, candles, source = 'server') {
      const normalised = [];
      for (const raw of candles || []) {
        const candle = normaliseCandle(raw, undefined, granularity);
        if (candle) normalised.push({ ...candle, source });
      }
      write(granularity, normalised);
    },
    upsert(granularity, raw, source = 'server') {
      const candle = normaliseCandle(raw, undefined, granularity);
      if (!candle) return false;
      const next = list(granularity).slice();
      const idx = next.findIndex((row) => row.epoch === candle.epoch);
      const row = { ...candle, source };
      if (idx >= 0) {
        if (source === 'tick' && next[idx].source === 'server') return false;
        next[idx] = row;
      } else {
        next.push(row);
      }
      write(granularity, next);
      return true;
    },
    onTick(quote, epochSec) {
      const price = num(quote);
      const epoch = num(epochSec);
      if (!(price > 0) || epoch == null) return;
      for (const granularity of tickGranularities) {
        const bucket = bucketEpoch(epoch, granularity);
        const existing = list(granularity).find((row) => row.epoch === bucket);
        if (existing?.source === 'server') continue;
        if (!existing) {
          this.upsert(granularity, { epoch: bucket, open: price, high: price, low: price, close: price }, 'tick');
        } else {
          this.upsert(granularity, {
            epoch: bucket,
            open: existing.open,
            high: Math.max(existing.high, price),
            low: Math.min(existing.low, price),
            close: price,
          }, 'tick');
        }
      }
    },
    closed(granularity, nowSec) {
      const bucket = bucketEpoch(nowSec, granularity);
      return list(granularity).filter((row) => row.epoch < bucket);
    },
    has(granularity) {
      return list(granularity).length > 0;
    },
  };
}
