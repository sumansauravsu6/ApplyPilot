# ApplyPilot

**Your job search on autopilot, run from your own computer.** ApplyPilot searches job sites and company career pages in the countries you choose. It judges every posting against your real resume and rules, then applies on the company's own site in a real Chrome window, the way you would by hand. Anything only you can answer comes to you as a question, and the answer is reused on every later form.

It also has an employer side: blind, evidence-based screening against a skills rubric, with a person making every decision.

- [What it does](#what-it-does)
- [Setup](#setup)
- [Use it from your AI tool (MCP)](#use-it-from-your-ai-tool-mcp)
- [Using the app, step by step](#using-the-app-step-by-step)
- [Features in detail](#features-in-detail)
- [Model connections](#model-connections)
- [Your data and privacy](#your-data-and-privacy)
- [Troubleshooting](#troubleshooting)
- [Command line](#command-line-candidate)
- [Employer workflow](#employer-workflow)
- [Guardrails](#guardrails-and-why)
- [Project layout](#project-layout)
- [Tests](#tests)
- [Not done yet](#not-done-yet)

The design comes from the market research in [docs/MARKET_RESEARCH.md](docs/MARKET_RESEARCH.md): what talent teams use, why candidates hate auto-apply bots, and what the 2026 AI-hiring laws require.

## What it does

| | |
|---|---|
| **Job search** | Searches job APIs, the national job portals for each country you pick (Naukri, Hirist, foundit, Indeed, Reed, Bayt, …), and about 1,300 company career sites (Greenhouse, Lever, Ashby, Workable and others). Only jobs you have never seen or applied to come up. |
| **Smart filtering** | Titles are checked before any posting is opened. Sales, pre-sales, delivery, account management, marketing and recruiting roles are left out unless your own roles name them. Location, remote setup, experience, pay and visa rules come from your profile. Old and new city names match (Bangalore = Bengaluru). |
| **Fit judging** | A model reads each posting against your profile requirement by requirement. Every job is sorted into **Strong match**, **Stretch** or **Not a fit**, with the reasons. |
| **Live dashboard** | Shows what is happening this minute: which site is being searched, which job is being judged, which company it is applying to. Each job appears the moment it is judged. |
| **Apply all** | One click applies to every match, one job at a time. Pause, Stop and Resume keep your place, even after ApplyPilot is closed. |
| **Human-like form filling** | Fills forms from your saved answers, uploads your resume as a PDF, and handles styled dropdowns, Yes/No buttons and type-ahead boxes with real clicks and keystrokes. |
| **Sign-ins done for you** | Uses **Sign in with Google** with the Google account in ApplyPilot's Chrome and steps through Google's account chooser and consent screens. Where a site needs its own account (Workday, Oracle, iCIMS, SuccessFactors…), it signs up with your email and a strong password it makes and keeps on this computer (`.applypilot/vault`, never sent to the AI). Email codes and verify / reset links are read from Gmail and opened for you. Only a phone code, a CAPTCHA or Google asking to confirm it is you comes to you. |
| **Paste a link** | Found a job yourself? Paste its link (or several) and ApplyPilot reads the posting, checks you never applied, and applies. |
| **Action needed** | A question only you can answer (or a password, code or CAPTCHA) becomes a card. The application waits, filled in, while the others go on. Once you answer, it continues in the same tab. For dropdown questions you pick from the same options the site offers. |
| **Never applies twice** | A ledger of every job seen and applied to. A job counts as the same job when the company and role match, whichever site or link it came from. |
| **Autopilot** | Runs a full search-judge-apply round every few hours while the app is open. |
| **Visa sponsorship** | For jobs abroad, it checks the posting's wording and the official sponsor registers (UK, Netherlands, Ireland, Denmark, Canada, US H-1B, Portugal). |
| **Gmail (optional, read-only)** | Reads only job-related mail. It moves applications forward (interview, assessment, rejection, offer) and reads email verification codes during sign-up. |
| **Your choice of model** | Claude Code CLI, GitHub Copilot CLI, a local model (Ollama, LM Studio), the Claude API, or any OpenAI-compatible endpoint. No API key is needed with a signed-in CLI. |

## Setup

### 1. Install

Install [Git](https://git-scm.com/) and [Node.js 22 or newer](https://nodejs.org/). Then, in PowerShell:

```powershell
git clone https://github.com/sumansauravsu6/ApplyPilot.git
```
```powershell
cd ApplyPilot
```
```powershell
npm ci
```

### 2. Browser automation (for searching portals and applying)

To read job portals and fill application forms, ApplyPilot drives Chrome through the **AutoForms CDP** engine, which is included in `vendor/autoforms-cdp` (MIT licence). Nothing else to install. To use another copy, set `AUTOFORMS_CDP_PATH` in `.env` to its folder.

Chrome must be installed. ApplyPilot uses its own Chrome profile, so your normal browser is not touched. Sign in to sites there once and the logins stay.


### 3. Start the app

```powershell
npm run ui
```

Open http://127.0.0.1:4317. The app only listens on your own computer.

The app has three screens:

- **Jobs**: pick your countries once, press **Find jobs**, and review the matches (strong ones are pre-ticked). Press **Start applying** to send them, or switch to **Autonomous** and ApplyPilot searches every few hours and applies by itself. One progress bar shows Search → Match → Apply. Questions only you can answer are asked once, under "Needs you", and remembered for every form. Found a job yourself? Open **Found a job yourself?**, paste one or more links, and ApplyPilot reads each posting, checks you never applied to it, judges it, and applies (or just adds it to your matches).
- **Tracker**: every application from "applying" to an offer, with how far along it is, which ones have gone quiet (2+ weeks, a month), and follow-ups that are due. Let ApplyPilot check Gmail and replies move the cards for you. It asks once: with your OK it opens Gmail in its own browser (where you are signed in) every two hours and reads the list of job emails, without opening or marking anything read; during an application it opens the one email with a verification code or link. No Google Cloud setup. Connecting through Google (Settings › Gmail) is the other way, and also works with the browser closed.
- **Settings**: countries and roles, how to apply, daily limit, Gmail, resume and AI connection. **Advanced** adds work style, cities, companies and title words to skip, dealbreakers, posting age, salary-only, pay floor, job types, a minimum fit score and per-company limit for autonomous mode, active hours, every answer forms ask, and a CSV export of your applications.

**Accounts.** The first time, you create an account; it keeps everything already set up on this computer. Others can add their own accounts, each with a separate resume, jobs, applications and Gmail (under `.applypilot/users/<id>`). Once the first account has added a Google client (Settings › Gmail, one time), everyone gets **Continue with Google**, which signs in and connects Gmail read-only in one step. The browser that applies is shared: while it works for one account, another account's search or apply waits until it finishes.

Nothing is ever applied to twice: every job is checked against all past applications by company, role and country, whichever portal or link it came from. Job sources, fit rules, saved answers and the audit log are under **Settings → Open advanced settings** (http://127.0.0.1:4317/advanced).

`npm run ui` and `npm start` run Node with `--use-system-ca`, which trusts the certificates your computer trusts. On a company laptop whose network inspects HTTPS traffic, job APIs fail without it (`UNABLE_TO_GET_ISSUER_CERT_LOCALLY`).

## Use it from your AI tool (MCP)

ApplyPilot also runs as an **MCP server**, so the AI tool you already use becomes your job-search assistant. It works in any tool that supports MCP: Cursor, VS Code (GitHub Copilot), Google Antigravity, Windsurf, Claude Code, Claude Desktop, Kiro, Gemini CLI, OpenAI Codex, GitHub Copilot CLI, JetBrains AI Assistant, Zed, Cline and others. Your AI reads your resume, judges which jobs fit and fills the forms. ApplyPilot does the searching, keeps the never-apply-twice record, drives Chrome like a person (real clicks, key-by-key typing, opening and scrolling dropdowns), tracks every application and reads replies from Gmail. No API key is needed: your AI tool's own model does the thinking.

### Quickest: nothing to download

You need [Node.js 22 or newer](https://nodejs.org/) and Chrome. Then click your tool:

[![Add to Cursor](https://cursor.com/deeplink/mcp-install-dark.svg)](https://cursor.com/install-mcp?name=applypilot&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsImFwcGx5cGlsb3QiLCJtY3AiXX0%3D)
[![Add to VS Code](https://img.shields.io/badge/VS_Code-Add_ApplyPilot-0098FF?logo=visualstudiocode&logoColor=white)](https://insiders.vscode.dev/redirect/mcp/install?name=applypilot&config=%7B%22type%22%3A%22stdio%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22applypilot%22%2C%22mcp%22%5D%7D)
[![Add to VS Code Insiders](https://img.shields.io/badge/VS_Code_Insiders-Add_ApplyPilot-24bfa5?logo=visualstudiocode&logoColor=white)](https://insiders.vscode.dev/redirect/mcp/install?name=applypilot&quality=insiders&config=%7B%22type%22%3A%22stdio%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22applypilot%22%2C%22mcp%22%5D%7D)

Or set up every AI tool on your computer at once (Cursor, VS Code, Antigravity, Windsurf, Claude, Kiro, Gemini CLI, Codex, Copilot CLI) with one command:

```powershell
npx -y applypilot setup
```

Or paste this into any tool's MCP settings (Antigravity, Windsurf, Claude Desktop, Kiro, JetBrains, Cline…):

```json
{ "mcpServers": { "applypilot": { "command": "npx", "args": ["-y", "applypilot", "mcp"] } } }
```

On Windows, if the tool says it cannot start `npx`, use `"command": "cmd", "args": ["/c", "npx", "-y", "applypilot", "mcp"]` (the setup command already does this). For Claude Code: `claude mcp add applypilot -s user -- npx -y applypilot mcp`.

The first start downloads ApplyPilot from npm (a few seconds); later starts are instant. `npx -y applypilot@latest setup` updates it. Restart or reload your tool, then say: **"Set me up with ApplyPilot and find me jobs."**

### Install from a download (to change the code)

In PowerShell (or any terminal):

```powershell
git clone https://github.com/sumansauravsu6/ApplyPilot.git
```
```powershell
cd ApplyPilot
```
```powershell
npm ci
```
```powershell
npm run setup
```

`npm run setup` finds the AI tools on your computer and adds ApplyPilot to each one's MCP settings: Cursor, VS Code, VS Code Insiders, Google Antigravity, Windsurf, Claude Desktop, Claude Code, Kiro, Gemini CLI, OpenAI Codex and GitHub Copilot CLI. Other MCP servers in those files are kept, and the old file is saved next to it as `.bak`. It then prints a snippet to paste into any other tool. Restart your AI tool (or reload its MCP servers) afterwards.

Options: `npm run setup -- --only cursor,vscode` sets up only those tools; `--dry-run` shows what it would change; `--home <folder>` keeps your data in that folder instead of `~/.applypilot`.

### Adding it by hand

Every tool runs the same command: Node with the full path to `bin/applypilot-mcp.mjs`. Replace the path with where you cloned ApplyPilot.

| Tool | Where | Format |
|---|---|---|
| Cursor | `~/.cursor/mcp.json` | `mcpServers` |
| VS Code, Visual Studio | *MCP: Open User Configuration*, or `.vscode/mcp.json` | `servers` (with `"type": "stdio"`) |
| Google Antigravity | Agent panel › … › MCP Servers › Manage › View raw config (`~/.gemini/config/mcp_config.json`) | `mcpServers` |
| Windsurf | `~/.codeium/windsurf/mcp_config.json` | `mcpServers` |
| Claude Desktop | Settings › Developer › Edit config | `mcpServers` |
| Claude Code | `claude mcp add applypilot -s user -- node <path>\bin\applypilot-mcp.mjs` | command |
| JetBrains AI Assistant, Cline, Kiro, Gemini CLI | their MCP settings | `mcpServers` |
| Zed | `settings.json` | `context_servers` |
| OpenAI Codex | `~/.codex/config.toml` | `[mcp_servers.applypilot]` |

`mcpServers` format:

```json
{ "mcpServers": { "applypilot": { "command": "node", "args": ["C:\\path\\to\\ApplyPilot\\bin\\applypilot-mcp.mjs"] } } }
```

VS Code format:

```json
{ "servers": { "applypilot": { "type": "stdio", "command": "node", "args": ["C:\\path\\to\\ApplyPilot\\bin\\applypilot-mcp.mjs"] } } }
```

If your tool is started from a dock or start menu and cannot find `node`, use the full path to Node (`where node` on Windows, `which node` on macOS and Linux). `npm run setup` already does this.

### Using it

Say to your AI: **"Set me up with ApplyPilot and find me jobs."** Tools that list MCP prompts also offer a `job_search` prompt that starts the same thing. It goes like this:

1. **Sign in.** A browser tab opens: *Continue with Google*, or email and password. Your data stays on your computer in `~/.applypilot`.
2. **Set up.** Give it your resume's path and the countries and roles you want. It saves your profile and standard form answers.
3. **Search.** `find_jobs` searches in the background and says about how long it takes (learnt from your past searches; a few minutes for one country). Your AI then calls `wait_for_results`, which returns as soon as the search is done, instead of checking again and again. Each search checks 60 company career sites and 4 browser portals, your countries first, and the next search goes on where it stopped. Your AI judges each new posting and shows you the matches. A job you have seen or applied to never comes back.
4. **Apply.** For each job you pick (or every strong match, if you say so), it opens the application in ApplyPilot's Chrome, quick-fills it from your answers, fills the rest like a person, and asks you anything only you know. Passwords, CAPTCHAs and phone codes are left to you in that window.
5. **A job you found yourself.** Paste the link: "Apply to https://…". It reads the posting on its own site, checks you never applied to it, and applies.
6. **Track.** "Show my tracker", "Mark Zalando as interviewing", "Check my Gmail". To connect Gmail (read-only), or to see everything at once, say **"Open my dashboard"**: it opens the web app already signed in.

| Tools your AI gets (39, under Cursor's 40-tool limit) | |
|---|---|
| Account | `sign_in`, `whoami`, `sign_out`, `open_dashboard` |
| Setup | `read_resume`, `save_profile`, `set_preferences`, `save_answer` |
| Search and judging | `find_jobs`, `wait_for_results`, `search_status`, `stop_search`, `jobs_to_judge`, `record_fit`, `list_matches`, `get_job`, `add_job_link`, `skip_job` |
| Applying | `start_application`, `quick_fill`, `read_fields`, `pick_option`, `choose_radio`, `type_into`, `fill_like_human`, `real_click`, `scroll`, `press_key`, `click`, `screenshot`, `read_page`, `open_url`, `list_file_inputs`, `upload_resume`, `email_code`, `submit`, `finish_application` |
| Tracking | `tracker`, `set_status`, `check_gmail` |

The tool definitions use only the JSON Schema features every client accepts (Gemini-based tools such as Antigravity are the strictest).

**Sign-in.** ApplyPilot ships with hosted sign-in (Google, or email and password, through [Auth0](https://auth0.com/)), set in `config/auth.json`. Only public values are there: ApplyPilot signs in with PKCE and keeps no secret. To use your own Auth0 tenant, create a *Native* application, allow the callback URLs `http://127.0.0.1:4317/auth/callback` and `http://127.0.0.1:4318/auth/callback` and the logout URL `http://127.0.0.1:4317/`, and put its domain and client ID in `config/auth.json` (or `AUTH0_DOMAIN` and `AUTH0_CLIENT_ID`). Set `APPLYPILOT_LOCAL_SIGNIN=1` for local accounts only (offline, or a computer only you use).

## Using the app, step by step

### First run

A guide walks you through six steps:

1. **Connect**: pick how ApplyPilot reaches a model. Installed CLIs and local model servers are detected automatically. See [Model connections](#model-connections).
2. **Resume**: drop a PDF, Word (.docx), Markdown or text resume.
   - It is read on your computer. Name, email, phone and links are filled by rules straight away; the model fills experience, skills and education.
   - ApplyPilot keeps one PDF named `<Your_Name>_Resume.pdf` and attaches it on every form. A non-PDF resume is printed to PDF once.
3. **What to look for**: countries first, then roles, work setup (remote, hybrid, on-site) and title keywords.
   - You name countries, not sites. The page shows, country by country, which job sites, APIs, company career sites and sponsor lists will be used.
   - Cities narrow your home country only.
4. **Your rules**: maximum required experience, role types to skip (internship, trainee, sales…), minimum pay, job types at home and abroad, and whether you need visa sponsorship abroad. Jobs that break these rules are never applied to.
5. **Common application questions**: contact details, links, experience, work eligibility, current and expected pay, notice period, voluntary self-identification. These fill every form.
6. **Go**: sign in to Google once in the ApplyPilot browser (for "Continue with Google" on job sites), optionally connect Gmail, and choose whether to turn on autopilot.

### Daily use

1. **Search.** On the **Dashboard**, click **Search now** (or **Find jobs now** on the Jobs page).
   - The Job search card shows what it is doing: which site, which country and query, and each job as it is judged.
   - Matches appear straight away, grouped as **Strong matches**, **Stretch** and **Not a fit**.
   - Click **Stop search** at any time; the jobs judged so far stay listed.
2. **Review.** Click a job to see its fit score, the reasons, the gaps and the posting. **Jobs** lists every match from every search, best first.
3. **Apply.** Click **Apply all** to apply to every match, or **Apply to these** on one group. ApplyPilot applies one job at a time and shows the company, step and progress live.
   - **Pause** holds everything at the next step and submits nothing while paused.
   - **Stop** ends the run. **Resume** continues from where it stopped, finishing a half-done form in its tab. This works even after ApplyPilot was closed.
4. **Answer questions.** **Action needed** lists what only you can answer: a form question, a password, a phone code, a CAPTCHA.
   - Each question has its own card, and the same question from several applications is one card.
   - Questions with choices show the site's own options: a dropdown for short lists, a search-as-you-type box for long ones like countries.
   - Your answer is saved for every future form. Every application that was waiting only on answers continues in its filled-in tab.
5. **Track.** **Applications** is the tracker (shortlisted, applied, interviewing, offer, rejected). **Inbox** shows job mail when Gmail is connected.
6. **Tomorrow.** Run **Search now** again. Only new jobs come up: nothing you have seen or applied to before, from any site.

### Pages

| Page | What it is for |
|---|---|
| **Dashboard** | What ApplyPilot is doing now, the live log, Pause/Stop, the Job search card with Apply all, stats and each autopilot round's report. |
| **Action needed** | Questions, sign-ins, codes and CAPTCHAs waiting for you. |
| **Jobs** | Every match, best first, with fit score, reasons and flags. |
| **Applications** | The tracker for everything shortlisted, applied to or in progress. |
| **Inbox** | Job-related mail read from Gmail, classified, with the replies that need action. |
| **Job sources** | The search plan country by country. Turn sources on or off, and add a niche board, a careers page or a search URL with `{query}`. |
| **Profile & answers** | What was read from your resume, the kept PDF, your saved answers. Replace the resume here; answers you gave are kept. |
| **Settings** | Model connection, autopilot schedule and limits, browser steps per application, show the browser while it works. |

## Features in detail

**Job search.** Each source's postings are filtered and judged while the other sources are still being searched, so the first matches show within minutes.
- Titles are matched as whole words ("rag" does not match "Storage") before any posting is opened, so no time is spent reading sales or delivery descriptions.
- Portals get several searches each: your role titles and your title keywords.
- A site that stops answering is skipped after a few minutes instead of stalling the search, and a job API that fails is retried twice.
- Sources that did not answer are listed under the search card.

**Sources, per country.** Every source that covers a country you chose is searched there:
- job APIs and feeds;
- LinkedIn's logged-out listing (for discovery only);
- company career sites from a catalog of about 1,300 companies, rotated each round;
- the big national portals opened in the ApplyPilot browser with the right site for each country (in.indeed.com for India, uk.indeed.com and Reed for the UK, Naukri, foundit and Hirist for India, Bayt for the Gulf, …).

Portals are read the way a person scans them: the search opens in a background tab, the site's own job data is kept, and the page scrolls to load more. If a bot check appears, ApplyPilot waits for automatic checks to clear and retries like a person. A CAPTCHA is left for you and the portal is retried next time. Free API keys (such as Adzuna) are saved to `.applypilot/source-keys.json`.

**How it applies.** The steps are:
1. Open the posting and click Apply; sign in with Google where offered.
2. A model-free **quick fill** matches field labels to your saved answers, types them with real keystrokes and uploads the resume PDF.
3. An agent handles what is left, one field at a time.
4. It re-reads every answer, submits and confirms.

Some controls are not plain fields: a styled box that opens a list, Yes/No buttons, a type-ahead. For those, ApplyPilot finds the question on screen, clicks the control, reads the options that appear and clicks the closest one ("He/Him" picks "He / Him"). A field that fails twice becomes a question for you instead of being retried. Repeating the same action is noticed and stopped.

There is no step limit per application by default; set one in Settings. ApplyPilot uses one search tab and one apply tab. An application that stops for you keeps its tab open, filled in. The Chrome window stays minimized unless you turn on **Show the browser while it works**.

**Never applying twice.** Every job seen is recorded with its company and role. A job found again on another site, or under another link, is recognized and not shown again. A job already applied to is never applied to again, even if you pick it.

**Autopilot.** When turned on, it runs a round every 6 hours (configurable) while the app is open: search → filter → judge → tailor → apply. Strong and stretch matches are included by default. By default there is no daily cap, per-company cap or judging budget; set any of them in Settings (0 or empty means no limit). Turning autopilot on pre-approves its submissions. A one-off **Apply now** can ask before submitting. Autopilot never waits on you: anything it can't answer truthfully goes to **Action needed** and it moves on.

**Visa sponsorship abroad.** For a job outside your home country, ApplyPilot reads what the posting says about sponsorship. It also checks the employer against the official list for that country:
- the UK register of licensed sponsors;
- Dutch IND recognised sponsors;
- Irish employment permits;
- Danish SIRI fast-track companies;
- Canadian positive LMIA employers;
- US H-1B employers;
- Portugal's Tech Visa companies.

Lists are downloaded when first needed and refreshed weekly. If you need sponsorship, a job is dropped when the posting rules it out, or when the employer is missing from the country's register and the posting doesn't offer it. Kept jobs show a "sponsors visas" or "visa unclear" tag.

**Gmail** (optional, read-only). Create a free "Desktop app" OAuth client once; the Inbox page shows the steps. ApplyPilot then reads only job-related mail every two hours and classifies it as received, interview, assessment, rejection or offer. It moves matching applications forward and reads verification codes during sign-ups.

## Model connections

Open **Settings → Model connection** and click one. A connection that needs nothing typed (an installed CLI, a running local server) switches at once and is checked with one short test question. If the check fails you see the reason and a button to switch back. Your choice is saved to `.applypilot/connection.json`, is used by the CLI too, and takes precedence over `.env`.

| Backend | What you need |
|---|---|
| `claude-code` | The signed-in Claude Code CLI (`claude auth login`). No API key. Pick Opus, Sonnet or Haiku. |
| `copilot` | The signed-in GitHub Copilot CLI (`copilot login`). No API key. Optional `COPILOT_MODEL`. About 20–30 s per call; no web search. |
| `local` | Ollama (`http://localhost:11434/v1`) or LM Studio (`http://localhost:1234/v1`) with `LOCAL_MODEL` set. Nothing leaves your computer; small models are less accurate. |
| `api` | The Claude Messages API with `ANTHROPIC_API_KEY`. |
| `openai` | Any OpenAI-compatible endpoint (OpenAI, Azure OpenAI, a company gateway): `OPENAI_BASE_URL`, `OPENAI_API_KEY`, `OPENAI_MODEL`. |
| `mock` | Offline, deterministic answers for tests and demos. |

To configure it in a file instead, copy `.env.example` to `.env` and set `APPLYPILOT_BACKEND`. Real model calls can cost money with your provider.

**Advanced settings:** copy `config/applypilot.example.json` to `applypilot.config.json` to change the model, the effort per task, thresholds or approvals. Its `matcher` options are all off until validated:
- `effort: "low"`: cheaper judging.
- `cascade.enabled`: a cheap model first, the main model only for uncertain scores.
- `selfConsistency.samples`: extra samples for borderline scores.
- `batch: true`: Message Batches at half the cost, with results within 24 hours.

Prompt caching is always on. The default model is `claude-opus-5-5` (`APPLYPILOT_MODEL` overrides it).

## Your data and privacy

- Everything stays on your computer in `.applypilot/`: profile, answers, jobs, applications, the ledger, Gmail tokens, the audit log, uploaded resumes and their PDF copies. That folder, `.env` and `applypilot.config.json` are ignored by Git; keep them private.
- Resumes are read locally. Only the text needed for a judgement goes to the model connection you chose; with `local`, nothing leaves the machine.
- Passwords, card numbers and one-time codes are never read by the model. You type them in the browser.
- Job pages and resumes are treated as untrusted text, so instructions hidden in them are not followed.

## Troubleshooting

| Problem | What to do |
|---|---|
| A job API fails with `UNABLE_TO_GET_ISSUER_CERT_LOCALLY` or "fetch failed" | Start the app with `npm run ui` (it adds `--use-system-ca`), not `node ui/server.mjs`. |
| A search runs but the Jobs section stays empty | Look at "sources did not answer" under the Job search card. Check that your countries, cities and roles are set, and that the sources for your country are on under **Job sources**. The search line says how many postings were found and how many fit your filters. |
| A portal shows a CAPTCHA or asks you to sign in | Open the ApplyPilot Chrome window, solve it or sign in once; the portal is retried next search. |
| An application stopped halfway | Look in **Action needed**: it lists what it is waiting for, and the filled-in form stays open in its tab. |
| Too many slow sources while testing | Turn most of them off under **Job sources** and turn them back on later. |
| The model connection fails | **Settings → Model connection** shows the reason. Sign in to the CLI again or pick another connection. |

## Command line (candidate)

The app covers everything below; the CLI is useful for scripting and demos. To try it offline, set `APPLYPILOT_BACKEND=mock` in `.env`.

```powershell
node bin/applypilot.mjs help
```
```powershell
node bin/applypilot.mjs candidate init --resume examples/candidate/resume.md --prefs examples/candidate/preferences.json
```
```powershell
node bin/applypilot.mjs candidate discover --limit 10
```
```powershell
node bin/applypilot.mjs candidate board
```

| Step | What happens |
|---|---|
| `init` | The resume becomes a **master profile**: facts copied exactly, with evidence for each skill. The preferences JSON holds roles, locations, remote policy, salary floor, stack, company stage, visa needs, dealbreakers and goals. |
| `discover` | Pulls postings, runs the free prefilter (title, location, remote region, exclusions), then judges the survivors requirement by requirement. The fit score is computed in code: skills 50%, preferences 30%, career value 20%, capped when a dealbreaker is hit. The tiers are:<ul><li>**strong match**: score 45 or more; about 87% really fit on human-labelled pairs.</li><li>**stretch**: 25–44; about half fit.</li><li>**not a fit**: below 25, or a dealbreaker.</li></ul>Postings are flagged for no salary, staleness, ghost-job signs, a thin description or unclear remote eligibility. |
| `eval <url\|file>` | Judges one posting you found yourself. |
| `research <company>` | A cited company brief from web search: funding, momentum, layoffs, culture, pay signals. Cached for 14 days. |
| `contacts <file>` / `referrals` | Drafts referral asks to people you know at shortlisted companies. |
| `tailor <app>` | Tailored summary, bullets, cover note and screening answers. Every claim must cite your profile; code flags any it can't find. |
| `apply <app>` | **Native**, if the employer uses ApplyPilot. **Web**, through the company's form in the browser. You approve before anything is submitted unless autopilot is on. |
| `followups` | Follow-ups on day 7 and day 21, and a thank-you after each interview. |
| `send <msg>` | Approve a draft into `.applypilot/outbox/`. |
| `status <app> interviewing\|offer\|rejected` | Update the tracker. |
| `prep <app>` | Interview pack: the role decoded, your pitch, likely questions mapped to STAR stories from your real experience, gaps, questions to ask. |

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
| `req create` | JD → skills rubric: 5–9 weighted criteria with **equivalents** (adjacent skills that earn credit), 0/2/4 anchors and job-related knockouts only. Degrees, years and protected traits are never criteria. |
| `req approve` | Edit `rubric.json`, then approve it. The rubric is versioned by hash; every score records its version. |
| `screen` | **Two-stage blind screening.**<ol><li>An extractor builds a profile without name, contact details, dates, school or employer names; code strips and redacts again.</li><li>A separate scorer sees only that profile and the rubric, and scores each criterion 0–4 with quoted evidence. **No evidence means unknown, not zero.**</li></ol>A large gap between this score and a classic keyword score marks a **hidden gem**. Applicants are tiered as **strong**, **review** or **below**; a person confirms every outcome. |
| `decide <applicant> advance\|hold\|reject` | A human decision, logged next to the agent's recommendation. Rejections always need a person. |
| `feedback <applicant>` | Specific, job-related feedback and **alternate open roles** that fit the evidence. |
| `kit <req>` | A structured interview kit from the same rubric. |
| `report <req>` | Funnel, hidden gems, the human override rate and **adverse impact** (four-fifths ratios from voluntary self-identification, which is stored apart and never sent to a model). |
| `comp --title --location` | A market pay band for a role from public data. |

## Guardrails (and why)

| Guardrail | Where | Reason |
|---|---|---|
| Human approval before submit, send, reject, advance | `src/policy.mjs` `approve()` | Candidate trust; NYC LL144, Colorado SB 26-189 and EU AI Act human oversight |
| Blind profile + `stripProtected` + `redact` | `src/employer/screen.mjs`, `src/policy.mjs` | LLM name bias; Illinois HB 3773 proxy ban |
| Unknown ≠ zero; equivalents credited | rubric + scorer + `aggregate()` | The false negatives of keyword filtering |
| Scores computed in code | `aggregate()`, `fitScore()` | Reproducible and auditable |
| Append-only audit log | `.applypilot/audit.jsonl` | Bias audits, explanation duties, retention |
| Untrusted-content fencing | `untrusted()` with secret per-install markers | Prompt injection from job pages and resumes |
| Ingestion hygiene | `sanitizeDocument()` on every resume and JD | Hidden instructions and keyword stuffing |
| Duplicate block and optional rate limits | `canApply()`, `ledger.mjs` | Never the same job twice; caps when you want them |
| Truthfulness check | `tailor()` claim tracing | Tailoring must never invent experience |

## Project layout

```
bin/applypilot.mjs          CLI for both sides
ui/                         the local app (server.mjs + index.html)
src/config.mjs              defaults + applypilot.config.json
src/llm.mjs                 model calls: structured outputs, web search, browser agent loop, usage
src/backends/*.mjs          claude-code, copilot, openai (also local models) and mock backends
src/connection.mjs          model connection chosen in the UI, machine detection
src/policy.mjs              approvals, redaction, rate limits, untrusted-content fencing
src/store.mjs               JSON store, audit log, artifacts
src/schemas.mjs             zod schemas for every structured judgement
src/activity.mjs            live activity, pause/stop, the dashboard log
src/browser.mjs             AutoForms CDP adapter (+ resume upload)
src/discovery.mjs           automatic search, country by country, with timeouts
src/portalsearch.mjs        reads a portal search in the browser like a person
src/sources.mjs             ATS board APIs, title/location prefilter, posting flags
src/sponsors.mjs            official visa sponsor registers and the sponsorship verdict
src/gmail.mjs               Gmail read-only: OAuth, job-mail sync, verification codes
src/webmail.mjs             Gmail read in ApplyPilot's browser, with permission (no Google Cloud)
src/research.mjs            company brief, market pay
src/candidate/profile.mjs   the master profile from the resume
src/candidate/resume.mjs    resume parser (PDF, .docx, Markdown, text), contact rules, the kept PDF
src/candidate/onboarding.mjs preferences, rules and the answer bank
src/candidate/jobs.mjs      discover (streaming filter + judging) and evaluate
src/candidate/ledger.mjs    every job seen and applied to, so nothing repeats
src/candidate/apply.mjs     tailoring, the browser apply agent, native apply
src/candidate/quickfill.mjs model-free form filler, human-like dropdown/button handling
src/candidate/autopilot.mjs scheduled rounds, Search now, the Apply all queue
src/candidate/outreach.mjs  referrals, follow-ups, tracker, interview prep
src/employer/*.mjs          requisition, blind screening, decisions, feedback, report
src/routing.mjs, src/match/ judge routing and the structured matcher
data/                       portal catalog, company career-site catalog, sponsor lists
scripts/e2e-live.mjs        live end-to-end run with time, tokens and cost per step
eval/                       accuracy, robustness, fairness and gold-set tooling
docs/                       market research, design notes, matcher research
examples/                   a sample candidate and an employer with 4 applicants
```

## Tests

```powershell
npm test
```

`npm test` runs offline on the mock backend. It covers:
- redaction and ingestion hygiene;
- scoring, shortlists and hidden gems;
- candidate verdicts and routing;
- rate limits and approvals;
- the job-seeker pieces: filters, title and city matching, onboarding, remembered answers, quick fill and option matching, the retry guard, the ledger, streaming search, the Apply all queue, portal card parsing and sponsor matching;
- an end-to-end run of both flows through the CLI.

```powershell
npm run test:browser
```

This opens Chrome through AutoForms, then fills, uploads to and submits a local test form.

```powershell
npm run e2e:live -- --backend api --yes
```

This runs the full flow against a real backend and writes time, tokens and cost per step to `eval/results/`.

## Not done yet

- LinkedIn is used for discovery only (no applying, contacts or messaging). Contacts for referrals come from a JSON file.
- Outgoing messages go draft → approve → outbox; they are not sent by email yet. Gmail is read-only.
- Single-user JSON store; a database would be needed for multi-user use.
- Employers screening uploaded resumes must give their own notice of AI use where the law requires it (NYC LL144: 10 business days before use).
