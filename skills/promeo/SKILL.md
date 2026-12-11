---
name: promeo
description: Edit a local Promeo video project with its CLI. Use for rough cuts, timeline and subtitle changes, review markers, candidate submissions, and local video export.
---

# Promeo

From the Promeo checkout, run `corepack pnpm promeo --help`. Use
`--project ID` when the working directory and browser point to different projects.
Run `project inspect` to obtain the current review draft or formal document. Run
`markers list` for unresolved AI markers, `--ids 1,2` for specific notes, or
`--selected` for markers chosen in the app. Marker numbers are stable. Read
marker revision and round before mapping clip IDs or frame positions to the draft.

Inspect `packages/contracts/src/graph.ts` and
`packages/editor-ui/src/commands.ts` for graph operations. Import new files using
`assets import`, then use the returned immutable asset references. Preserve
existing manual edits and unrelated tracks. Project frames and source asset
seconds are distinct.

Submit a JSON object with `document`, `parent`, `base`, `revision`,
`requestId`, `title`, optional `note` and `markers` (marker numbers).
Copy `parent` and `base` from inspect and use the inspected graph revision
for `revision`. Reuse the same request ID when retrying the same submission.
Run `proposal submit FILE --project ID`. Use `--direct` only when the user
expressly requests direct application, after inspecting with `--formal`.
If the server retains a stale candidate, inspect the current draft, reapply only
the requested changes, and submit a fresh request. Open the result in Promeo
for review. A successful submission confirms persistence and protocol validity.
Visual and audio quality still require playback.
