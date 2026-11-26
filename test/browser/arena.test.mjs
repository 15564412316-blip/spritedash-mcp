import assert from 'node:assert/strict';
import {once} from 'node:events';
import {readFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import path from 'node:path';
import {test} from 'node:test';
import {chromium} from 'playwright';

const exampleRoot = path.resolve(import.meta.dirname, '../../examples/arena-survivor-phaser');
const types = {
  '.html': 'text/html', '.mjs': 'text/javascript', '.js': 'text/javascript',
  '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.mp3': 'audio/mpeg',
};

test('offline browser plays the Arena with local cues synchronized to frame 2', {timeout: 35000}, async () => {
  const server = createServer(async (request,response) => {
    try {
      const url = new URL(request.url, 'http://127.0.0.1');
      const location = url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname);
      const filename = path.resolve(exampleRoot, '.' + location);
      if (!filename.startsWith(exampleRoot + path.sep)) throw new Error('Missing file.');
      const bytes = await readFile(filename);
      response.writeHead(200, {'content-type': types[path.extname(filename)] ?? 'application/octet-stream'});
      response.end(bytes);
    } catch {
      response.writeHead(404).end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  let browser;
  try {
    browser = await chromium.launch({headless: true, executablePath: process.env.SPRITEDASH_CHROMIUM_PATH});
    const desktop = await browser.newContext({viewport: {width: 1100, height: 790}});
    const failures = [], external = [], audioResponses = new Set();
    await desktop.route('**/*', route => {
      if (new URL(route.request().url()).origin === origin) return route.continue();
      external.push(route.request().url());
      return route.abort();
    });
    await desktop.addInitScript(() => {
      window.cues = [];
      window.hits = [];
      const start = AudioBufferSourceNode.prototype.start;
      AudioBufferSourceNode.prototype.start = function (...args) {
        if (this.buffer) window.cues.push({duration: this.buffer.duration, state: this.context.state});
        return start.apply(this, args);
      };
      document.addEventListener('DOMContentLoaded', () => {
        document.querySelector('#arena').addEventListener('arena:impact', event => window.hits.push(event.detail));
      });
    });
    const page = await desktop.newPage();
    page.on('pageerror', error => failures.push(error.message));
    page.on('requestfailed', request => failures.push(request.url()));
    page.on('response', response => {
      if (!response.ok()) failures.push(response.status() + ' ' + response.url());
      if (response.ok() && new URL(response.url()).pathname.endsWith('.mp3')) audioResponses.add(response.url());
    });
    await page.goto(origin);
    try {
      await page.getByRole('button', {name: 'Start run'}).click({timeout: 9000});
    } catch (error) {
      console.log({status: await page.locator('#status').innerText(), failures, external});
      throw error;
    }
    assert.match(await page.locator('#hud').innerText(), /^HP 6/);
    const before = await page.locator('canvas').evaluate(canvas => canvas.toDataURL());
    await page.keyboard.down('d');
    await page.waitForTimeout(240);
    await page.keyboard.up('d');
    assert.notEqual(await page.locator('canvas').evaluate(canvas => canvas.toDataURL()), before);
    for (let hit = 1; hit <= 3; hit++) {
      if (hit > 1) await page.waitForTimeout(650);
      if (hit === 1) await page.keyboard.press('Space');
      else await page.getByRole('button', {name: 'Attack', exact: true}).click();
      await page.waitForFunction(count => window.hits.length === count, hit, {timeout: 5500});
      if (hit === 1 && process.env.SPRITEDASH_SCREENSHOT_PATH) {
        await page.locator('main').screenshot({path: process.env.SPRITEDASH_SCREENSHOT_PATH});
      }
    }
    const observations = await page.evaluate(() => ({hits: window.hits, cues: window.cues}));
    assert.deepEqual(observations.hits, Array.from({length: 3}, () => ({frame: 2, muted: false})));
    assert.equal(observations.cues.length, 3);
    assert(observations.cues.every(cue => cue.state === 'running' && cue.duration > 0));
    assert.equal(new Set(observations.cues.map(cue => cue.duration)).size, 3);
    assert.equal(audioResponses.size, 3);
    assert.deepEqual(await desktop.cookies(), []);

    await desktop.route('**/asset-manifest.json', async route => {
      const upstream = await route.fetch();
      const manifest = await upstream.json();
      manifest.slots.player_idle = {image: 'assets/attack.png', atlas: 'assets/attack.json'};
      await route.fulfill({response: upstream, json: manifest});
    });
    const afterSwap = [];
    page.on('request', request => afterSwap.push(new URL(request.url()).pathname));
    await page.reload();
    await page.getByRole('button', {name: 'Start run'}).click({timeout: 16000});
    assert(afterSwap.includes('/assets/attack.png'));
    assert(!afterSwap.includes('/assets/idle.png'));
    assert.match(await page.locator('#hud').innerText(), /^HP 6/);
    await desktop.close();

    const phone = await browser.newContext({viewport: {width: 390, height: 844}, isMobile: true, hasTouch: true});
    await phone.route('**/*', route => {
      if (new URL(route.request().url()).origin === origin) return route.continue();
      external.push(route.request().url());
      return route.abort();
    });
    const mobile = await phone.newPage();
    await mobile.goto(origin);
    await mobile.getByRole('button', {name: 'Start run'}).tap({timeout: 16000});
    await mobile.getByRole('button', {name: 'Attack', exact: true}).tap();
    const bounds = await mobile.evaluate(() => ({
      viewport: innerWidth, content: document.documentElement.scrollWidth,
      attackRight: document.querySelector('#attack').getBoundingClientRect().right,
    }));
    assert.equal(bounds.viewport, 390);
    assert.equal(bounds.content, 390);
    assert(bounds.attackRight <= bounds.viewport);
    assert.deepEqual(external, []);
    assert.deepEqual(failures, []);
    await phone.close();
  } finally {
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
  }
});
