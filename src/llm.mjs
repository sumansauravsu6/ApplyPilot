import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { readFileSync } from 'node:fs';
import { extname } from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';
import { z } from 'zod';
import { config } from './config.mjs';
import { audit } from './store.mjs';
import { checkpoint, step as showStep } from './activity.mjs';
import * as cc from './backends/claude-code.mjs';
import * as oa from './backends/openai.mjs';
import * as cp from './backends/copilot.mjs';
import * as mock from './backends/mock.mjs';

// Backends, read per call so the UI can switch them at runtime:
//   "api" (Claude Messages API, ANTHROPIC_API_KEY) | "openai" (OpenAI-compatible endpoint + key)
//   "claude-code" (signed-in Claude Code CLI) | "copilot" (signed-in GitHub Copilot CLI)
//   "local" (on-device model server: Ollama, LM Studio) | "mock" (offline demo)
export const BACKENDS = ['api', 'openai', 'claude-code', 'copilot', 'local', 'mock'];
const backend = () => process.env.APPLYPILOT_BACKEND || config().backend || 'api';
const pdfPaths = new WeakMap();
export const activeBackend = backend;
const claudeModel = () => cc.modelId(process.env.APPLYPILOT_MODEL) || config().model;
const openaiLike = () => { const b = backend(); if (b !== 'openai' && b !== 'local') return false; oa.use(b === 'local' ? 'LOCAL_' : 'OPENAI_'); return true; };
/** The model actually configured for the active backend. */
export const activeModel = () => (openaiLike() ? oa.model() : backend() === 'copilot' ? process.env.COPILOT_MODEL || 'copilot default' : claudeModel());
const attached = (p) => p.replaceAll('Read this file with the Read tool.', 'It is attached.');

function textOnly(blocks, task) {
  if (blocks.some((b) => b.type !== 'text')) throw new Error(`${task}: the ${backend()} backend takes text and markdown files only; use a .md or .txt resume, or another connection for PDFs`);
  return blocks.map((b) => b.text).join('\n\n');
}

// One place for every Claude call: model, effort, refusal fallback, usage accounting and audit.
let client; let clientKey;
const api = () => {
  if (!client || clientKey !== process.env.ANTHROPIC_API_KEY) { client = new Anthropic(); clientKey = process.env.ANTHROPIC_API_KEY; } // key can change in the UI
  return client;
};

// Server-side fallback: if a safety classifier declines, the API re-runs the request on a fallback model.
// Turn off with "refusalFallback": false if your gateway rejects beta parameters.
const fallback = () => (config().refusalFallback ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' } : {});

export class RefusalError extends Error {}

const usage = { input: 0, output: 0, cacheRead: 0, calls: 0 };
export const usageTotals = () => ({ ...usage });

// Per-task usage scope (evals run cases concurrently and need each case's own tokens and served model).
const scope = new AsyncLocalStorage();
export function withUsage(fn) {
  const u = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, calls: 0, models: [] };
  return scope.run(u, fn).then((value) => ({ value, usage: u }), (error) => { error.usage = u; throw error; });
}

function track(task, res) {
  for (const u of [usage, scope.getStore()].filter(Boolean)) {
    u.calls++;
    u.input += res.usage?.input_tokens || 0;
    u.output += res.usage?.output_tokens || 0;
    u.cacheRead += res.usage?.cache_read_input_tokens || 0;
    if ('cacheWrite' in u) u.cacheWrite += res.usage?.cache_creation_input_tokens || 0;
    if (u.models && !u.models.includes(res.model)) u.models.push(res.model);
  }
  audit('llm_call', { task, model: res.model, stop: res.stop_reason, usage: res.usage && { in: res.usage.input_tokens, out: res.usage.output_tokens } });
  if (res.stop_reason === 'refusal') throw new RefusalError(`${task}: model declined (${res.stop_details?.category || 'no category'})`);
}

// Resumes and JDs come in as text, markdown or PDF. PDFs go to Claude as documents (no local parser).
export function documentBlock(path) {
  if (extname(path).toLowerCase() === '.pdf') {
    const block = { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: readFileSync(path).toString('base64') } };
    pdfPaths.set(block, path);
    return block;
  }
  return { type: 'text', text: `<document path="${path}">\n${readFileSync(path, 'utf8')}\n</document>` };
}

const userContent = (prompt, documents = []) => [...documents, { type: 'text', text: prompt }];

// A stable prefix (e.g. the candidate profile reused for every job, or the rubric reused for every applicant) goes first
// with a cache breakpoint, so repeated calls read it from the prompt cache instead of paying full input price.
const withPrefix = (prefix, content) => {
  if (!prefix?.length) return content;
  const blocks = prefix.map((t) => ({ type: 'text', text: t }));
  blocks[blocks.length - 1] = { ...blocks[blocks.length - 1], cache_control: { type: 'ephemeral' } };
  return [...blocks, ...content];
};
const mergeBetas = (...lists) => [...new Set(lists.flat().filter(Boolean))];

/** Structured output: returns an object validated against the zod schema. */
export async function json({ task, system, prompt, schema, documents, prefix, model, effort = 'medium', maxTokens = 16000 }) {
  if (prefix?.length && backend() !== 'api') prompt = [...prefix, prompt].join('\n\n'); // other backends: no explicit cache control
  if (backend() === 'mock') {
    // the prefix is already merged into the prompt above for non-API backends
    const flat = userContent(prompt, documents).map((b) => b.text || '').join('\n\n');
    const { output, res } = mock.call({ task, schema, text: flat });
    track(task, res);
    return output;
  }
  if (openaiLike()) {
    const { output, res } = await oa.call({ effort, system, prompt: textOnly(userContent(prompt, documents), task), schema });
    track(task, res);
    return output;
  }
  if (backend() === 'copilot') {
    const { text: p, files } = cc.flatten(userContent(prompt, documents), (b) => pdfPaths.get(b));
    const { output, res } = await cp.call({ effort, system, prompt: attached(p), schema, files });
    track(task, res);
    return output;
  }
  if (backend() === 'claude-code') {
    const { text: p, files } = cc.flatten(userContent(prompt, documents), (b) => pdfPaths.get(b));
    const { output, res } = await cc.call({ model: model || claudeModel(), effort, system, prompt: p, schema, readFiles: files.length > 0 });
    track(task, res);
    return output;
  }
  const res = await api().beta.messages.parse({
    model: model || config().model,
    max_tokens: maxTokens,
    ...fallback(),
    system,
    output_config: { effort, format: betaZodOutputFormat(schema) },
    messages: [{ role: 'user', content: withPrefix(prefix, userContent(prompt, documents)) }],
  });
  track(task, res);
  if (!res.parsed_output) throw new Error(`${task}: no parseable output (stop_reason ${res.stop_reason})`);
  return res.parsed_output;
}

/** Free text, optionally with server tools (web search/fetch). Streams so long research turns don't time out. */
export async function text({ task, system, prompt, documents, tools, effort = 'medium', maxTokens = 32000 }) {
  if (backend() === 'mock') {
    const { text: out, res } = mock.callText({ task, text: userContent(prompt, documents).map((b) => b.text || '').join('\n') });
    track(task, res);
    return { text: out, sources: [] };
  }
  // No web search on these backends: research briefs come from the model's own knowledge and say so.
  const noWeb = (tools || []).length ? '\n\nYou have no web access in this run. Use what you know, mark anything that may be out of date, and do not invent sources.' : '';
  if (openaiLike()) {
    const { text: out, res } = await oa.call({ effort, system: system + noWeb, prompt: textOnly(userContent(prompt, documents), task) });
    track(task, res);
    return { text: out.trim(), sources: [] };
  }
  if (backend() === 'copilot') {
    const { text: p, files } = cc.flatten(userContent(prompt, documents), (b) => pdfPaths.get(b));
    const { text: out, res } = await cp.call({ effort, system: system + noWeb, prompt: attached(p), files });
    track(task, res);
    return { text: out.trim(), sources: [] };
  }
  if (backend() === 'claude-code') {
    const { text: p, files } = cc.flatten(userContent(prompt, documents), (b) => pdfPaths.get(b));
    const { text: out, res } = await cc.call({ model: claudeModel(), effort, system, prompt: p, webSearch: (tools || []).length > 0, readFiles: files.length > 0 });
    track(task, res);
    const sources = [...out.matchAll(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g)].map(([, title, url]) => ({ url, title }));
    return { text: out.trim(), sources };
  }
  const messages = [{ role: 'user', content: userContent(prompt, documents) }];
  const sources = new Map();
  let out = '';
  for (let turn = 0; turn < 6; turn++) {
    const res = await api().beta.messages.stream({
      model: claudeModel(), max_tokens: maxTokens, ...fallback(), system, tools, messages, output_config: { effort },
    }).finalMessage();
    track(task, res);
    for (const b of res.content) {
      if (b.type === 'text') {
        out += b.text;
        for (const c of b.citations || []) if (c.url) sources.set(c.url, c.title || c.url);
      }
      if (b.type === 'web_search_tool_result' && Array.isArray(b.content)) {
        for (const r of b.content) if (r.url) sources.set(r.url, r.title || r.url);
      }
    }
    if (res.stop_reason !== 'pause_turn') break; // server tool hit its per-turn cap: send the turn back to continue
    messages.push({ role: 'assistant', content: res.content });
  }
  return { text: out.trim(), sources: [...sources].map(([url, title]) => ({ url, title })) };
}

export const webSearch = (maxUses = 8, extra = {}) => ({ type: 'web_search_20260209', name: 'web_search', max_uses: maxUses, ...extra });
export const webFetch = (maxUses = 5) => ({ type: 'web_fetch_20260209', name: 'web_fetch', max_uses: maxUses });

/** Agent loop over runnable tools (betaZodTool). The SDK tool runner drives tool calls until the model is done. */
export async function agent({ task, system, prompt, tools, effort = 'medium', maxIterations = 30 }) {
  if (backend() !== 'api') return stepAgent({ task, system, prompt, tools, effort, maxIterations });
  // Pause and stop take effect between tool calls; each call shows on the dashboard as it happens.
  tools = tools.map((t) => ({ ...t, run: async (args, ...rest) => { await checkpoint(); showStep(TOOL_SAYS[t.name]?.(args) || t.name, t.name); return t.run(args, ...rest); } }));
  const fb = fallback();
  const runner = api().beta.messages.toolRunner({
    model: claudeModel(),
    max_tokens: 16000,
    ...fb,
    // Agent loops resend a growing history every turn: cache it, and clear old tool results (stale page snapshots)
    // so each turn carries the latest page only.
    betas: mergeBetas(fb.betas, 'context-management-2025-06-27'),
    cache_control: { type: 'ephemeral' },
    context_management: { edits: [{ type: 'clear_tool_uses_20250919' }] },
    ...(maxIterations > 0 && { max_iterations: maxIterations }), // 0 = no step limit
    system,
    tools,
    output_config: { effort },
    messages: [{ role: 'user', content: prompt }],
  });
  const final = await runner.runUntilDone();
  track(task, final);
  return final.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
}

// Backend-neutral agent loop: each turn the model returns one structured action, which runs here, in this process.
// Works on every backend with structured output (CLI harnesses, local models, OpenAI-compatible endpoints), so
// approvals and file uploads stay local. Only the newest tool result goes in full; older ones are shortened.
const AgentStep = z.object({
  thought: z.string().describe('one short sentence: what you see and why you take this action'),
  tool: z.string().describe('name of the tool to call'),
  args: z.string().describe('the tool arguments as a JSON object string, e.g. {"url":"https://..."}; "{}" for none'),
});

// Smaller models slip on JSON inside a string: code fences, trailing commas, unquoted keys, single quotes.
function parseArgs(s) {
  const t = String(s || '{}').trim().replace(/^```(?:json)?\s*|\s*```$/g, '') || '{}';
  const tries = [(x) => x, (x) => x.replace(/,\s*([}\]])/g, '$1').replace(/([{,]\s*)([A-Za-z_][\w-]*)\s*:/g, '$1"$2":'), (x) => x.replace(/'/g, '"')];
  let x = t;
  for (const fix of tries) { x = fix(x); try { return JSON.parse(x); } catch {} }
  throw new Error(`args is not a JSON object string: ${t.slice(0, 200)}`);
}

function runError(e, tool) {
  const issues = e.issues?.map((i) => `${i.path.join('.') || '(args)'}: ${i.message}`).join('; ');
  const { $schema, ...s } = tool.input_schema;
  return `error: ${issues ? `invalid args for ${tool.name} (${issues})` : e.message}. Expected args: ${JSON.stringify(s)}`;
}

// How a tool call reads on the dashboard when the model gives no sentence of its own (API tool runner).
const TOOL_SAYS = {
  open_url: (a) => `Opening ${a.url}`, click: (a) => `Clicking "${a.text}"`, quick_fill: () => 'Filling the fields your saved answers cover',
  real_click: (a) => `Clicking "${a.text}" on screen`, press_key: (a) => `Pressing ${a.key}`,
  read_fields: () => 'Checking the form', type_into: (a) => `Typing into "${a.label}"`, pick_option: (a) => `Choosing "${a.option}" for "${a.label}"`,
  choose_radio: (a) => `Choosing "${a.option}" for "${a.question}"`, upload_resume: () => 'Uploading your resume', submit: () => 'Submitting the application',
  ask_human: (a) => `Question for you: ${a.question}`, read_page: () => 'Reading the page', fill_form: () => 'Filling a form', email_code: () => 'Looking for the code in your email',
  finish: (a) => `Finishing: ${a.status}`,
};

async function stepAgent({ task, system, prompt, tools, effort, maxIterations }) {
  const byName = new Map(tools.map((t) => [t.name, t]));
  const catalog = tools.map((t) => { const { $schema, ...s } = t.input_schema; return `- ${t.name}: ${t.description}\n  args: ${JSON.stringify(s)}`; }).join('\n');
  const sys = `${system}\n\nYou act by choosing exactly one tool per turn. Tools:\n${catalog}\n\nAnswer with the next action only.`;
  const history = [];
  // 0 = no step limit. The log stays bounded either way: older steps shrink to one line each.
  for (let i = 0; i < (maxIterations > 0 ? maxIterations : Infinity); i++) {
    await checkpoint();
    const log = history.map((h, k) => (k < history.length - 30
      ? `#${k + 1} ${h.tool} ${String(h.args).slice(0, 80)} → ${h.result.slice(0, 80)}`
      : `#${k + 1} ${h.tool} ${h.args}\n→ ${k === history.length - 1 ? h.result : `${h.result.slice(0, 600)}${h.result.length > 600 ? '…' : ''}`}`)).join('\n\n');
    const step = await json({ task: `${task}.step`, system: sys, schema: AgentStep, effort, prompt: `${prompt}\n\n## Actions so far\n${log || '(none yet)'}\n\nWhat is the next action?` });
    await checkpoint(); // a pause or stop pressed while the model was thinking takes effect before acting
    showStep(step.thought || step.tool, step.tool);
    const tool = byName.get(step.tool);
    let result;
    if (!tool) result = `unknown tool "${step.tool}"; use one of: ${[...byName.keys()].join(', ')}`;
    else {
      let args;
      try { args = tool.parse(parseArgs(step.args)); } catch (e) { args = null; result = runError(e, tool); }
      if (args) { try { result = await tool.run(args); } catch (e) { result = `error: ${e.message}`; } }
    }
    result = typeof result === 'string' ? result : JSON.stringify(result);
    // Without a step limit a loop must be noticed: the same action a third time is called out.
    const same = history.filter((h) => h.tool === step.tool && h.args === step.args).length;
    if (same >= 2 && step.tool !== 'finish') result = `NOTE: you have now done exactly this ${same + 1} times. Do not repeat it: take a different action, ask_human, or finish.\n${result}`;
    history.push({ tool: step.tool, args: step.args, result });
    audit('agent_step', { task, i, tool: step.tool, thought: step.thought });
    if (step.tool === 'finish' && tool) break;
  }
  return history.map((h) => `${h.tool}: ${h.result.slice(0, 200)}`).join('\n');
}

/**
 * Message Batches API (50% cheaper, results within 24h) for non-interactive work: nightly job feeds, bulk screening.
 * items: [{ id, task, system, prompt, schema, documents, prefix, model, effort }] -> Map(id -> { output } | { error })
 * Server-side refusal fallbacks are not available on batches, so a declined item comes back as an error.
 */
export async function jsonBatch(items, { pollMs = 30000, maxWaitMs = 24 * 3600e3, maxTokens = 16000 } = {}) {
  if (backend() !== 'api') {
    const out = new Map();
    for (const it of items) { try { out.set(it.id, { output: await json(it) }); } catch (e) { out.set(it.id, { error: e.message }); } }
    return out;
  }
  const byId = new Map(items.map((it) => [it.id, it]));
  const batch = await api().beta.messages.batches.create({
    requests: items.map((it) => ({
      custom_id: it.id,
      params: {
        model: it.model || config().model, max_tokens: maxTokens, system: it.system,
        output_config: { effort: it.effort || 'medium', format: betaZodOutputFormat(it.schema) },
        messages: [{ role: 'user', content: withPrefix(it.prefix, userContent(it.prompt, it.documents)) }],
      },
    })),
  });
  audit('llm_batch', { id: batch.id, items: items.length });
  const start = Date.now();
  let b = batch;
  while (b.processing_status !== 'ended') {
    if (Date.now() - start > maxWaitMs) throw new Error(`batch ${batch.id} still running after ${maxWaitMs / 1000}s`);
    await new Promise((r) => setTimeout(r, pollMs));
    b = await api().beta.messages.batches.retrieve(batch.id);
  }
  const out = new Map();
  for await (const r of await api().beta.messages.batches.results(batch.id)) {
    const it = byId.get(r.custom_id);
    if (r.result.type !== 'succeeded') { out.set(r.custom_id, { error: r.result.type }); continue; }
    const msg = r.result.message;
    try {
      track(it.task, msg);
      const textOut = msg.content.filter((c) => c.type === 'text').map((c) => c.text).join('');
      out.set(r.custom_id, { output: it.schema.parse(JSON.parse(textOut)) });
    } catch (e) { out.set(r.custom_id, { error: e.message }); }
  }
  return out;
}
