import { config } from './config.mjs';
import { text, webSearch } from './llm.mjs';
import { db, writeArtifact } from './store.mjs';

const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

const BRIEF_SYSTEM = `You research companies for a job seeker deciding whether to apply and whether to join.
Use web search. Every fact needs a source and a date; if you cannot find something, write "not found" rather than guessing.
Be balanced: report risks as plainly as strengths. Write in compact markdown.`;

const BRIEF_PROMPT = (company, role) => `Research ${company}${role ? ` for a candidate considering the role "${role}"` : ''}. Cover:
## Snapshot: what they sell, to whom, business model, HQ, approx. headcount
## Funding & financial health: stage, total raised, last round (date, amount, lead investors), revenue signals, profitability or runway hints; for public companies, recent results
## Momentum: headcount trend, hiring activity, product launches, major customers, news from the last 12 months
## Risks: layoffs (dates, size), leadership churn, lawsuits, down rounds, negative press
## Culture & employee sentiment: review-site themes and how recent they are, engineering blog or culture signals
## Compensation signals for this kind of role: posted ranges, levels data, equity norms at this stage
## Decision signals: 3 reasons to join, 3 reasons to be careful, and 3 questions to ask in interviews
End with a "Sources" list.`;

/** Company brief with cited sources, cached in the store for researchTtlDays. */
export async function companyBrief(company, { role, refresh = false } = {}) {
  const key = slug(company);
  const cached = db.companies.get(key);
  const ttl = config().candidate.researchTtlDays * 864e5;
  if (cached && !refresh && Date.now() - Date.parse(cached.updatedAt) < ttl) return cached;
  const { text: brief, sources } = await text({
    task: 'research.company', effort: config().effort.research, system: BRIEF_SYSTEM, prompt: BRIEF_PROMPT(company, role), tools: [webSearch(10)],
  });
  const file = writeArtifact(`research/${key}.md`, `# ${company}\n_Researched ${new Date().toISOString().slice(0, 10)}_\n\n${brief}\n`);
  return db.companies.put({ id: key, name: company, brief, sources, file });
}

/** Market pay band for a role. This benchmarks the role, never an individual's private pay. */
export async function marketComp({ title, level, location }) {
  const { text: band, sources } = await text({
    task: 'research.comp', effort: 'low', tools: [webSearch(6)],
    system: 'You benchmark compensation from public data (posted ranges, levels sites, salary surveys). Give a base-salary range with currency and the sources behind it. Say how confident you are. Never look up a specific person.',
    prompt: `Market base salary range for "${title}"${level ? ` (${level})` : ''} in ${location || 'the main market for this role'}, as of the last 12 months. Answer in under 120 words: range, median if known, confidence, sources.`,
  });
  return { band, sources };
}
