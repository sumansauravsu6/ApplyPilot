import { spawn } from 'node:child_process';
import { z } from 'zod';

// Runs ApplyPilot's prompts through the Claude Code CLI (`claude -p`) instead of the Messages API, so it works
// with a signed-in Claude Code account and no API key. Same system prompts and output schemas; differences:
// no refusal-fallback parameter, no per-request max_tokens, and the browser apply agent still needs the API backend.
// Each call runs with no tools (web search only where asked), no MCP servers, and no saved session.

const BIN = process.env.APPLYPILOT_CLAUDE_BIN || 'claude';

function run(args, stdin, timeoutMs) {
  return new Promise((resolve, reject) => {
    const p = spawn(BIN, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let out = ''; let err = '';
    const timer = setTimeout(() => { p.kill(); reject(new Error(`claude -p timed out after ${timeoutMs / 1000}s`)); }, timeoutMs);
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('error', (e) => { clearTimeout(timer); reject(new Error(`could not start "${BIN}": ${e.message}`)); });
    p.on('close', () => {
      clearTimeout(timer);
      try { resolve(JSON.parse(out)); } catch { reject(new Error(`claude -p returned no JSON: ${(err || out).slice(0, 300)}`)); }
    });
    p.stdin.end(stdin);
  });
}

/** Turns API-style content blocks into one prompt string (PDFs are read with the Read tool from their path). */
export function flatten(blocks, docPath) {
  const files = [];
  const text = blocks.map((b) => {
    if (b.type === 'text') return b.text;
    const path = docPath(b);
    if (path) { files.push(path); return `<document path="${path}">Read this file with the Read tool.</document>`; }
    return '';
  }).join('\n\n');
  return { text, files };
}

/**
 * One headless call. Returns { output, text, res } where res mimics the API fields llm.mjs tracks
 * (model, usage, stop_reason) so usage accounting and audit work the same for both backends.
 */
export async function call({ model, effort, system, prompt, schema, webSearch = false, readFiles = false, timeoutMs = 600000 }) {
  const tools = [...(webSearch ? ['WebSearch', 'WebFetch'] : []), ...(readFiles ? ['Read'] : [])];
  const args = ['-p', '--output-format', 'json', '--no-session-persistence', '--strict-mcp-config',
    '--model', model, '--effort', effort, '--system-prompt', system, '--tools', tools.join(',')];
  if (tools.length) args.push('--allowedTools', tools.join(','));
  if (schema) args.push('--json-schema', JSON.stringify(z.toJSONSchema(schema)));
  const r = await run(args, prompt, timeoutMs);
  if (r.is_error) throw new Error(`claude -p: ${r.result || r.terminal_reason || 'error'}${r.api_error_status ? ` (HTTP ${r.api_error_status})` : ''}`);
  const served = Object.keys(r.modelUsage || {});
  const res = { model: served.find((m) => m.startsWith(model)) || served[0] || model, usage: r.usage, stop_reason: r.stop_reason, cost_usd: r.total_cost_usd };
  let output = null;
  if (schema) {
    const raw = r.structured_output ?? (() => { try { return JSON.parse(r.result); } catch { return null; } })();
    const parsed = schema.safeParse(raw);
    if (!parsed.success) throw new Error(`claude -p: output did not match the schema (${parsed.error?.issues?.[0]?.message || 'no output'})`);
    output = parsed.data;
  }
  return { output, text: r.result || '', res };
}
