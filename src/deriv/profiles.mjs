// Timeframe profiles for the two Deriv Crash 600 bots.
// The scalp profile is v2.00 as it runs today: entry on M5, trend on H1 and H4.
// The long profile keeps those rules and moves them up.
//
// Choice for the long trader: entry on H1, trend and strength on H4 and D1.
// v2.00 requires the two timeframes above the entry to agree (H1 and H4 when
// the entry is M5). The entry moved from M5 to H1, so the pair above it is
// H4 and D1. H4 alone would drop that second confirmation. D1 is the daily
// candle (86,400 seconds).

export const SCALP_PROFILE = Object.freeze({
  key: 'scalp',
  botId: 'crash600-deriv',
  entry: 'M5',
  trends: Object.freeze(['H1', 'H4']),
  stop: 'M5',
  exit: 'M5',
  granularities: Object.freeze(['M5', 'H1', 'H4']),
  tickGranularities: Object.freeze([300, 3600, 14400]),
  // Same closed-bar count the EA waits for before the first entry.
  minBars: 60,
  timeExit: true,
  logLabel: 'deriv bot',
  comment: 'Crash 600 V2 (Deriv)',
  ea: 'Crash 600 V2 (Deriv)',
});

export const LONG_PROFILE = Object.freeze({
  key: 'long',
  botId: 'crash600-deriv-long',
  // Stochastic cross back below 90, and EMA 10 below EMA 14, on the H1 bar.
  entry: 'H1',
  // Both must agree, and both must be a strong trend. See the note above.
  trends: Object.freeze(['H4', 'D1']),
  // ATR cap and 10-bar swing, measured on H1 bars.
  stop: 'H1',
  // Stochastic exit reads the last closed H1 bar. Spike rules stay on ticks.
  exit: 'H1',
  granularities: Object.freeze(['H1', 'H4', 'D1']),
  tickGranularities: Object.freeze([3600, 14400, 86400]),
  // 60 closed bars on H1, H4, and D1. EMA 50 needs 50 of them.
  minBars: 60,
  timeExit: false,
  logLabel: 'v2deriv long trader',
  comment: 'v2deriv long trader',
  ea: 'v2deriv long trader',
});
