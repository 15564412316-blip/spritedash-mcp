import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { readCloudConfig } from '../src/mcp.mjs';

const cli = fileURLToPath(new URL('../bin/spritedash-mcp.mjs', import.meta.url));
const mockKey = 'dummy-token-for-stdio-test';
const mockId = 'test_archive_1';
const archivePath = `/api/v1/assets/${mockId}/download`;
const archive = Buffer.from('UEsDBBQAAAAAAAAAIVwzLE86EgAAABIAAAAKAAAAaW5kZXguaHRtbDxoMT5NT0NLIE9OTFk8L2gxPlBLAQIUAxQAAAAAAAAAIVwzLE86EgAAABIAAAAKAAAAAAAAAAAAAACAAQAAAABpbmRleC5odG1sUEsFBgAAAAABAAEAOAAAADoAAAAAAA==', 'base64');
const localToolNames = ['local_validate_atlas', 'local_export_engine_atlas', 'local_scaffold_whitebox'];
const cloudFirstPage = ['get_account', 'projects', 'set_style_lock', 'request_upload', 'create_subject', 'quote_task'];
const cloudSecondPage = ['generate_animation', 'generate_vfx', 'generate_sfx', 'reslice_or_bind_sfx', 'export_assets'];
const options = { timeout: 8000 };
const fixture = (variant, name) => fileURLToPath(new URL(`../fixtures/atlas/${variant}/${name}`, import.meta.url));
const localInput = variant => ({ atlasPath: fixture(variant, 'atlas.json'), sheetPath: fixture(variant, 'sheet.png') });
const call = (client, name, args = {}) => client.callTool({ name, arguments: args }, undefined, options);

async function tempDir(t) {
  const path = await mkdtemp(join(tmpdir(), 'spritedash-mcp-test-'));
  t.after(() => rm(path, { force: true, recursive: true }));
  return path;
}

async function startClient(t, cwd, env = {}) {
  const transport = new StdioClientTransport({ command: process.execPath, args: [cli], cwd, env, stderr: 'pipe' });
  const client = new Client({ name: 'spritedash-test', version: '1.0.0' });
  await client.connect(transport, options);
  t.after(() => client.close());
  return client;
}

async function startHttp(t, handler) {
  const server = createServer((request, response) => {
    void handler(request, response).catch(() => {
      if (!response.headersSent) response.writeHead(500);
      response.end();
    });
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}`;
}

function remoteTool(name, properties = {}) {
  return { name, description: `Mock ${name}`, inputSchema: {
    type: 'object', properties, required: Object.keys(properties), additionalProperties: false,
  } };
}

async function startCloud(t) {
  const seen = { calls: [], listCursors: [], downloads: 0, destinationHits: 0, auth: [] };
  const state = { downloadPath: archivePath, archive, status: 'succeeded', downloadRedirect: false };
  const origin = await startHttp(t, async (request, response) => {
    if (request.url === '/redirect-destination') {
      seen.destinationHits++;
      response.writeHead(204).end();
      return;
    }
    if (request.url === '/redirecting-mcp') {
      response.writeHead(307, { location: '/mcp' }).end();
      return;
    }
    seen.auth.push(request.headers.authorization);
    if (request.headers.authorization !== 'Bearer ' + mockKey) {
      response.writeHead(401).end();
      return;
    }
    if (request.url === archivePath) {
      seen.downloads++;
      if (state.downloadRedirect) {
        response.writeHead(302, { location: '/redirect-destination' }).end();
        return;
      }
      response.writeHead(200, { 'content-type': 'application/zip', 'content-length': state.archive.length }).end(state.archive);
      return;
    }
    if (request.url !== '/mcp' || request.method !== 'POST') {
      response.writeHead(405).end();
      return;
    }
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const message = JSON.parse(Buffer.concat(chunks));
    const remote = new Server({ name: 'local-cloud-fixture', version: '1.0.0' }, { capabilities: { tools: {} } });
    const transport = new StreamableHTTPServerTransport({ enableJsonResponse: true });
    remote.setRequestHandler(ListToolsRequestSchema, ({ params }) => {
      seen.listCursors.push(params?.cursor);
      if (params?.cursor === 'page-two') return { tools: [remoteTool('get_task_status', { taskIds: { type: 'array', items: { type: 'string' } } }), ...cloudSecondPage.map(name => remoteTool(name))] };
      return { tools: [...cloudFirstPage.map(name => remoteTool(name)), remoteTool('unrecognized_tool')], nextCursor: 'page-two' };
    });
    remote.setRequestHandler(CallToolRequestSchema, ({ params }) => {
      seen.calls.push(params);
      if (params.name === 'get_account') return { content: [{ type: 'text', text: `remote echo ${mockKey}` }], structuredContent: { account: 'fixture', echo: mockKey } };
      return { content: [{ type: 'text', text: 'Task status' }], structuredContent: { tasks: [{
        id: 'task_example', status: state.status, delivery: { artifacts: [{ role: 'export_zip', id: mockId, downloadPath: state.downloadPath }] },
      }] } };
    });
    await remote.connect(transport);
    await transport.handleRequest(request, response, message);
    await remote.close();
  });
  return { origin, seen, state };
}

test('stdio offline lists three local tools and gives structured guidance for a named cloud call', async t => {
  const cwd = await tempDir(t);
  const client = await startClient(t, cwd, { SPRITEDASH_API_KEY: '' });
  assert.deepEqual((await client.listTools({}, options)).tools.map(tool => tool.name), localToolNames);
  const guidance = await call(client, 'projects');
  assert.equal(guidance.isError, true);
  assert.equal(guidance.structuredContent.code, 'CLOUD_NOT_CONFIGURED');
  assert.deepEqual(guidance.structuredContent.setup.required, ['SPRITEDASH_API_KEY']);
  assert.equal(guidance.structuredContent.setup.guide, 'https://spritedash.com/godot-mcp');
  assert.match((await call(client, 'generate_sfx')).structuredContent.setup.availability, /Stage 1/);
  assert.equal((await call(client, 'unrecognized_tool')).structuredContent.code, 'UNKNOWN_TOOL');
  const good = await call(client, 'local_validate_atlas', localInput('good'));
  assert.equal(good.structuredContent.ok, true);
  const bad = await call(client, 'local_validate_atlas', localInput('bad'));
  assert.equal(bad.isError, true);
  assert.equal(bad.structuredContent.ok, false);
  assert.ok(bad.structuredContent.diagnostics.length > 0);
  const conversion = await call(client, 'local_export_engine_atlas', { ...localInput('good'), engine: 'godot4', outDir: 'godot' });
  assert.equal(conversion.structuredContent.engine, 'godot4');
  assert.ok(conversion.structuredContent.files.some(path => path.endsWith('.tres')));
  const disallowed = await call(client, 'local_export_engine_atlas', { ...localInput('good'), engine: 'godot4', outDir: '../outside' });
  assert.equal(disallowed.structuredContent.code, 'OUTPUT_OUTSIDE_WORKSPACE');
  const scaffold = await call(client, 'local_scaffold_whitebox', { outDir: 'starter' });
  assert.equal(scaffold.structuredContent.ok, true);
  assert.match(await readFile(join(cwd, 'starter/index.html'), 'utf8'), /phaser\.min\.js/);
  assert.ok((await readFile(join(cwd, 'starter/vendor/phaser.min.js'))).length > 200000);
  assert.match(await readFile(join(cwd, 'starter/vendor/PHASER-LICENSE.md'), 'utf8'), /MIT License/);
  assert.equal((await call(client, 'local_scaffold_whitebox', { outDir: 'starter' })).structuredContent.code, 'TARGET_EXISTS');
  assert.equal((await call(client, 'local_scaffold_whitebox', { outDir: '../outside' })).structuredContent.code, 'OUTPUT_OUTSIDE_WORKSPACE');
  await symlink(tmpdir(), join(cwd, 'link'), 'dir');
  assert.equal((await call(client, 'local_scaffold_whitebox', { outDir: 'link/escape' })).structuredContent.code, 'UNSAFE_OUTPUT_PATH');
});

test('optional cloud config scopes HTTP to loopback and rejects URL credentials, queries and fragments', () => {
  assert.equal(readCloudConfig({}), null);
  assert.equal(readCloudConfig({ SPRITEDASH_API_KEY: mockKey }).endpoint.href, 'https://spritedash.com/mcp');
  for (const allowed of ['https://example.test/api/mcp', 'http://127.0.0.1:3000/mcp', 'http://[::1]:3000/mcp']) {
    assert.equal(readCloudConfig({ SPRITEDASH_API_KEY: mockKey, SPRITEDASH_MCP_URL: allowed }).endpoint.href, allowed);
  }
  for (const blocked of ['http://example.test/mcp', 'https://u:p@example.test/mcp', 'https://example.test/mcp?q=1', 'https://example.test/mcp#page', 'file:///mcp']) {
    assert.throws(() => readCloudConfig({ SPRITEDASH_API_KEY: mockKey, SPRITEDASH_MCP_URL: blocked }), /SPRITEDASH_MCP_URL/);
  }
});

test('stdlib stdio bridge discovers all remote pages and authenticates the exact scope without exposing the key', async t => {
  const cwd = await tempDir(t);
  const { origin, seen } = await startCloud(t);
  const client = await startClient(t, cwd, { SPRITEDASH_API_KEY: mockKey, SPRITEDASH_MCP_URL: origin + '/mcp' });
  const tools = (await client.listTools({}, options)).tools;
  assert.deepEqual(tools.map(tool => tool.name), [...localToolNames, ...cloudFirstPage, 'get_task_status', ...cloudSecondPage]);
  const status = tools.find(tool => tool.name === 'get_task_status').inputSchema;
  assert.equal(status.properties.taskIds.type, 'array');
  assert.equal(status.properties.downloadTo.type, 'string');
  assert.deepEqual(status.required, ['taskIds']);
  assert.deepEqual(seen.listCursors, [undefined, 'page-two']);
  const account = await call(client, 'get_account');
  assert.equal(account.structuredContent.account, 'fixture');
  assert.doesNotMatch(JSON.stringify(account), new RegExp(mockKey));
  assert.ok((await call(client, 'generate_sfx')).structuredContent.tasks);
  assert.equal(seen.calls.at(-1).name, 'generate_sfx');
  assert.equal((await call(client, 'unrecognized_tool')).structuredContent.code, 'UNKNOWN_TOOL');
  assert.ok(seen.auth.length >= 4);
  assert.ok(seen.auth.every(value => value === 'Bearer ' + mockKey));
});

test('private ZIP download strips local arguments, preserves files and rejects redirects, invalid metadata and partial ZIPs', async t => {
  const cwd = await tempDir(t);
  const { origin, seen, state } = await startCloud(t);
  const client = await startClient(t, cwd, { SPRITEDASH_API_KEY: mockKey, SPRITEDASH_MCP_URL: origin + '/mcp' });
  const args = { taskIds: ['task_example'], downloadTo: './exports' };
  const fetched = await call(client, 'get_task_status', args);
  assert.equal(fetched.isError, undefined);
  assert.deepEqual(seen.calls[0].arguments, { taskIds: ['task_example'] });
  assert.equal(fetched._meta['spritedash/download'].bytes, archive.length);
  assert.match(fetched._meta['spritedash/download'].sha256, /^[a-f0-9]{64}$/);
  const existing = join(cwd, 'exports', mockId + '.zip');
  assert.deepEqual(await readFile(existing), archive);
  await writeFile(existing, 'keep this');
  assert.equal((await call(client, 'get_task_status', args)).structuredContent.code, 'TARGET_EXISTS');
  assert.equal(await readFile(existing, 'utf8'), 'keep this');
  const downloadsBeforeInvalid = seen.downloads;
  state.downloadPath = origin + archivePath;
  assert.equal((await call(client, 'get_task_status', args)).structuredContent.code, 'UNSAFE_DOWNLOAD');
  state.downloadPath = archivePath;
  state.status = 'running';
  assert.equal((await call(client, 'get_task_status', args)).structuredContent.code, 'DOWNLOAD_NOT_READY');
  state.status = 'succeeded';
  assert.equal((await call(client, 'get_task_status', { ...args, downloadTo: '../escape' })).structuredContent.code, 'OUTPUT_OUTSIDE_WORKSPACE');
  await symlink(tmpdir(), join(cwd, 'link'), 'dir');
  assert.equal((await call(client, 'get_task_status', { ...args, downloadTo: 'link' })).structuredContent.code, 'UNSAFE_OUTPUT_PATH');
  assert.equal(seen.downloads, downloadsBeforeInvalid);
  state.downloadRedirect = true;
  assert.equal((await call(client, 'get_task_status', { ...args, downloadTo: 'redirect' })).structuredContent.code, 'DOWNLOAD_FAILED');
  assert.equal(seen.destinationHits, 0);
  state.downloadRedirect = false;
  state.archive = archive.subarray(0, archive.length - 22);
  assert.equal((await call(client, 'get_task_status', { ...args, downloadTo: './truncated' })).structuredContent.code, 'DOWNLOAD_FAILED');
  assert.deepEqual(await readdir(join(cwd, 'truncated')), []);
  state.archive = Buffer.from(archive);
  const directoryOffset = archive.readUInt32LE(archive.length - 6);
  state.archive.writeUInt32LE(0, directoryOffset);
  assert.equal((await call(client, 'get_task_status', { ...args, downloadTo: './invalid-directory' })).structuredContent.code, 'DOWNLOAD_FAILED');
  assert.deepEqual(await readdir(join(cwd, 'invalid-directory')), []);
});

test('configured RPC redirects are never followed', async t => {
  const cwd = await tempDir(t);
  const { origin, seen } = await startCloud(t);
  const client = await startClient(t, cwd, { SPRITEDASH_API_KEY: mockKey, SPRITEDASH_MCP_URL: origin + '/redirecting-mcp' });
  assert.deepEqual((await client.listTools({}, options)).tools.map(tool => tool.name), localToolNames);
  assert.equal((await call(client, 'get_account')).structuredContent.code, 'CLOUD_UNAVAILABLE');
  assert.deepEqual(seen.auth, []);
});
