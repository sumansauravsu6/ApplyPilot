import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

// The MCP server as an AI tool sees it: spawned over stdio, signed in, set up from a resume, jobs judged by the AI,
// matches listed, and the never-apply-twice rule holding before any browser opens.
const HOME = mkdtempSync(join(tmpdir(), 'applypilot-mcp-'));
process.env.APPLYPILOT_HOME = HOME;
const env = { ...process.env, APPLYPILOT_HOME: HOME, APPLYPILOT_LOCAL_SIGNIN: '1', APPLYPILOT_UI_PORT: '4399' };

const client = new Client({ name: 'test', version: '1' });
await client.connect(new StdioClientTransport({ command: process.execPath, args: ['bin/applypilot-mcp.mjs'], env, stderr: 'ignore' }));
const call = async (name, args = {}) => {
  const r = await client.callTool({ name, arguments: args });
  const t = r.content[0].text;
  if (r.isError) throw new Error(t);
  try { return JSON.parse(t); } catch { return t; }
};

test('lists its own tools and the form tools', async () => {
  const names = (await client.listTools()).tools.map((t) => t.name);
  for (const n of ['sign_in', 'whoami', 'save_profile', 'find_jobs', 'jobs_to_judge', 'record_fit', 'list_matches', 'start_application', 'fill_password', 'google_sign_in', 'pick_option', 'fill_like_human', 'real_click', 'scroll', 'screenshot', 'finish_application', 'tracker', 'open_dashboard']) assert.ok(names.includes(n), n);
  assert.ok(!names.includes('ask_human'), 'questions go to the chat, not a tool');
  assert.ok(names.includes('add_job_link'));
  // Cursor only uses the first 40 tools across all servers; stay under it on our own.
  assert.ok(names.length <= 40, `${names.length} tools`);
});

test('tool schemas use only the JSON Schema subset every client accepts (Gemini/Antigravity included)', async () => {
  const bad = ['$schema', 'additionalProperties', 'propertyNames', '$ref', '$defs', 'exclusiveMinimum', 'exclusiveMaximum', 'const'];
  const walk = (s, path) => {
    if (!s || typeof s !== 'object') return;
    for (const [k, v] of Object.entries(s)) {
      if (path.at(-1) !== 'properties') assert.ok(!bad.includes(k), `${path.join('.')}.${k}`);
      walk(v, [...path, k]);
    }
  };
  for (const t of (await client.listTools()).tools) { assert.equal(t.inputSchema.type, 'object', t.name); walk(t.inputSchema, [t.name]); }
  const prompts = (await client.listPrompts()).prompts;
  assert.equal(prompts[0].name, 'job_search');
});

test('nothing works before sign-in; sign-in, setup, judging and the apply-once rule do', async () => {
  assert.equal((await call('whoami')).signedIn, false);
  await assert.rejects(call('list_matches'), /not signed in/);
  assert.match(await call('sign_in'), /ask the person for their email/i);
  assert.equal((await call('sign_in', { email: 'Priya@Example.com' })).signedIn, 'priya@example.com');
  assert.match((await call('whoami')).next, /read_resume/);

  const resume = join(HOME, 'priya.pdf'); writeFileSync(resume, '%PDF-1.4 not a real pdf');
  const saved = await call('save_profile', {
    resume_path: resume, countries: ['Germany'], roles: ['Backend Engineer'], needs_sponsorship: 'Yes',
    facts: { name: 'Priya Rao', email: 'priya@example.com', location: 'Pune, India', skills: [{ name: 'Go' }], experience: [{ title: 'Software Engineer', company: 'Acme', start: '2021', end: 'present' }] },
  });
  assert.equal(saved.saved, true);
  assert.deepEqual(saved.setup.countries, ['Germany']);

  // A search found two postings and left them for the AI to judge (what find_jobs does with judged_by "you").
  const { db } = await import('../src/store.mjs');
  for (const [n, title] of [[1, 'Backend Engineer'], [2, 'Sales Manager']]) {
    db.jobs.put({ id: `job_t${n}`, source: 'test', company: 'Zalando', title, location: 'Berlin, Germany', url: `https://example.com/${n}`, applyUrl: `https://example.com/${n}`, description: 'Go, Kubernetes', postedAt: new Date().toISOString() });
    db.applications.put({ id: `app_t${n}`, jobId: `job_t${n}`, profileId: 'me', company: 'Zalando', title, location: 'Berlin, Germany', status: 'to_judge', history: [] });
  }
  const todo = await call('jobs_to_judge');
  assert.equal(todo.left, 2);
  assert.equal(todo.candidate.facts.name, 'Priya Rao');
  await call('record_fit', { id: 'app_t1', score: 86, verdict: 'apply', why: 'Go backend work matches.' });
  assert.equal((await call('record_fit', { id: 'app_t2', score: 10, verdict: 'skip', why: 'Sales role.' })).left, 0);
  const matches = await call('list_matches');
  assert.deepEqual(matches.map((m) => m.id), ['app_t1']);

  // Already applied to the same company + role through another site: refused before any browser opens.
  db.jobs.put({ id: 'job_old', source: 'linkedin', company: 'Zalando SE', title: 'Backend Engineer', location: 'Berlin, Germany', url: 'https://linkedin.example/1' });
  db.applications.put({ id: 'app_old', jobId: 'job_old', profileId: 'me', company: 'Zalando SE', title: 'Backend Engineer', location: 'Berlin, Germany', status: 'applied', appliedAt: new Date().toISOString(), history: [] });
  const r = await call('start_application', { id: 'app_t1' });
  assert.equal(r.status, 'blocked');
  assert.match(r.reason, /already applied/);
  await assert.rejects(call('pick_option', { label: 'Degree', option: 'Bachelor' }), /start_application first/);

  const t = await call('tracker');
  assert.ok(t.funnel.applied >= 1);
  await call('sign_out');
  assert.equal((await call('whoami')).signedIn, false);
});

test.after(() => client.close());

test('searching: told about how long it takes, and wait_for_results waits instead of being polled', async () => {
  const tools = (await client.listTools()).tools;
  const wait = tools.find((t) => t.name === 'wait_for_results');
  assert.ok(wait, 'wait_for_results is listed');
  assert.match(tools.find((t) => t.name === 'find_jobs').description, /wait_for_results/);
  await call('sign_in', { email: 'priya@example.com' });
  // No search running: it returns at once with what to do next.
  const r = await call('wait_for_results', { max_wait_seconds: 5 });
  assert.equal(r.done, true);
  assert.ok(r.next);
  const s = await call('search_status');
  assert.equal(s.running, false);
});
