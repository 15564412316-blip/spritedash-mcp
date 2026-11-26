const stage = document.querySelector('#arena');
const status = document.querySelector('#status');
const attack = document.querySelector('#attack');
const start = document.querySelector('#start');
const sound = document.querySelector('#sound');
const hud = document.querySelector('#hud');
const panel = document.querySelector('#start-panel');
const intro = document.querySelector('#intro');
const pads = new Set();
const slots = ['player_idle', 'player_attack', 'vfx_attack'];
const width = 720;
const height = 405;

function relativeMedia(value, type) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*\.[a-z0-9]+$/.test(value) ||
      !value.endsWith('.' + type)) throw new Error('Use a relative ' + type + ' file path.');
  return value;
}

async function readLocalJson(file) {
  const response = await fetch(file, {redirect: 'error'});
  if (!response.ok) throw new Error('Missing local file ' + file);
  return response.json();
}

async function configuration() {
  const [settings, manifest] = await Promise.all([
    readLocalJson('./game-config.json'), readLocalJson('./asset-manifest.json'),
  ]);
  if (manifest.version !== 1) throw new Error('Unexpected manifest version.');
  for (const name of Object.keys(settings)) {
    if (!Number.isFinite(settings[name]) || settings[name] <= 0) throw new Error('Invalid game parameter: ' + name);
  }
  const clips = Object.fromEntries(await Promise.all(slots.map(async slot => {
    const definition = manifest.slots[slot];
    const url = relativeMedia(definition.image, 'png');
    const atlas = await readLocalJson(relativeMedia(definition.atlas, 'json'));
    if (atlas.schemaVersion !== '1.0' || !Array.isArray(atlas.frames) || !atlas.frames.length) {
      throw new Error('Invalid Atlas v1 clip for ' + slot);
    }
    return [slot, {url, atlas, blendMode: definition.blendMode}];
  })));
  const cue = manifest.slots.sfx_attack;
  const audio = cue.files.map(file => relativeMedia(file, 'mp3'));
  if (!Number.isInteger(cue.frame) || cue.frame < 0 || audio.length === 0) throw new Error('Invalid attack cue.');
  return {settings, clips, audio, hitFrame: Math.min(cue.frame, clips.player_attack.atlas.frames.length - 1)};
}

function play({settings, clips, audio, hitFrame}) {
  const {Phaser} = globalThis;
  let inputs;
  class Arena extends Phaser.Scene {
    preload() {
      for (const [slot, clip] of Object.entries(clips)) this.load.image(slot, clip.url);
      audio.forEach((file, i) => this.load.audio('strike-' + i, file));
    }

    create() {
      const grid = this.add.graphics().lineStyle(1, 0x37534d, .6);
      for (let x = 0; x < width; x += 24) grid.lineBetween(x, 0, x, height);
      for (let y = 0; y < height; y += 24) grid.lineBetween(0, y, width, y);
      for (const [slot, clip] of Object.entries(clips)) {
        const texture = this.textures.get(slot);
        const frameRate = clip.atlas.animation.fps;
        for (const frame of clip.atlas.frames) texture.add(String(frame.i), 0, frame.x, frame.y, frame.w, frame.h);
        this.anims.create({
          key: slot, frameRate, repeat: slot === 'player_idle' ? -1 : 0,
          frames: clip.atlas.frames.map(frame => ({
            key: slot, frame: String(frame.i), duration: Math.max(0, frame.durationMs - 1000 / frameRate),
          })),
        });
      }
      const origin = clips.player_idle.atlas.sheet.pivot;
      this.hero = this.add.sprite(width / 2, height / 2, 'player_idle', '0')
        .setScale(1.65).setOrigin(origin.x, origin.y).setDepth(2).play('player_idle');
      const slashOrigin = clips.vfx_attack.atlas.sheet.pivot;
      this.slash = this.add.sprite(0, 0, 'vfx_attack', '0').setScale(2)
        .setOrigin(slashOrigin.x, slashOrigin.y).setDepth(3).setVisible(false);
      if (clips.vfx_attack.blendMode === 'additive') this.slash.setBlendMode(Phaser.BlendModes.ADD);
      this.enemies = [];
      this.cursors = this.input.keyboard.createCursorKeys();
      this.keys = this.input.keyboard.addKeys('W,A,S,D');
      this.input.keyboard.on('keydown-SPACE', event => {
        if (!event.repeat && (!(event.target instanceof HTMLButtonElement) || event.target === attack)) this.strike();
      });
      const handleFrame = (animation, frame) => {
        if (animation.key === 'player_attack' && Number(frame.textureFrame) === hitFrame && !this.impactSeen) this.hit();
      };
      this.hero.on('animationstart', handleFrame).on('animationupdate', handleFrame);
      this.hero.on('animationcomplete-player_attack', () => this.hero.play('player_idle'));
      this.slash.on('animationcomplete', () => this.slash.setVisible(false));
      inputs = this;
      start.disabled = false;
      sound.disabled = false;
      status.textContent = 'Ready. No network services are required.';
    }

    startRun() {
      this.unlockAudio();
      this.enemies.forEach(enemy => enemy.destroy());
      this.enemies = [];
      this.running = true;
      this.hp = settings.health;
      this.kills = 0;
      this.nextAttack = 0;
      this.invulnerableUntil = 0;
      this.nextEnemy = this.time.now + settings.enemyStartDelayMs;
      this.hero.setPosition(width / 2, height / 2).setFlipX(false).setAlpha(1).play('player_idle');
      this.slash.anims.stop();
      this.slash.setVisible(false);
      panel.hidden = true;
      attack.disabled = false;
      stage.focus();
      this.score();
    }

    unlockAudio() {
      if (this.sound.context?.state === 'suspended') this.sound.context.resume().catch(() => {});
    }

    strike() {
      if (!this.running || this.time.now < this.nextAttack || this.hero.anims.currentAnim?.key === 'player_attack') return;
      this.unlockAudio();
      this.nextAttack = this.time.now + settings.attackCooldownMs;
      attack.disabled = true;
      this.impactSeen = false;
      this.hero.play('player_attack', true);
    }

    hit() {
      this.impactSeen = true;
      const sign = this.hero.flipX ? -1 : 1;
      this.slash.setPosition(this.hero.x + sign * 32, this.hero.y).setFlipX(sign < 0).setVisible(true).play('vfx_attack');
      if (!this.sound.mute) {
        this.sound.play('strike-' + ((this.soundIndex ?? 0) % audio.length), {volume: .65});
        this.soundIndex = (this.soundIndex ?? 0) + 1;
      }
      this.enemies = this.enemies.filter(enemy => {
        const dx = (enemy.x - this.hero.x) * sign;
        if (dx < -16 || Phaser.Math.Distance.Between(this.hero.x, this.hero.y, enemy.x, enemy.y) > settings.attackReach) return true;
        enemy.destroy();
        this.kills++;
        return false;
      });
      this.score();
      stage.dispatchEvent(new CustomEvent('arena:impact', {detail: {frame: hitFrame, muted: this.sound.mute}}));
    }

    score() {
      hud.value = 'HP ' + this.hp + ' · ' + this.kills + ' KO';
    }

    update(time, delta) {
      if (!this.running) return;
      if (attack.disabled && time >= this.nextAttack && this.hero.anims.currentAnim?.key !== 'player_attack') attack.disabled = false;
      const pressed = (direction, key) => this.cursors[direction].isDown || this.keys[key].isDown || pads.has(direction);
      const movement = new Phaser.Math.Vector2(
        Number(pressed('right', 'D')) - Number(pressed('left', 'A')),
        Number(pressed('down', 'S')) - Number(pressed('up', 'W')),
      );
      if (movement.x !== 0) this.hero.setFlipX(movement.x < 0);
      const step = Math.min(delta, 50) / 1000;
      movement.normalize().scale(settings.moveSpeed * step);
      this.hero.x = Phaser.Math.Clamp(this.hero.x + movement.x, 19, width - 19);
      this.hero.y = Phaser.Math.Clamp(this.hero.y + movement.y, 36, height - 12);
      if (time >= this.nextEnemy && this.enemies.length < 24) {
        const fromRight = (this.enemies.length + this.kills) % 2 === 1;
        const enemy = this.add.rectangle(fromRight ? width - 24 : 24, Phaser.Math.Between(36, height - 24), 24, 24, 0xdf826f)
          .setStrokeStyle(2, 0xffb198);
        this.enemies.push(enemy);
        this.nextEnemy = time + settings.enemySpawnIntervalMs;
      }
      for (const enemy of this.enemies) {
        const distance = Phaser.Math.Distance.Between(enemy.x, enemy.y, this.hero.x, this.hero.y - 10);
        const maxStep = settings.enemySpeed * step / Math.max(distance, 1);
        if (distance > 15) {
          enemy.x += (this.hero.x - enemy.x) * maxStep;
          enemy.y += (this.hero.y - 10 - enemy.y) * maxStep;
        }
        if (distance < 24 && time >= this.invulnerableUntil) {
          this.hp--;
          this.invulnerableUntil = time + 660;
          this.hero.setAlpha(.5);
          this.time.delayedCall(130, () => this.hero.setAlpha(1));
          this.score();
          if (this.hp <= 0) {
            this.running = false;
            attack.disabled = true;
            intro.textContent = 'Run complete · ' + this.kills + ' knockouts';
            start.textContent = 'Play again';
            panel.hidden = false;
            start.focus();
            break;
          }
        }
      }
    }
  }
  start.addEventListener('click', () => inputs.startRun());
  attack.addEventListener('click', () => inputs.strike());
  sound.addEventListener('click', () => {
    inputs.unlockAudio();
    inputs.sound.mute = !inputs.sound.mute;
    sound.setAttribute('aria-pressed', String(inputs.sound.mute));
    sound.textContent = inputs.sound.mute ? 'Sound off' : 'Sound on';
  });
  for (const button of document.querySelectorAll('[data-dir]')) {
    for (const action of ['pointerup', 'pointercancel', 'lostpointercapture']) {
      button.addEventListener(action, () => pads.delete(button.dataset.dir));
    }
    button.addEventListener('pointerdown', event => {
      button.setPointerCapture(event.pointerId);
      pads.add(button.dataset.dir);
    });
  }
  window.addEventListener('blur', () => pads.clear());
  new Phaser.Game({
    type: Phaser.CANVAS, parent: 'game', width, height, backgroundColor: '#172329',
    pixelArt: true, scale: {mode: Phaser.Scale.FIT, autoCenter: Phaser.Scale.CENTER_BOTH},
    scene: Arena,
  });
}

configuration().then(play).catch(error => {
  status.textContent = error.message + ' See the example README.';
});
