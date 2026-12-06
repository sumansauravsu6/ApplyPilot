// "applypilot setup": adds ApplyPilot's MCP server to every AI coding tool found on this computer, so the person does
// not edit config files by hand. Each tool keeps its own file and format; existing servers are kept, the old file is
// backed up next to it (.bak), and a file that cannot be read safely (comments, odd format) is left alone with the
// snippet printed instead. Tools configured only through their own UI get the snippet to paste.
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const NAME = 'applypilot';
export const ENTRY = fileURLToPath(new URL('../../bin/applypilot-mcp.mjs', import.meta.url));

/** Where npx fetches ApplyPilot from when there is no download (switch to 'applypilot' once it is on npm). */
export const PACKAGE = 'github:sumansauravsu6/ApplyPilot';

/**
 * The command each tool runs. From a download: this Node binary (absolute, so tools started from a dock or menu find
 * it too) and its own entry file. Run through npx (`npx -y github:… setup`): npx again, since npx's cache folder can
 * be cleared; through `cmd /c` on Windows, where some tools cannot start npx.cmd directly.
 */
export function serverCommand({ home, viaNpx = /[\\/]_npx[\\/]/.test(ENTRY), os = platform() } = {}) {
  const env = home && { env: { APPLYPILOT_HOME: home } };
  if (!viaNpx) return { command: process.execPath, args: [ENTRY], ...env };
  const npx = ['npx', '-y', PACKAGE, 'mcp'];
  return os === 'win32' ? { command: 'cmd', args: ['/c', ...npx], ...env } : { command: npx[0], args: npx.slice(1), ...env };
}

function appData(...p) {
  const H = homedir();
  if (platform() === 'win32') return join(process.env.APPDATA || join(H, 'AppData', 'Roaming'), ...p);
  if (platform() === 'darwin') return join(H, 'Library', 'Application Support', ...p);
  return join(process.env.XDG_CONFIG_HOME || join(H, '.config'), ...p);
}

// Where each tool reads MCP servers, how to spot that it is installed, and the shape of its entry.
export function targets() {
  const H = homedir();
  const std = (c) => c; // { command, args, env }
  return [
    { id: 'cursor', name: 'Cursor', file: join(H, '.cursor', 'mcp.json'), detect: join(H, '.cursor'), key: 'mcpServers', entry: std },
    { id: 'vscode', name: 'VS Code (GitHub Copilot)', file: appData('Code', 'User', 'mcp.json'), detect: appData('Code', 'User'), key: 'servers', entry: (c) => ({ type: 'stdio', ...c }) },
    { id: 'vscode-insiders', name: 'VS Code Insiders', file: appData('Code - Insiders', 'User', 'mcp.json'), detect: appData('Code - Insiders', 'User'), key: 'servers', entry: (c) => ({ type: 'stdio', ...c }) },
    { id: 'antigravity', name: 'Google Antigravity', file: join(H, '.gemini', 'config', 'mcp_config.json'), detect: [join(H, '.gemini', 'antigravity'), join(H, '.gemini', 'config')], key: 'mcpServers', entry: std },
    { id: 'antigravity-legacy', name: 'Google Antigravity (older versions)', file: join(H, '.gemini', 'antigravity', 'mcp_config.json'), detect: join(H, '.gemini', 'antigravity', 'mcp_config.json'), key: 'mcpServers', entry: std },
    { id: 'gemini-cli', name: 'Gemini CLI', file: join(H, '.gemini', 'settings.json'), detect: join(H, '.gemini', 'settings.json'), key: 'mcpServers', entry: std },
    { id: 'windsurf', name: 'Windsurf', file: join(H, '.codeium', 'windsurf', 'mcp_config.json'), detect: join(H, '.codeium', 'windsurf'), key: 'mcpServers', entry: std },
    { id: 'claude-desktop', name: 'Claude Desktop', file: appData('Claude', 'claude_desktop_config.json'), detect: appData('Claude'), key: 'mcpServers', entry: std },
    { id: 'kiro', name: 'Kiro', file: join(H, '.kiro', 'settings', 'mcp.json'), detect: join(H, '.kiro'), key: 'mcpServers', entry: std },
    { id: 'copilot-cli', name: 'GitHub Copilot CLI', file: join(H, '.copilot', 'mcp-config.json'), detect: join(H, '.copilot'), key: 'mcpServers', entry: (c) => ({ type: 'local', ...c, tools: ['*'] }) },
    { id: 'codex', name: 'OpenAI Codex', file: join(H, '.codex', 'config.toml'), detect: join(H, '.codex'), toml: true },
    { id: 'claude-code', name: 'Claude Code', cli: 'claude' },
  ];
}

const present = (t) => [t.detect].flat().some((p) => p && existsSync(p));

function writeJson(t, cmd, { dryRun }) {
  let data = {};
  if (existsSync(t.file)) {
    const raw = readFileSync(t.file, 'utf8');
    try { data = raw.trim() ? JSON.parse(raw) : {}; } catch { return { status: 'skipped', why: 'the file has comments or is not plain JSON; add the snippet by hand' }; }
  }
  const entry = t.entry(cmd);
  const before = JSON.stringify(data[t.key]?.[NAME]);
  if (before === JSON.stringify(entry)) return { status: 'already set up' };
  data[t.key] = { ...(data[t.key] || {}), [NAME]: entry };
  if (dryRun) return { status: before ? 'would update' : 'would add' };
  mkdirSync(dirname(t.file), { recursive: true });
  if (existsSync(t.file)) copyFileSync(t.file, `${t.file}.bak`);
  writeFileSync(t.file, `${JSON.stringify(data, null, 2)}\n`);
  return { status: before ? 'updated' : 'added' };
}

const tomlStr = (s) => JSON.stringify(String(s));
function writeToml(t, cmd, { dryRun }) {
  const raw = existsSync(t.file) ? readFileSync(t.file, 'utf8') : '';
  const block = [`[mcp_servers.${NAME}]`, `command = ${tomlStr(cmd.command)}`, `args = [${cmd.args.map(tomlStr).join(', ')}]`,
    ...(cmd.env ? [`env = { ${Object.entries(cmd.env).map(([k, v]) => `${k} = ${tomlStr(v)}`).join(', ')} }`] : [])].join('\n');
  const re = new RegExp(`\\[mcp_servers\\.${NAME}\\][^[]*`);
  if (raw.includes(block)) return { status: 'already set up' };
  if (dryRun) return { status: re.test(raw) ? 'would update' : 'would add' };
  mkdirSync(dirname(t.file), { recursive: true });
  if (raw) copyFileSync(t.file, `${t.file}.bak`);
  writeFileSync(t.file, re.test(raw) ? raw.replace(re, `${block}\n\n`) : `${raw.replace(/\s*$/, raw ? '\n\n' : '')}${block}\n`);
  return { status: re.test(raw) ? 'updated' : 'added' };
}

function viaCli(t, cmd, { dryRun }) {
  const run = (args) => execFileSync(t.cli, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], shell: platform() === 'win32', timeout: 30e3 });
  try { run(['--version']); } catch { return null; } // not installed
  let had = false; try { had = run(['mcp', 'get', NAME]).includes(cmd.args[0]); } catch { /* not added yet */ }
  if (had) return { status: 'already set up' };
  if (dryRun) return { status: 'would add' };
  try { run(['mcp', 'remove', NAME, '-s', 'user']); } catch { /* none */ }
  const q = (s) => (platform() === 'win32' && /\s/.test(s) ? `"${s}"` : s);
  run(['mcp', 'add', NAME, '-s', 'user', ...Object.entries(cmd.env || {}).flatMap(([k, v]) => ['-e', `${k}=${q(v)}`]), '--', q(cmd.command), ...cmd.args.map(q)]);
  return { status: 'added' };
}

/** Sets up every tool found (or only those in `only`). Returns one row per tool. */
export function install({ only, dryRun = false, home } = {}) {
  const cmd = serverCommand({ home });
  const rows = [];
  for (const t of targets()) {
    if (only?.length && !only.includes(t.id) && !only.includes(t.id.split('-')[0])) continue;
    try {
      if (t.cli) { const r = viaCli(t, cmd, { dryRun }); if (r) rows.push({ tool: t.name, where: `${t.cli} mcp (user scope)`, ...r }); continue; }
      if (!present(t) && !only?.length) continue;
      rows.push({ tool: t.name, where: t.file, ...(t.toml ? writeToml(t, cmd, { dryRun }) : writeJson(t, cmd, { dryRun })) });
    } catch (e) { rows.push({ tool: t.name, where: t.file || t.cli, status: 'failed', why: e.message }); }
  }
  return { rows, cmd };
}

/** Snippets for tools that are set up in their own settings screens. */
export function snippets(cmd = serverCommand()) {
  const std = { [NAME]: cmd };
  return {
    'Any tool that uses "mcpServers" (Cursor, Windsurf, Antigravity, Claude Desktop, JetBrains AI Assistant, Cline, Kiro…)': { mcpServers: std },
    'VS Code / Visual Studio (mcp.json)': { servers: { [NAME]: { type: 'stdio', ...cmd } } },
    'Zed (settings.json)': { context_servers: { [NAME]: { command: cmd.command, args: cmd.args, ...(cmd.env && { env: cmd.env }) } } },
  };
}
