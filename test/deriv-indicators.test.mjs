import test from 'node:test';
import assert from 'node:assert/strict';
import { ema, spikeAwareAtr, stochasticK, wilderAtr } from '../src/deriv/indicators.mjs';
import { computeStop } from '../src/deriv/strategy.mjs';

test('EMA seeds with an SMA and then uses the standard multiplier', () => {
  const series = ema([1, 2, 3, 4, 5], 3);
  assert.equal(series[0], null);
  assert.equal(series[1], null);
  assert.equal(series[2], 2);
  assert.equal(series[3], 3);
  assert.equal(series[4], 4);
});

test('stochastic 1/1/1 is the raw bar position', () => {
  const k = stochasticK([
    { high: 10, low: 0, close: 9 },
    { high: 5, low: 5, close: 5 },
  ], 1);
  assert.equal(k[0], 90);
  assert.equal(k[1], 0);
});

test('Wilder ATR smooths true range', () => {
  const candles = [
    { high: 10, low: 9, close: 10 },
    { high: 12, low: 9, close: 11 },
    { high: 11, low: 10, close: 10.5 },
  ];
  const atr = wilderAtr(candles, 2);
  assert.equal(atr[0], null);
  assert.equal(atr[1], null);
  assert.equal(atr[2], 2);
});

test('spike-aware ATR ignores Crash down-spikes', () => {
  const candles = [
    { open: 10, high: 10, low: 9, close: 10 },
    { open: 10, high: 12, low: 9, close: 11 },
    { open: 11, high: 14, low: 8, close: 10 },
  ];
  assert.equal(spikeAwareAtr(candles, 2, 'sell'), 3);
});

test('sell stop sits beyond the 10-bar high and is capped at 1.5 ATR', () => {
  const flat = [];
  for (let i = 0; i < 12; i += 1) {
    flat.push({ open: 100, high: 101, low: 99, close: 100 });
  }
  const capped = computeStop(flat, 'sell', 100, {
    slAtrPeriod: 2,
    slAtrMult: 1.5,
    slUseSwing: true,
    slSwingBars: 10,
    slSwingBufferAtr: 0.1,
  });
  assert.ok(capped);
  assert.ok(capped.sl <= 100 + 1.5 * capped.atr + 1e-9);
  assert.ok(capped.sl > 100);

  const wide = flat.map((bar, index) => (index === flat.length - 1
    ? { ...bar, high: 130 }
    : bar));
  const atCap = computeStop(wide, 'sell', 100, {
    slAtrPeriod: 2,
    slAtrMult: 1.5,
    slUseSwing: true,
    slSwingBars: 10,
    slSwingBufferAtr: 0.1,
  });
  assert.ok(Math.abs(atCap.sl - (100 + 1.5 * atCap.atr)) < 1e-9);
});
