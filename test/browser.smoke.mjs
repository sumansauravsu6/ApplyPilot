// Opens Chrome through AutoForms CDP and exercises the adapter on a local form: scan, fill, upload, submit.
// Run: npm run test:browser
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { openTab } from '../src/browser.mjs';

const page = await openTab(pathToFileURL(resolve('test/fixtures/apply.html')).href);
try {
  const scan = await page.tools();
  const tool = scan.tools?.[0];
  assert.ok(tool, 'AutoForms found the application form');
  console.log('tool:', tool.name, Object.keys(tool.inputSchema?.properties || {}));
  const props = Object.keys(tool.inputSchema.properties);
  const key = (re) => props.find((p) => re.test(p));
  const args = { [key(/name/i)]: 'Priya Raman', [key(/email/i)]: 'priya.raman@example.com', [key(/authori/i)]: 'Yes', [key(/why/i)]: 'Payments reliability at scale.' };
  const filled = await page.fill(tool.name, args, false);
  console.log('fill (no submit):', filled.status, filled.errors || '');
  const inputs = await page.fileInputs();
  console.log('file inputs:', inputs);
  console.log(await page.upload('examples/candidate/resume.md', 0));
  const sub = await page.fill(tool.name, args, true);
  console.log('submit:', sub.status);
  const after = await page.read(500);
  console.log('after:', after.text?.slice(0, 120));
  assert.match(after.text, /Application received/);
  assert.match(after.text, /resume\.md/);
  console.log('browser smoke: OK');
} finally { await page.close(); process.exit(0); }
