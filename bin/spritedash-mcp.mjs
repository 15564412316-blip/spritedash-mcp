#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createSpritedashServer } from '../src/mcp.mjs';

try {
  const server = createSpritedashServer();
  await server.connect(new StdioServerTransport());
} catch (error) {
  const message = error.message.startsWith('SPRITEDASH_') ? error.message : 'The SpriteDash MCP server could not start.';
  process.stderr.write(message + '\n');
  process.exitCode = 1;
}
