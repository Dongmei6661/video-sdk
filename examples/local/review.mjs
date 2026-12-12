import {
  diffGraph,
  duration,
  projectData,
  segments,
  studioClip,
} from "@prompthon/video-contracts";

export function summarize(before, after) {
  const change = diffGraph(before.graph, after.graph);
  const previous = new Map(
    segments(before.graph).map((clip) => [clip.issue.id, clip]),
  );
  const current = new Map(
    segments(after.graph).map((clip) => [clip.issue.id, clip]),
  );
  const updated = new Set(change.updateIssues.map((item) => item.issueId));
  const names = [];
  for (const id of new Set([...previous.keys(), ...current.keys()])) {
    const left = previous.get(id);
    const right = current.get(id);
    const clip = right ?? left;
    const moved =
      left &&
      right &&
      (left.startFrame !== right.startFrame ||
        left.layer.id !== right.layer.id);
    const trimmed =
      left &&
      right &&
      (left.data.durationInFrames !== right.data.durationInFrames ||
        left.data.sourceStartSeconds !== right.data.sourceStartSeconds);
    if (left && right && !moved && !trimmed && !updated.has(id)) continue;
    const labels = !left ? ["Added"] : !right ? ["Deleted"] : [];
    if (moved) labels.push("Moved");
    if (trimmed) labels.push("Trimmed");
    if (left && right && updated.has(id)) {
      const changed = (keys) =>
        keys.some(
          (key) =>
            JSON.stringify(left.data[key]) !== JSON.stringify(right.data[key]),
        );
      if (changed(["text"])) labels.push("Text content");
      if (changed(["cues"])) labels.push("Caption");
      if (changed(["color"])) labels.push(clip.data.type === "shape" ? "Fill color" : "Text color");
      if (changed(["fontSize", "fontFamily", "fontAsset", "fontWeight", "italic", "underline"]))
        labels.push("Typography");
      if (changed(["x", "y", "width", "height", "rotation"])) labels.push("Position or size");
      if (changed(["volume", "muted", "fadeInFrames", "fadeOutFrames"]))
        labels.push("Audio");
      if (
        changed(["keyframes", "renderer", "enter", "exit", "opacity"]) ||
        JSON.stringify(studioClip(left.data)) !==
          JSON.stringify(studioClip(right.data))
      )
        labels.push("Effect");
      if (!labels.length) labels.push("Edited");
    }
    names.push({
      id,
      labels,
      name: clip.data.name,
      start: clip.startFrame,
      end: clip.endFrame,
      deleted: !right,
      before: left && { start: left.startFrame, end: left.endFrame },
      after: right && { start: right.startFrame, end: right.endFrame },
    });
  }
  if (
    JSON.stringify(projectData(before.graph)) !==
    JSON.stringify(projectData(after.graph))
  )
    names.push({
      id: "project",
      labels: ["Project settings"],
      name: "",
      start: 0,
      end: duration(after.graph),
    });
  return names;
}

export function changesForMarker(changes, marker) {
  if (marker.ids.length) return changes.filter((change) => marker.ids.includes(change.id));
  const end = marker.end ?? marker.start + 1;
  return changes.filter((change) => [change.before, change.after].some(
    (range) => range && range.start < end && marker.start < range.end,
  ));
}

export function align(from, to, frame, fallback, preferredId) {
  const active = segments(from.graph).filter((clip) =>
    clip.layerData.visible && frame >= clip.startFrame && frame < clip.endFrame,
  );
  const targets = segments(to.graph);
  const preferred = active.find((clip) => clip.issue.id === preferredId);
  const media = active.filter((clip) => clip.data.asset &&
    ["video", "audio"].includes(clip.data.type) && !clip.data.freeze)
    .sort((a, b) => Number(b.data.type === "video") - Number(a.data.type === "video") || b.z - a.z);
  const source = preferred ?? media[0];
  if (source && media.includes(source)) {
    const same = targets.filter(
      (clip) =>
        clip.data.type === source.data.type &&
        clip.data.asset?.id === source.data.asset.id &&
        clip.data.asset?.version === source.data.asset.version &&
        !clip.data.freeze,
    );
    const seconds =
      source.data.sourceStartSeconds +
      ((frame - source.startFrame) * source.data.speed) /
        projectData(from.graph).fps;
    const placements = same.flatMap((clip) => {
      const target =
        clip.startFrame +
        Math.round(
          ((seconds - clip.data.sourceStartSeconds) *
            projectData(to.graph).fps) /
            clip.data.speed,
        );
      return target >= clip.startFrame && target < clip.endFrame
        ? [{ id: clip.issue.id, target }]
        : [];
    });
    const match =
      placements.find((item) => item.id === source.issue.id) ??
      (placements.length === 1 ? placements[0] : null);
    if (match) return { frame: match.target, exact: true };
  }
  const related = preferred ?? (!source ? active.sort((a, b) => b.z - a.z)[0] : undefined);
  if (related && !media.includes(related)) {
    const match = targets.find((clip) => clip.issue.id === related.issue.id);
    if (match) {
      const elapsed = (frame - related.startFrame) / projectData(from.graph).fps;
      return {
        frame: Math.min(match.endFrame - 1, match.startFrame + Math.round(elapsed * projectData(to.graph).fps)),
        exact: true,
      };
    }
  }
  return {
    frame: Math.max(0, Math.min(duration(to.graph) - 1, fallback ?? frame)),
    exact: false,
  };
}
