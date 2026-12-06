import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// "applypilot setup" in a fake home folder: each AI tool's config gets ApplyPilot in its own format, other servers stay,
// the old file is backed up, a file with comments is left alone, and a second run changes nothing.
const H = mkdtempSync(join(tmpdir(), 'applypilot-home-'));
process.env.USERPROFILE = H; process.env.HOME = H; process.env.APPDATA = join(H, 'AppData', 'Roaming');
process.env.APPLYPILOT_HOME = join(H, 'data');
const { install } = await import('../src/mcp/install.mjs');

test('writes each tool in its own format, keeps other servers, and is idempotent', () => {
  mkdirSync(join(H, '.cursor')); writeFileSync(join(H, '.cursor', 'mcp.json'), JSON.stringify({ mcpServers: { other: { command: 'x' } } }));
  mkdirSync(join(H, '.gemini', 'antigravity'), { recursive: true });
  mkdirSync(join(H, '.codex')); writeFileSync(join(H, '.codex', 'config.toml'), 'model = "o4"\n');
  const vs = join(H, 'AppData', 'Roaming', 'Code', 'User'); mkdirSync(vs, { recursive: true });
  mkdirSync(join(H, '.codeium', 'windsurf'), { recursive: true }); writeFileSync(join(H, '.codeium', 'windsurf', 'mcp_config.json'), '{ // mine\n}');

  const only = ['cursor', 'vscode', 'antigravity', 'codex', 'windsurf'];
  const { rows } = install({ only });
  const by = Object.fromEntries(rows.map((r) => [r.tool, r.status]));
  assert.equal(by.Cursor, 'added');
  assert.equal(by['VS Code (GitHub Copilot)'], 'added');
  assert.equal(by['Google Antigravity'], 'added');
  assert.equal(by['OpenAI Codex'], 'added');
  assert.equal(by.Windsurf, 'skipped', 'a file with comments is left for the person');

  const cursor = JSON.parse(readFileSync(join(H, '.cursor', 'mcp.json'), 'utf8'));
  assert.equal(cursor.mcpServers.other.command, 'x');
  assert.match(cursor.mcpServers.applypilot.args[0], /applypilot-mcp\.mjs$/);
  assert.equal(cursor.mcpServers.applypilot.command, process.execPath);
  assert.ok(existsSync(join(H, '.cursor', 'mcp.json.bak')));
  assert.equal(JSON.parse(readFileSync(join(vs, 'mcp.json'), 'utf8')).servers.applypilot.type, 'stdio');
  assert.ok(JSON.parse(readFileSync(join(H, '.gemini', 'config', 'mcp_config.json'), 'utf8')).mcpServers.applypilot);
  const toml = readFileSync(join(H, '.codex', 'config.toml'), 'utf8');
  assert.match(toml, /^model = "o4"/);
  assert.match(toml, /\[mcp_servers\.applypilot\]\ncommand = ".+"\nargs = \[".+applypilot-mcp\.mjs"\]/);

  const again = install({ only: ['cursor', 'vscode', 'antigravity', 'codex'] }).rows;
  assert.ok(again.every((r) => r.status === 'already set up'), JSON.stringify(again));
});

test('run through npx, the tools are given npx again (cmd /c on Windows), not the npx cache path', async () => {
  const { serverCommand, ENTRY, PACKAGE } = await import('../src/mcp/install.mjs');
  assert.deepEqual(serverCommand({ viaNpx: false }), { command: process.execPath, args: [ENTRY] });
  assert.deepEqual(serverCommand({ viaNpx: true, os: 'win32' }), { command: 'cmd', args: ['/c', 'npx', '-y', PACKAGE, 'mcp'] });
  assert.deepEqual(serverCommand({ viaNpx: true, os: 'darwin', home: '/h' }), { command: 'npx', args: ['-y', PACKAGE, 'mcp'], env: { APPLYPILOT_HOME: '/h' } });
});
