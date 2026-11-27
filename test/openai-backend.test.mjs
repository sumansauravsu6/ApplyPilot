import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { startMock } from './mock-openai.mjs';

// The openai backend against a local mock endpoint: auth header, schema round-trip, parameter fallback, Azure style.
const mock = await startMock();
Object.assign(process.env, {
  APPLYPILOT_HOME: mkdtempSync(join(tmpdir(), 'applypilot-oa-')), APPLYPILOT_ENV_FILE: 'nonexistent.env',
  APPLYPILOT_BACKEND: 'openai', OPENAI_BASE_URL: mock.url, OPENAI_API_KEY: 'test-key', OPENAI_MODEL: 'gpt-mock-1',
});
const { json, text, activeModel, usageTotals } = await import('../src/llm.mjs');
const { droppedParams } = await import('../src/backends/openai.mjs');
const { JobFit } = await import('../src/schemas.mjs');

test.after(() => mock.close());

test('structured output round-trips through json_schema and validates', async () => {
  const out = await json({ task: 't', system: 'sys', prompt: 'p', schema: z.object({ label: z.enum(['a', 'b']), n: z.number().nullable() }) });
  assert.deepEqual(out, { label: 'a', n: 3 });
  const last = mock.requests.at(-1);
  assert.equal(last.url, '/v1/chat/completions');
  assert.equal(last.headers.authorization, 'Bearer test-key');
  assert.equal(last.body.response_format.type, 'json_schema');
  assert.equal(last.body.response_format.json_schema.strict, true);
  assert.equal(last.body.messages[0].role, 'system');
});

test('a rejected optional parameter is dropped and the request retried', () => {
  assert.ok(mock.requests[0].body.reasoning_effort, 'first request sent reasoning_effort');
  assert.deepEqual(droppedParams(), ['reasoning_effort']);
  assert.equal(mock.requests.at(-1).body.reasoning_effort, undefined);
});

test('the real JobFit schema is accepted end to end', async () => {
  const fit = await json({ task: 'fit', system: 's', prompt: 'p', schema: JobFit });
  assert.equal(fit.verdict, 'apply');
  assert.ok(Array.isArray(fit.requirements));
});

test('text calls work and usage is tracked against the configured model', async () => {
  const r = await text({ task: 'brief', system: 's', prompt: 'p', tools: [{ type: 'web_search' }] });
  assert.equal(r.text, 'plain text answer');
  assert.match(mock.requests.at(-1).body.messages[0].content, /no web access/);
  assert.equal(activeModel(), 'gpt-mock-1');
  assert.ok(usageTotals().input >= 300);
});

test('Azure-style endpoints get the api-key header and api-version', async () => {
  process.env.OPENAI_AUTH_HEADER = 'api-key'; process.env.OPENAI_API_VERSION = '2026-01-01';
  await json({ task: 'az', system: 's', prompt: 'p', schema: z.object({ ok: z.boolean() }) });
  const last = mock.requests.at(-1);
  assert.equal(last.headers['api-key'], 'test-key');
  assert.equal(last.headers.authorization, undefined);
  assert.equal(last.url, '/v1/chat/completions?api-version=2026-01-01');
  delete process.env.OPENAI_AUTH_HEADER; delete process.env.OPENAI_API_VERSION;
});
