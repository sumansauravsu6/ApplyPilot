import { existsSync, readFileSync } from 'node:fs';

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

loadEnv();
