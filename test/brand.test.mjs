import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from '../src/server.mjs';

const pub = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const kb = (file) => fs.statSync(path.join(pub, file)).size / 1024;

test('brand images are optimised for the web', () => {
  assert.ok(kb('brand/background.webp') <= 300, 'background <= 300 KB');
  for (const f of ['brand/loading-monogram.webp', 'brand/header-crest.webp', 'brand/deriv-bot-badge.webp', 'apple-touch-icon.png', 'icon-192.png', 'favicon.ico', 'favicon-32.png']) {
    assert.ok(kb(f) <= 100, f + ' <= 100 KB');
  }
});

test('the page uses the brand: splash monogram, crest in the header, favicons, no old canvas', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brand-'));
  const running = await startServer({ dataDir, host: '127.0.0.1', port: 0 });
  const base = 'http://127.0.0.1:' + running.port;
  try {
    const home = await (await fetch(base + '/')).text();
    assert.match(home, /id="loader"[\s\S]*\/brand\/loading-monogram\.webp/);
    assert.match(home, /class="brand"[\s\S]*\/brand\/header-crest\.webp/);
    assert.match(home, /rel="icon" href="\/favicon\.ico"/);
    assert.match(home, /apple-touch-icon/);
    assert.ok(!home.includes('id="bg-chart"'));
    for (const f of ['/brand/background.webp', '/brand/loading-monogram.webp', '/brand/header-crest.webp', '/brand/deriv-bot-badge.webp', '/favicon.ico', '/favicon-32.png', '/apple-touch-icon.png']) {
      const res = await fetch(base + f);
      assert.equal(res.status, 200, f);
      assert.match(res.headers.get('cache-control') || '', /max-age/, f + ' is cacheable');
      assert.ok((await res.arrayBuffer()).byteLength > 500, f);
    }
    const css = await (await fetch(base + '/styles.css')).text();
    assert.match(css, /url\('\/brand\/background\.webp'\)/);
    assert.match(css, /--gold: #d4af37/);
    const js = await (await fetch(base + '/app.js')).text();
    assert.match(js, /deriv-bot-badge\.webp/);
    assert.match(js, /setTimeout\(hideLoader, 6000\)/, 'the splash can never block for long');
    // P&L and chart colours stay green / red
    assert.match(css, /--green: #3dff8a/);
    assert.match(css, /--red: #ff4d6a/);
    assert.match(js, /upColor: '#3dff8a', downColor: '#ff4d6a'/);
  } finally {
    await running.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
