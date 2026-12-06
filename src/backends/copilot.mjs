import { spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { z } from 'zod';

// Runs ApplyPilot's prompts through the GitHub Copilot CLI (`copilot`, signed in with `copilot login`), so it works
// with a Copilot subscription and no API key. Each call: no tools, no built-in MCP servers, empty working directory.
// Copilot has no schema flag, so structured output is asked for in the prompt and validated here (one retry).

const EFFORTS = new Set(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);

// npm installs `copilot` as a .cmd shim on Windows, which Node can't spawn without a shell; run its Node entry instead.
export function command() {
  const bin = process.env.APPLYPILOT_COPILOT_BIN;
  if (bin) return /\.(m?js)$/i.test(bin) ? [process.execPath, [bin]] : [bin, []];
  if (process.platform !== 'win32') return ['copilot', []];
  for (const dir of (process.env.PATH || '').split(delimiter)) {
    const loader = join(dir, 'node_modules', '@github', 'copilot', 'npm-loader.js');
    if (existsSync(join(dir, 'copilot.cmd')) && existsSync(loader)) return [process.execPath, [loader]];
    if (existsSync(join(dir, 'copilot.exe'))) return [join(dir, 'copilot.exe'), []];
  }
  return ['copilot', []];
}

const workdir = () => { const d = join(tmpdir(), 'applypilot-copilot'); mkdirSync(d, { recursive: true }); return d; };

function run(args, stdin, timeoutMs) {
  const [bin, pre] = command();
  return new Promise((ok, fail) => {
    const p = spawn(bin, [...pre, ...args], { cwd: workdir(), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let out = ''; let err = '';
    const timer = setTimeout(() => { p.kill(); fail(new Error(`copilot timed out after ${timeoutMs / 1000}s`)); }, timeoutMs);
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('error', (e) => { clearTimeout(timer); fail(new Error(`could not start the Copilot CLI: ${e.message}. Install it and run "copilot login".`)); });
    p.on('close', (code) => {
      clearTimeout(timer);
      const events = out.split(/\r?\n/).filter((l) => l.startsWith('{')).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
      const msg = events.filter((e) => e.type === 'assistant.message').pop();
      if (!msg) return fail(new Error(`copilot returned no answer (exit ${code}): ${(err || out).trim().slice(0, 300)}`));
      const result = events.find((e) => e.type === 'result');
      ok({ text: msg.data.content || '', model: msg.data.model, usage: result?.usage });
    });
    p.stdin.end(stdin);
  });
}

const parseJson = (t) => { try { return JSON.parse(String(t).trim().replace(/^```(?:json)?\s*|\s*```$/g, '')); } catch { const m = String(t).match(/\{[\s\S]*\}/); try { return m && JSON.parse(m[0]); } catch { return null; } } };

const noEffort = new Set();

/** One headless call; res mimics the API fields llm.mjs tracks. PDFs go in as attachments. */
export async function call({ effort = 'medium', system, prompt, schema, files = [], timeoutMs = 600000 }) {
  const args = ['--output-format', 'json', '--available-tools=', '--disable-builtin-mcps'];
  const model = process.env.COPILOT_MODEL;
  if (model) args.push('--model', model);
  // Copilot's default "auto" model rejects --reasoning-effort, so effort is only sent with a named model, and a
  // model that turns it down is asked again without it (remembered for the rest of the session).
  if (EFFORTS.has(effort) && model && model !== 'auto' && !noEffort.has(model)) args.push('--reasoning-effort', effort);
  for (const f of files) args.push('--attachment', resolve(f));
  const schemaNote = schema ? `\n\nRespond with only one JSON object (no prose, no code fence) that matches this JSON Schema:\n${JSON.stringify(z.toJSONSchema(schema))}` : '';
  const ask = async (extra = '') => {
    const input = `${system}${schemaNote}\n\n---\n\n${prompt}${extra}`;
    try { return await run(args, input, timeoutMs); } catch (e) {
      // Match on the error itself, not on whether we believe we sent --reasoning-effort: a model can reject
      // reasoning effort for reasons the caller didn't predict (an alias that resolves to "auto" under the hood,
      // a model swapped mid-session, etc.), and treating only the flag-present case as recoverable left this
      // failing repeatedly, for every company in a run, instead of self-healing after the first hit.
      if (!/reasoning effort/i.test(e.message)) throw e;
      const i = args.indexOf('--reasoning-effort');
      if (i >= 0) args.splice(i, 2);
      noEffort.add(model);
      return run(args, input, timeoutMs);
    }
  };
  let r = await ask();
  let output = null;
  if (schema) {
    let parsed = schema.safeParse(parseJson(r.text));
    if (!parsed.success) {
      const issue = parsed.error?.issues?.[0];
      r = await ask(`\n\nYour previous answer was not valid (${issue ? `${issue.path.join('.')}: ${issue.message}` : 'not JSON'}). Answer again with only the JSON object.`);
      parsed = schema.safeParse(parseJson(r.text));
      if (!parsed.success) throw new Error(`copilot: output did not match the schema (${parsed.error?.issues?.[0]?.message || 'not JSON'})`);
    }
    output = parsed.data;
  }
  const res = { model: r.model || model || 'copilot', stop_reason: 'end_turn', usage: { input_tokens: 0, output_tokens: 0, premium_requests: r.usage?.premiumRequests } };
  return { output, text: r.text, res };
}

