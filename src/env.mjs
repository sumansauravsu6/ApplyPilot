import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// Minimal .env loader (no dependency). Values already set in the real environment win.
// Never log what this loads: .env holds API keys.
export function loadEnv(file = process.env.APPLYPILOT_ENV_FILE || '.env') {
  if (!existsSync(file)) return false;
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!m || line.trim().startsWith('#')) continue;
    let v = m[2];
    if (/^(['"]).*\1$/.test(v)) v = v.slice(1, -1);
    else v = v.replace(/\s+#.*$/, '');
    if (v !== '' && process.env[m[1]] === undefined) process.env[m[1]] = v;
  }
  return true;
}

// The connection picked in the UI (src/connection.mjs) wins over .env, so the CLI and the UI use the same model.
export function loadConnection(file = join(process.env.APPLYPILOT_HOME || '.applypilot', 'connection.json')) {
  if (!existsSync(file)) return false;
  try { for (const [k, v] of Object.entries(JSON.parse(readFileSync(file, 'utf8')))) if (typeof v === 'string' && v) process.env[k] = v; } catch { return false; }
  return true;
}

loadEnv();
loadConnection();
