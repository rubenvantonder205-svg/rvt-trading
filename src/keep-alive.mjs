// Render's free plan sleeps after 15 minutes without inbound traffic.
// An outbound Deriv socket does not count. A GET of this service's own
// public URL comes back through Render's proxy, so it counts as inbound
// while the process is running. It cannot wake a process that has already
// stopped. An outside pinger is still required for that.

const BLOCKED_HOSTS = new Set(['localhost', '127.0.0.1', '0.0.0.0', '::1']);

export function keepAliveTarget(baseUrl) {
  if (!baseUrl) return null;
  let url;
  try {
    url = new URL(baseUrl);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (BLOCKED_HOSTS.has(url.hostname)) return null;
  return `${url.origin}/api/health`;
}

export function startKeepAlive(options = {}) {
  const base = options.baseUrl
    || process.env.RENDER_EXTERNAL_URL
    || process.env.PUBLIC_URL
    || '';
  const target = keepAliveTarget(base);
  if (!target) return { stop() {}, target: null };
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const intervalMs = options.intervalMs ?? 8 * 60 * 1000;
  const log = options.log || ((message) => console.log(message));
  log(`Keep-alive: pinging ${target} every ${Math.round(intervalMs / 60000)} min`);
  const ping = () => {
    fetchImpl(target, { method: 'GET' }).catch(() => {});
  };
  const timer = setInterval(ping, intervalMs);
  if (timer.unref) timer.unref();
  return {
    target,
    stop() {
      clearInterval(timer);
    },
  };
}
