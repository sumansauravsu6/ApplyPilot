// Real Chrome (AutoForms CDP) against a form built like Oracle HCM's Education step, where an application once got
// stuck: a step indicator of list items, a field labelled by a whole section of text, a type-ahead that searches only
// on real key presses with results loaded after a delay, and a select-like box whose items carry no role.
// Run: npm run test:dropdowns
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { openTab } from '../src/browser.mjs';
import { QuickFill } from '../src/candidate/quickfill.mjs';

const page = await openTab(pathToFileURL(resolve('test/fixtures/stubborn-dropdowns.html')).href);
const qf = new QuickFill(page);
const val = (sel) => qf.eval(`document.querySelector(${JSON.stringify(sel)}).value`);
try {
  const deg = await qf.pickByLabel('Degree', "Bachelor's");
  console.log('Degree:', deg.status, deg.how || '', deg.tried || '');
  assert.equal(deg.status, 'picked');
  assert.equal(await val('#deg'), "Bachelor's Degree");
  assert.equal(await val('#first'), 'Suman', 'nothing was typed into the wrong field');

  const ctry = await qf.pickByLabel('Country', 'India');
  console.log('Country:', ctry.status, ctry.how || '', ctry.chose || '');
  assert.equal(ctry.status, 'picked');
  assert.equal(await val('#ctry-val'), 'India');

  const typed = await qf.typeByLabel('Degree', 'Mas');
  assert.equal(typed.field, 'Degree');
  // Stuck fields done by hand: covered text box, date in the site's own format, hidden checkbox.
  const city = await qf.fillLikeHuman('Current city', 'Bengaluru');
  console.log('City:', city.status, city.tried || '');
  assert.equal(await val('#city'), 'Bengaluru');
  const start = await qf.fillLikeHuman('Available from', '2027-01-15');
  console.log('Start date:', start.status, start.tried || '');
  assert.equal(await val('#start'), '15/01/2027');
  const agree = await qf.fillLikeHuman('privacy notice', 'Yes');
  console.log('Checkbox:', agree.status, agree.tried || '');
  assert.equal(await qf.eval('document.getElementById("agree").checked'), true);
  console.log('stubborn dropdowns and stuck fields: OK');
} catch (e) { console.error(e.message); process.exitCode = 1; } finally { await page.close(); process.exit(process.exitCode || 0); }
