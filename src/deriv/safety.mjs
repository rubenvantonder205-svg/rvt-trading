// Account safety for the server-side Deriv bot.
// The New API has no WebSocket `authorize` call. A demo account
// (account_type "demo", socket path /ws/demo) is the virtual account.
// is_virtual is honoured if a payload still carries it. Anything that is
// not clearly virtual is refused unless live trading was explicitly enabled.

export const NON_VIRTUAL_ERROR = 'This Deriv account is not a virtual (demo) account. Trading is refused. Set DERIV_ALLOW_LIVE=true only to allow a real account.';

export function isVirtualAccount(account) {
  if (!account || typeof account !== 'object') return false;
  if (account.account_type === 'real') return false;
  if (account.account_type === 'demo') return true;
  if (account.is_virtual === 1 || account.is_virtual === true) return true;
  return false;
}

export function selectTradingAccount(accounts, { allowLive = false, accountId = '' } = {}) {
  const list = Array.isArray(accounts) ? accounts : [];
  const active = list.filter((row) => row && row.account_id && row.status !== 'inactive');
  const pool = accountId ? active.filter((row) => String(row.account_id) === String(accountId)) : active;
  const virtual = pool.find((row) => isVirtualAccount(row));
  if (virtual) return { ok: true, account: virtual, virtual: true };
  const real = pool.find((row) => row.account_type === 'real' || row.is_virtual === 0 || row.is_virtual === false);
  if (real && allowLive) return { ok: true, account: real, virtual: false };
  if (real || pool.some((row) => !isVirtualAccount(row) && (row.account_type || row.is_virtual != null))) {
    return { ok: false, error: NON_VIRTUAL_ERROR };
  }
  return { ok: false, error: 'No Deriv options account was found for this token.' };
}

const DEMO_PATH = '/trading/v1/options/ws/demo';
const REAL_PATH = '/trading/v1/options/ws/real';

export function assertTradingSocket(urlString, { allowLive = false } = {}) {
  let url;
  try {
    url = new URL(urlString);
  } catch {
    return { ok: false, error: 'Deriv did not return a usable connection.' };
  }
  if (url.protocol !== 'wss:' || url.hostname !== 'api.derivws.com') {
    return { ok: false, error: 'Deriv did not return a usable connection.' };
  }
  const demo = url.pathname === DEMO_PATH;
  const real = url.pathname === REAL_PATH;
  if (!demo && !real) return { ok: false, error: 'Deriv did not return a usable connection.' };
  if (!url.searchParams.get('otp')) return { ok: false, error: 'Deriv did not return a usable connection.' };
  if (real && !allowLive) return { ok: false, error: NON_VIRTUAL_ERROR };
  return { ok: true, virtual: demo };
}

export function redactSecrets(text, secrets = []) {
  let out = String(text ?? '');
  out = out.replace(/otp=[^&\s]+/gi, 'otp=redacted');
  out = out.replace(/Bearer\s+\S+/gi, 'Bearer redacted');
  for (const secret of secrets) {
    const value = String(secret || '');
    if (value.length >= 4) out = out.split(value).join('redacted');
  }
  return out;
}

export function envFlag(name, fallback = false) {
  const raw = process.env[name];
  if (raw == null || String(raw).trim() === '') return fallback;
  return /^(1|true|yes|on)$/i.test(String(raw).trim());
}

const ACCOUNT_ID = /^[A-Za-z0-9_-]{1,64}$/;

export function derivRestUrl(path) {
  if (typeof path !== 'string' || !path.startsWith('/') || path.includes('://') || path.includes('..')) {
    throw new Error('Refusing a non-Deriv request path.');
  }
  return `https://api.derivws.com${path}`;
}

export function accountOtpPath(accountId) {
  if (!ACCOUNT_ID.test(String(accountId || ''))) throw new Error('Refusing an unexpected account id.');
  return `/trading/v1/options/accounts/${accountId}/otp`;
}
