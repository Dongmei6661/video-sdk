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
      if (
        clip.data.type === "caption" &&
        changed(["cues", "fontSize", "fontFamily", "color", "text", "x", "y"])
      )
        labels.push("Caption");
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

export function align(from, to, frame, fallback) {
  const source = segments(from.graph).find(
    (clip) =>
      clip.data.asset &&
      ["video", "audio"].includes(clip.data.type) &&
      frame >= clip.startFrame &&
      frame < clip.endFrame &&
      !clip.data.freeze,
  );
  if (source) {
    const same = segments(to.graph).filter(
      (clip) =>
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
  return {
    frame: Math.max(0, Math.min(duration(to.graph) - 1, fallback ?? frame)),
    exact: false,
  };
}
