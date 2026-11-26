import { createHash } from 'node:crypto';
import { constants, createWriteStream } from 'node:fs';
import { copyFile, link, lstat, mkdir, mkdtemp, open, readdir, realpath, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { exportEngineAtlas, supportedEngines, validateAtlas } from './atlas.mjs';

const require = createRequire(import.meta.url);
const version = require('../package.json').version;
const sample = fileURLToPath(new URL('../examples/arena-survivor-phaser/', import.meta.url));
const endpointDefault = 'https://spritedash.com/mcp';
const cloudRequestOptions = { timeout: 15000 };
const maxZipBytes = 50 * 1024 * 1024;
const maxZipFooter = 65535 + 22;
const zipLocalHeader = 0x04034b50;
const zipDirectoryHeader = 0x02014b50;
const zipCentralDirectoryEnd = 0x06054b50;
const cloudTools = new Set([
  'get_account', 'projects', 'set_style_lock', 'request_upload', 'create_subject', 'quote_task',
  'generate_animation', 'generate_vfx', 'generate_sfx', 'get_task_status', 'reslice_or_bind_sfx', 'export_assets',
]);
const localPath = z.string().min(1).max(4096);
const pathProperty = { type: 'string', minLength: 1, maxLength: 4096 };
const atlasProperties = {
  atlasPath: { ...pathProperty, description: 'Local atlas.v1 JSON file.' },
  sheetPath: { ...pathProperty, description: 'Local PNG referenced by the atlas.' },
};

function structured(value, isError = false) {
  return {
    content: [{ type: 'text', text: JSON.stringify(value, null, 2) }],
    structuredContent: value,
    ...(isError ? { isError: true } : {}),
  };
}

function failure(code, message, extra) {
  return structured({ ok: false, code, message, ...extra }, true);
}

function localTool(name, description, properties, validator, run, annotations) {
  return {
    definition: {
      name, description,
      inputSchema: { type: 'object', properties, required: Object.keys(properties), additionalProperties: false },
      annotations: { openWorldHint: false, destructiveHint: false, ...annotations },
    },
    validator,
    run,
  };
}

const localTools = [
  localTool(
    'local_validate_atlas',
    'Check a local atlas.v1 JSON file against its PNG, including bounds and integrity.',
    atlasProperties,
    z.strictObject({ atlasPath: localPath, sheetPath: localPath }),
    async ({ atlasPath, sheetPath }) => {
      const receipt = await validateAtlas(atlasPath, sheetPath);
      return structured(receipt, receipt.ok === false || receipt.valid === false);
    },
    { readOnlyHint: true, idempotentHint: true },
  ),
  localTool(
    'local_export_engine_atlas',
    'Convert a validated local atlas and PNG for Phaser 3 or Godot 4.',
    { ...atlasProperties, engine: { type: 'string', enum: supportedEngines }, outDir: pathProperty },
    z.strictObject({ atlasPath: localPath, sheetPath: localPath, engine: z.enum(supportedEngines), outDir: localPath }),
    async ({ atlasPath, sheetPath, engine, outDir }, workspaceDir) => {
      const { root, destination, segments } = await scopedOutput(workspaceDir, outDir);
      await ensureOutputFolders(root, segments);
      return structured(await exportEngineAtlas(atlasPath, sheetPath, { engine, outDir: destination }));
    },
    { readOnlyHint: false, idempotentHint: false },
  ),
  localTool(
    'local_scaffold_whitebox',
    'Create a fresh runnable Phaser 3 Arena Survivor example with local source and assets. The destination must be new.',
    { outDir: pathProperty },
    z.strictObject({ outDir: localPath }),
    async ({ outDir }, workspaceDir) => structured(await scaffoldExample(outDir, workspaceDir)),
    { readOnlyHint: false, idempotentHint: false },
  ),
];

async function exampleFiles(directory, prefix = '') {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (!prefix && ['.git', 'node_modules', 'dist'].includes(entry.name)) continue;
    const source = join(directory, entry.name);
    const relative = join(prefix, entry.name);
    if (entry.isDirectory()) files.push(...await exampleFiles(source, relative));
    else if (entry.isFile()) files.push({ source, relative });
    else throw new Error('The bundled example contains an unsupported file entry.');
  }
  return files;
}

function outputError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

async function scopedOutput(workspaceDir, requestedPath) {
  const root = await realpath(workspaceDir);
  const destination = resolve(root, requestedPath);
  const child = relative(root, destination);
  if (child === '..' || child.startsWith('..' + sep) || isAbsolute(child)) {
    throw outputError('OUTPUT_OUTSIDE_WORKSPACE', 'Choose an output directory inside the MCP working project.');
  }
  return { root, destination, segments: child ? child.split(sep) : [] };
}

async function ensureOutputFolders(root, parts) {
  let current = root;
  for (const part of parts) {
    current = join(current, part);
    await mkdir(current).catch(error => { if (error.code !== 'EEXIST') throw error; });
    if (!(await lstat(current)).isDirectory()) {
      throw outputError('UNSAFE_OUTPUT_PATH', 'Choose output folders without symbolic links or existing files.');
    }
  }
}

async function scaffoldExample(outDir, workspaceDir) {
  const { root, destination, segments } = await scopedOutput(workspaceDir, outDir);
  if (!segments.length) throw outputError('EEXIST', 'That output already exists.');
  const files = await exampleFiles(sample);
  const runtime = require.resolve('phaser/dist/phaser.min.js');
  const vendor = [
    { source: runtime, relative: join('vendor', 'phaser.min.js') },
    { source: join(dirname(dirname(runtime)), 'LICENSE.md'), relative: join('vendor', 'PHASER-LICENSE.md') },
  ];
  for (const { source, relative } of vendor) {
    if (files.some(file => file.relative === relative)) continue;
    if (!(await lstat(source)).isFile()) throw new Error('The installed Phaser runtime is missing.');
    files.push({ source, relative });
  }
  await ensureOutputFolders(root, segments.slice(0, -1));
  await mkdir(destination);
  for (const { source, relative } of files) {
    const target = join(destination, relative);
    await mkdir(dirname(target), { recursive: true });
    await copyFile(source, target, constants.COPYFILE_EXCL);
  }
  return { ok: true, outDir: destination, entry: join(destination, 'index.html'), files: files.map(file => file.relative).sort() };
}

export function readCloudConfig(env = process.env) {
  const key = env.SPRITEDASH_API_KEY?.trim();
  if (!key) return null;
  if (!/^[!-~]+$/.test(key)) throw new Error('SPRITEDASH_API_KEY must be a single printable token.');
  let endpoint;
  try {
    endpoint = new URL(env.SPRITEDASH_MCP_URL || endpointDefault);
  } catch {
    throw new Error('SPRITEDASH_MCP_URL must be an absolute HTTPS MCP endpoint.');
  }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname);
  if (endpoint.username || endpoint.password || endpoint.search || endpoint.hash ||
      (endpoint.protocol !== 'https:' && !(loopback && endpoint.protocol === 'http:'))) {
    throw new Error('SPRITEDASH_MCP_URL must use HTTPS, or HTTP on loopback, with no credentials, query or fragment.');
  }
  return { key, endpoint };
}

function redactToken(value, key) {
  if (typeof value === 'string') {
    return value.replaceAll(key, '[redacted]').replaceAll(encodeURIComponent(key), '[redacted]');
  }
  if (Array.isArray(value)) return value.map(item => redactToken(item, key));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([name, item]) => [
      redactToken(name, key), redactToken(item, key),
    ]));
  }
  return value;
}

function addLocalOptions(tool) {
  if (tool.name !== 'get_task_status') return tool;
  return {
    ...tool,
    inputSchema: { ...tool.inputSchema, properties: {
      ...tool.inputSchema.properties,
      downloadTo: { ...pathProperty, description: 'Optional local folder inside this MCP project. Download a single completed export ZIP. Requires export scope.' },
    } },
  };
}

function officialZip(result) {
  const tasks = result.structuredContent?.tasks;
  const artifacts = Array.isArray(tasks) ? tasks.flatMap(task =>
    task?.status === 'succeeded' && Array.isArray(task.delivery?.artifacts)
      ? task.delivery.artifacts.filter(artifact => artifact?.role === 'export_zip')
      : [],
  ) : [];
  if (artifacts.length !== 1) {
    throw outputError('DOWNLOAD_NOT_READY', 'Query one completed export task with an export-scoped key before downloading.');
  }
  const { id, downloadPath } = artifacts[0];
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,96}$/.test(id) || downloadPath !== `/api/v1/assets/${id}/download`) {
    throw outputError('UNSAFE_DOWNLOAD', 'The cloud response did not contain a recognized SpriteDash ZIP download path.');
  }
  return { id, downloadPath };
}

function zipDirectoryOffset(tail, length) {
  for (let end = tail.length - 22; end >= 0; end--) {
    if (tail.readUInt32LE(end) !== zipCentralDirectoryEnd || end + 22 + tail.readUInt16LE(end + 20) !== tail.length) continue;
    if (tail.readUInt16LE(end + 4) || tail.readUInt16LE(end + 6)) return null;
    const entries = tail.readUInt16LE(end + 10);
    const directoryBytes = tail.readUInt32LE(end + 12);
    const directoryOffset = tail.readUInt32LE(end + 16);
    if (!entries || entries !== tail.readUInt16LE(end + 8) || directoryBytes < 46 ||
        directoryOffset + directoryBytes !== length - tail.length + end) return null;
    return directoryOffset;
  }
  return null;
}

async function hasZipDirectory(path, offset) {
  if (offset === null) return false;
  const file = await open(path, 'r');
  try {
    const header = Buffer.alloc(4);
    const { bytesRead } = await file.read(header, 0, header.length, offset);
    return bytesRead === header.length && header.readUInt32LE() === zipDirectoryHeader;
  } finally {
    await file.close();
  }
}

async function storeDownload(response, directory, filename) {
  const type = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
  const length = Number(response.headers.get('content-length'));
  if (response.status !== 200 || !response.body || !['application/zip', 'application/octet-stream'].includes(type) || length > maxZipBytes) {
    await response.body?.cancel().catch(() => {});
    throw outputError('DOWNLOAD_FAILED', 'The cloud archive could not be downloaded. Check the export scope and try again.');
  }
  const staging = await mkdtemp(join(directory, '.spritedash-download-'));
  const temp = join(staging, 'archive.zip');
  const target = join(directory, filename);
  let bytes = 0;
  let signature = Buffer.alloc(0);
  let tail = Buffer.alloc(0);
  const hash = createHash('sha256');
  const check = new Transform({
    transform(chunk, _encoding, callback) {
      bytes += chunk.length;
      if (bytes > maxZipBytes) return callback(new Error('ZIP exceeds the download size limit.'));
      if (signature.length < 4) {
        signature = Buffer.concat([signature, chunk.subarray(0, 4 - signature.length)]);
        if (signature.length === 4 && signature.readUInt32LE() !== zipLocalHeader) {
          return callback(new Error('The cloud returned bytes other than the expected ZIP.'));
        }
      }
      tail = chunk.length >= maxZipFooter ? chunk.subarray(-maxZipFooter)
        : Buffer.concat([tail.subarray(Math.max(0, tail.length - maxZipFooter + chunk.length)), chunk]);
      hash.update(chunk);
      callback(null, chunk);
    },
  });
  try {
    await pipeline(Readable.fromWeb(response.body), check, createWriteStream(temp, { flags: 'wx', mode: 0o600 }));
    if (signature.length !== 4 || !await hasZipDirectory(temp, zipDirectoryOffset(tail, bytes))) {
      throw new Error('The download did not contain a complete ZIP.');
    }
    await link(temp, target);
    return { path: target, bytes, sha256: hash.digest('hex') };
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

async function downloadExport(result, args, config, fetchImpl, workspaceDir) {
  const parsed = localPath.safeParse(args.downloadTo);
  if (!parsed.success) throw outputError('INVALID_ARGUMENTS', 'Set downloadTo to a local output directory.');
  const { id, downloadPath } = officialZip(result);
  const { root, destination, segments } = await scopedOutput(workspaceDir, parsed.data);
  await ensureOutputFolders(root, segments);
  const url = new URL(downloadPath, config.endpoint.origin);
  const response = await fetchImpl(url, {
    headers: { authorization: `Bearer ${config.key}`, accept: 'application/zip' },
    redirect: 'error', signal: AbortSignal.timeout(30000),
  });
  const download = await storeDownload(response, destination, id + '.zip');
  return {
    ...result,
    content: [...result.content, { type: 'text', text: 'Downloaded the private ZIP to ' + download.path }],
    _meta: { ...result._meta, 'spritedash/download': download },
  };
}

function cloudConnection({ key, endpoint }, fetchImpl) {
  let session;
  const exactFetch = (input, init) => {
    const requested = new URL(input instanceof Request ? input.url : input);
    if (requested.href !== endpoint.href) throw new Error('SpriteDash cloud endpoint mismatch.');
    return fetchImpl(input, { ...init, redirect: 'error' });
  };
  async function connect() {
    const client = new Client({ name: 'spritedash-mcp', version });
    const transport = new StreamableHTTPClientTransport(endpoint, {
      fetch: exactFetch,
      requestInit: { headers: { authorization: `Bearer ${key}` }, redirect: 'error' },
    });
    try {
      await client.connect(transport, cloudRequestOptions);
      return client;
    } catch {
      await client.close().catch(() => {});
      session = undefined;
      throw new Error('SpriteDash cloud connection failed.');
    }
  }
  const client = () => session ??= connect();
  async function list() {
    const remote = await client();
    const tools = new Map();
    const cursors = new Set();
    let cursor;
    do {
      const page = await remote.listTools(cursor === undefined ? {} : { cursor }, cloudRequestOptions);
      for (const tool of page.tools) {
        if (cloudTools.has(tool.name) && !tools.has(tool.name)) tools.set(tool.name, tool);
      }
      cursor = page.nextCursor;
      if (cursor === undefined) break;
      if (cursors.has(cursor) || cursors.size >= 9) throw new Error('SpriteDash tool discovery exceeded its page limit.');
      cursors.add(cursor);
    } while (cursor !== undefined);
    return tools;
  }
  async function close() {
    if (session) await session.then(remote => remote.close()).catch(() => {});
  }
  return { client, list, close };
}

export function createSpritedashServer({ env = process.env, fetchImpl = globalThis.fetch, workspaceDir = process.cwd() } = {}) {
  const config = readCloudConfig(env);
  const cloud = config ? cloudConnection(config, fetchImpl) : null;
  const publish = result => config ? redactToken(result, config.key) : result;
  const server = new Server({ name: 'spritedash-mcp', version }, { capabilities: { tools: {} } });
  server.onclose = () => { void cloud?.close(); };
  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const tools = localTools.map(tool => tool.definition);
    if (cloud) {
      try {
        tools.push(...publish([...await cloud.list()].map(([, tool]) => addLocalOptions(tool))));
      } catch {
        // The offline tools are still usable when the cloud endpoint is unreachable.
      }
    }
    return { tools };
  });
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    const { name, arguments: args = {} } = params;
    const local = localTools.find(tool => tool.definition.name === name);
    if (local) {
      const input = local.validator.safeParse(args);
      if (!input.success) {
        return publish(failure('INVALID_ARGUMENTS', 'Check the local tool input schema.', {
          issues: input.error.issues.map(({ path, message }) => ({ path, message })),
        }));
      }
      try {
        return publish(await local.run(input.data, workspaceDir));
      } catch (error) {
        if (error.report) return publish(structured(error.report, true));
        return publish(failure(error.code === 'EEXIST' ? 'TARGET_EXISTS' : error.code || 'LOCAL_OPERATION_FAILED',
          error.code === 'EEXIST' ? 'That output already exists. Choose a new destination.' : error.message));
      }
    }
    if (!cloudTools.has(name)) return failure('UNKNOWN_TOOL', 'This SpriteDash tool is not available.');
    if (!cloud) {
      return failure('CLOUD_NOT_CONFIGURED', 'Set SPRITEDASH_API_KEY to use SpriteDash cloud tools. Local tools work without a key.', {
        setup: {
          required: ['SPRITEDASH_API_KEY'], optional: ['SPRITEDASH_MCP_URL'],
          defaultEndpoint: endpointDefault, guide: 'https://spritedash.com/godot-mcp',
          availability: 'Public Stage 1 can return MCP_DISABLED. Use these tools with a provisioned SpriteDash endpoint and scoped key.',
        },
      });
    }
    const wantsDownload = name === 'get_task_status' && Object.hasOwn(args, 'downloadTo');
    let result;
    try {
      if (!(await cloud.list()).has(name)) {
        return failure('CLOUD_TOOL_UNAVAILABLE', 'The configured SpriteDash endpoint does not advertise this tool.');
      }
      const remote = await cloud.client();
      const forwarded = { ...args };
      if (wantsDownload) delete forwarded.downloadTo;
      result = await remote.callTool({ name, arguments: forwarded }, undefined, cloudRequestOptions);
    } catch {
      return failure('CLOUD_UNAVAILABLE', 'Could not use the SpriteDash cloud endpoint. Check its availability, your API key and its scopes.');
    }
    if (!wantsDownload || result.isError) return publish(result);
    try {
      return publish(await downloadExport(result, args, config, fetchImpl, workspaceDir));
    } catch (error) {
      if (error.code === 'EEXIST') return failure('TARGET_EXISTS', 'That ZIP already exists. Choose another download folder.');
      if (['DOWNLOAD_NOT_READY', 'UNSAFE_DOWNLOAD', 'DOWNLOAD_FAILED', 'INVALID_ARGUMENTS', 'OUTPUT_OUTSIDE_WORKSPACE', 'UNSAFE_OUTPUT_PATH'].includes(error.code)) {
        return publish(failure(error.code, error.message));
      }
      return failure('DOWNLOAD_FAILED', 'Could not save a complete SpriteDash ZIP. Verify the key scope and destination, then try again.');
    }
  });
  return server;
}
