import { readFileSync } from 'node:fs';
import { extname, resolve } from 'node:path';
import { config } from '../config.mjs';
import { documentBlock, json } from '../llm.mjs';
import { sanitizeDocument, untrusted } from '../policy.mjs';
import { CandidateProfile } from '../schemas.mjs';
import { db, hash } from '../store.mjs';

// The master profile: the single source of truth every tailored claim must trace back to.
export async function importProfile({ resume, preferences, id = 'me' }) {
  const prefs = preferences ? JSON.parse(readFileSync(preferences, 'utf8')) : {};
  const isPdf = extname(resume).toLowerCase() === '.pdf';
  const clean = isPdf ? { text: null, flags: sanitizeDocument('', { isPdf: true }).flags } : sanitizeDocument(readFileSync(resume, 'utf8'));
  const facts = await json({
    task: 'candidate.profile',
    effort: config().effort.extract,
    schema: CandidateProfile,
    documents: isPdf ? [documentBlock(resume)] : [{ type: 'text', text: untrusted('resume', clean.text) }],
    system: 'You extract a structured profile from a resume. Copy facts exactly as written: never infer, embellish or add skills, titles, dates or metrics that are not on the page. If a field is absent, use null or an empty list.',
    prompt: 'Extract the candidate profile from this resume. For each skill, cite where on the resume it shows up as evidence.',
  });
  return db.profiles.put({ id, resumePath: resolve(resume), resumeHash: hash(readFileSync(resume)), facts, preferences: prefs, ingestionFlags: clean.flags });
}

export function getProfile(id = 'me') {
  const p = db.profiles.get(id);
  if (!p) throw new Error(`no profile "${id}". Run: applypilot candidate init --resume <file> --prefs <prefs.json>`);
  return p;
}

export const profileText = (p) => JSON.stringify({ facts: p.facts, preferences: p.preferences }, null, 1);
