import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Gmail read in ApplyPilot's browser: asked once, off until allowed, and the API still wins when it is connected.
process.env.APPLYPILOT_HOME = mkdtempSync(join(tmpdir(), 'applypilot-webmail-'));
const webmail = await import('../src/webmail.mjs');
const gmail = await import('../src/gmail.mjs');

test('not asked yet: nothing reads mail, and the apply agent is told to ask for the code', async () => {
  assert.equal(webmail.status().allowed, null);
  assert.equal(webmail.via(), null);
  assert.equal(webmail.mailStatus().checking, false);
  assert.equal((await webmail.latestCode({ from: 'workday' })).status, 'gmail_not_connected');
  assert.equal((await webmail.latestLink({})).status, 'gmail_not_connected');
  await assert.rejects(webmail.checkMail(), /allow ApplyPilot to check your Gmail/);
});

test('allowing turns on the browser way; declining turns it off again', () => {
  webmail.setAllowed(true);
  assert.equal(webmail.via(), 'browser');
  const s = webmail.mailStatus();
  assert.equal(s.checking, true);
  assert.equal(s.connected, false); // the Google API connection is a separate thing
  webmail.setAllowed(false);
  assert.equal(webmail.status().allowed, false);
  assert.equal(webmail.via(), null);
});

test('codes are found in the subject or first lines', () => {
  assert.equal(gmail.pickCode('Your Workday verification code is 482913'), '482913');
  assert.equal(gmail.pickCode('Use OTP: AB12CD to finish signing up'), 'AB12CD');
  assert.equal(gmail.pickCode('Verify your email - Enter 739201 within 10 minutes'), '739201');
  assert.equal(gmail.pickCode('Thank you for applying to Acme'), null);
  assert.match(gmail.CODE_QUERY('no-reply@myworkday.com"; rm'), /^newer_than:1d from:no-reply@myworkday\.com(rm)? \(code/);
});

test('a reply in the same thread counts as a new email; the same row again does not', () => {
  const row = { thread: '18c2f', subject: 'Your application to Acme', snippet: 'We received your application', date: '2026-12-01T10:00:00.000Z' };
  assert.equal(webmail.rowId(row), webmail.rowId({ ...row }));
  assert.notEqual(webmail.rowId(row), webmail.rowId({ ...row, snippet: 'We would like to invite you to an interview', date: '2026-12-04T09:00:00.000Z' }));
  assert.match(webmail.rowId(row), /^w_18c2f_[0-9a-f]{10}$/);
});
