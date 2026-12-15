// v2deriv scalper improving. Same entry, trend, stop, and spike rules as the
// scalper. Only the exit differs, and only this bot reads these overrides.
// Change this file to try the next idea. Leave DEFAULTS and SCALP_PROFILE alone.

import { SCALP_PROFILE } from './profiles.mjs';
import { DEFAULTS } from './strategy.mjs';

export const IMPROVING_DEFAULTS = Object.freeze({
  ...DEFAULTS,
  // Close a sell when %K was at or below 10 and the next closed bar turns up.
  // Touching 10 during the drop is not an exit. The 45-minute cap, the stop,
  // and the spike rules stay as they are on the scalper.
  stochExitMode: 'confirmed-turn',
});

export const IMPROVING_PROFILE = Object.freeze({
  ...SCALP_PROFILE,
  key: 'improving',
  botId: 'crash600-deriv-improving',
  logLabel: 'v2deriv scalper improving',
  comment: 'v2deriv scalper improving',
  ea: 'v2deriv scalper improving',
});
