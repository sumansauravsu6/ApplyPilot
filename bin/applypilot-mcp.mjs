#!/usr/bin/env node
// ApplyPilot's MCP server (stdio). Data lives in ~/.applypilot unless APPLYPILOT_HOME says otherwise, so it is the
// same wherever the AI tool starts it from.
import { homedir } from 'node:os';
import { join } from 'node:path';

process.env.APPLYPILOT_HOME ||= join(homedir(), '.applypilot');
const { main } = await import('../src/mcp/server.mjs');
await main();
