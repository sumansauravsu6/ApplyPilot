#!/usr/bin/env node
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { usageTotals } from '../src/llm.mjs';
import { db, hash, readAudit, writeArtifact } from '../src/store.mjs';
import { companyBrief, marketComp } from '../src/research.mjs';
import { importProfile } from '../src/candidate/profile.mjs';
import { discover, evaluateOne, TIER_LABEL } from '../src/candidate/jobs.mjs';
import { apply, tailor } from '../src/candidate/apply.mjs';
import { board, followups, importContacts, prepPack, referralDrafts, sendMessage, setStatus } from '../src/candidate/outreach.mjs';
import { addApplicants, approveRubric, closeRequisition, createRequisition, interviewKit } from '../src/employer/requisition.mjs';
import { screenAll, shortlist, tierOf } from '../src/employer/screen.mjs';
import { decide, feedback, report, sendFeedback } from '../src/employer/decide.mjs';
import { flags } from '../src/sources.mjs';

const HELP = `ApplyPilot: an agentic hiring harness for both sides, on top of AutoForms.

AI TOOLS
  setup [--only cursor,vscode] [--dry-run] [--home DIR]  add ApplyPilot to your AI tools (Cursor, VS Code, Antigravity, Windsurf, Claude…)
  mcp                                                     run as an MCP server (what those tools start)

CANDIDATE
  candidate init --resume <pdf|md> --prefs <prefs.json>   build your master profile + preferences
  candidate contacts <contacts.json>                      load your referral network
  candidate discover [--limit N] [--batch]                search sources, filter, evaluate fit, shortlist (--batch: 50% cheaper, async)
  candidate eval <url|file> [--company C --title T]       evaluate one posting you found yourself
  candidate board                                         pipeline by stage
  candidate show <appId>                                  fit analysis, flags, history
  candidate tailor <appId>                                truthful tailored summary, cover note, answers
  candidate apply <appId> [--force]                       apply (AutoForms browser agent or native); asks before submit
  candidate referrals [appId]                             draft referral asks to people you know there
  candidate followups [--dry-run]                         draft follow-ups that are due (day 7, day 21) and thank-yous
  candidate send <msgId>                                  approve a draft into the outbox
  candidate status <appId> <stage> [--at ISO] [--note]    record interviews, offers, rejections
  candidate research <company> [--role R]                 company brief: funding, momentum, risks, culture (cited)
  candidate prep <appId>                                  interview prep pack + join-or-not checklist

EMPLOYER
  employer req create --company C --jd <file> [--location L] [--remote]   JD -> skills rubric (draft)
  employer req approve <reqId> [--rubric rubric.json]     approve (edited) rubric; opens the role
  employer req list | employer req close <reqId>
  employer intake <reqId> <resume files or folder...>     add applicants
  employer screen <reqId> [--batch]                       blind, evidence-based screening of new applicants (--batch: 50% cheaper)
  employer shortlist <reqId>                              ranked list with hidden gems and concerns
  employer show <applicantId>                             full screening with quoted evidence
  employer decide <applicantId> advance|hold|reject [--note "..."]   human decision (recorded with agent agreement)
  employer feedback <applicantId>                         draft specific feedback + alternate roles
  employer send-feedback <msgId>                          approve feedback into the outbox
  employer kit <reqId>                                    structured interview kit from the rubric
  employer report <reqId>                                 funnel, hidden gems, override rate, adverse impact
  employer comp --title T [--level L] [--location L]      market pay band for a role

COMMON
  audit [--tail N]   decision and approval log      outbox   messages ready to send
  outcomes           export predictions next to real outcomes (interviews, offers, recruiter decisions)`;

const argv = process.argv.slice(2);
const opts = {}; const pos = [];
for (let i = 0; i < argv.length; i++) {
  if (argv[i].startsWith('--')) { const k = argv[i].slice(2); const v = argv[i + 1]; if (v === undefined || v.startsWith('--')) opts[k] = true; else { opts[k] = v; i++; } } else pos.push(argv[i]);
}
const [side, cmd, ...rest] = pos;
const print = (v) => console.log(typeof v === 'string' ? v : JSON.stringify(v, null, 2));
const need = (v, what) => { if (!v) throw new Error(`missing ${what}. Run "applypilot help".`); return v; };
const files = (paths) => paths.flatMap((p) => statSync(p).isDirectory() ? readdirSync(p).filter((f) => /\.(pdf|md|txt)$/i.test(f)).map((f) => join(p, f)) : [p]);

async function postingFrom(src) {
  if (existsSync(src)) {
    const { readFileSync } = await import('node:fs');
    const description = readFileSync(src, 'utf8');
    const j = { id: `job_${hash(src + description.length)}`, source: 'manual', company: opts.company || 'Unknown', title: opts.title || 'Unknown', location: opts.location || '', url: src, applyUrl: opts.apply || null, description };
    return { ...j, flags: flags(j) };
  }
  const { openTab } = await import('../src/browser.mjs');
  const page = await openTab(src);
  try {
    const r = await page.read(15000);
    const j = { id: `job_${hash(src)}`, source: 'manual', company: opts.company || new URL(src).host, title: opts.title || r.title || 'Unknown', location: opts.location || '', url: src, applyUrl: src, description: r.text || JSON.stringify(r) };
    return { ...j, flags: flags(j) };
  } finally { await page.close(); }
}

const candidate = {
  init: () => importProfile({ resume: need(opts.resume, '--resume'), preferences: opts.prefs }).then((p) => ({ profile: p.id, name: p.facts.name, skills: p.facts.skills.length, experience: p.facts.experience.length })),
  contacts: () => ({ contacts: importContacts(need(rest[0], 'contacts file')) }),
  discover: async () => {
    const r = await discover({ limit: opts.limit ? Number(opts.limit) : undefined, batch: opts.batch ? true : undefined });
    return { ...r, results: r.results.map((a) => ({ id: a.id, company: a.company, title: a.title, fit: a.score, verdict: a.verdict, tier: TIER_LABEL[a.verdict], why: a.fit.why, flags: a.flags })) };
  },
  eval: async () => { const a = await evaluateOne(await postingFrom(need(rest[0], 'url or file'))); return { id: a.id, fit: a.score, verdict: a.verdict, tier: TIER_LABEL[a.verdict], why: a.fit.why, gaps: a.fit.gapsToAddress, flags: a.flags }; },
  board: () => board(),
  show: () => { const a = db.applications.get(need(rest[0], 'appId')); return { ...a, job: db.jobs.get(a.jobId)?.url }; },
  tailor: () => tailor(need(rest[0], 'appId')).then((a) => ({ ...a.tailoring, unverifiedClaims: a.unverifiedClaims })),
  apply: () => apply(need(rest[0], 'appId'), { force: !!opts.force }).then((a) => ({ id: a.id, status: a.status, reason: a.reason, outcome: a.lastOutcome })),
  referrals: () => referralDrafts({ appId: rest[0] }).then((ms) => ms.map(({ id, to, subject, body }) => ({ id, to: to.name, subject, body }))),
  followups: () => followups({ dryRun: !!opts['dry-run'] }),
  send: () => sendMessage(need(rest[0], 'msgId')),
  status: () => setStatus(need(rest[0], 'appId'), need(rest[1], 'stage'), { at: opts.at, note: opts.note }),
  research: () => companyBrief(need(rest.join(' '), 'company'), { role: opts.role, refresh: !!opts.refresh }).then((c) => `${c.brief}\n\n(saved to ${c.file})`),
  prep: () => prepPack(need(rest[0], 'appId')),
};

const employer = {
  req: async () => {
    const [sub, reqId] = rest;
    if (sub === 'create') {
      const r = await createRequisition({ company: need(opts.company, '--company'), jd: need(opts.jd, '--jd'), location: opts.location || null, remote: opts.remote ? true : null });
      return { reqId: r.reqId, title: r.rubric.title, criteria: r.rubric.criteria.map((c) => `${c.id} [${c.type}, w${c.weight}] ${c.name}`), knockouts: r.rubric.knockouts.map((k) => k.rule), next: `Review/edit ${r.rubricFile}, then: applypilot employer req approve ${r.reqId} --rubric ${r.rubricFile}` };
    }
    if (sub === 'approve') { const r = approveRubric(need(reqId, 'reqId'), opts.rubric); return { reqId: r.id, status: r.status, rubricVersion: r.rubricVersion }; }
    if (sub === 'close') return closeRequisition(need(reqId, 'reqId')).status;
    return db.requisitions.list().map((r) => ({ id: r.id, company: r.company, title: r.rubric.title, status: r.status, applicants: db.applicants.list((a) => a.requisitionId === r.id).length }));
  },
  intake: () => addApplicants(need(rest[0], 'reqId'), files(rest.slice(1))).then((as) => as.map((a) => ({ id: a.id, name: a.contact?.name }))),
  screen: () => screenAll(need(rest[0], 'reqId'), { batch: opts.batch ? true : undefined }).then((ss) => ss.map((s) => s.error ? s : ({ applicantId: s.applicantId, tier: tierOf(s.recommendation), score: s.score, coverage: s.coverage, keywordAts: s.keywordAtsScore, hiddenGem: s.hiddenGem, recommendation: s.recommendation }))),
  shortlist: () => shortlist(need(rest[0], 'reqId')),
  show: () => { const id = need(rest[0], 'applicantId'); return { applicant: db.applicants.get(id), screening: db.screenings.get(`scr_${id}`) }; },
  decide: () => decide(need(rest[0], 'applicantId'), need(rest[1], 'advance|hold|reject'), { note: opts.note }).then((a) => ({ id: a.id || a.applicantId, status: a.status, decision: a.decision })),
  feedback: () => feedback(need(rest[0], 'applicantId')).then((m) => ({ id: m.id, subject: m.subject, body: m.body, alternateRoles: m.feedback.alternateRoles })),
  'send-feedback': () => sendFeedback(need(rest[0], 'msgId')),
  kit: () => interviewKit(need(rest[0], 'reqId')).then((k) => k.file),
  report: () => report(need(rest[0], 'reqId')),
  comp: () => marketComp({ title: need(opts.title, '--title'), level: opts.level, location: opts.location }),
};

const common = {
  audit: () => readAudit().slice(-(Number(opts.tail) || 30)),
  outbox: () => db.messages.list().map(({ id, kind, to, subject, status }) => ({ id, kind, to: to?.name, subject, status })),
  // Phase 4 data: real outcomes next to what the matcher predicted, for calibration and (at scale) training.
  // Censored and biased (only shortlisted people get interviews): a secondary signal, never sole ground truth.
  outcomes: () => {
    const cand = db.applications.list((a) => ['applied', 'interviewing', 'offer', 'rejected', 'withdrawn'].includes(a.status))
      .map((a) => ({ side: 'candidate', jobId: a.jobId, predicted: a.score, verdict: a.verdict, route: a.route, outcome: a.status, employerDecision: a.employerUpdate?.decision }));
    const emp = db.applicants.list((a) => a.decision).map((a) => { const s = db.screenings.get(`scr_${a.id}`); return { side: 'employer', requisitionId: a.requisitionId, predicted: s?.score, recommendation: s?.recommendation, decision: a.decision.decision, agreedWithAgent: a.decision.agreedWithAgent, route: s?.route }; });
    const rows = [...cand, ...emp];
    writeArtifact('exports/outcomes.jsonl', rows.map((r) => `${JSON.stringify(r)}\n`).join(''));
    return { rows: rows.length, candidate: cand.length, employer: emp.length, file: '.applypilot/exports/outcomes.jsonl' };
  },
};

if (side === 'setup') {
  // Adds ApplyPilot to every AI tool found on this computer (Cursor, VS Code, Antigravity, Windsurf, Claude…).
  const { install, snippets } = await import('../src/mcp/install.mjs');
  const only = opts.only ? String(opts.only).split(',').map((s) => s.trim().toLowerCase()) : null;
  const { rows, cmd } = install({ only, dryRun: Boolean(opts['dry-run']), home: opts.home || process.env.APPLYPILOT_HOME });
  console.log(rows.length ? 'ApplyPilot MCP server:' : 'No supported AI tool found on this computer.');
  for (const r of rows) console.log(`  ${r.status.padEnd(15)} ${r.tool}${r.why ? ` (${r.why})` : ''}\n  ${''.padEnd(15)} ${r.where}`);
  console.log('\nFor any other tool, paste one of these into its MCP settings:');
  for (const [k, v] of Object.entries(snippets(cmd))) console.log(`\n${k}:\n${JSON.stringify(v, null, 2)}`);
  console.log('\nThen restart the tool (or reload its MCP servers) and ask it: "Set me up with ApplyPilot and find me jobs."');
  process.exit(0);
} else if (side === 'mcp') {
  // MCP server over stdio for Claude Code, VS Code, Cursor, Claude Desktop. Data defaults to ~/.applypilot.
  await import('./applypilot-mcp.mjs');
} else try {
  let fn;
  if (side === 'candidate') fn = candidate[cmd];
  else if (side === 'employer') fn = employer[cmd];
  else fn = common[side];
  if (!fn) { print(HELP); process.exit(side && side !== 'help' ? 1 : 0); }
  print(await fn());
  const u = usageTotals();
  if (u.calls) console.error(`\n[claude: ${u.calls} calls, ${u.input} in / ${u.output} out tokens${u.cacheRead ? `, ${u.cacheRead} cached` : ''}]`);
  process.exit(0); // the CDP websocket keeps the event loop alive otherwise
} catch (e) {
  console.error(`error: ${e.message}`);
  process.exit(1);
}
