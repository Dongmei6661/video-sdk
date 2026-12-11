# Promeo Video SDK

Promeo is an open-source video editor built for AI workflows. The SDK provides a React timeline editor and a portable player for editable video projects.

## Player SDK

Install the published package with React 19.

```sh
npm install @prompthon/video-player@0.1.0 react@19 react-dom@19
```

```tsx
import { VideoArchivePlayer } from "@prompthon/video-player";

export function Preview({ project }: { project: File }) {
  return <VideoArchivePlayer source={project} controls />;
}
```

The package also exposes a React-free archive API at `@prompthon/video-player/archive`. The archive reader checks the document and media integrity before opening the project.

## Video Editor UI

Install the published editor and contracts packages with React 19.

```sh
npm install @prompthon/video-editor-ui@0.2.1 @prompthon/video-contracts@0.1.0 react@19 react-dom@19
```

```tsx
import { createDocument } from "@prompthon/video-contracts";
import { VideoEditor } from "@prompthon/video-editor-ui";
import "@prompthon/video-editor-ui/styles.css";

const project = createDocument("First cut");

export function Editor() {
  return <VideoEditor initial={project} defaultLocale="en" />;
}
```

The editor supports browser-local drafts. To connect your own persistence and media services, supply a [StudioHost](packages/studio-core/README.md). Host setup and transports are documented in the [Editor UI README](packages/editor-ui/README.md).

### Interactive sections

Pass `interactiveStops` to `VideoEditor` and the corresponding `VideoPlayer`, `VideoArchivePlayer`, or `PlaybackPage`. Authors add a **Pause marker** at the playhead and choose its scene when two scenes overlap. **Next** resumes from the held frame. **Previous** returns to the preceding stop or the start. MP4 exports play straight through. Hosts can call `assertPublishableInteractionMarkers(graph)` before publishing a revision.

Install the interactive sections release with React 19.

```sh
npm install @prompthon/video-editor-ui@0.3.1 @prompthon/video-player@0.1.2 @prompthon/video-contracts@0.1.2 react@19 react-dom@19
```

Open either example with `?interactiveStops=1` to try the 30 fps project. The first stop falls eight seconds into a moving square and a continuous tone, during the overlap between the two scenes. The second stop is at nine seconds. [Editable example project](examples/interactive-sections.prompthon.zip)

## Build from source

Use Node 24 and pnpm 10.23.0.

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
pnpm build
pnpm dev:editor
```

Run `pnpm dev:player` separately to open the Player example. Both examples use the synthetic Signal Study archive in `examples/`. The Player example also accepts a project selected from disk. For the source workbench shown on the website, use the source examples.

## Local workspace

Install the workspace dependencies and run `corepack pnpm start`. Open
`http://127.0.0.1:5180/` to create, open, or import a project. See the
[local workspace guide](examples/local/README.md) for media, review, export and
external editing commands.

## Compatibility and license

The Player and Editor share the version 1 document format and `.prompthon.zip` project archives. Prompthon Community is an integration partner. Its existing npm packages remain available under `@prompthon`.

The SDK source is [Apache-2.0](LICENSE) and retains the original copyright notices. Remotion is a separate dependency distributed under [its own license](https://www.remotion.dev/docs/license).
