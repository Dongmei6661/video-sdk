import { DatabaseSync } from "node:sqlite";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, realpathSync } from "node:fs";
import path from "node:path";
import {
  createDocument,
  parseDocument,
  projectData,
  updateNode,
  assertLayerPlacement,
  assertInteractionMarkerEdit,
  referencedAssets,
  duration,
  segments,
} from "@prompthon/video-contracts";
import {
  applyLocalChange,
  localProjectSnapshot,
  restoredDocument,
} from "@prompthon/video-studio-core";

export function fail(message, status = 400) {
  throw Object.assign(new Error(message), { status });
}

export class Projects {
  constructor(directory) {
    mkdirSync(directory, { recursive: true });
    this.catalog = new DatabaseSync(path.join(directory, "projects.sqlite"));
    this.catalog.exec(
      "CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, folder TEXT UNIQUE); CREATE TABLE IF NOT EXISTS active (slot INTEGER PRIMARY KEY, id TEXT)",
    );
    this.opened = new Map();
  }

  open(folder, input) {
    if (!path.isAbsolute(folder))
      fail("Enter an absolute project folder path.");
    const root = realpathSync(folder);
    const directory = path.join(root, "Promeo");
    const file = path.join(directory, "project.sqlite");
    if (!existsSync(file) && !input)
      fail("This folder has no Promeo project.", 404);
    if (existsSync(file) && input)
      fail("This folder already contains a project.", 409);
    mkdirSync(directory, { recursive: true });
    for (const project of this.opened.values()) {
      if (project.folder === root) return project;
    }
    let initial;
    if (input) {
      const document = input.document
        ? parseDocument(input.document)
        : createDocument(input.name);
      if (document.teamId !== null)
        fail("Import a local copy of the team project.");
      if (!input.document) {
        Object.assign(projectData(document.graph), {
          width: input.width,
          height: input.height,
          fps: input.fps,
        });
        const scene = document.graph.issues.find(
          (issue) => issue.kind === "prompthon.video.scene",
        );
        const adjusted = updateNode(document, scene.id, {
          durationInFrames: Math.round(input.fps * 3),
        });
        document.graph = adjusted.graph;
      }
      initial = {
        document: parseDocument(document),
        assets: input.assets ?? [],
        rounds: [],
        active: null,
        markers: [],
        nextMarker: 1,
        serial: 1,
        history: [
          {
            id: randomUUID(),
            source: "create",
            time: new Date().toISOString(),
            document,
          },
        ],
        receipts: [],
      };
    }
    const db = new DatabaseSync(file);
    db.exec(
      "PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS state (slot INTEGER PRIMARY KEY, value TEXT)",
    );
    const project = new Project(root, db);
    if (initial) project.write(initial);
    const id = project.read().document.projectId;
    const registered = this.catalog
      .prepare("SELECT folder FROM projects WHERE id=?")
      .get(id);
    if (
      registered &&
      registered.folder !== root &&
      existsSync(registered.folder)
    ) {
      db.close();
      fail("Another registered project has this identity.", 409);
    }
    this.catalog
      .prepare(
        "INSERT INTO projects VALUES (?,?) ON CONFLICT(id) DO UPDATE SET folder=excluded.folder",
      )
      .run(id, root);
    this.opened.get(id)?.db.close();
    this.opened.set(id, project);
    return project;
  }

  get(id) {
    const row = this.catalog
      .prepare("SELECT folder FROM projects WHERE id=?")
      .get(id);
    if (!row || !existsSync(row.folder))
      fail("Project folder is unavailable.", 404);
    return this.opened.get(id) ?? this.open(row.folder);
  }

  list() {
    return this.catalog
      .prepare("SELECT id FROM projects ORDER BY rowid DESC")
      .all()
      .flatMap(({ id }) => {
        try {
          return [this.get(id).summary()];
        } catch {
          return [];
        }
      });
  }

  close() {
    for (const project of this.opened.values()) project.db.close();
    this.catalog.close();
  }
}

export class Project {
  constructor(folder, db) {
    this.folder = folder;
    this.db = db;
  }

  read() {
    return JSON.parse(
      this.db.prepare("SELECT value FROM state WHERE slot=1").get().value,
    );
  }

  write(state) {
    this.db
      .prepare("INSERT OR REPLACE INTO state VALUES (1,?)")
      .run(JSON.stringify(state));
  }

  mutate(operation) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const state = this.read();
      const result = operation(state);
      this.write(state);
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  summary() {
    const state = this.read();
    const thumbnail = segments(state.document.graph).find(
      (clip) =>
        clip.data.asset &&
        /^image\/(png|jpeg|webp|gif)$/.test(clip.data.asset.mimeType),
    )?.data.asset;
    return {
      id: state.document.projectId,
      folder: this.folder,
      ...projectData(state.document.graph),
      updatedAt: state.history.at(-1).time,
      active: state.active,
      thumbnail,
    };
  }
}

export function roundOf(state, id = state.active) {
  return state.rounds.find((round) => round.id === id);
}

export function draftOf(state, id) {
  if (!id) return state.document;
  const round = roundOf(state, id);
  if (!round) fail("Candidate round was not found.", 404);
  return round.draft;
}

export function appendHistory(state, document, source, name = "") {
  state.document = document;
  state.history.push({
    id: randomUUID(),
    source,
    name,
    time: new Date().toISOString(),
    document,
  });
}

export function validateDraft(state, raw, baseline) {
  const document = parseDocument(raw);
  if (
    document.teamId !== null ||
    document.projectId !== baseline.projectId ||
    document.graph.rootIssueId !== baseline.graph.rootIssueId ||
    document.graph.applicationId !== baseline.graph.applicationId
  )
    fail("Project identity does not match.");
  assertLayerPlacement(document.graph, baseline.graph);
  assertInteractionMarkerEdit(document.graph, baseline.graph);
  for (const ref of referencedAssets(document.graph)) {
    if (
      !state.assets.some(
        ({ asset }) =>
          asset.id === ref.id &&
          asset.version === ref.version &&
          asset.sha256 === ref.sha256,
      )
    )
      fail("Unregistered project asset: " + ref.name);
  }
  return document;
}

export function applyEditorChange(state, id, change) {
  const key = (id ?? "formal") + ":" + change.requestId;
  const receipt = state.receipts.find((item) => item.key === key);
  if (receipt) return receipt.snapshot;
  const baseline = draftOf(state, id);
  const draft = validateDraft(
    state,
    applyLocalChange(baseline, change),
    baseline,
  );
  if (id) roundOf(state, id).draft = draft;
  else appendHistory(state, draft, "human");
  const snapshot = localProjectSnapshot(draft);
  state.receipts.push({ key, snapshot });
  return snapshot;
}

export function submit(state, input) {
  if (!input.requestId) fail("A submission requires a request ID.");
  const { baseline: suppliedBaseline, ...body } = input;
  const signature = createHash("sha256")
    .update(JSON.stringify(body))
    .digest("hex");
  const replay = state.rounds.find(
    (round) => round.requestId === input.requestId,
  );
  if (replay) {
    if (replay.signature !== signature)
      fail("Request ID already belongs to another submission.", 409);
    return replay;
  }
  const baseline = draftOf(state, input.parent);
  const document = restoredDocument(
    baseline,
    validateDraft(state, input.document, baseline),
  );
  const stale =
    baseline.graph.revision !== input.revision ||
    (input.parent &&
      roundOf(state, input.parent).base !== state.document.graph.revision) ||
    (input.parent && input.parent !== state.active) ||
    (!input.parent && state.active && !input.direct);
  const markerRounds = new Set([null]);
  for (let parent = input.parent; parent; parent = roundOf(state, parent).parent)
    markerRounds.add(parent);
  const markerNumbers = state.markers
    .filter((marker) =>
      marker.kind === "ai" && markerRounds.has(marker.round) &&
      Array.isArray(input.markers) && input.markers.includes(marker.number),
    )
    .map((marker) => marker.number);
  const round = {
    id: randomUUID(),
    number: state.serial++,
    parent: input.parent ?? null,
    requestId: input.requestId,
    base: input.base,
    baseline:
      stale && suppliedBaseline
        ? validateDraft(state, suppliedBaseline, baseline)
        : baseline,
    raw: document,
    draft: document,
    title: String(input.title || "AI proposal"),
    note: String(input.note || ""),
    time: new Date().toISOString(),
    status: stale ? "stale" : "pending",
    markerNumbers,
  };
  if (
    !Number.isSafeInteger(round.base) ||
    (!stale &&
      round.base !==
        (input.parent
          ? roundOf(state, input.parent).base
          : state.document.graph.revision))
  )
    fail("Invalid formal baseline.", 409);
  round.signature = signature;
  state.rounds.push(round);
  if (stale) return round;
  if (input.direct) {
    if (input.parent) fail("Direct application requires a formal baseline.");
    appendHistory(
      state,
      restoredDocument(state.document, document),
      "ai",
      round.title,
    );
    round.status = "accepted";
  } else state.active = round.id;
  for (const marker of state.markers) {
    if (
      markerNumbers.includes(marker.number) &&
      marker.status !== "resolved"
    ) {
      marker.status = "review";
    }
  }
  return round;
}

export function review(state, input) {
  const round = roundOf(state, input.id);
  if (!round) fail("Candidate round was not found.", 404);
  if (round.status === "accepted" && input.action === "accept") return;
  if (round.id !== state.active)
    fail("This candidate is no longer active.", 409);
  if (input.action === "accept") {
    if (
      round.base !== state.document.graph.revision ||
      input.revision !== round.draft.graph.revision
    )
      fail(
        "The formal project or candidate changed. Refine from the latest version.",
        409,
      );
    appendHistory(
      state,
      restoredDocument(state.document, round.draft),
      "ai",
      round.title,
    );
    round.status = "accepted";
    state.active = null;
  } else if (input.action === "back" || input.action === "discard") {
    round.status = "archived";
    state.active = input.action === "back" ? round.parent : null;
  } else fail("Unsupported review action.");
}

export function changeMarkers(state, input) {
  if (input.action === "add") {
    const document = draftOf(state, input.round);
    const frameCount = duration(document.graph);
    const start = input.start;
    const end = input.end;
    if (
      !Number.isInteger(start) ||
      start < 0 ||
      start >= frameCount ||
      (end !== undefined &&
        (!Number.isInteger(end) || end <= start || end > frameCount))
    )
      fail("The marker is outside the timeline.");
    const ids = [...new Set(input.ids ?? [])];
    const clips = segments(document.graph);
    if (ids.some((id) => !clips.some((clip) => clip.issue.id === id)))
      fail("The selected clip is unavailable.");
    state.markers.push({
      number: state.nextMarker++,
      kind: input.kind === "note" ? "note" : "ai",
      start,
      end,
      ids,
      round: input.round ?? null,
      revision: document.graph.revision,
      status: "pending",
      note: String(input.note ?? ""),
      clips: clips
        .filter((clip) => ids.includes(clip.issue.id))
        .map((clip) => ({
          id: clip.issue.id,
          name: clip.data.name,
          start: clip.startFrame,
          end: clip.endFrame,
        })),
    });
  } else {
    const numbers = input.numbers ?? [input.number];
    if (input.action === "remove")
      state.markers = state.markers.filter(
        (marker) => !numbers.includes(marker.number),
      );
    else
      for (const marker of state.markers.filter((marker) =>
        numbers.includes(marker.number),
      )) {
        if (input.note !== undefined) marker.note = String(input.note);
        if (
          input.end !== undefined &&
          Number.isInteger(input.start) &&
          input.start >= 0 &&
          Number.isInteger(input.end) &&
          input.end > input.start &&
          input.end <= duration(draftOf(state, marker.round).graph)
        ) {
          marker.start = input.start;
          marker.end = input.end;
        }
        if (["pending", "resolved", "refine"].includes(input.status))
          marker.status = input.status;
        if (typeof input.selected === "boolean")
          marker.selected = input.selected;
      }
  }
  return state.markers;
}
