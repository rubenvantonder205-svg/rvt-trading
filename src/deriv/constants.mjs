export const DERIV_BOT = Object.freeze({
  id: 'crash600-deriv',
  name: 'v2deriv scalper',
  broker: 'Deriv',
  symbol: 'Crash 600 Index',
  magic: 26120302,
  ea: 'Crash 600 V2 (Deriv)',
});

export const DERIV_LONG_BOT = Object.freeze({
  id: 'crash600-deriv-long',
  name: 'v2deriv long trader',
  broker: 'Deriv',
  symbol: 'Crash 600 Index',
  magic: 26120303,
  ea: 'v2deriv long trader',
});

// Testbed for the next scalper change. Same market and safety as the
// scalper. Its own magic, so its trades never land on the other two.
export const DERIV_IMPROVING_BOT = Object.freeze({
  id: 'crash600-deriv-improving',
  name: 'v2deriv scalper improving',
  broker: 'Deriv',
  symbol: 'Crash 600 Index',
  magic: 26120304,
  ea: 'v2deriv scalper improving',
});

export const DERIV_BOT_IDS = Object.freeze([
  DERIV_BOT.id,
  DERIV_LONG_BOT.id,
  DERIV_IMPROVING_BOT.id,
]);

export function isDerivBotId(id) {
  return DERIV_BOT_IDS.includes(id);
}
