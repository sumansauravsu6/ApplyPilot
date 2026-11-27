# ApplyPilot

**An agentic hiring harness for both sides of the table, with optional AutoForms browser integration.**

- **Candidates** get a job-search copilot. It searches on your preferences, not just a job title, and reads every posting against your real experience and goals. It goes referral-first, applies through the company's own ATS with your approval, follows up on time, and preps you for the interview with a cited company brief.
- **Employers** get a screening agent that replaces keyword filtering with evidence. It builds a skills rubric from the JD, screens blind, scores every criterion with quoted evidence, and flags the "hidden gems" a keyword ATS would have rejected. A person makes every decision. Every candidate gets specific feedback and suggestions for other roles.

The design comes from the market research in [docs/MARKET_RESEARCH.md](docs/MARKET_RESEARCH.md): what talent teams use, why candidates hate auto-apply bots, and what the 2026 AI-hiring laws require.

```
                    ┌────────────────────── ApplyPilot harness ──────────────────────┐
 Candidate ──CLI──▶ │ profile ─ discover ─ evaluate ─ tailor ─ apply ─ follow-up ─ prep│
                    │      │         │                    │                          │
                    │   sources   research (web search)   ├─ native apply ──┐        │
                    │ (Greenhouse,                        │                 ▼        │
                    │  Lever, Ashby, any page via         │      requisition ─ screen ─ decide ─ feedback │ ◀──CLI── Employer
                    │  AutoForms)                         │        (rubric)  (blind)  (human)  (+alt roles)
                    │                                     ▼                                 │
                    │                              AutoForms CDP  ──▶ Chrome (company ATS forms) │
                    │  policy: approvals · rate limits · redaction · untrusted-content fencing │
                    │  store (.applypilot/) · append-only audit log · outbox                   │
                    └──────────────────────────────────────────────────────────────────────────┘
```

## Setup on a new laptop

Install [Git](https://git-scm.com/) and [Node.js 22 or newer](https://nodejs.org/) (including npm). In PowerShell, run:

```powershell
git clone https://github.com/sumansauravsu6/ApplyPilot.git
cd ApplyPilot
node --version
npm ci
Copy-Item .env.example .env
```

Edit `.env` to select a backend. To try the CLI without an API key, set `APPLYPILOT_BACKEND=mock` in that file, then run:

```powershell
node bin/applypilot.mjs help
node bin/applypilot.mjs candidate init --resume examples/candidate/resume.md --prefs examples/candidate/preferences.json
node bin/applypilot.mjs candidate eval examples/employer/jd-backend.md --company "Example" --title "Backend Engineer"
node bin/applypilot.mjs candidate board
npm test
```

Run commands from the project directory. The mock backend is for demos and tests, not real hiring decisions. Local profiles, applications and audit logs are stored in `.applypilot/`; keep this directory and your `.env` private.

For real model calls, choose one of these backends in `.env`:
- `api` (default): the Claude Messages API. Set `ANTHROPIC_API_KEY`, or sign in with `ant auth login`.
- `claude-code`: the signed-in Claude Code CLI (`claude auth login`), with no API key.
- `openai`: any OpenAI-compatible endpoint (OpenAI, Azure OpenAI, a gateway). Set `OPENAI_BASE_URL`, `OPENAI_API_KEY` and `OPENAI_MODEL` to values supported by your provider. It has no web search, so research briefs come from the model's own knowledge.
- `mock`: deterministic offline responses for tests and demos. No network or key; scores still respond to the input text.

The copied example selects `openai`, so change it to `mock` or configure your endpoint before running a model-dependent command. Real model calls can incur provider charges.

### Optional browser integration

Web-page reading and web applications require Chrome and a separate `autoforms-cdp` checkout containing `cdp.mjs` and its own installed dependencies. AutoForms is not included in this repository; obtain it separately. Place it next to this checkout as `autoforms-cdp`, or set `AUTOFORMS_CDP_PATH` in `.env` to its absolute path. Install its dependencies with `npm ci` in the AutoForms directory. Native applications, the offline demo and `npm test` do not require it. The browser apply agent also requires the `api` backend.

To customize settings, copy `config/applypilot.example.json` to `applypilot.config.json`; see that file for the available options. Both this local configuration and `.env` are ignored by Git.

**Matcher options** (`matcher` in the config, all off until validated on the eval):
- `effort: "low"`: cheaper judging.
- `cascade.enabled`: a cheap model judges first, and only uncertain scores go to the main model.
- `selfConsistency.samples`: extra samples averaged, only for borderline scores.
- `batch: true`, or the `--batch` flag on `candidate discover` / `employer screen`: Message Batches, 50% cheaper.

Prompt caching is always on: the candidate profile and the rubric are cached prefixes.

The browser apply agent needs the `api` backend. The default model is `claude-opus-5-5`. Copy `config/applypilot.example.json` to `applypilot.config.json` to change the model, the effort per task type, thresholds or approvals. If your gateway rejects beta parameters, set `"refusalFallback": false`.

## Candidate workflow

```powershell
node bin/applypilot.mjs candidate init --resume examples/candidate/resume.md --prefs examples/candidate/preferences.json
```
```powershell
node bin/applypilot.mjs candidate contacts examples/candidate/contacts.json
```
```powershell
node bin/applypilot.mjs candidate discover --limit 10
```
```powershell
node bin/applypilot.mjs candidate board
```

| Step | What happens |
|---|---|
| `init` | The resume (PDF or text) becomes a **master profile**: facts copied exactly, with evidence for each skill. Your preferences JSON holds roles, locations, remote policy, salary floor, stack, company stage, visa needs, dealbreakers, career goals and sources. |
| `discover` | Pulls postings from public ATS job boards (`greenhouse`, `lever`, `ashby`: official APIs, company apply pages) or any listing page (`{ "type": "page", "url": ... }`, read through AutoForms). Open requisitions from employers on ApplyPilot are included too. A free deterministic prefilter runs first: title, location, remote region, exclusions. Claude then evaluates the survivors requirement by requirement, crediting transferable experience and weighing preferences and career value. The fit score is computed in code (skills 50%, preferences 30%, career value 20%) and capped when a dealbreaker is hit. Every job lands in one of three tiers: **strong match** (score ≥ 45, about 87% really fit on human-labelled pairs; queued to apply), **stretch** (25–44, about half fit; shown with the gaps to address) or **not a fit** (below 25, or a dealbreaker; hidden unless you force it). Postings are flagged when they have no salary, look stale or like a ghost job, have a thin description, or are remote with unclear country eligibility. |
| `eval <url\|file>` | Evaluates one posting you found yourself. |
| `research <company>` | Builds a company brief with web search: funding and runway, momentum, layoffs and risks, culture, comp signals, and reasons to join or be careful. Every fact is cited. Cached for 14 days. |
| `referrals` | Drafts referral asks to people you know at companies on your shortlist. Referred candidates are hired up to 11x more often than cold applicants. |
| `tailor <app>` | Tailored summary, lead bullets, cover note and screening answers. **Truthfulness guardrail:** every claim must cite the profile text it came from, and code flags any claim it can't find there. |
| `apply <app>` | **Native:** if the employer is on ApplyPilot, the application lands in their pipeline as structured data. **Web:** an agent runs the company's form through AutoForms (scan → fill with `submit=false` → fix → submit). It uploads the resume via CDP and asks you for anything it can't answer truthfully, plus passwords and CAPTCHAs. **You approve before anything is submitted.** It blocks duplicates and stops at 15 a day and 3 per company in 30 days. |
| `followups` | Drafts follow-ups on day 7 and day 21 (two at most) and a thank-you after each interview. |
| `send <msg>` | Approve a draft into `.applypilot/outbox/`. Gmail and other channels plug in here. |
| `status <app> interviewing\|offer\|rejected` | Keep the tracker current. |
| `prep <app>` | Interview pack: the role decoded, your pitch, likely questions mapped to STAR stories from your real experience, gaps, questions to ask, and a join-or-not checklist. |

## Employer workflow

```powershell
node bin/applypilot.mjs employer req create --company "Acme Pay" --jd examples/employer/jd-backend.md --location Bengaluru
```
```powershell
node bin/applypilot.mjs employer req approve <reqId> --rubric .applypilot/requisitions/<reqId>/rubric.json
```
```powershell
node bin/applypilot.mjs employer intake <reqId> examples/employer/applicants
```
```powershell
node bin/applypilot.mjs employer screen <reqId>
```
```powershell
node bin/applypilot.mjs employer shortlist <reqId>
```

| Step | What happens |
|---|---|
| `req create` | JD → skills-based rubric: 5–9 weighted criteria (must-have, nice-to-have, competency, impact, values). Each has **equivalents** (adjacent skills that earn credit), 0/2/4 scoring anchors, and job-related knockouts only. Degrees, years of experience and protected traits are never criteria. |
| `req approve` | Edit `rubric.json` (weights, criteria, knockouts), then approve it. The rubric is versioned by hash, and every score records the version it used. |
| `screen` | **Two-stage blind screening.** (1) An extractor builds a blind profile: no name, contact details, photo, age, dates, pronouns, nationality, school or employer names. Code then strips protected fields and redacts again. (2) A separate scorer sees only the blind profile and the rubric. It scores each criterion 0–4 with verbatim evidence; **no evidence means unknown, not zero.** The overall score, coverage and recommendation are computed in code. Each candidate also gets a classic keyword-ATS score, and a large gap marks them as a **hidden gem**. Every applicant gets a **tier**: **strong** (the top N eligible for the role: advance), **review** (score ≥ `holdAt` 35, missing information, or a knockout to confirm: a recruiter looks) or **below** (not selected; a human still confirms). The shortlist lists strong first, then review, then below. |
| `decide <applicant> advance\|hold\|reject` | A human decision, logged alongside the agent's recommendation and whether the human agreed with it. Rejections always need a person, even if `autoApprove` lists them. Knockout failures go to review, never to automatic rejection. |
| `feedback <applicant>` | Specific, job-related feedback (strengths, gaps, how to close them) and **alternate open roles** that fit the evidence. If the candidate applied through ApplyPilot, their tracker updates too. |
| `kit <req>` | Structured interview kit from the same rubric: questions per criterion, probes, and what strong and weak answers sound like. |
| `report <req>` | Funnel, hidden gems, candidates a keyword ATS would have missed, the human override rate, and **adverse impact**: selection rates and four-fifths impact ratios from voluntary self-identification (`selfId`, stored apart and never sent to a model). |
| `comp --title --location` | Market pay band for a **role** from public data. ApplyPilot never looks up an individual's private salary. |

## Guardrails (and why)

| Guardrail | Where | Reason |
|---|---|---|
| Human approval before submit, send, reject, advance | `src/policy.mjs` `approve()` | Candidate trust (auto-apply bots rate ~2/5 on Trustpilot); NYC LL144, Colorado SB 26-189, EU AI Act human oversight |
| Blind profile + `stripProtected` + `redact` | `src/employer/screen.mjs`, `src/policy.mjs` | LLM name bias (UW 2024); Illinois HB 3773 proxy ban |
| Unknown ≠ zero; equivalents credited | rubric + scorer + `aggregate()` | The false negatives of keyword filtering |
| Scores computed in code | `aggregate()`, `fitScore()` | Reproducible and auditable |
| Append-only audit log | `.applypilot/audit.jsonl` | Bias audits, explanation duties, 3-year retention |
| Untrusted-content fencing | `untrusted()` with secret per-install markers, stable per document (cache-friendly) | Prompt injection from job pages and resumes |
| Ingestion hygiene | `sanitizeDocument()` on every resume and JD | ~1% of real resumes hide injections or stuffed keywords; instruction-like lines are removed and stuffing flagged |
| Demographic cues removed in code | `redactIdentity()` + `redact()`: name line, graduation years, identity-linked affiliations, caregiving gaps, interests | Blind profiles leak demographics through proxies; code removal doesn't rely on the model obeying "omit" |
| Rate limits + duplicate block | `canApply()` | Quality over volume; avoids ATS spam flags and platform bans |
| Truthfulness check | `tailor()` claims trace | Tailoring must never invent experience |

## Layout

```
bin/applypilot.mjs          CLI for both sides
src/config.mjs              defaults + applypilot.config.json
src/llm.mjs                 Claude calls: structured outputs, web search, agent tool runner, refusal fallback, usage
src/policy.mjs              approvals, redaction, rate limits, untrusted-content fencing
src/store.mjs               JSON store, audit log, artifacts
src/schemas.mjs             zod schemas for every structured judgement
src/browser.mjs             AutoForms CDP adapter (+ resume upload via DOM.setFileInputFiles)
src/sources.mjs             Greenhouse / Lever / Ashby APIs, any page via AutoForms, prefilter, posting flags
src/research.mjs            company brief, market comp
src/candidate/*.mjs         profile, jobs (discover/evaluate), apply (tailor/agent/native), outreach (referrals, follow-ups, tracker, prep)
src/employer/*.mjs          requisition (rubric, intake, interview kit), screen (blind scoring, role-relative shortlist), decide (decisions, feedback, report)
src/routing.mjs             judge routing: cascade, self-consistency, sample merging
src/match/*.mjs             v2 structured matcher (extract, normalise, compare, adjudicate): the Fit & Gap explanation layer
src/backends/*.mjs          claude-code, openai and mock backends
scripts/e2e-live.mjs        live end-to-end run of both flows with time, tokens and cost per step
eval/                       accuracy, robustness, fairness and gold-set tooling (see eval/README.md)
docs/                       market research, decision-harness design, matcher improvement research and roadmap
examples/                   a candidate (resume, prefs, contacts) and an employer (JD + 4 applicants, one a hidden gem)
docs/MARKET_RESEARCH.md     the research this design is based on
```

## Tests

```powershell
npm test
```
```powershell
npm run test:browser
```

`npm test` covers:
- redaction and ingestion hygiene
- scoring and aggregation, the role-relative shortlist, rank-based hidden gems
- candidate verdicts, cascade and self-consistency routing
- the v2 matcher
- rate limits, approvals, forced human review of rejections, and the four-fifths report
- **an end-to-end run of both flows through the CLI** on the mock backend: post a role, discover and apply natively, screen (including batch), shortlist, decide, send feedback that updates the candidate's tracker, interview kit, report, outcomes export

Other runs:

```powershell
npm run e2e:live -- --backend api --yes
```

That runs the same flow against a real backend and writes per-step time, tokens and cost to `eval/results/`. Leave off `--yes` to only check that the backend is configured.

`test:browser` opens Chrome through AutoForms and fills, uploads to and submits a local application form.

## Not done yet

- LinkedIn (search, contacts, messaging) is deliberately left out for now. Contacts come from a JSON file.
- Sending is draft → approve → outbox. Gmail and other channel integrations are the next step.
- Single-user JSON store; move to a database for multi-tenant use.
- Candidate-facing notice of AI use is shown for native applications. Employers using ApplyPilot on uploaded resumes must give their own notice where the law requires it (NYC LL144: 10 business days before use).
