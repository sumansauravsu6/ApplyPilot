// Real Chrome (AutoForms CDP): fill_password types the site's saved password into the visible password boxes
// (password and confirm), skips hidden ones, and reuses the same password next time. Run: npm run test:signin
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

process.env.APPLYPILOT_HOME = mkdtempSync(join(tmpdir(), 'applypilot-signin-'));
const { openTab } = await import('../src/browser.mjs');
const { fillPasswords, sitePassword } = await import('../src/candidate/siteaccess.mjs');
const html = readFileSync(resolve('test/fixtures/create-account.html'));
const srv = createServer((_, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end(html); }).listen(0, '127.0.0.1');
await new Promise((r) => srv.once('listening', r));
const page = await openTab(`http://127.0.0.1:${srv.address().port}/apply`);
const val = (sel) => page.e.evaluate(page.s, `document.querySelector(${JSON.stringify(sel)}).value`, { isolated: false });
try {
  const r = await fillPasswords(page, { email: 'priya@example.com' });
  console.log(r);
  assert.equal(r.filled, 2);
  assert.ok(!JSON.stringify(r).includes(sitePassword('127.0.0.1').password), 'the password is not in what the AI sees');
  const pw = sitePassword('127.0.0.1').password;
  assert.equal(await val('#pw'), pw);
  assert.equal(await val('#pw2'), pw);
  assert.equal(await val('#hidden'), '');
  const page2 = await openTab(`http://127.0.0.1:${srv.address().port}/login`);
  const again = await fillPasswords(page2, {});
  assert.match(again.account, /saved/);
  assert.equal(await page2.e.evaluate(page2.s, 'document.querySelector("#pw").value', { isolated: false }), pw);
  await page2.close().catch(() => {});
  console.log('fill_password: OK');
} finally { await page.close().catch(() => {}); srv.close(); process.exit(process.exitCode || 0); }
