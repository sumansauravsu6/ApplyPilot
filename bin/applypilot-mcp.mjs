#!/usr/bin/env node
// ApplyPilot's MCP server (stdio). Data lives in ~/.applypilot unless APPLYPILOT_HOME says otherwise, so it is the
// same wherever the AI tool starts it from.
import { homedir } from 'node:os';
import { join } from 'node:path';

process.env.APPLYPILOT_HOME ||= join(homedir(), '.applypilot');
// The AI tool closed the connection (quit, reload): leave quietly instead of crashing on the next write.
for (const s of [process.stdout, process.stdin]) s.on('error', (e) => { if (e.code === 'EPIPE' || e.code === 'ERR_STREAM_DESTROYED') process.exit(0); throw e; });
const { main } = await import('../src/mcp/server.mjs');
await main();
