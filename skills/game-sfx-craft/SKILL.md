---
name: game-sfx-craft
description: Design, audition, and qualify short 2D game sound effects and align them with the actual contact frame.
---

# Game SFX craft

Write four short clauses before choosing a synthesis, licensed recording or Foley source.

1. **Source and material.** Describe one identifiable source and whether it contacts another material. A blade cutting air and a blade striking a shield need different layers.
2. **Motion.** Describe how it accelerates, crests and releases. A single attack sound should contain one gesture.
3. **Texture and layers.** Specify the audible air edge, resonant body, contact transient and tail only where they belong. For a clean slash, a moving wind texture and a brief edge are enough.
4. **Space and cleanup.** Start with a close, dry isolated recording. Exclude music, dialogue and unrelated background. Underline any intentional tail or loop behavior.

Keep the first audible onset close to the authored frame, then measure the encoded asset. For tightly cut transients use a short smoothing fade, remove offset and leave true-peak headroom. Use FFmpeg's ebur128 and astats filters or equivalent analysis. A reasonable starting gate for a short single action is:

| Gate | What to check |
| --- | --- |
| Audible signal | Integrated loudness between −34 and −8 LUFS, sample peak at least −24 dBFS. |
| Headroom and offset | True peak at or below −1 dBTP, absolute DC offset below 0.015. |
| Onset latency | Main onset within 45 ms for attack, impact, footsteps and UI transients after trimming. |
| Crest factor | Peak-to-RMS at least 6 dB for transient categories, measured on the active sound. |
| Useful duration | About 0.12 seconds or longer, without a tail much longer than the animation needs. Judge loop seam and cadence separately. |
| Listening in play | Check material and motion, bind the cue to the contact frame, then trigger it five times to hear loudness buildup and fatigue. |

A numeric pass cannot demonstrate perceived quality. Listen in the actual game as well as played solo. Export several takes at comparable loudness and use spacing or variation to avoid obvious repetition. Keep attribution and redistribution terms for every sample.

Prepared by [SpriteDash](https://spritedash.com), with reference examples in the local Arena Survivor demo.
