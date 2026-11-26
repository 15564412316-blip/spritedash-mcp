import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { inflateSync } from 'node:zlib';

const maxAtlasBytes = 2 * 1024 * 1024;
const maxPngBytes = 32 * 1024 * 1024;
const maxScanlineBytes = 64 * 1024 * 1024;
const maxFrames = 4096;
const baselineTolerance = 2;
const engineAliases = { phaser3: 'phaser3', godot4: 'godot4', phaser: 'phaser3', godot: 'godot4' };
export const supportedEngines = Object.keys(engineAliases);
const pngSignature = Buffer.from('89504e470d0a1a0a', 'hex');

const colorTypes = {
  0: { channels: 1, depths: [1, 2, 4, 8, 16] },
  2: { channels: 3, depths: [8, 16] },
  3: { channels: 1, depths: [1, 2, 4, 8] },
  4: { channels: 2, depths: [8, 16] },
  6: { channels: 4, depths: [8, 16] },
};
const adam7 = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]];
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const finite = value => typeof value === 'number' && Number.isFinite(value);
const natural = value => Number.isSafeInteger(value) && value >= 0;
const positive = value => Number.isSafeInteger(value) && value > 0;
const between = (value, min, max) => finite(value) && value >= min && value <= max;
const hasSize = value => isObject(value) && positive(value.w) && positive(value.h);
const hasRect = value => hasSize(value) && natural(value.x) && natural(value.y);
const fits = (rect, size) => rect.x <= size.w - rect.w && rect.y <= size.h - rect.h;

const crcTable = Uint32Array.from({ length: 256 }, (_, index) => {
  let crc = index;
  for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
  return crc;
});
function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = crcTable[(crc ^ byte) & 255] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

async function readLimited(path, maxBytes) {
  const source = await stat(path);
  if (!source.isFile() || source.size > maxBytes) throw new Error('Expected a regular file within the supported size limit.');
  const bytes = await readFile(path);
  if (bytes.length > maxBytes) throw new Error('File exceeds the supported size limit.');
  return bytes;
}

function inspectPng(png) {
  if (png.length < 45 || !png.subarray(0, 8).equals(pngSignature)) throw new Error('The sheet is not a PNG.');
  let width, height, depth, color, interlace;
  const idat = [];
  let ended = false;
  let palette = false;
  for (let offset = 8; offset < png.length;) {
    if (png.length - offset < 12) throw new Error('A PNG chunk is truncated.');
    const length = png.readUInt32BE(offset), type = png.toString('latin1', offset + 4, offset + 8);
    const start = offset + 8, end = start + length;
    if (end > png.length - 4 || crc32(png.subarray(offset + 4, end)) !== png.readUInt32BE(end)) {
      throw new Error('A PNG chunk is truncated or fails its checksum.');
    }
    if (type === 'IHDR' && offset === 8 && length === 13) {
      width = png.readUInt32BE(start);
      height = png.readUInt32BE(start + 4);
      depth = png[start + 8];
      color = png[start + 9];
      interlace = png[start + 12];
      if (!width || !height || !colorTypes[color]?.depths.includes(depth) ||
          png[start + 10] !== 0 || png[start + 11] !== 0 || interlace > 1) {
        throw new Error('The PNG header has unsupported or invalid image parameters.');
      }
    } else if (!width || type === 'IHDR') {
      throw new Error('The PNG must start with exactly one IHDR chunk.');
    } else if (type === 'PLTE') {
      if (palette || !length || length > 768 || length % 3 !== 0 || idat.length) throw new Error('The PNG palette is invalid.');
      palette = true;
    } else if (type === 'IDAT') {
      idat.push(png.subarray(start, end));
    } else if (type === 'IEND') {
      ended = length === 0 && end + 4 === png.length;
      break;
    } else if (!/^[a-z][A-Za-z]{3}$/.test(type)) {
      throw new Error('The PNG contains an unsupported critical chunk or invalid chunk name.');
    }
    offset = end + 4;
  }
  if (!ended || !idat.length || (color === 3 && !palette)) throw new Error('PNG image data, palette or terminator is missing.');

  const passes = interlace ? adam7 : [[0, 0, 1, 1]];
  const scanlines = passes.map(([x, y, dx, dy]) => {
    const cols = Math.ceil((width - x) / dx), rows = Math.ceil((height - y) / dy);
    return { rows: cols > 0 && rows > 0 ? rows : 0, stride: 1 + Math.ceil(cols * colorTypes[color].channels * depth / 8) };
  });
  const length = scanlines.reduce((sum, { rows, stride }) => sum + rows * stride, 0);
  if (length > maxScanlineBytes) throw new Error('The decoded PNG would exceed the supported size limit.');
  const raster = inflateSync(Buffer.concat(idat), { maxOutputLength: length });
  if (raster.length !== length) throw new Error('Decoded PNG data does not match its declared dimensions.');
  let offset = 0;
  for (const { rows, stride } of scanlines) {
    for (let row = 0; row < rows; row++, offset += stride) {
      if (raster[offset] > 4) throw new Error('A PNG scanline has an invalid filter.');
    }
  }
  return { width, height, sha256: createHash('sha256').update(png).digest('hex') };
}

function checkDeclaredAtlas(atlas, png, report) {
  const { checks, diagnostics } = report;
  const issue = (code, path, message, fields = {}) => diagnostics.push({ code, path, message, ...fields });
  const check = (name, run) => {
    const before = diagnostics.length, details = run();
    checks.push({ name, status: diagnostics.length > before ? 'fail' : details?.skipped ? 'skip' : 'pass', ...(details && { details }) });
  };

  const { sheet, animation, asset, frames } = isObject(atlas) ? atlas : {};
  const validFrames = Array.isArray(frames) && frames.length > 0 && frames.length <= maxFrames;
  const validSheet = isObject(sheet) && hasSize(sheet.size) && hasSize(sheet.frameSize);
  check('contract', () => {
    if (atlas?.schemaVersion !== '1.0') issue('SCHEMA_VERSION', 'schemaVersion', 'Expected SpriteDash Atlas v1 (schemaVersion "1.0").');
    if (!validSheet) issue('SHEET_SCHEMA', 'sheet', 'Sheet and frame sizes must have positive integer dimensions.');
    if (!validFrames) issue('FRAME_ARRAY', 'frames', 'Expected a nonempty array with at most 4096 frames.');
    if (!isObject(asset) || !['character', 'asset'].includes(asset.kind)) issue('ASSET_KIND', 'asset.kind', 'Expected a character or asset.');
    if (typeof sheet?.image !== 'string' || !sheet.image || basename(sheet.image) !== sheet.image || /[\\:]/.test(sheet.image)) {
      issue('SHEET_NAME', 'sheet.image', 'Expected a filename for the PNG, without a path.');
    }
    if (!isObject(animation) || typeof animation.id !== 'string' || !animation.id.trim() || animation.id.length > 128 ||
        /[\u0000-\u001f\u007f]/.test(animation.id) || !between(animation.fps, 0.01, 1000) || typeof animation.loop !== 'boolean' ||
        !finite(animation.durationSec) || animation.durationSec <= 0) {
      issue('ANIMATION_SCHEMA', 'animation', 'Expected a name, positive frame rate and duration, and boolean loop flag.');
    }
  });

  check('png_dimensions', () => {
    if (!validSheet || !png) return { skipped: true };
    if (sheet.size.w !== png.width || sheet.size.h !== png.height) {
      issue('PNG_DIMENSIONS', 'sheet.size', 'The declared dimensions do not match the decoded PNG.',
        { declared: { width: sheet.size.w, height: sheet.size.h }, actual: { width: png.width, height: png.height } });
    }
    if (sheet.sha256 !== undefined && (typeof sheet.sha256 !== 'string' || sheet.sha256.toLowerCase() !== png.sha256)) {
      issue('PNG_SHA256', 'sheet.sha256', 'The declared sheet hash does not match the PNG.');
    }
    return { width: png.width, height: png.height };
  });

  let layoutValid = false;
  check('layout', () => {
    if (!validSheet || !validFrames) return { skipped: true };
    const { columns, rows, padding, extrude, layout } = sheet;
    layoutValid = ['grid', 'strip'].includes(layout) && positive(columns) && positive(rows) && natural(padding) &&
      natural(extrude) && extrude <= padding;
    if (!layoutValid) issue('SHEET_LAYOUT', 'sheet', 'Expected grid or strip, positive rows and columns, and 0 ≤ extrude ≤ padding.');
    if (sheet.frameCount !== frames.length) issue('FRAME_COUNT', 'sheet.frameCount', 'Declared frame count differs from the actual frame count.');
    if (layoutValid) {
      if (layout === 'grid' && columns * rows < frames.length) issue('GRID_CAPACITY', 'sheet', 'The grid does not have enough cells for its frames.');
      if (layout === 'strip' && (rows !== 1 || columns !== frames.length)) issue('STRIP_CAPACITY', 'sheet', 'A strip must have one row and one column per frame.');
    }
    if (!between(sheet.pivot?.x, 0, 1) || !between(sheet.pivot?.y, 0, 1)) {
      issue('PIVOT_RANGE', 'sheet.pivot', 'Pivot coordinates must be normalized between zero and one.');
    }
    if (sheet.hitbox !== undefined && (!hasRect(sheet.hitbox) || !fits(sheet.hitbox, sheet.frameSize))) {
      issue('HITBOX_RANGE', 'sheet.hitbox', 'The hitbox must be inside the untrimmed frame.');
    }
  });

  check('power_of_two', () => {
    if (!validSheet) return { skipped: true };
    const {w:width,h:height} = sheet.size;
    const actual = [width,height].every(value => Number.isInteger(Math.log2(value)));
    if (typeof sheet.powerOfTwo !== 'boolean' || (sheet.powerOfTwo && !actual)) {
      issue('POWER_OF_TWO', 'sheet.powerOfTwo', 'A sheet marked power-of-two must have power-of-two dimensions.');
    }
    return { width, height, actual, required: sheet.powerOfTwo === true };
  });

  check('frames', () => {
    if (!validFrames || !validSheet) return { skipped: true };
    const gridCells = new Set();
    let previous;
    for (const [index, frame] of frames.entries()) {
      const path = `frames[${index}]`;
      if (!hasRect(frame)) {
        issue('FRAME_RECT', path, 'A frame must be a positive integer rectangle.', { frame: index });
        continue;
      }
      if (frame.i !== index) issue('FRAME_INDEX', path + '.i', 'Frame indices must be consecutive from zero.', { frame: index });
      if (frame.w !== sheet.frameSize.w || frame.h !== sheet.frameSize.h || !fits(frame, sheet.size)) {
        issue('FRAME_BOUNDS', path, 'The full frame must match the cell size and fit inside the sheet.', { frame: index });
      }
      if (frame.trim !== undefined && (!hasRect(frame.trim) || !fits(frame.trim, frame))) {
        issue('TRIM_RANGE', path + '.trim', 'Trim must be a frame-local rectangle inside the full frame.', { frame: index });
      }
      if (frame.empty !== undefined && typeof frame.empty !== 'boolean') issue('FRAME_EMPTY', path + '.empty', 'The empty flag must be boolean.', { frame: index });
      if (layoutValid && sheet.layout === 'grid') {
        const column = (frame.x - sheet.padding) / (sheet.frameSize.w + 2 * sheet.padding);
        const row = (frame.y - sheet.padding) / (sheet.frameSize.h + 2 * sheet.padding);
        const cell = `${column},${row}`;
        if (!natural(column) || !natural(row) || column >= sheet.columns || row >= sheet.rows || gridCells.has(cell)) {
          issue('GRID_CELL', path, 'Expected a distinct padded grid cell within the declared matrix.', { frame: index });
        }
        gridCells.add(cell);
      }
      if (layoutValid && sheet.layout === 'strip' && previous && (frame.y !== previous.y || frame.x < previous.x + previous.w)) {
        issue('STRIP_FRAME_OVERLAP', path, 'Strip frames must run left to right on one row without overlap.', { frame: index });
      }
      previous = frame;
    }
    return { count: frames.length };
  });

  check('timing', () => {
    if (!validFrames || !between(animation?.fps, 0.01, 1000)) return { skipped: true };
    let totalMs = 0;
    for (const [index, frame] of frames.entries()) {
      const duration = frame?.durationMs === undefined ? 1000 / animation.fps : frame.durationMs;
      if (!finite(duration) || duration <= 0) {
        issue('FRAME_DURATION', `frames[${index}].durationMs`, 'Frame duration must be positive.', { frame: index });
        continue;
      }
      totalMs += duration;
    }
    if (!finite(totalMs) || Math.abs(animation.durationSec * 1000 - totalMs) > Math.max(1, totalMs * 0.001)) {
      issue('ANIMATION_DURATION', 'animation.durationSec', 'Animation duration must match the sum of the frame durations.');
    }
    const { loop, loopStart, loopEnd } = animation;
    if ((loopStart !== undefined || loopEnd !== undefined) &&
        (!loop || !natural(loopStart) || !natural(loopEnd) || loopStart > loopEnd || loopEnd >= frames.length)) {
      issue('LOOP_RANGE', 'animation', 'A declared loop needs a valid inclusive start and end frame.');
    }
    return { durationMs: Math.round(totalMs * 1000) / 1000 };
  });

  check('baseline', () => {
    if (!validFrames || !validSheet) return { skipped: true };
    if (asset?.kind !== 'character') return { skipped: true, reason: 'Non-character asset.' };
    if (!between(sheet.baselineY, 0, sheet.frameSize.h)) {
      issue('BASELINE_RANGE', 'sheet.baselineY', 'Character baseline must lie inside the untrimmed frame.');
      return;
    }
    const grounded = asset.view === 'sidescroller' && ['idle', 'walk', 'run'].includes(animation?.kind);
    let measured = 0, maxClippingPx = 0, maxGroundGapPx = 0;
    for (const [index, frame] of frames.entries()) {
      if (frame?.empty || !hasRect(frame?.trim) || !fits(frame.trim, sheet.frameSize)) continue;
      const offset = frame.trim.y + frame.trim.h - sheet.baselineY;
      const overflow = Math.max(0, offset);
      if (grounded) maxGroundGapPx = Math.max(maxGroundGapPx, -offset);
      measured++;
      maxClippingPx = Math.max(overflow, maxClippingPx);
      if (overflow > baselineTolerance) {
        issue('BASELINE_CLIPPING', `frames[${index}].trim`, `Frame ${index} extends ${overflow} px below its baseline (limit ${baselineTolerance} px).`,
          { frame: index, value: overflow, limit: baselineTolerance });
      } else if (grounded && -offset > baselineTolerance) {
        issue('BASELINE_DRIFT', `frames[${index}].trim`, `Grounded frame ${index} ends ${-offset} px above the baseline (limit ${baselineTolerance} px).`,
          { frame: index, value: -offset, limit: baselineTolerance });
      }
    }
    return { measured, maxClippingPx, ...(grounded && { maxGroundGapPx }), tolerancePx: baselineTolerance, ...(!measured && { skipped: true }) };
  });
}

async function inspectAtlas(atlasPath, sheetPath) {
  const report = { ok: false, schemaVersion: null, checks: [], diagnostics: [] };
  const loaded = await Promise.allSettled([
    readLimited(atlasPath, maxAtlasBytes).then(bytes => JSON.parse(bytes.toString('utf8'))),
    readLimited(sheetPath, maxPngBytes).then(bytes => ({ bytes, png: inspectPng(bytes) })),
  ]);
  const [atlasInput, sheetInput] = loaded;
  for (const [index, result] of loaded.entries()) {
    const name = index === 0 ? 'atlas_json' : 'sheet_png';
    report.checks.push({ name, status: result.status === 'fulfilled' ? 'pass' : 'fail' });
    if (result.status === 'rejected') report.diagnostics.push({
      code: index === 0 ? 'ATLAS_INPUT' : 'PNG_INPUT', path: index === 0 ? 'atlas' : 'sheet', message: result.reason.message,
    });
  }
  const atlas = atlasInput.status === 'fulfilled' ? atlasInput.value : undefined;
  const image = sheetInput.status === 'fulfilled' ? sheetInput.value : undefined;
  if (atlasInput.status === 'fulfilled') {
    report.schemaVersion = typeof atlas?.schemaVersion === 'string' ? atlas.schemaVersion : null;
    checkDeclaredAtlas(atlas, image?.png, report);
  }
  if (image) report.png = image.png;
  report.ok = report.diagnostics.length === 0;
  return { report, atlas, image };
}

export async function validateAtlas(atlasPath, sheetPath) {
  return (await inspectAtlas(atlasPath, sheetPath)).report;
}

class AtlasValidationError extends Error {
  constructor(report) {
    super('Atlas validation failed.');
    this.name = 'AtlasValidationError';
    this.report = report;
  }
}

function phaserAtlas({ frames, sheet, animation }) {
  return JSON.stringify({
    frames: Object.fromEntries(frames.map(({ i, x, y, w, h, trim, durationMs }) => [
      animation.id + '_' + String(i).padStart(4, '0'),
      { frame: { x, y, w, h }, rotated: false, trimmed: false,
        spriteSourceSize: { x: 0, y: 0, w, h }, sourceSize: { w, h }, pivot: sheet.pivot,
        durationMs: durationMs ?? 1000 / animation.fps, ...(trim && { sourceTrim: trim }) },
    ])),
    meta: { app: 'SpriteDash Atlas CLI', image: 'sheet.png', size: sheet.size, format: 'RGBA8888', scale: '1',
      animation: { ...animation }, baselineY: sheet.baselineY },
  }, null, 2) + '\n';
}

function godotFrames({ frames, animation }) {
  const textures = frames.map(({ i, x, y, w, h }) => [
    `[sub_resource type="AtlasTexture" id="AtlasTexture_${i}"]`,
    'atlas = ExtResource("1_sheet")',
    `region = Rect2(${x}, ${y}, ${w}, ${h})`,
    'filter_clip = true',
  ].join('\n'));
  const range = animation.loop && animation.loopStart !== undefined
    ? frames.slice(animation.loopStart, animation.loopEnd + 1)
    : frames;
  const track = (clip, name, loop) => {
    const entries = clip.map(({ i, durationMs }) => [
      '{', `"duration": ${Number(((durationMs ?? 1000 / animation.fps) / 1000 * animation.fps).toPrecision(12))},`,
      `"texture": SubResource("AtlasTexture_${i}")`, '}',
    ].join('\n')).join(', ');
    return `{\n"frames": [${entries}],\n"loop": ${loop},\n"name": &${JSON.stringify(name)},\n"speed": ${animation.fps}\n}`;
  };
  const partialLoop = range.length !== frames.length;
  const tracks = [track(frames, animation.id, animation.loop && !partialLoop)];
  if (partialLoop) tracks.push(track(range, animation.id + '_loop', true));
  return [
    `[gd_resource type="SpriteFrames" load_steps=${frames.length + 2} format=3]`,
    '[ext_resource type="Texture2D" path="sheet.png" id="1_sheet"]',
    ...textures, '[resource]\nanimations = [' + tracks.join(', ') + ']', '',
  ].join('\n\n');
}

export async function exportEngineAtlas(atlasPath, sheetPath, { engine, outDir }) {
  if (!Object.hasOwn(engineAliases, engine)) throw new Error('Engine must be phaser3 or godot4.');
  const target = engineAliases[engine];
  if (typeof outDir !== 'string' || !outDir.trim()) throw new Error('An output directory is required.');
  const { report, atlas, image } = await inspectAtlas(atlasPath, sheetPath);
  if (!report.ok) throw new AtlasValidationError(report);
  const directory = resolve(outDir);
  const png = join(directory, 'sheet.png');
  const descriptor = join(directory, target === 'phaser3' ? 'atlas.phaser.json' : 'frames.tres');
  const sourceAtlas = resolve(atlasPath), sourcePng = resolve(sheetPath);
  if ([png, descriptor].includes(sourceAtlas) || descriptor === sourcePng) {
    throw new Error('The export would replace one of the source files.');
  }
  await mkdir(directory, { recursive: true });
  const descriptors = target === 'phaser3' ? phaserAtlas(atlas) : godotFrames(atlas);
  const written = [];
  try {
    if (png !== sourcePng) {
      await writeFile(png, image.bytes, {flag: 'wx'});
      written.push(png);
    }
    await writeFile(descriptor, descriptors, {flag: 'wx'});
    return { engine, files: [png, descriptor] };
  } catch (error) {
    await Promise.allSettled(written.map(file => rm(file)));
    if (error.code === 'EEXIST') throw new Error('An output file already exists. Choose a fresh folder.');
    throw error;
  }
}
