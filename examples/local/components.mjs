import { randomUUID } from "node:crypto";
import { copyFile, mkdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import {
  addNode, defaultLayer, diffGraph, duration, nodeData, overlappingLayerSegmentIds,
  projectData, referencedAssets, scenes, segments, studioClip, updateNode,
  updateStudioClip, VIDEO_KINDS,
} from "@prompthon/video-contracts";
import { applyEditorChange, draftOf, fail, roundOf } from "./projects.mjs";
import { mediaPath } from "./media.mjs";

const sameVersion = (a, b) => a.id === b.id && a.version === b.version;
const profile = (document) => {
  const { width, height, fps } = projectData(document.graph);
  return { width, height, fps };
};
const info = ({ id, name, format, length, count }) => ({ id, name, format, length, count });

function capture(document, ids) {
  const clips = segments(document.graph).filter((clip) => ids.has(clip.issue.id))
    .sort((a, b) => a.z - b.z);
  if (!clips.length || clips.length !== ids.size)
    fail("Select available clips to save as a component.");
  const first = Math.min(...clips.map((clip) => clip.startFrame));
  const graph = {
    ...document.graph,
    issues: document.graph.issues.filter((issue) => issue.kind !== VIDEO_KINDS.segment || ids.has(issue.id)),
  };
  const overlapping = overlappingLayerSegmentIds(graph);
  const split = new Set(clips.filter((clip) => overlapping.has(clip.issue.id)).map((clip) => clip.layer.id));
  const tracks = new Map();
  for (const clip of clips) {
    const { adjustment, transition, detachedFrom } = studioClip(clip.data);
    if (adjustment) fail("Remove adjustment clips from the component selection.");
    if (transition && (!ids.has(transition.from) || !ids.has(transition.to) || split.has(clip.layer.id)))
      fail("Select both clips of each transition on a track without legacy overlaps.");
    const key = split.has(clip.layer.id) ? clip.issue.id : clip.layer.id;
    if (!tracks.has(key)) tracks.set(key, { layer: clip.layerData, global: !clip.scene, clips: [] });
    const data = detachedFrom && !ids.has(detachedFrom)
      ? updateStudioClip(clip.data, { detachedFrom: undefined })
      : clip.data;
    tracks.get(key).clips.push({ id: clip.issue.id, data: { ...data, startFrame: clip.startFrame - first } });
  }
  return {
    tracks: [...tracks.values()],
    refs: referencedAssets(graph),
    count: clips.length,
    length: Math.max(...clips.map((clip) => clip.endFrame)) - first,
  };
}

function place(document, component, start) {
  if (!Number.isInteger(start) || start < 0 || start >= duration(document.graph))
    fail("Choose a valid playhead position.");
  const ordered = scenes(document.graph);
  const scene = ordered.find((item) => item.startFrame <= start && start < item.endFrame) ?? ordered.at(-1);
  let next = document;
  let order = Math.max(-1, ...document.graph.issues.filter((issue) => issue.kind === VIDEO_KINDS.layer)
    .map((issue) => nodeData(issue).order)) + 1;
  const inserted = new Map();
  const groups = new Map();
  for (const track of component.tracks) {
    const layer = addNode(next, VIDEO_KINDS.layer, {
      ...defaultLayer(),
      ...track.layer,
      name: (component.name + " · " + track.layer.name).slice(0, 240),
      order: order++,
      locked: false,
    }, track.global ? document.graph.rootIssueId : scene.issue.id);
    next = layer.document;
    for (const { id, data } of track.clips) {
      if (data.groupId && !groups.has(data.groupId)) groups.set(data.groupId, randomUUID());
      const clip = addNode(next, VIDEO_KINDS.segment, {
        ...data,
        ...(data.groupId ? { groupId: groups.get(data.groupId) } : {}),
        startFrame: start + data.startFrame - (track.global ? 0 : scene.startFrame),
      }, layer.issue.id);
      inserted.set(id, clip.issue.id);
      next = clip.document;
    }
  }
  for (const track of component.tracks) {
    for (const { id, data } of track.clips) {
      const { transition, detachedFrom } = studioClip(data);
      if (!transition && !detachedFrom) continue;
      const saved = nodeData(next.graph.issues.find((issue) => issue.id === inserted.get(id)));
      next = updateNode(next, inserted.get(id), updateStudioClip(saved, {
        ...(transition ? { transition: { ...transition, from: inserted.get(transition.from), to: inserted.get(transition.to) } } : {}),
        ...(detachedFrom ? { detachedFrom: inserted.get(detachedFrom) } : {}),
      }));
    }
  }
  const end = Math.max(0, ...component.tracks.filter((track) => !track.global)
    .flatMap((track) => track.clips.map(({ data }) => start + data.startFrame + data.durationInFrames)));
  if (end > scene.endFrame)
    next = updateNode(next, scene.issue.id, { durationInFrames: end - scene.startFrame });
  return next;
}

export class Components {
  constructor(catalog, directory) {
    this.catalog = catalog;
    this.folder = path.join(directory, "components");
    catalog.exec("CREATE TABLE IF NOT EXISTS clip_components (id TEXT PRIMARY KEY, value TEXT NOT NULL)");
  }

  list() {
    return this.catalog.prepare("SELECT value FROM clip_components ORDER BY rowid DESC")
      .all().map(({ value }) => info(JSON.parse(value)));
  }

  async save(project, round, input) {
    const name = typeof input.name === "string" ? input.name.trim() : "";
    if (!name || name.length > 120) fail("Enter a component name of up to 120 characters.");
    if (!Array.isArray(input.ids)) fail("Select clips to save as a component.");
    const state = project.read();
    const document = draftOf(state, round);
    const { tracks, refs, length, count } = capture(document, new Set(input.ids));
    const id = randomUUID();
    const folder = path.join(this.folder, id);
    await mkdir(this.folder, { recursive: true });
    await mkdir(folder);
    try {
      const assets = [];
      for (const [index, ref] of refs.entries()) {
        const row = state.assets.find(({ asset }) => sameVersion(asset, ref) && asset.sha256 === ref.sha256);
        const src = await mediaPath(project, row);
        const file = String(index) + path.extname(ref.name);
        const dest = path.join(folder, file);
        await copyFile(src, dest);
        await mediaPath(project, row);
        assets.push({ asset: ref, file, modified: (await stat(dest)).mtimeMs, category: row.category });
      }
      const component = { id, name, format: profile(document), length, count, tracks, assets };
      this.catalog.prepare("INSERT INTO clip_components VALUES (?,?)").run(id, JSON.stringify(component));
      return info(component);
    } catch (problem) {
      await rm(folder, { recursive: true, force: true });
      throw problem;
    }
  }

  async insert(project, round, id, input) {
    const row = this.catalog.prepare("SELECT value FROM clip_components WHERE id=?").get(id);
    if (!row) fail("Component is unavailable.", 404);
    const component = JSON.parse(row.value);
    const state = project.read();
    function baseline(current) {
      const document = draftOf(current, round);
      if (document.graph.revision !== input.revision || (round && roundOf(current, round).id !== current.active))
        fail("The project changed. Reopen the component and try again.", 409);
      return document;
    }
    const before = baseline(state);
    if (JSON.stringify(profile(before)) !== JSON.stringify(component.format))
      fail("Use a project with the same resolution and frame rate as the component.");
    const change = diffGraph(before.graph, place(before, component, input.start).graph);
    const folder = path.join(project.folder, "Promeo", "assets");
    const staged = [];
    const copies = [];
    try {
      for (const ref of component.assets) {
        const existing = state.assets.find(({ asset }) => sameVersion(asset, ref.asset));
        if (existing && existing.asset.sha256 !== ref.asset.sha256)
          fail("A project asset has the same identity with different contents.", 409);
        if (existing && await mediaPath(project, existing).catch(() => null)) continue;
        const source = await mediaPath({ folder: path.join(this.folder, component.id) }, ref);
        await mkdir(folder, { recursive: true });
        const file = path.join(folder, randomUUID() + path.extname(ref.file));
        staged.push(file);
        await copyFile(source, file);
        copies.push({
          ...ref, file: path.relative(project.folder, file), origin: file,
          modified: (await stat(file)).mtimeMs, policy: "copy", revision: 1,
        });
      }
      const snapshot = project.mutate((current) => {
        baseline(current);
        for (const copy of copies) {
          const index = current.assets.findIndex(({ asset }) => sameVersion(asset, copy.asset));
          if (index === -1) current.assets.push(copy);
          else {
            if (current.assets[index].asset.sha256 !== copy.asset.sha256)
              fail("A project asset has the same identity with different contents.", 409);
            current.assets[index] = copy;
          }
        }
        return applyEditorChange(current, round, change);
      });
      staged.length = 0;
      return snapshot;
    } finally {
      await Promise.all(staged.map((file) => rm(file, { force: true }).catch(() => {})));
    }
  }
}
