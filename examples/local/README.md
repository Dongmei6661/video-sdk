# Promeo local workspace

Run `corepack pnpm install --frozen-lockfile` and `corepack pnpm start` from the
repository root with Node 24. Open http://127.0.0.1:5180/. A local Chrome or Edge
installation can be used for MP4 export. Set `PROMEO_BROWSER` to the executable's
absolute path when automatic detection is unavailable.

## Projects and media

- Create or open a folder from the project home. Projects persist in
  `Promeo/project.sqlite` inside that folder. The recent list lives in the
  local app data folder. Moving a project folder requires opening it from its
  new location.
- Use **Import local paths** to reference an original file or copy it into the
  project. Browser file uploads create copies. Reconnect moved files to the
  original reference using **Relink matching original**. In-project paths
  are portable with the project folder.
- In **File**, export the editable ZIP or SRT. The editor's MP4 button exports a
  fixed saved version to the project's `Exports` folder. Use the project
  directory for work that exceeds the portable ZIP size limit.

## Two-window review

A new candidate appears as a notification. Open it to watch and edit without
changing the formal timeline. Use **Review** to compare against the previous
round, track marker statuses, and return to the previous draft. Accept the
current candidate to create a formal revision. An accepted AI change can be
undone from the ribbon or through formal history.

Press **Shift+M** to mark the current frame while watching. Drag in the review
ruler to mark a range, or right-click a timeline selection to mark one or more
clips. Add optional notes in the floating marker editor. Click an AI marker in
a candidate's **Review** panel to limit the change summary to its clips or time
range. Select unresolved AI markers and use **Copy feedback for Codex** to copy
project and candidate context, marker notes and the corresponding CLI commands.
**Alt+B** toggles comparison
when the review panel has focus. Use **Ctrl+S** for a formal checkpoint, or
create a named checkpoint in **History**.

## Reusable clip components

Select clips on the timeline, open **Components**, name the selection and save
it. In another project with matching resolution and frame rate, choose
**Insert at playhead** on the component. The clips land on new editable tracks
and the target project registers its own copies of any new media dependencies.
The catalog is local to the service and stores its own media copies, so it can
reuse a component after the source project is closed or moved.

## CLI and Codex

Run `corepack pnpm --silent promeo --help` for available commands. After a
workspace build, the CLI also starts the service when needed. CLI data is JSON.
Use the [Promeo skill](../../skills/promeo/SKILL.md) to author and submit a
candidate from Codex. Explicitly select the project using `--project ID` if the
current directory and active editor disagree.

The service listens on IPv4 loopback. By default it stores its recent-project
catalog and CLI connection settings in `.promeo` under the user's home folder.
`PROMEO_DATA` and `PROMEO_PORT` can select another local instance.

## Verification

Run `corepack pnpm test`, `corepack pnpm typecheck`, and `corepack pnpm build`.
Run `node examples/local/smoke.mjs` after the build for the local browser and
CLI review test. Set `PROMEO_SMOKE_RENDER=1` to check full MP4 decoding, SRT,
portable import, and a 601 MiB referenced video. The render test uses a full
FFmpeg binary on PATH or at `PROMEO_FFMPEG`. Set `PROMEO_SMOKE_ARCHIVE` to a
representative local ZIP to verify legacy archive playback without modifying
the original. With the Field Session archive, add `PROMEO_SMOKE_COMPONENT_EXPORT=1`
to render and decode the reusable cover in a new project. Add
`PROMEO_SMOKE_FULL_ARCHIVE=1` to accept a candidate and
render and decode that complete project on its temporary copy.
