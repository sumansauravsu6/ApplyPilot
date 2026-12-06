import { AsyncLocalStorage } from 'node:async_hooks';
import './env.mjs'; // loads .env before anything reads process.env
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Every setting has a safe default. Override in ./applypilot.config.json (see config/applypilot.example.json).
const DEFAULTS = {
  model: 'claude-opus-5-5',
  backend: 'api', // "api" = Messages API (needs ANTHROPIC_API_KEY); "claude-code" = signed-in Claude Code CLI; "openai" = OpenAI-compatible endpoint from .env
  refusalFallback: true, // server-side fallback to another model if a safety classifier declines
  // Effort per task type: cheap extraction runs low, judgement calls run higher.
  effort: { extract: 'low', judge: 'high', write: 'medium', research: 'medium', agent: 'medium' },
  home: '.applypilot', // where the store, outbox, audit log and reports live

  autoforms: {
    // The AutoForms CDP engine (its cdp.mjs is imported): the copy shipped in vendor/, unless pointed elsewhere.
    path: process.env.AUTOFORMS_CDP_PATH || fileURLToPath(new URL('../vendor/autoforms-cdp', import.meta.url)),
    browser: 'chrome',
  },

  // Human-in-the-loop. Actions listed here run without asking; everything else asks first.
  // Possible actions: submit_application, send_message, reject_candidate, advance_candidate, send_feedback
  autoApprove: [],

  candidate: {
    // Not 0 (no limit) by default - see autopilot.mjs's DEFAULTS for why. This is also what a manual, one-job
    // "Apply" click is checked against (it doesn't pass its own limits), so it stays capped too, not just autopilot.
    maxApplicationsPerDay: 15, // 0 = no limit; set 0 to remove the cap
    // Three tiers on the fit score (0-100), set against the 150 human-labelled pairs (eval/results/embeddings-30.md):
    //   strong (verdict "apply") >= 45: ~87% really fit;  stretch 25-44: ~half fit, shown with the gaps to address;
    //   below 25 "skip": ~3 in 4 are not a fit. Showing strong + stretch finds ~73% of real fits (was 59% at a single cut of 35).
    minFitToApply: 45, // "apply" = strong match: queued for applying (still behind the approval gate)
    stretchFit: 25, // "stretch": surfaced for you to decide; below this the job is skipped unless you force it
    maxApplicationsPerCompanyPer30Days: 3, // 0 = no limit; keeps it from reading as spam
    followupDays: [7, 21], // research: wait 5-7 business days, at most two follow-ups (~day 7-10 and ~day 21-28)
    flagPostingsOlderThanDays: 45, // likely stale or a ghost job
    maxEvaluatePerRun: 0, // LLM evaluations per discover run; 0 = every posting that passes the filters
    researchTtlDays: 14,
  },

  // How fit judgements are computed (candidate evaluateJob and employer scoring). Everything here is OFF by default:
  // each switch ships only after it passes the eval (docs/MATCHER_IMPROVEMENT_RESEARCH.md). Score bands are on the 0-100 scale.
  matcher: {
    effort: null, // override judging effort ("low" = efficient profile, ~-50-65% cost in the literature); null = effort.judge
    cascade: { enabled: false, cheapModel: 'claude-haiku-5-5', candidateBand: [15, 60], employerBand: [35, 75] }, // cheap judge first; escalate scores inside the band
    selfConsistency: { samples: 1, candidateBand: [15, 35], employerBand: [40, 70] }, // >1: extra samples averaged, only inside the uncertain band
    batch: false, // Message Batches (-50%, results within 24h) for discover and bulk screening
  },

  employer: {
    // The shortlist is relative to each role: rubrics differ in how demanding they are, so one absolute cut advanced
    // nobody for some roles (eval/results/employer-session). The top N eligible applicants per role are recommended.
    shortlistSize: 10, // recommended for interview per role (ranked by score)
    advanceFloor: 50, // eligible for the shortlist: score >= this, every must-have shown, evidence coverage >= 60%
    // Tiers: strong = advance (top N eligible); review = hold / need info / knockout check; below = not selected.
    // holdAt sets the bottom of the review band. At 50, about half of the qualified applicants fell to "not selected";
    // at 35 about 1 in 5 do, and the below tier is ~30% of the pile (eval/results/employer-session, dataset labels: noisy).
    holdAt: 35, // other applicants at or above this go to human review; below it, "not selected" (a human still confirms)
    requireHumanReviewForReject: true, // no fully automated rejections (NYC LL144 / EU AI Act posture)
    // Hidden gem = top quarter on ApplyPilot's score but bottom half on keyword matching, within the same role.
    hiddenGemTopShare: 0.25,
    hiddenGemKeywordShare: 0.5,
    enrichPublicLinks: false, // fetch GitHub/portfolio links the candidate put on their own resume
  },
};

function merge(a, b) {
  if (Array.isArray(b) || typeof b !== 'object' || b === null) return b ?? a;
  const out = { ...a };
  for (const [k, v] of Object.entries(b)) out[k] = k in a ? merge(a[k], v) : v;
  return out;
}

let cached;
export function config() {
  if (cached) return cached;
  const file = process.env.APPLYPILOT_CONFIG || 'applypilot.config.json';
  const user = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  cached = merge(DEFAULTS, user);
  if (process.env.APPLYPILOT_HOME) cached.home = process.env.APPLYPILOT_HOME;
  return cached;
}

// Each signed-in person has their own data folder: requests (and the work they start) run inside account.run(),
// so every read and write of the store lands in that person's folder. Outside a request (the CLI, tests) it is the
// base home. Things that belong to the computer, not a person (model connection, visa registers, the Google app
// client, job-source API keys, the account list) use sharedPath.
export const account = new AsyncLocalStorage();
export const homePath = (...p) => join(account.getStore()?.home || config().home, ...p);
export const sharedPath = (...p) => join(config().home, ...p);
