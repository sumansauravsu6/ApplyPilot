#!/usr/bin/env node
// Live end-to-end run of both flows on the example data, through a real model backend, with time, tokens and cost per step.
//   node scripts/e2e-live.mjs --backend api|claude-code|openai|mock [--yes]
// Without --yes it only checks that the backend is configured and prints the plan. Runs in a throwaway store; your real
// pipeline is untouched. Never prints secrets.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const argv = process.argv.slice(2);
const opt = (k) => { const i = argv.indexOf(`--${k}`); return i < 0 ? undefined : argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : true; };
const backend = opt('backend') || process.env.APPLYPILOT_BACKEND || 'api';
await import('../src/env.mjs'); // loads .env into process.env without printing it

// ---------- preflight ----------
const checks = {
  api: () => Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN || existsSync(join(process.env.USERPROFILE || process.env.HOME || '.', '.config', 'anthropic'))),
  'claude-code': () => { try { return JSON.parse(execFileSync('claude', ['auth', 'status'], { encoding: 'utf8' })).loggedIn === true; } catch { return false; } },
  openai: () => Boolean(process.env.OPENAI_BASE_URL && process.env.OPENAI_API_KEY && process.env.OPENAI_MODEL),
  mock: () => true,
};
if (!checks[backend]) { console.error(`unknown backend "${backend}"`); process.exit(1); }
const ready = checks[backend]();
const STEPS = [
  ['employer req create', ['employer', 'req', 'create', '--company', 'Acme Pay', '--jd', 'examples/employer/jd-backend.md', '--location', 'Bengaluru']],
  ['employer req approve', (s) => ['employer', 'req', 'approve', s.reqId]],
  ['employer intake (4 resumes)', (s) => ['employer', 'intake', s.reqId, 'examples/employer/applicants']],
  ['candidate init', (s) => ['candidate', 'init', '--resume', 'examples/candidate/resume.md', '--prefs', s.prefs]],
  ['candidate discover (native role)', ['candidate', 'discover']],
  ['candidate tailor', (s) => ['candidate', 'tailor', s.appId]],
  ['candidate apply (native)', (s) => ['candidate', 'apply', s.appId, '--force']],
  ['employer screen (5 applicants)', (s) => ['employer', 'screen', s.reqId]],
  ['employer shortlist', (s) => ['employer', 'shortlist', s.reqId]],
  ['employer decide', (s) => ['employer', 'decide', s.nativeId, 'reject', '--note', 'live e2e']],
  ['employer feedback', (s) => ['employer', 'feedback', s.nativeId]],
  ['employer send-feedback', (s) => ['employer', 'send-feedback', s.msgId]],
  ['employer interview kit', (s) => ['employer', 'kit', s.reqId]],
  ['employer report', (s) => ['employer', 'report', s.reqId]],
  ['candidate research (web)', ['candidate', 'research', 'Stripe']],
  ['candidate prep', (s) => ['candidate', 'prep', s.appId]],
];
console.log(`backend: ${backend} (${ready ? 'configured' : 'NOT configured'}); ${STEPS.length} steps on the example data in a throwaway store.`);
if (!ready) { console.log({ api: 'set ANTHROPIC_API_KEY or run `ant auth login`', 'claude-code': 'run `claude auth login`', openai: 'set OPENAI_BASE_URL, OPENAI_API_KEY, OPENAI_MODEL in .env' }[backend]); process.exit(2); }
if (!opt('yes')) { console.log('Plan only. Add --yes to run (spends model tokens; roughly 30-40 model calls).'); process.exit(0); }

// ---------- run ----------
const home = mkdtempSync(join(tmpdir(), 'applypilot-live-'));
const cfg = join(home, 'config.json');
writeFileSync(cfg, JSON.stringify({ home: join(home, 'store'), autoApprove: ['submit_application', 'send_message', 'reject_candidate', 'advance_candidate', 'send_feedback'], employer: { requireHumanReviewForReject: false, shortlistSize: 2 } }));
const prefs = join(home, 'prefs.json');
writeFileSync(prefs, JSON.stringify({ roles: ['Backend Engineer'], titleKeywords: ['backend', 'engineer'], locations: ['bengaluru'], remote: 'hybrid_ok', sources: [] }));
const env = { ...process.env, APPLYPILOT_BACKEND: backend, APPLYPILOT_CONFIG: cfg, APPLYPILOT_HOME: join(home, 'store') };
const auditCalls = () => { const f = join(home, 'store', 'audit.jsonl'); return existsSync(f) ? readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((e) => e.event === 'llm_call') : []; };
const PRICES = { 'claude-opus-5-5': [4, 20], 'claude-sonnet-5-5': [2, 10], 'claude-haiku-5-5': [0.1, 0.5] };
const s = { prefs };
const rows = [];
for (const [name, args] of STEPS) {
  const before = auditCalls().length; const t0 = Date.now();
  let out; let err = null;
  try { out = execFileSync(process.execPath, ['bin/applypilot.mjs', ...(typeof args === 'function' ? args(s) : args)], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 900000 }); } catch (e) { err = (e.stderr || e.message).toString().trim().split('\n').pop(); }
  let j = null; try { j = JSON.parse(out); } catch { /* text output */ }
  if (j?.reqId && !s.reqId) s.reqId = j.reqId;
  if (name.startsWith('candidate discover') && j) s.appId = j.results?.find((r) => r.company === 'Acme Pay')?.id;
  if (name.startsWith('candidate apply')) { const ap = JSON.parse(readFileSync(join(home, 'store', 'applicants.json'), 'utf8')); s.nativeId = Object.values(ap).find((a) => a.source === 'applypilot')?.id; }
  if (name === 'employer feedback' && j) s.msgId = j.id;
  const calls = auditCalls().slice(before);
  const tin = calls.reduce((a, c) => a + (c.usage?.in || 0), 0); const tout = calls.reduce((a, c) => a + (c.usage?.out || 0), 0);
  const model = calls[0]?.model; const p = PRICES[model];
  rows.push({ step: name, ok: !err, seconds: ((Date.now() - t0) / 1000).toFixed(1), calls: calls.length, tokensIn: tin, tokensOut: tout, model, costUsd: p ? ((tin * p[0] + tout * p[1]) / 1e6).toFixed(4) : 'n/a', error: err || undefined });
  console.log(`${err ? 'FAIL' : 'ok  '} ${name} (${rows.at(-1).seconds}s, ${calls.length} calls)${err ? `: ${err}` : ''}`);
  if (err && ['employer req create', 'candidate discover (native role)', 'candidate apply (native)'].includes(name)) break; // later steps depend on these
}
const tot = rows.reduce((a, r) => ({ s: a.s + Number(r.seconds), c: a.c + r.calls, i: a.i + r.tokensIn, o: a.o + r.tokensOut, $: a.$ + (Number(r.costUsd) || 0) }), { s: 0, c: 0, i: 0, o: 0, $: 0 });
const md = `# Live end-to-end run (${backend}, ${new Date().toISOString().slice(0, 16)})\n\n| Step | OK | Seconds | Calls | Tokens in | Tokens out | Model | Cost (USD) |\n|---|---|---|---|---|---|---|---|\n${rows.map((r) => `| ${r.step} | ${r.ok ? 'yes' : `**no**: ${r.error}`} | ${r.seconds} | ${r.calls} | ${r.tokensIn} | ${r.tokensOut} | ${r.model || '–'} | ${r.costUsd} |`).join('\n')}\n| **Total** | ${rows.filter((r) => r.ok).length}/${rows.length} | ${tot.s.toFixed(0)} | ${tot.c} | ${tot.i} | ${tot.o} | | ${tot.$ ? tot.$.toFixed(2) : 'n/a'} |\n\nCosts are at list prices for the served model (cache reads and batch discounts not applied). Store kept at ${home}.\n`;
mkdirSync('eval/results', { recursive: true }); writeFileSync(`eval/results/e2e-live-${backend}.md`, md); console.log(`\n${md}`);
