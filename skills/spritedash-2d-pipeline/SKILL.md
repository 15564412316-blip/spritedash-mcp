---
name: spritedash-2d-pipeline
description: Validate or import Atlas v1 sprite sheets, keep consistent foot and effect anchors, and export 2D assets to Phaser 3 or Godot 4.
---

# SpriteDash 2D pipeline

Start from a PNG plus its Atlas v1 JSON. Keep original assets when correcting exports. Ask which engine and intended pixels per unit the project uses.

1. Run `spritedash-atlas check atlas.json sheet.png` or call `local_validate_atlas`. Check real image dimensions, sheet rectangles and overlap before looking at gameplay.
2. In a side-view character set, choose a baseline in each untrimmed frame's local coordinate system. A trim has bottom coordinate `trim.y + trim.h`. Compare grounded feet to the baseline across idle and walk frames. Preserve common cell size and the normalized pivot when a frame is trimmed. An intentional jump or a top-down pose may legitimately move away from the ground. Treat overshoot as a diagnostic to inspect against action intent.
3. Keep attack body animation and VFX as distinct clips. Retain an alpha channel. Additive blending suits emissive light on a dark matte because black adds no light. It will not produce correct opaque silhouettes or shadows. Inspect at least one dark and one bright playfield before committing to the game blend setting.
4. Use `local_export_engine_atlas` or `spritedash-atlas export atlas.json sheet.png --engine phaser3 --out-dir ./exports/phaser`. In Phaser, load the generated PNG plus JSON using `this.load.atlas('actor', 'sheet.png', 'atlas.phaser.json')` with actual filenames from the CLI. Preserve the frame order and verify your object's origin and frame duration.
5. For Godot use `--engine godot4`. Keep the generated PNG and resource together. In the project import folder, assign the resource to AnimatedSprite2D, use nearest filtering for pixel assets, and check the sprite offset and contact pose in the running scene. SpriteFrames timing and collision data are independent parts of the game.
6. Run `local_scaffold_whitebox` if an isolated sample is needed. Replace one manifest slot at a time. Confirm idle stability, contact frame and additive edges in the running arena. Keep private asset URLs and game prompts out of screenshots and issue reports.

Local checks and engine exports require no account. The public cloud guide describes availability and authentication separately. [SpriteDash MCP guide](https://spritedash.com/godot-mcp)
