import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// End-to-end through the real CLI (separate processes, as a user runs it), on the offline mock model backend:
// employer posts a role -> candidate discovers it and applies natively -> employer screens (one-by-one and batch),
// shortlists, decides, sends feedback -> the candidate's tracker updates -> kit, report, outcomes export.
const home = mkdtempSync(join(tmpdir(), 'applypilot-e2e-'));
const cfg = join(home, 'config.json');
writeFileSync(cfg, JSON.stringify({
  home: join(home, 'store'),
  autoApprove: ['submit_application', 'send_message', 'reject_candidate', 'advance_candidate', 'send_feedback'],
  employer: { requireHumanReviewForReject: false, shortlistSize: 2 },
}));
const prefs = join(home, 'prefs.json');
writeFileSync(prefs, JSON.stringify({ roles: ['Backend Engineer'], titleKeywords: ['backend', 'engineer'], locations: ['bengaluru'], remote: 'hybrid_ok', sources: [] }));
const env = { ...process.env, APPLYPILOT_BACKEND: 'mock', APPLYPILOT_CONFIG: cfg, APPLYPILOT_ENV_FILE: join(home, 'none.env'), APPLYPILOT_HOME: join(home, 'store') };
const cli = (...args) => {
  const out = execFileSync(process.execPath, ['bin/applypilot.mjs', ...args], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  try { return JSON.parse(out); } catch { return out; }
};
const store = (name) => JSON.parse(readFileSync(join(home, 'store', `${name}.json`), 'utf8'));

test('two-sided flow end to end through the CLI (mock model)', () => {
  // Employer: role, rubric, applicants
  const req = cli('employer', 'req', 'create', '--company', 'Acme Pay', '--jd', 'examples/employer/jd-backend.md', '--location', 'Bengaluru');
  assert.match(req.reqId, /^req_/);
  assert.ok(req.criteria.length >= 3, 'rubric has criteria');
  assert.equal(cli('employer', 'req', 'approve', req.reqId).status, 'open');
  const intake = cli('employer', 'intake', req.reqId, 'examples/employer/applicants');
  assert.equal(intake.length, 4);

  // Candidate: profile, discovery finds the native role, native apply lands in the employer pipeline
  const profile = cli('candidate', 'init', '--resume', 'examples/candidate/resume.md', '--prefs', prefs);
  assert.equal(profile.profile, 'me');
  const found = cli('candidate', 'discover');
  assert.ok(found.results.some((r) => r.company === 'Acme Pay'), 'native ApplyPilot role discovered');
  const app = found.results.find((r) => r.company === 'Acme Pay');
  const applied = cli('candidate', 'apply', app.id, '--force');
  assert.equal(applied.status, 'applied');
  const native = store('applicants').constructor === Object && Object.values(store('applicants')).find((a) => a.source === 'applypilot');
  assert.ok(native, 'native application reached the employer');

  // Employer: screening of all 5 (4 uploads + native), role-relative shortlist, hidden-gem flags, ingestion flags
  const screened = cli('employer', 'screen', req.reqId);
  assert.equal(screened.length, 5);
  assert.ok(screened.every((s) => !s.error), JSON.stringify(screened.filter((s) => s.error)));
  const shortlist = cli('employer', 'shortlist', req.reqId);
  assert.equal(shortlist.length, 5);
  assert.ok(shortlist.filter((s) => s.recommendation === 'advance').length <= 2, 'shortlistSize respected');
  const order = ['strong', 'review', 'below'];
  assert.ok(shortlist.every((s, i) => order.includes(s.tier) && (i === 0 || order.indexOf(shortlist[i - 1].tier) <= order.indexOf(s.tier))), 'shortlist grouped by tier: strong, review, below');
  assert.ok(screened.every((s) => order.includes(s.tier)), 'screen output carries the tier');
  const scr = Object.values(store('screenings'));
  assert.ok(scr.every((s) => Array.isArray(s.ingestionFlags) && Array.isArray(s.route)), 'routing and ingestion recorded');
  assert.ok(!scr.some((s) => JSON.stringify(s.blind).includes('Rahul Verma')), 'name kept out of the blind profile');

  // Employer decides on the native candidate, writes feedback, sends it: the candidate's tracker updates
  const decided = cli('employer', 'decide', native.id, 'reject', '--note', 'e2e');
  assert.equal(decided.status, 'not_selected');
  const fb = cli('employer', 'feedback', native.id);
  assert.match(fb.id, /^msg_/);
  assert.equal(cli('employer', 'send-feedback', fb.id).status, 'ready_to_send');
  const candApp = Object.values(store('applications')).find((a) => a.applicantId === native.id);
  assert.equal(candApp.status, 'rejected');
  assert.ok(candApp.employerUpdate?.feedback, 'feedback synced to the candidate side');
  assert.ok(cli('candidate', 'board').rejected?.length >= 1);

  // Batch path (second role): bulk screening through jsonBatch
  const req2 = cli('employer', 'req', 'create', '--company', 'Acme Pay', '--jd', 'examples/employer/jd-backend.md');
  cli('employer', 'req', 'approve', req2.reqId);
  cli('employer', 'intake', req2.reqId, 'examples/employer/applicants/b-hidden-gem.md', 'examples/employer/applicants/c-junior.md');
  const batch = cli('employer', 'screen', req2.reqId, '--batch');
  assert.equal(batch.length, 2); assert.ok(batch.every((s) => !s.error));

  // Remaining employer and candidate tools
  assert.match(String(cli('employer', 'kit', req.reqId)).trim(), /interview-kit\.md$/);
  const rep = cli('employer', 'report', req.reqId);
  assert.equal(rep.funnel.not_selected, 1);
  assert.ok(cli('candidate', 'prep', app.id).file.endsWith('.md'));
  assert.ok(Array.isArray(cli('candidate', 'followups', '--dry-run')));
  const outcomes = cli('outcomes');
  assert.ok(outcomes.rows >= 2, 'candidate and employer outcomes exported');

  // Audit trail: every model call and approval recorded
  const audit = readFileSync(join(home, 'store', 'audit.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.ok(audit.filter((e) => e.event === 'llm_call').length >= 15);
  assert.ok(audit.some((e) => e.event === 'approval' && e.action === 'submit_application'));
  assert.ok(audit.some((e) => e.event === 'employer.decision'));
});
