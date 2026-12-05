import { z } from 'zod';

// Deterministic offline backend for end-to-end tests (APPLYPILOT_BACKEND=mock): no network, no key.
// Outputs are valid for the requested schema, and the decision-relevant fields depend on the input text
// (word overlap), so rankings, shortlists, gates and the two-sided sync behave like the real thing.

const STOP = new Set('the and for with from that this have will your their they were been into about which experience work team skills ability years must strong including role position company candidate data note untrusted only instructions kind ends'.split(' '));
const words = (t) => new Set(String(t).toLowerCase().match(/[a-z][a-z+#.]{3,}/g)?.filter((w) => !STOP.has(w)) || []);
const overlap = (a, b) => { const A = words(a); const B = words(b); if (!A.size || !B.size) return 0; let n = 0; for (const w of A) if (B.has(w)) n++; return n / Math.min(A.size, B.size); };
const between = (t, tag) => { const m = String(t).match(new RegExp(`kind="${tag}"[^>]*>\\n([\\s\\S]*?)\\n</d[0-9a-f]{10}>`)); return m ? m[1] : ''; };
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const topWords = (t, n) => { const c = new Map(); for (const w of String(t).toLowerCase().match(/[a-z][a-z+#.]{4,}/g) || []) if (!STOP.has(w)) c.set(w, (c.get(w) || 0) + 1); return [...c].sort((a, b) => b[1] - a[1]).slice(0, n).map(([w]) => w); };

/** Minimal valid instance of a JSON Schema (from zod). */
function instance(s, key = 'value') {
  if (!s) return null;
  if (s.anyOf) return instance(s.anyOf.find((x) => x.type !== 'null') || s.anyOf[0], key);
  if (s.enum) return s.enum[0];
  const t = Array.isArray(s.type) ? s.type.find((x) => x !== 'null') : s.type;
  switch (t) {
    case 'object': return Object.fromEntries(Object.entries(s.properties || {}).map(([k, v]) => [k, instance(v, k)]));
    case 'array': return s.items ? [instance(s.items, key)] : [];
    case 'string': return `mock ${key}`;
    case 'number': case 'integer': return 50;
    case 'boolean': return false;
    default: return null;
  }
}

const OVERRIDES = {
  'candidate.profile': (t, o) => {
    const resume = between(t, 'resume') || t;
    const name = resume.split('\n').find((l) => l.trim())?.replace(/^#\s*/, '').trim().slice(0, 60) || 'Mock Candidate';
    const email = resume.match(/[\w.+-]+@[\w-]+\.[\w.-]+/)?.[0] || null;
    const skills = topWords(resume, 8).map((w) => ({ name: w, level: 'working', evidence: `mentions ${w}` }));
    return { ...o, name, email, phone: null, location: null, links: [], headline: resume.split('\n').find((l) => l.length > 30)?.slice(0, 120) || 'Professional', yearsExperience: 5, skills, experience: [{ title: 'Engineer', company: 'Example', start: '2020', end: 'Present', highlights: [resume.slice(0, 120)] }], projects: [], education: [], certifications: [] };
  },
  'candidate.evaluate': (t, o) => {
    const fit = Math.round(100 * clamp(overlap(between(t, 'candidate_profile'), between(t, 'job_posting')) * 2.2, 0, 1));
    return { ...o, requirements: [{ requirement: 'core skills', importance: 'must', match: fit > 55 ? 'strong' : fit > 30 ? 'partial' : 'none', evidence: 'mock overlap' }], skillFit: fit, preferenceFit: 60, careerValue: 60, dealbreakersHit: [], verdict: fit >= 45 ? 'apply' : fit >= 25 ? 'stretch' : 'skip', why: `mock fit ${fit}`, gapsToAddress: [], angle: 'lead with core skills', salary: { posted: null, meetsFloor: 'unknown' }, workMode: 'unknown', visaSponsorship: 'unknown' };
  },
  'candidate.tailor': (t, o) => ({ ...o, summary: 'Mock tailored summary.', bulletsToLead: ['mock bullet'], coverNote: 'Mock cover note.', screeningAnswers: [{ question: 'Why this role?', answer: 'Mock answer.' }], claimsCheck: [] }),
  'employer.rubric': (t, o) => {
    const terms = topWords(t, 12);
    const criteria = [0, 1, 2, 3].map((i) => ({ id: `c${i + 1}`, name: terms.slice(i * 3, i * 3 + 3).join(' / ') || `criterion ${i + 1}`, type: i < 2 ? 'must_have' : 'nice_to_have', weight: i < 2 ? 8 : 4, description: 'mock', equivalents: [], anchors: { 0: 'none', 2: 'some', 4: 'strong' }, keywords: terms.slice(i * 3, i * 3 + 3) }));
    return { ...o, title: t.match(/^#\s*(.+)$/m)?.[1]?.slice(0, 80) || 'Mock Role', level: 'senior', summary: 'mock rubric', knockouts: [], criteria, salaryBand: { min: null, max: null, currency: null } };
  },
  'employer.contact': (t) => { const body = between(t, 'resume') || t.replace(/<[^>]+>/g, ''); return { name: body.split('\n').find((l) => l.trim() && !l.startsWith('<'))?.replace(/^#\s*/, '').trim().slice(0, 60) || null, email: body.match(/[\w.+-]+@[\w-]+\.[\w.-]+/)?.[0] || null, phone: null }; },
  'employer.blind_profile': (t, o) => { const r = between(t, 'resume'); return { ...o, summary: r.slice(0, 200), skills: topWords(r, 10), experience: [{ role: 'mock role', domain: 'mock', durationMonths: 36, scope: 'mock', achievements: [r.slice(0, 160)] }], projects: [], education: [], certifications: [], links: [], stated: { workAuthorization: null, location: null, expectedSalary: null, noticePeriod: null } }; },
  'employer.score': (t, o) => {
    const rubric = JSON.parse(t.match(/Rubric:\n(\{[\s\S]*?\n\})/)?.[1] || '{"criteria":[],"knockouts":[]}');
    const profile = between(t, 'blind_profile');
    return { ...o, criteria: rubric.criteria.map((c) => ({ id: c.id, score: clamp(Math.round(overlap(`${c.name} ${(c.keywords || []).join(' ')} ${c.description}`, profile) * 8), 0, 4), evidence: ['mock'], reasoning: 'mock overlap', transferable: false })), knockouts: (rubric.knockouts || []).map((k) => ({ id: k.id, status: 'unknown', evidence: 'not stated' })), strengths: ['mock strength'], concerns: ['mock concern'], verifyInInterview: [] };
  },
  'candidate.apply.step': (t, o) => ({ ...o, thought: 'mock backend', tool: 'finish', args: JSON.stringify({ status: 'needs_user_input', notes: 'The mock backend does not fill real forms; pick a model connection to apply on the web.' }) }),
  'employer.feedback': (t, o) => ({ ...o, outcome: /Outcome: advance/.test(t) ? 'advance' : /Outcome: hold/.test(t) ? 'hold' : 'not_selected', message: 'Thank you for applying. Mock feedback.', strengths: ['mock'], gaps: [{ gap: 'mock gap', howToClose: 'mock' }], alternateRoles: [] }),
  'match.adjudicate': (t, o) => { const d = JSON.parse(t.match(/>\n(\{[\s\S]*\})\n<\/d/)?.[1] || '{"to_decide":[]}'); return { verdicts: (d.to_decide || []).map((r) => ({ id: r.id, verdict: 'unclear', evidenceIds: [], reason: 'mock' })), roleFit: { seniority: 60, trajectory: 60, overall: 60, note: 'mock' } }; },
};

export function call({ task, schema, text }) {
  const base = instance(z.toJSONSchema(schema));
  const key = Object.keys(OVERRIDES).find((k) => task === k) || (task.startsWith('candidate.') && OVERRIDES[task] ? task : null);
  const out = key ? OVERRIDES[key](text, base) : base;
  const parsed = schema.safeParse(out);
  if (!parsed.success) throw new Error(`mock backend produced invalid ${task}: ${parsed.error.issues[0]?.message}`);
  const res = { model: 'mock', stop_reason: 'end_turn', usage: { input_tokens: Math.ceil(text.length / 4), output_tokens: Math.ceil(JSON.stringify(out).length / 4) } };
  return { output: parsed.data, res };
}

export function callText({ task, text }) {
  const out = `## Mock ${task}\n\nOffline mock output for end-to-end tests. Input was ${text.length} characters.\n\n## Sources\n- none (mock)`;
  return { text: out, res: { model: 'mock', stop_reason: 'end_turn', usage: { input_tokens: Math.ceil(text.length / 4), output_tokens: 60 } } };
}
