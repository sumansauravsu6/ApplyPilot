import { readFileSync } from 'node:fs';
import { extname, resolve } from 'node:path';
import { config, homePath } from '../config.mjs';
import { documentBlock, json } from '../llm.mjs';
import { sanitizeDocument, untrusted } from '../policy.mjs';
import { CandidateProfile } from '../schemas.mjs';
import { db, hash } from '../store.mjs';
import { contactFrom, keepPdf, resumeText } from './resume.mjs';

// The master profile: the single source of truth every tailored claim must trace back to.
// The resume is read on this computer first (PDF, Word, Markdown, text), so every model connection gets plain text
// and the contact details are filled by rules; only a scanned PDF (no text layer) is handed to the model as a file.
export async function importProfile({ resume, preferences, id = 'me' }) {
  const prefs = preferences ? JSON.parse(readFileSync(preferences, 'utf8')) : {};
  const isPdf = extname(resume).toLowerCase() === '.pdf';
  const raw = await resumeText(resume).catch((e) => { if (!isPdf) throw e; return ''; });
  const scanned = isPdf && raw.replace(/\s/g, '').length < 200;
  const clean = scanned ? { text: null, flags: sanitizeDocument('', { isPdf: true }).flags } : sanitizeDocument(raw);
  const contact = contactFrom(raw);
  const facts = await json({
    task: 'candidate.profile',
    effort: config().effort.extract,
    schema: CandidateProfile,
    documents: scanned ? [documentBlock(resume)] : [{ type: 'text', text: untrusted('resume', clean.text) }],
    system: 'You extract a structured profile from a resume. Copy facts exactly as written: never infer, embellish or add skills, titles, dates or metrics that are not on the page. If a field is absent, use null or an empty list.',
    prompt: 'Extract the candidate profile from this resume. For each skill, cite where on the resume it shows up as evidence.',
  });
  // What the rules found on the page fills anything the model left out.
  facts.name ||= contact.name || '';
  facts.email ||= contact.email;
  facts.phone ||= contact.phone;
  facts.links = [...new Set([...(facts.links || []), ...contact.links])];
  // The PDF copy lives in ApplyPilot's own folder (with uploads), never beside a resume picked from elsewhere.
  const resumePdf = await keepPdf(resolve(resume), { name: facts.name, text: raw, dir: homePath('uploads') }).catch(() => (isPdf ? resolve(resume) : null));
  return db.profiles.put({ id, resumePath: resolve(resume), resumePdf, resumeHash: hash(readFileSync(resume)), resumeChars: raw.length, facts, preferences: prefs, ingestionFlags: clean.flags });
}

export function getProfile(id = 'me') {
  const p = db.profiles.get(id);
  if (!p) throw new Error(`no profile "${id}". Run: applypilot candidate init --resume <file> --prefs <prefs.json>`);
  return p;
}

export const profileText = (p) => JSON.stringify({ facts: p.facts, preferences: p.preferences }, null, 1);
