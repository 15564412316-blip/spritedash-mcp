# Contributing to SpriteDash MCP

Use Node.js 22 or newer. Install the locked dependencies and run the local checks from the repository root.

```sh
npm ci
npm run build
npm test
```

Install Chromium with `npx playwright install chromium` on a fresh machine, then run `npm run test:browser`. If using your own Chromium binary, set `SPRITEDASH_CHROMIUM_PATH` to its executable path.

When changing atlas validation or engine exports, keep an input that passes and one that reproduces the failure. The minimal examples in [fixtures/atlas](fixtures/atlas/) use local JSON and PNG files. Inspect engine output as well as exit codes. Godot should load the `frames.tres` resource beside its PNG, and Phaser should load the JSON and PNG as one atlas.

For MCP changes, test a stdio client against the server with no cloud credentials. Use a local mock for changes to optional hosted behavior. Keep protocol output on stdout and diagnostics on stderr. Use fresh directories for tests that write files.

For changes to the example, exercise it in a browser after running the build.

```sh
python3 -m http.server 4173 --bind 127.0.0.1 --directory examples/arena-survivor-phaser
```

Include the failing command or behavior, the smallest safe reproduction, and the checks you ran in your pull request. Use assets that you can redistribute and keep applicable license notices. Share sensitive findings privately using [SECURITY.md](SECURITY.md).
