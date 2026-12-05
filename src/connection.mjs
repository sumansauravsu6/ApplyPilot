import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { config } from './config.mjs';
import { command as copilotCommand } from './backends/copilot.mjs';
import { childEnv, modelId } from './backends/claude-code.mjs';

// How ApplyPilot reaches a model, chosen in the UI and saved to <home>/connection.json (git-ignored, like .env).
// Saved values are applied to process.env, where the backends read them, and win over .env.
export const CONNECTIONS = {
  'claude-code': { label: 'Claude Code CLI', kind: 'ide', fields: ['APPLYPILOT_MODEL'] },
  copilot: { label: 'GitHub Copilot CLI', kind: 'ide', fields: ['COPILOT_MODEL'] },
  local: { label: 'Local model (Ollama, LM Studio)', kind: 'local', fields: ['LOCAL_BASE_URL', 'LOCAL_MODEL', 'LOCAL_API_KEY'] },
  api: { label: 'Anthropic API key', kind: 'key', fields: ['ANTHROPIC_API_KEY', 'APPLYPILOT_MODEL'] },
  openai: { label: 'OpenAI-compatible API key', kind: 'key', fields: ['OPENAI_BASE_URL', 'OPENAI_API_KEY', 'OPENAI_MODEL', 'OPENAI_API_VERSION', 'OPENAI_AUTH_HEADER'] },
  mock: { label: 'Offline demo (canned answers)', kind: 'demo', fields: [] },
};
const SECRET = /KEY$/;
const KEYS = new Set(['APPLYPILOT_BACKEND', ...Object.values(CONNECTIONS).flatMap((c) => c.fields)]);
const file = () => join(process.env.APPLYPILOT_HOME || config().home, 'connection.json');

const read = () => { try { return JSON.parse(readFileSync(file(), 'utf8')); } catch { return {}; } };


/**
 * Save the chosen backend and its own fields (other connections' saved values stay, for switching back).
 * A blank secret keeps the saved one; other blanks clear the value. Claude model names are normalised.
 */
export function saveConnection(input) {
  const def = CONNECTIONS[input.APPLYPILOT_BACKEND];
  if (!def) throw new Error(`unknown connection "${input.APPLYPILOT_BACKEND}"`);
  const saved = read();
  for (const [k, v] of Object.entries(input)) {
    if (k !== 'APPLYPILOT_BACKEND' && !def.fields.includes(k)) continue;
    let val = String(v ?? '').trim();
    if (k === 'APPLYPILOT_MODEL') val = modelId(val);
    if (SECRET.test(k) && !val) continue;
    if (val) { saved[k] = val; process.env[k] = val; } else { delete saved[k]; delete process.env[k]; }
  }
  mkdirSync(dirname(file()), { recursive: true });
  writeFileSync(file(), JSON.stringify(saved, null, 2), { mode: 0o600 });
  return publicConnection();
}

/** What the UI may see: values, except secrets, which only report whether they are set. */
export function publicConnection() {
  const values = {};
  for (const k of KEYS) values[k] = SECRET.test(k) ? { set: Boolean(process.env[k]) } : process.env[k] || '';
  values.APPLYPILOT_BACKEND = process.env.APPLYPILOT_BACKEND || config().backend;
  if (values.APPLYPILOT_MODEL) values.APPLYPILOT_MODEL = modelId(values.APPLYPILOT_MODEL);
  return { backend: values.APPLYPILOT_BACKEND, values, connections: CONNECTIONS };
}

const version = (bin, args) => new Promise((r) => execFile(bin, args, { timeout: 15000, windowsHide: true, env: childEnv() }, (e, out) => r(e ? null : String(out).trim().split('\n')[0])));
const models = async (url, pick) => { try { const r = await fetch(url, { signal: AbortSignal.timeout(1500) }); return r.ok ? pick(await r.json()) : null; } catch { return null; } };

/** What is available on this machine, so the UI can suggest a connection. */
export async function detect() {
  const [cpBin, cpPre] = copilotCommand();
  const [claude, copilot, ollama, lmstudio] = await Promise.all([
    version(process.env.APPLYPILOT_CLAUDE_BIN || 'claude', ['--version']),
    version(cpBin, [...cpPre, '--version']),
    models('http://localhost:11434/api/tags', (d) => d.models.map((m) => m.name)),
    models('http://localhost:1234/v1/models', (d) => d.data.map((m) => m.id)),
  ]);
  const af = config().autoforms.path;
  const chrome = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe', '/Applications/Google Chrome.app'].some(existsSync);
  return {
    claude, copilot,
    ollama: ollama && { baseUrl: 'http://localhost:11434/v1', models: ollama },
    lmstudio: lmstudio && { baseUrl: 'http://localhost:1234/v1', models: lmstudio },
    autoforms: { path: af, ok: existsSync(join(af, 'cdp.mjs')) && existsSync(join(af, 'node_modules')) },
    chrome,
  };
}
