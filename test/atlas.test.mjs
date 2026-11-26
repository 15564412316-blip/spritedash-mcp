import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { exportEngineAtlas, validateAtlas } from '../src/atlas.mjs';

const exec = promisify(execFile);
const good = ['atlas.json', 'sheet.png'].map(file => fileURLToPath(new URL('../fixtures/atlas/good/' + file, import.meta.url)));
const bad = ['atlas.json', 'sheet.png'].map(file => fileURLToPath(new URL('../fixtures/atlas/bad/' + file, import.meta.url)));
const cli = fileURLToPath(new URL('../bin/spritedash-atlas.mjs', import.meta.url));

async function temporary(t) {
  const path = await mkdtemp(join(tmpdir(), 'spritedash-atlas-test-'));
  t.after(() => rm(path, { recursive: true, force: true }));
  return path;
}

const diagnosticCodes = report => report.diagnostics.map(item => item.code);

test('valid grid and bad baseline generate structured, actionable diagnostics', async () => {
  const passing = await validateAtlas(...good);
  assert.equal(passing.ok, true);
  assert.equal(passing.schemaVersion, '1.0');
  assert.equal(passing.png.width, 136);
  assert.equal(passing.png.height, 136);
  assert.match(passing.png.sha256, /^[0-9a-f]{64}$/);
  assert.deepEqual(passing.diagnostics, []);
  assert.deepEqual(passing.checks.find(item => item.name === 'baseline'), {
    name: 'baseline', status: 'pass', details: { measured: 4, maxClippingPx: 0, maxGroundGapPx: 0, tolerancePx: 2 },
  });
  const clipping = await validateAtlas(...bad);
  assert.equal(clipping.ok, false);
  assert.deepEqual(diagnosticCodes(clipping), ['BASELINE_CLIPPING']);
  assert.deepEqual(clipping.diagnostics[0], {
    code: 'BASELINE_CLIPPING', path: 'frames[2].trim',
    message: 'Frame 2 extends 8 px below its baseline (limit 2 px).',
    frame: 2, value: 8, limit: 2,
  });
});

test('reports upward drift in grounded side-view frames without treating hops as drift', async t => {
  const tmp = await temporary(t);
  const atlas = JSON.parse(await readFile(good[0], 'utf8'));
  const file = join(tmp, 'atlas.json');
  atlas.frames[0].trim.h -= 4;
  await writeFile(file, JSON.stringify(atlas));
  const drift = await validateAtlas(file, good[1]);
  const diagnostic = drift.diagnostics.find(value => value.code === 'BASELINE_DRIFT');
  assert.equal(diagnostic?.value, 4);
  atlas.animation.kind = 'jump';
  await writeFile(file, JSON.stringify(atlas));
  assert.equal((await validateAtlas(file, good[1])).ok, true);
});

test('checks power-of-two dimensions independently of grid layout', async t => {
  const tmp = await temporary(t);
  const atlas = JSON.parse(await readFile(good[0], 'utf8'));
  const file = join(tmp, 'atlas.json');
  atlas.sheet.powerOfTwo = true;
  await writeFile(file, JSON.stringify(atlas));
  const report = await validateAtlas(file, good[1]);
  assert.equal(report.checks.find(item => item.name === 'layout').status, 'pass');
  assert.equal(report.checks.find(item => item.name === 'power_of_two').status, 'fail');
  assert.deepEqual(diagnosticCodes(report), ['POWER_OF_TWO']);
});

test('validates strip order, grid cells, extrude, trim and loop range', async t => {
  const tmp = await temporary(t);
  const input = join(tmp, 'atlas.json');
  const ref = JSON.parse(await readFile(good[0], 'utf8'));
  const strip = structuredClone(ref);
  strip.frames.length = 2;
  Object.assign(strip.sheet, { layout: 'strip', rows: 1, columns: 2, frameCount: 2 });
  Object.assign(strip.animation, { durationSec: .2, loopEnd: 1 });
  await writeFile(input, JSON.stringify(strip));
  assert.equal((await validateAtlas(input, good[1])).ok, true);

  strip.frames[1].x = 65;
  await writeFile(input, JSON.stringify(strip));
  assert.deepEqual(diagnosticCodes(await validateAtlas(input, good[1])), ['STRIP_FRAME_OVERLAP']);

  ref.frames[1].x = ref.frames[0].x;
  ref.frames[2].trim.w = 80;
  ref.sheet.extrude = ref.sheet.padding + 1;
  ref.animation.loopEnd = 4;
  await writeFile(input, JSON.stringify(ref));
  const codes = diagnosticCodes(await validateAtlas(input, good[1]));
  for (const expected of ['TRIM_RANGE', 'SHEET_LAYOUT', 'LOOP_RANGE']) assert(codes.includes(expected));

  ref.sheet.extrude = 1;
  await writeFile(input, JSON.stringify(ref));
  assert(diagnosticCodes(await validateAtlas(input, good[1])).includes('GRID_CELL'));
});

test('reads the real image and rejects dimensions, digest and corrupted PNG', async t => {
  const tmp = await temporary(t);
  const input = join(tmp, 'atlas.json');
  const sheet = join(tmp, 'sheet.png');
  const ref = JSON.parse(await readFile(good[0], 'utf8'));
  const mismatch = structuredClone(ref);
  mismatch.sheet.size.w += 16;
  mismatch.sheet.sha256 = '0'.repeat(64);
  await writeFile(input, JSON.stringify(mismatch));
  const badMetadata = await validateAtlas(input, good[1]);
  assert.deepEqual(diagnosticCodes(badMetadata), ['PNG_DIMENSIONS', 'PNG_SHA256']);
  assert.deepEqual(badMetadata.diagnostics[0].actual, { width: 136, height: 136 });

  const pixels = await readFile(good[1]);
  pixels[60] ^= 1;
  await writeFile(sheet, pixels);
  assert.deepEqual(diagnosticCodes(await validateAtlas(good[0], sheet)), ['PNG_INPUT']);
});

test('exports both engine descriptors with the identical PNG and portable references', async t => {
  const tmp = await temporary(t);
  const inputPng = await readFile(good[1]);
  const phaser = await exportEngineAtlas(...good, { engine: 'phaser3', outDir: join(tmp, 'phaser') });
  assert.deepEqual(phaser.files.map(file => basename(file)), ['sheet.png', 'atlas.phaser.json']);
  assert.deepEqual(await readFile(phaser.files[0]), inputPng);
  await assert.rejects(() => exportEngineAtlas(...good, {engine:'phaser3', outDir:join(tmp, 'phaser')}), /already exists/);
  assert.deepEqual(await readFile(phaser.files[0]), inputPng);
  const atlas = JSON.parse(await readFile(phaser.files[1], 'utf8'));
  assert.equal(atlas.meta.image, 'sheet.png');
  assert.match(Object.keys(atlas.frames).join(','), /^practice_0000,practice_0001,practice_0002,practice_0003$/);
  assert.deepEqual(atlas.frames.practice_0002, {
    frame: { x: 2, y: 70, w: 64, h: 64 }, rotated: false, trimmed: false,
    spriteSourceSize: { x: 0, y: 0, w: 64, h: 64 }, sourceSize: { w: 64, h: 64 }, pivot: { x: .5, y: .875 },
    durationMs: 120, sourceTrim: { x: 12, y: 12, w: 39, h: 44 },
  });

  const godot = await exportEngineAtlas(...good, { engine: 'godot4', outDir: join(tmp, 'godot') });
  assert.deepEqual(godot.files.map(file => basename(file)), ['sheet.png', 'frames.tres']);
  assert.deepEqual(await readFile(godot.files[0]), inputPng);
  const resource = await readFile(godot.files[1], 'utf8');
  assert.match(resource, /\[gd_resource type="SpriteFrames" load_steps=6 format=3\]/);
  assert.match(resource, /\[ext_resource type="Texture2D" path="sheet.png" id="1_sheet"\]/);
  assert.match(resource, /region = Rect2\(2, 70, 64, 64\)/);
  assert.match(resource, /"duration": 1\.2,/);
  assert.match(resource, /"loop": true,\s+"name": &"practice"/);
  const rejected = join(tmp, 'invalid');
  await assert.rejects(() => exportEngineAtlas(...bad, { engine: 'godot', outDir: rejected }),
    error => error.report.diagnostics[0].code === 'BASELINE_CLIPPING');
  await assert.rejects(() => stat(rejected), { code: 'ENOENT' });
});

test('CLI accepts explicit paths, emits parseable JSON and distinguishes validation from usage errors', async t => {
  const tmp = await temporary(t);
  const run = (...args) => exec(process.execPath, [cli, ...args]);
  assert.equal(JSON.parse((await run('check', '--atlas', good[0], '--sheet', good[1], '--json')).stdout).ok, true);
  await assert.rejects(() => run('check', ...bad, '--json'),
    error => error.code === 1 && JSON.parse(error.stdout).diagnostics[0].value === 8);
  await assert.rejects(() => run('export', ...good, '--engine', 'unity', '--out-dir', tmp), { code: 2 });
  const result = JSON.parse((await run('export', ...good, '--engine', 'phaser', '--out-dir', tmp, '--json')).stdout);
  assert.deepEqual(result.files.map(file => basename(file)), ['sheet.png', 'atlas.phaser.json']);
});
