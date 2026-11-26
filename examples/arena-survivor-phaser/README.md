# Arena Survivor · Phaser 3

A small survival arena with a pixel character, a separate additive slash and three calibrated attack cues. Move with WASD, arrow keys or the direction buttons. Attack with Space or the Attack button. Select **Start run** first so the browser can unlock audio.

From the repository root run `npm ci`, then `npm run build`. Serve this directory over HTTP, for example:

```sh
python3 -m http.server 4173 --bind 127.0.0.1 --directory examples/arena-survivor-phaser
```

Open [the local arena](http://127.0.0.1:4173). A project scaffolded by the MCP tool already contains the local Phaser runtime. Start the same HTTP server from the scaffold directory with no `--directory` flag.

## Swap character and slash art

1. Put your PNG and matching Atlas v1 JSON pairs in `assets/`. Check each pair with `spritedash-atlas check path/to/atlas.json path/to/sheet.png`.
2. Edit `asset-manifest.json`. Set the `image` and `atlas` on `player_idle` and `player_attack` for the character and on `vfx_attack` for the slash. Keep `blendMode: "additive"` for emissive slash art. Use relative paths.
3. Reload over local HTTP. Attack and check the intended contact pose. `sfx_attack.frame` is zero-based, with 2 targeting the third frame. You can adjust it and the local MP3 list. Move speed, reach, cooldown and enemy settings live in `game-config.json`.

The example uses no service endpoint, cookies, third-party CDN or accounts. Keep the sample and Phaser notices when redistributing the included assets and engine.
