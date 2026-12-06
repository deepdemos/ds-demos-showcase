# PR #15 Web optimization attribution

Source: [LBEILC/RhineLabUI PR #15](https://github.com/LBEILC/RhineLabUI/pull/15)
at `257e939a43460332c836498529de003eb54dbe26`.

Original visuals, scenes, models, animations and original ambient audio:
**LBEILC / RhineLabUI**. PR contributor: **PacificSauryMan**. DSH adaptation,
performance work and PR preparation received assistance from **OpenAI Codex**,
as credited in the original PR.

The component was later imported into this repository at
`RhineLabUI_Deepdemos@8bd2eb33fed70face7755205f0ae2d56b1fbb5d3`. Current source
lives under:

- [`web/src/components/ui/archive/`](../../web/src/components/ui/archive/)
- [`web/src/components/ui/archive-showcase.tsx`](../../web/src/components/ui/archive-showcase.tsx)
- [`web/public/archive/`](../../web/public/archive/)

The source retains the upstream MIT license at
[`web/src/components/ui/archive/LICENSE`](../../web/src/components/ui/archive/LICENSE),
credited to `Copyright (c) 2026 LBEILC`. This migration adapts the tested
rendering optimizations into the main application. It does not include a DSH
host, installer, native patcher, theme lifecycle, project/session state or
publishing workflow. Quality presets and model bytes were not changed by the
extraction.

Adapted areas:

- frame-local waveform memoization;
- coalesced uncaptured hover picking;
- removal of unused AO depth attachments;
- visible draw coverage with independent offscreen shadow coverage;
- shadow reuse;
- exact-zero and settled waveform shortcuts;
- invalidation of cached shadows after WebGL context restoration.

The original AO kernel and blur were left unchanged in the extraction. The
upstream repository used `check-pr15-port.mjs` and
`check-pr15-rendering.mjs` for the original regression work. Those
upstream scripts were not imported into `ds-demos-showcase`, so this document
does not claim they are current main-site commands. Current scene coverage is
provided by the tests under
[`web/src/components/ui/archive/`](../../web/src/components/ui/archive/), the
main-site frontend checks and browser acceptance described in
[HANDOFF.md](HANDOFF.md).

## Historical measurement

The original upstream measurement used an RTX 5070 Ti Laptop / ANGLE D3D11,
1920x1080 at DPR 1, original quality (32 AO samples, full-resolution AO,
2048 shadows and DOF 100). It ran three rounds per idle/navigation scene, with
a 3-second warm-up and approximately 10 seconds of sampling per round.
Aggregate RAF FPS was total sample frames divided by total elapsed time:

| Scene      |                 Rendering A |                 Rendering B |
| ---------- | --------------------------: | --------------------------: |
| Idle       | 4538 / 30.0010 = 151.26 fps | 4733 / 30.0012 = 157.76 fps |
| Navigation | 4446 / 30.0008 = 148.20 fps | 4408 / 30.0064 = 146.90 fps |

The idle result improved modestly; navigation showed no stable benefit. The
invalid occluded initial run was excluded. All six fixed A/B scene PNGs were
byte-identical. These results are historical upstream evidence, not a new
measurement of the main-site `/explore` page, and they do not establish
full-time or cross-device equivalence.

The benchmark injection used only for review was excluded from the production
bundle. The original PR remains independent and unchanged. A later unified web
cleanup removed `SharedDepthAO` / SSAO from the runtime pipeline; the current
depth-of-field path reads the composer's hardware depth texture directly.
