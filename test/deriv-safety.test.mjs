import test from 'node:test';
import assert from 'node:assert/strict';
import {
  accountOtpPath,
  assertTradingSocket,
  derivRestUrl,
  isVirtualAccount,
  NON_VIRTUAL_ERROR,
  redactSecrets,
  selectTradingAccount,
} from '../src/deriv/safety.mjs';
import { keepAliveTarget } from '../src/keep-alive.mjs';
import { buildBuy, buildProposal, buildSell } from '../src/deriv/market.mjs';

test('a non-virtual account is refused unless live trading is explicit', () => {
  assert.equal(isVirtualAccount({ is_virtual: 1 }), true);
  assert.equal(isVirtualAccount({ is_virtual: 0 }), false);
  assert.equal(isVirtualAccount({ account_type: 'demo' }), true);
  assert.equal(isVirtualAccount({ account_type: 'real' }), false);
  assert.equal(isVirtualAccount({ account_type: 'real', is_virtual: 1 }), false);

  const real = [{ account_id: 'CR100', account_type: 'real', status: 'active', is_virtual: 0 }];
  const refused = selectTradingAccount(real, { allowLive: false });
  assert.equal(refused.ok, false);
  assert.equal(refused.error, NON_VIRTUAL_ERROR);

  const allowed = selectTradingAccount(real, { allowLive: true });
  assert.equal(allowed.ok, true);
  assert.equal(allowed.virtual, false);

  const mixed = selectTradingAccount([
    { account_id: 'CR100', account_type: 'real', status: 'active' },
    { account_id: 'VRTC100', account_type: 'demo', status: 'active' },
  ], { allowLive: true });
  assert.equal(mixed.account.account_id, 'VRTC100');
  assert.equal(mixed.virtual, true);

  const legacy = selectTradingAccount([
    { account_id: 'VRTC1', is_virtual: 1, status: 'active' },
  ], {});
  assert.equal(legacy.ok, true);

  const socket = assertTradingSocket('wss://api.derivws.com/trading/v1/options/ws/real?otp=secret', { allowLive: false });
  assert.equal(socket.ok, false);
  assert.equal(socket.error, NON_VIRTUAL_ERROR);
  const demo = assertTradingSocket('wss://api.derivws.com/trading/v1/options/ws/demo?otp=secret', { allowLive: false });
  assert.equal(demo.ok, true);
  assert.equal(demo.virtual, true);
  assert.equal(assertTradingSocket('wss://evil.example/trading/v1/options/ws/demo?otp=secret').ok, false);
});

test('tokens are redacted and requests stay on the Deriv host', () => {
  const token = 'super-secret-token';
  assert.equal(redactSecrets(`Bearer ${token} otp=abc`, [token]).includes(token), false);
  assert.equal(redactSecrets(`Bearer ${token} otp=abc`, [token]).includes('otp=abc'), false);
  assert.equal(derivRestUrl('/trading/v1/options/accounts'), 'https://api.derivws.com/trading/v1/options/accounts');
  assert.throws(() => derivRestUrl('https://evil.example/accounts'));
  assert.equal(accountOtpPath('VRTC100'), '/trading/v1/options/accounts/VRTC100/otp');
  assert.throws(() => accountOtpPath('../etc'));
});

test('order payloads are multiplier sells with a numeric price', () => {
  const proposal = buildProposal({
    symbol: 'CRASH600', currency: 'USD', stake: 1, multiplier: 10, stopLoss: 2.5, gen: 1,
  });
  assert.equal(proposal.contract_type, 'MULTDOWN');
  assert.equal(proposal.underlying_symbol, 'CRASH600');
  assert.equal(proposal.limit_order.stop_loss, 2.5);
  assert.equal(Object.hasOwn(proposal, 'symbol'), false);
  assert.equal(Object.hasOwn(proposal, 'authorize'), false);
  assert.equal(Object.hasOwn(proposal, 'loginid'), false);
  const buy = buildBuy('a'.repeat(40), 1, 2);
  assert.equal(typeof buy.price, 'number');
  assert.equal(buy.price, 1);
  const sell = buildSell(99, 'stoch exit');
  assert.equal(sell.sell, 99);
  assert.equal(sell.price, 0);
  assert.equal(typeof sell.price, 'number');
});

test('keep-alive ignores localhost and targets health on a public URL', () => {
  assert.equal(keepAliveTarget('http://127.0.0.1:8787'), null);
  assert.equal(keepAliveTarget(''), null);
  assert.equal(keepAliveTarget('https://rvt-trading.onrender.com'), 'https://rvt-trading.onrender.com/api/health');
});
