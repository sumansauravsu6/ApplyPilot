import { z } from 'zod';

// OpenAI-compatible Chat Completions backend (OpenAI, Azure OpenAI, or a gateway). Configured from .env:
//   OPENAI_BASE_URL, OPENAI_API_KEY, OPENAI_MODEL, OPENAI_API_VERSION (Azure), OPENAI_AUTH_HEADER (authorization | api-key)
// Same system prompts and output schemas as the Claude backends. Structured output uses json_schema (strict);
// if the endpoint rejects that, it falls back to json_object and validates with the zod schema here.
// Endpoints differ in which optional parameters they accept, so a rejected parameter is dropped and the
// request retried once without it; what worked is remembered for the rest of the run.

// The same code serves local model servers (Ollama, LM Studio, llama.cpp) under the LOCAL_ prefix: LOCAL_BASE_URL,
// LOCAL_MODEL and an optional LOCAL_API_KEY. Ollama's OpenAI-compatible endpoint is the default.
const LOCAL_DEFAULTS = { BASE_URL: 'http://localhost:11434/v1', API_KEY: 'local' };
let prefix = 'OPENAI_';
export const use = (p) => { prefix = p; };
const env = (k, d = '') => process.env[prefix + k] || (prefix === 'LOCAL_' && LOCAL_DEFAULTS[k]) || d;
export const model = () => env('MODEL');
export const configured = () => Boolean(env('BASE_URL') && env('API_KEY') && env('MODEL'));

const rejected = new Map(); // per endpoint: parameters it rejected
const unsupportedFor = () => { const k = `${prefix}${env('BASE_URL')}`; if (!rejected.has(k)) rejected.set(k, new Set()); return rejected.get(k); };
const EFFORT = { low: 'low', medium: 'medium', high: 'high', xhigh: 'high', max: 'high' };

function url() {
  const base = env('BASE_URL').replace(/\/+$/, '');
  const v = env('API_VERSION');
  return `${base}/chat/completions${v ? `?api-version=${encodeURIComponent(v)}` : ''}`;
}

function headers() {
  const key = env('API_KEY');
  return env('AUTH_HEADER', 'authorization').toLowerCase() === 'api-key'
    ? { 'content-type': 'application/json', 'api-key': key }
    : { 'content-type': 'application/json', authorization: `Bearer ${key}` };
}

// OpenAI strict mode wants every property required and no $schema key; zod's output already lists all as required.
function strictSchema(schema) {
  const s = z.toJSONSchema(schema);
  delete s.$schema;
  return s;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function post(body, { timeoutMs = 600000 } = {}) {
  for (let attempt = 0; ; attempt++) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), timeoutMs);
    let r;
    try { r = await fetch(url(), { method: 'POST', headers: headers(), body: JSON.stringify(body), signal: ctl.signal }); }
    catch (e) { clearTimeout(t); if (attempt < 3) { await sleep(1000 * 2 ** attempt + Math.random() * 500); continue; } throw new Error(`endpoint unreachable: ${e.message}`); }
    clearTimeout(t);
    if (r.ok) return r.json();
    const text = await r.text();
    if ((r.status === 429 || r.status >= 500) && attempt < 4) { await sleep(Number(r.headers.get('retry-after')) * 1000 || 1000 * 2 ** attempt + Math.random() * 1000); continue; }
    const err = new Error(`HTTP ${r.status}: ${text.slice(0, 400)}`);
    err.status = r.status; err.body = text;
    throw err;
  }
}

// Optional parameters, in the order we give them up when an endpoint returns 400.
const OPTIONAL = ['reasoning_effort', 'json_schema', 'max_completion_tokens'];
const MENTIONS = { reasoning_effort: ['reasoning_effort', 'reasoning'], json_schema: ['json_schema', 'response_format', 'strict'], max_completion_tokens: ['max_completion_tokens'] };

export async function call({ effort = 'medium', system, prompt, schema }) {
  const unsupported = unsupportedFor();
  const build = () => {
    const b = { model: model(), messages: [{ role: 'system', content: system }, { role: 'user', content: prompt }] };
    if (!unsupported.has('reasoning_effort')) b.reasoning_effort = EFFORT[effort] || 'medium';
    if (!unsupported.has('max_completion_tokens')) b.max_completion_tokens = 32000;
    if (schema) {
      b.response_format = unsupported.has('json_schema')
        ? { type: 'json_object' }
        : { type: 'json_schema', json_schema: { name: 'output', strict: true, schema: strictSchema(schema) } };
      if (unsupported.has('json_schema')) b.messages[0].content += `\n\nRespond with one JSON object that matches this JSON Schema exactly:\n${JSON.stringify(strictSchema(schema))}`;
    }
    return b;
  };
  let data;
  for (;;) {
    try { data = await post(build()); break; }
    catch (e) {
      if (e.status !== 400) throw e;
      const body = (e.body || '').toLowerCase();
      const culprit = OPTIONAL.find((p) => !unsupported.has(p) && MENTIONS[p].some((m) => body.includes(m)));
      const fallback = culprit || OPTIONAL.find((p) => !unsupported.has(p) && (p !== 'json_schema' || schema));
      if (!fallback) throw e;
      unsupported.add(fallback);
    }
  }
  const choice = data.choices?.[0];
  const content = choice?.message?.content ?? '';
  const res = {
    model: data.model || model(),
    stop_reason: choice?.finish_reason === 'content_filter' ? 'refusal' : choice?.finish_reason === 'length' ? 'max_tokens' : 'end_turn',
    usage: { input_tokens: data.usage?.prompt_tokens || 0, output_tokens: data.usage?.completion_tokens || 0, cache_read_input_tokens: data.usage?.prompt_tokens_details?.cached_tokens || 0 },
  };
  if (choice?.message?.refusal) res.stop_reason = 'refusal';
  let output = null;
  if (schema && res.stop_reason !== 'refusal') {
    let raw = null;
    try { raw = JSON.parse(content.replace(/^```(?:json)?\s*|\s*```$/g, '')); } catch {}
    const parsed = schema.safeParse(raw);
    if (!parsed.success) throw new Error(`model output did not match the schema (${parsed.error?.issues?.[0]?.path?.join('.')}: ${parsed.error?.issues?.[0]?.message || 'not JSON'})${res.stop_reason === 'max_tokens' ? ' - output was cut off' : ''}`);
    output = parsed.data;
  }
  return { output, text: content, res };
}

export const droppedParams = () => [...unsupportedFor()];
