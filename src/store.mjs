import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import { homePath } from './config.mjs';

// A small JSON-file store: one file per collection, written atomically. Enough for a single user or a
// small team; swap for a database behind the same get/put/list interface when it outgrows this.
const COLLECTIONS = [
  'profiles', 'jobs', 'applications', 'companies', 'contacts', 'messages', // candidate side
  'requisitions', 'applicants', 'screenings', // employer side
  'extractions', // v2 matcher: cached per-document extraction
  'settings', 'portals', 'emails', // UI: autopilot settings, custom portals, synced job emails
];

const now = () => new Date().toISOString();
export const id = (prefix) => `${prefix}_${randomUUID().slice(0, 8)}`;
export const hash = (s) => createHash('sha256').update(String(s)).digest('hex').slice(0, 16);

function ensureDir(file) { mkdirSync(dirname(file), { recursive: true }); }

function load(name) {
  const file = homePath(`${name}.json`);
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
}

function save(name, data) {
  const file = homePath(`${name}.json`);
  ensureDir(file);
  writeFileSync(`${file}.tmp`, JSON.stringify(data, null, 2));
  renameSync(`${file}.tmp`, file);
}

function collection(name) {
  return {
    get: (key) => load(name)[key],
    list: (filter = () => true) => Object.values(load(name)).filter(filter),
    put(record) {
      const all = load(name);
      const prev = all[record.id];
      all[record.id] = { ...prev, ...record, createdAt: prev?.createdAt || record.createdAt || now(), updatedAt: now() };
      save(name, all);
      return all[record.id];
    },
    remove(key) { const all = load(name); delete all[key]; save(name, all); },
  };
}

export const db = Object.fromEntries(COLLECTIONS.map((c) => [c, collection(c)]));

// Append-only audit trail of every agent decision and human approval. Bias audits (NYC LL144),
// EU AI Act record-keeping and plain debugging all read from here.
export function audit(event, data = {}) {
  const file = homePath('audit.jsonl');
  ensureDir(file);
  appendFileSync(file, JSON.stringify({ at: now(), event, ...data }) + '\n');
}

export function readAudit(filter = () => true) {
  const file = homePath('audit.jsonl');
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter(filter);
}

export function writeArtifact(rel, content) {
  const file = homePath(rel);
  ensureDir(file);
  writeFileSync(file, content);
  return file;
}

// Status changes keep their history, so the tracker can show what happened when.
export function transition(collectionName, record, status, note) {
  const history = [...(record.history || []), { at: now(), from: record.status, to: status, note }];
  return db[collectionName].put({ ...record, status, history });
}
