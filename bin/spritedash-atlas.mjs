#!/usr/bin/env node
import { parseArgs, styleText } from 'node:util';
import { validateAtlas, exportEngineAtlas, supportedEngines } from '../src/atlas.mjs';

const usage = [
  'Usage:',
  '  spritedash-atlas check <atlas.json> <sheet.png> [--json]',
  '  spritedash-atlas export <atlas.json> <sheet.png> --engine phaser3|godot4 --out-dir <dir> [--json]',
  '  --atlas <atlas.json> and --sheet <sheet.png> can replace positional paths.',
].join('\n');

function printReport(report, json, stream = console.log) {
  if (json) {
    stream(JSON.stringify(report, null, 2));
    return;
  }
  const colored = (value, label) => styleText(value, label, {stream: process.stdout});
  stream(report.ok ? 'Atlas validation passed.' : 'Atlas validation failed.');
  stream('Result  Check');
  for (const row of report.checks) {
    const colors = {pass: 'green', fail: 'red', skip: 'yellow'};
    const {details} = row;
    const suffix = row.name === 'power_of_two' && details?.width
      ? ` — ${details.width} × ${details.height}, ${details.actual ? 'POT' : 'non-POT'}, ${details.required ? 'required' : 'optional'}`
      : row.name === 'baseline' && details?.measured
        ? ` — ${details.measured} measured, max clipping ${details.maxClippingPx} px` : '';
    stream(colored(colors[row.status] ?? 'white', row.status.toUpperCase().padEnd(8)) + row.name + suffix);
  }
  const fixes = {
    BASELINE_CLIPPING: 'Align the grounded contact edge to sheet.baselineY and export the frame again.',
    BASELINE_DRIFT: 'Check the trim bottom and use the same baseline for the grounded frames.',
    FRAME_BOUNDS: 'Keep the full cell inside the PNG and update the frame rectangle.',
  };
  for (const diagnostic of report.diagnostics) {
    stream(`  ${diagnostic.code} ${diagnostic.path} — ${diagnostic.message}`);
    stream('    Fix: ' + (fixes[diagnostic.code] ?? 'Check the named field against the source PNG and re-export the atlas.'));
  }
}

async function main([command, ...args]) {
  if (command === '--help' || command === '-h') {
    console.log(usage);
    return 0;
  }
  if (command !== 'check' && command !== 'export') {
    throw new Error('Expected the check or export command.');
  }
  const { values, positionals } = parseArgs({
    args, allowPositionals: true,
    options: {
      atlas: { type: 'string' }, sheet: { type: 'string' }, json: { type: 'boolean' },
      engine: { type: 'string' }, 'out-dir': { type: 'string' }, help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) {
    console.log(usage);
    return 0;
  }
  const usingFlags = values.atlas !== undefined || values.sheet !== undefined;
  const [atlas, sheet] = usingFlags ? [values.atlas, values.sheet] : positionals;
  if (!atlas || !sheet || (usingFlags ? positionals.length !== 0 : positionals.length !== 2)) {
    throw new Error('Supply atlas and sheet paths either as both positional arguments or as --atlas and --sheet.');
  }
  if (command === 'check') {
    if (values.engine || values['out-dir']) throw new Error('Only export accepts --engine and --out-dir.');
    const report = await validateAtlas(atlas, sheet);
    printReport(report, values.json);
    return report.ok ? 0 : 1;
  }
  if (!supportedEngines.includes(values.engine) || !values['out-dir']) {
    throw new Error('Export requires --engine phaser3|godot4 and --out-dir <dir>.');
  }
  try {
    const result = await exportEngineAtlas(atlas, sheet, { engine: values.engine, outDir: values['out-dir'] });
    console.log(values.json ? JSON.stringify(result, null, 2) : result.files.join('\n'));
    return 0;
  } catch (error) {
    if (!error.report) throw error;
    printReport(error.report, values.json);
    return 1;
  }
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  console.error(usage);
  process.exitCode = 2;
}
