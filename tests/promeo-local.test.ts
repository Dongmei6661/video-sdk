import assert from "node:assert/strict";
import { mkdtemp, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  createDocument,
  defaultSegment,
  diffGraph,
  duration,
  projectData,
  scenes,
  updateNode,
} from "../packages/contracts/dist/index.js";
import { addLayer, insertSegment, parseSrt } from "../packages/editor-ui/dist/index.js";
import { putTransition } from "../packages/editor-ui/dist/studio-commands.js";
// @ts-expect-error The local Node host uses native ESM.
import {
  Projects,
  applyEditorChange,
  appendHistory,
  submit,
  review,
  changeMarkers,
} from "../examples/local/projects.mjs";
// @ts-expect-error The local media host uses native ESM.
import { importMedia, mediaPath, relink } from "../examples/local/media.mjs";
// @ts-expect-error The local comparison module uses native ESM.
import { summarize, align } from "../examples/local/review.mjs";

test("candidate history, marker states, formal conflicts and restart", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "promeo-"));
  const folder = path.join(root, "影片");
  const data = path.join(root, "data");
  await mkdir(folder);
  let projects = new Projects(data);
  try {
    const project = projects.open(folder, {
      name: "Test",
      width: 1080,
      height: 1920,
      fps: 30,
    });
    const formal = project.read().document;
    const patch = (document: typeof formal, name: string) =>
      updateNode(document, document.graph.rootIssueId, { name });
    const first = project.mutate((state: any) =>
      submit(state, {
        document: patch(formal, "R1"),
        title: "First",
        base: 1,
        revision: 1,
        requestId: "one",
      }),
    );
    const hand = project.mutate((state: any) =>
      applyEditorChange(
        state,
        first.id,
        diffGraph(first.draft.graph, patch(first.draft, "Human").graph),
      ),
    );
    project.mutate((state: any) =>
      changeMarkers(state, {
        action: "add",
        round: first.id,
        start: 8,
        end: 15,
      }),
    );
    const second = project.mutate((state: any) =>
      submit(state, {
        document: hand.document,
        parent: first.id,
        base: 1,
        revision: hand.document.graph.revision,
        markers: [1],
        requestId: "two",
      }),
    );
    assert.equal(project.read().markers[0].status, "review");
    project.mutate((state: any) =>
      review(state, { action: "back", id: second.id }),
    );
    assert.equal(project.read().active, first.id);
    const newer = project.mutate((state: any) =>
      applyEditorChange(
        state,
        undefined,
        diffGraph(formal.graph, patch(formal, "Manual formal").graph),
      ),
    );
    const stale = project.mutate((state: any) =>
      submit(state, {
        document: hand.document,
        parent: first.id,
        base: 1,
        revision: hand.document.graph.revision,
        requestId: "three",
      }),
    );
    assert.equal(stale.status, "stale");
    assert.throws(() =>
      project.mutate((state: any) =>
        review(state, {
          action: "accept",
          id: first.id,
          revision: hand.document.graph.revision,
        }),
      ),
    );
    project.mutate((state: any) =>
      review(state, { action: "discard", id: first.id }),
    );
    const next = project.mutate((state: any) =>
      submit(state, {
        document: patch(newer.document, "Accepted"),
        base: 2,
        revision: 2,
        requestId: "four",
      }),
    );
    for (let index = 0; index < 2; index++)
      project.mutate((state: any) =>
        review(state, {
          action: "accept",
          id: next.id,
          revision: next.draft.graph.revision,
        }),
      );
    project.mutate((state: any) =>
      appendHistory(state, state.document, "checkpoint"),
    );
    projects.close();
    projects = new Projects(data);
    const reopened = projects.get(formal.projectId).read();
    assert.equal(projectData(reopened.document.graph).name, "Accepted");
    assert.equal(
      reopened.history.filter(
        (entry: { source: string }) => entry.source === "ai",
      ).length,
      1,
    );
    assert.equal(projectData(reopened.rounds[0].raw.graph).name, "R1");
    assert.equal(projectData(reopened.rounds[0].draft.graph).name, "Human");
    assert.equal(reopened.markers.length, 1);
  } finally {
    projects.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("asset reference, duplicate recognition and verified relink", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "promeo-media-"));
  const projects = new Projects(path.join(root, "catalog"));
  try {
    const project = projects.open(root, {
      name: "Media",
      width: 1920,
      height: 1080,
      fps: 30,
    });
    const file = path.join(root, "原素材.txt");
    await writeFile(file, "original");
    const asset = await importMedia(project, { path: file });
    assert.deepEqual(await importMedia(project, { path: file }), asset);
    const [row] = project.read().assets;
    assert.equal(row.file, path.basename(file));
    assert.equal(row.policy, "reference");
    const moved = path.join(root, "moved.txt");
    await rename(file, moved);
    await assert.rejects(mediaPath(project, row), /Reconnect/);
    await relink(project, row, moved);
    assert.equal(await mediaPath(project, project.read().assets[0]), moved);
  } finally {
    projects.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("review reports project changes and clamps unmatched comparisons", () => {
  const before = createDocument();
  const after = updateNode(before, before.graph.rootIssueId, { width: 1080 });
  assert.deepEqual(summarize(before, after)[0].labels, ["Project settings"]);
  assert.deepEqual(align(before, after, 12, 0), { frame: 0, exact: false });
});

test("a 30-second workbench fixture reports a moved clip and aligns the same media frame", () => {
  let document = createDocument("Review fixture");
  const scene = scenes(document.graph)[0].issue.id;
  const media = (name: string, mimeType: string) => ({
    id: crypto.randomUUID(), version: "1", sha256: "a".repeat(64),
    name, mimeType, size: 256, durationSeconds: 30,
  });
  const visual = addLayer(document, scene);
  const first = insertSegment(visual.document, visual.issue.id, {
    ...defaultSegment("video", 30), name: "Camera", asset: media("camera.mp4", "video/mp4"),
    durationInFrames: 240,
  });
  const second = insertSegment(first.document, visual.issue.id, {
    ...defaultSegment("video", 30), name: "Screen", asset: media("screen.mp4", "video/mp4"),
    startFrame: 240, durationInFrames: 390,
  });
  document = putTransition(second.document, [first.issue.id, second.issue.id], "fade").document;
  const sound = addLayer(document, scene);
  document = insertSegment(sound.document, sound.issue.id, {
    ...defaultSegment("audio", 30), name: "Tone", asset: media("tone.wav", "audio/wav"),
    durationInFrames: 900,
  }).document;
  document = insertSegment(document, visual.issue.id, {
    ...defaultSegment("image", 30), name: "End card", asset: media("card.png", "image/png"),
    startFrame: 630, durationInFrames: 270,
    keyframes: { opacity: { fade: { id: "fade", frame: 15, value: 1, ease: "linear" } } },
  }).document;
  const subtitles = addLayer(document, scene);
  document = insertSegment(subtitles.document, subtitles.issue.id, {
    ...defaultSegment("caption", 30), name: "Three cues", durationInFrames: 180,
    cues: parseSrt("1\n00:00:00,000 --> 00:00:01,000\nOne\n\n2\n00:00:02,000 --> 00:00:03,000\nTwo\n\n3\n00:00:04,000 --> 00:00:05,000\nThree", 30),
  }).document;
  assert.equal(duration(document.graph), 900);
  const shifted = updateNode(document, first.issue.id, { startFrame: 30, durationInFrames: 210, sourceStartSeconds: 1 });
  assert.ok(summarize(document, shifted).some(change => change.id === first.issue.id && change.labels.includes("Moved")));
  assert.deepEqual(align(document, shifted, 90, 0), { frame: 90, exact: true });
});
