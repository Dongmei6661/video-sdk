import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle, Eye, EyeOff, GripVertical, Lock, Unlock, Volume2, VolumeX, Plus, Scissors, Copy, Trash2,
  Magnet, ZoomIn, ZoomOut, Maximize, Hand, MousePointer2, MoveHorizontal, Link2, MoreHorizontal, Flag,
  StickyNote,
} from "lucide-react";
import {
  segments, scenes, nodeData, duration, projectData, updateNode, removeNode, studioClip,
  findLayerPlacementConflict, overlappingLayerSegmentIds, VideoLayerOverlapError,
  type AssetRef, type VideoDocument, type LayerData, type SegmentPlacement,
} from "@prompthon/video-contracts";
import { useI18n } from "./i18n.js";
import { AssetPreview } from "./asset-preview.js";
import { AudioMeters } from "./audio-peaks.js";
import { patchSegments } from "./commands.js";
import { dragClips, formatTimecode, removeDanglingTransitions, selectedClips, splitAt, trimWithRipple } from "./studio-commands.js";
import { layerParents, timelineLayers } from "./layer-order.js";
import { useLayerSort } from "./layer-sort.js";
import { MarkerTrack } from "./marker-track.js";
import type { EditorReview, ReviewTarget } from "./review-ports.js";

export type TimelineTool = "select" | "razor" | "hand";
export type TimelineCommand = "split" | "duplicate" | "copy" | "cut" | "paste" | "delete" | "ripple-delete" |
  "trim-left" | "trim-right" | "freeze" | "detach" | "merge" | "expand" | "link" | "unlink" |
  "fit" | "fill" | "mirror" | "rotate" | "mute" | "reverse" | "captions" | "extract-audio";
type Props = {
  review?: EditorReview;
  interactiveStops?: boolean;
  sceneId: string;
  document: VideoDocument;
  readDocument: () => VideoDocument;
  canEdit: boolean;
  selected: string[];
  onSelect: (ids: string[]) => void;
  onEdit: (document: VideoDocument) => void;
  frame: number;
  onSeek: (frame: number) => void;
  onAddLayer: () => void;
  snap: boolean;
  setSnap: (value: boolean) => void;
  onLayerSelect: (id: string) => void;
  selectedLayerId: string;
  onCommand: (command: TimelineCommand, selected?: string[]) => void;
  onError: (message: string) => void;
  onDrop: (source: DataTransfer, frame: number, layer: string) => void;
  tool: TimelineTool;
  setTool: (value: TimelineTool) => void;
  follow: boolean;
  setFollow: (value: boolean) => void;
  skim: boolean;
  setSkim: (value: boolean) => void;
  scope: string;
  resolveAsset: (asset: AssetRef) => Promise<string>;
  advanced: boolean;
};
type ClipPosition = { layerId: string; startFrame: number; durationInFrames: number };
type DragPreview = { positions: ReadonlyMap<string, ClipPosition>; snap?: number; invalid: boolean };
type PopupAnchor = { x: number; y: number };
const actionGroups: [TimelineCommand, string][][] = [
  [["split", "Split at playhead"], ["trim-left", "Trim left"], ["trim-right", "Trim right"],
    ["copy", "Copy"], ["cut", "Cut"], ["paste", "Paste"], ["duplicate", "Duplicate"]],
  [["link", "Link clips"], ["unlink", "Unlink clips"], ["merge", "Merge clips"], ["expand", "Expand compound"]],
  [["fit", "Fit to frame"], ["fill", "Fill frame"], ["mirror", "Mirror horizontally"], ["rotate", "Rotate 90°"],
    ["freeze", "Freeze at playhead"], ["reverse", "Reverse"]],
  [["mute", "Toggle clip sound"], ["detach", "Detach / reattach audio"],
    ["captions", "Generate captions"], ["extract-audio", "Save clip audio"]],
  [["delete", "Delete"], ["ripple-delete", "Ripple delete"]],
];
function readView(key: string, fallback: number) {
  try {
    const v = Number(window.localStorage.getItem(key));
    return Number.isFinite(v) && v > 0 ? v : fallback;
  } catch { return fallback; }
}

export function Timeline(props: Props) {
  const { t } = useI18n();
  const { document, selected, onSelect, onEdit, frame, onSeek, snap, setSnap, selectedLayerId,
    tool, setTool, follow, setFollow, skim, setSkim, scope, onError, onCommand } = props;
  const view = `prompthon:timeline:${scope}`;
  const [zoom, setZoom] = useState(() => readView(`${view}:zoom`, 1.35));
  const [height, setHeight] = useState(() => readView(`${view}:height`, 52));
  const [dragPreview, setDragPreview] = useState<DragPreview | null>(null);
  const [reviewSelection, setReviewSelection] = useState<{ start: number; end: number } | null>(null);
  const [box, setBox] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const [meters, setMeters] = useState(false);
  const [sound, setSound] = useState<{ id: string; volume: number; fadeInFrames: number; fadeOutFrames: number }>();
  const [menu, setMenu] = useState<(PopupAnchor & { target: ReviewTarget }) | null>(null);
  const [markerEditor, setMarkerEditor] = useState<(PopupAnchor & { target: ReviewTarget }) | null>(null);
  const [savingMarker, setSavingMarker] = useState(false);
  const [viewport, setViewport] = useState({ x: 0, w: 1600 });
  const scroll = useRef<HTMLDivElement>(null);
  const cancelGesture = useRef<(() => void) | null>(null);
  const lastSkim = useRef(0);
  const label = 176;
  const { all, ordered, layers, parents, offsets, total } = useMemo(() => {
    const all = segments(document.graph);
    const ordered = scenes(document.graph);
    const layers = timelineLayers(document.graph);
    const parents = layerParents(document.graph);
    return { all, ordered, layers, parents, offsets: new Map(ordered.map(s => [s.issue.id,s.startFrame])), total: duration(document.graph) };
  }, [document.graph]);
  const previewPositions = dragPreview?.positions;
  const grouped = useMemo(() => {
    const groups = new Map<string, SegmentPlacement[]>();
    for (const clip of all) {
      const layerId = previewPositions?.get(clip.issue.id)?.layerId ?? clip.layer.id;
      const row = groups.get(layerId);
      if (row) row.push(clip);
      else groups.set(layerId, [clip]);
    }
    return groups;
  }, [all, previewPositions]);
  const overlaps = useMemo(() => overlappingLayerSegmentIds(document.graph), [document.graph]);
  const fps = projectData(document.graph).fps;
  const canMark = !!props.review && props.canEdit && !props.review.comparison;
  const markerRange = reviewSelection ?? markerEditor?.target;
  const width = Math.max(viewport.w - label, total * zoom + 80);
  const minZoom = Math.max(0.005, 500 / Math.max(5000, total));
  const resize = (value: number) => setZoom(Math.max(minZoom, Math.min(20, value)));
  useEffect(() => {
    try { localStorage.setItem(`${view}:zoom`, String(zoom)); localStorage.setItem(`${view}:height`, String(height)); } catch {}
  }, [view, zoom, height]);
  useEffect(() => {
    const node = scroll.current;
    if (!node) return;
    const update = () => setViewport({ x: node.scrollLeft, w: node.clientWidth });
    const observer = new ResizeObserver(update);
    observer.observe(node);
    update();
    return () => { observer.disconnect(); cancelGesture.current?.(); };
  }, []);
  useEffect(() => {
    if (!menu && !markerEditor) return;
    const close = () => { setMenu(null); setMarkerEditor(null); };
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Element && !event.target.closest(".vs-clip-menu")) close();
    };
    const key = (event: KeyboardEvent) => { if (event.key === "Escape") close(); };
    window.addEventListener("pointerdown", dismiss);
    window.addEventListener("keydown", key);
    return () => { window.removeEventListener("pointerdown", dismiss); window.removeEventListener("keydown", key); };
  }, [menu, markerEditor]);
  const run = (fn: () => void) => { try { fn(); } catch (error) { onError((error as Error).message); } };
  const address = (x: number) => {
    const node = scroll.current!;
    return Math.max(0, Math.round((x - node.getBoundingClientRect().left - label + node.scrollLeft) / zoom));
  };
  const point = (x: number) => Math.min(total - 1, address(x));
  const openPointMenu = (event: React.MouseEvent) => {
    if (!canMark) return;
    event.preventDefault();
    setMenu({ x: event.clientX, y: event.clientY, target: { start: point(event.clientX) } });
  };
  const openClipMenu = (anchor: PopupAnchor, ids: string[]) => {
    if (!props.canEdit || !ids.length) return;
    const clips = all.filter(clip => ids.includes(clip.issue.id));
    if (!clips.length) return;
    onSelect(ids);
    setMenu({ ...anchor, target: { start: Math.min(...clips.map(clip => clip.startFrame)), ids } });
  };
  const popupPosition = ({ x, y }: PopupAnchor, width: number, height: number) => ({
    left: Math.max(4, Math.min(x, window.innerWidth - width - 4)),
    top: Math.max(4, Math.min(y, window.innerHeight - height - 4)),
  });
  const pointer = (move: (e: PointerEvent) => void, end: () => void, cancel?: () => void) => {
    cancelGesture.current?.();
    const cleanup = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", abort);
      window.removeEventListener("keydown", key);
      window.removeEventListener("blur", abort);
      cancelGesture.current = null;
    };
    const up = () => { cleanup(); setDragPreview(null); setBox(null); setSound(undefined); run(end); };
    const abort = () => { cleanup(); setDragPreview(null); setBox(null); setSound(undefined); cancel?.(); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); abort(); } };
    cancelGesture.current = abort;
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", abort);
    window.addEventListener("keydown", key);
    window.addEventListener("blur", abort);
  };
  const layerSort = useLayerSort(layers, parents, scroll, height, pointer, props.readDocument, onEdit);
  const pan = (e: React.PointerEvent) => {
    const node = scroll.current!;
    const x = e.clientX, y = e.clientY, left = node.scrollLeft, top = node.scrollTop;
    pointer(ev => { node.scrollLeft = left + x - ev.clientX; node.scrollTop = top + y - ev.clientY; }, () => {});
  };
  const clipGesture = (event: React.PointerEvent, item: SegmentPlacement, edge?: "start" | "end") => {
    if (event.button !== 0) return;
    event.stopPropagation();
    if (tool === "hand") { pan(event); return; }
    const id = item.issue.id;
    const element = event.currentTarget as HTMLElement;
    element.closest<HTMLElement>("[data-clip]")?.focus({ preventScroll: true });
    if (!edge && event.shiftKey) {
      onSelect(selected.includes(id) ? selected.filter(key => key !== id) : [...selected, id]);
      return;
    }
    const ids = selected.includes(id) ? selected : [id];
    onSelect(ids);
    if (item.layerData.locked || !props.canEdit) return;
    if (tool === "razor" && !edge) { run(() => onEdit(splitAt(document, [id], address(event.clientX)))); return; }
    const linked = selectedClips(document, ids, true);
    const moving = new Set(linked.map(clip => clip.issue.id));
    const affected = edge ? [item] : linked;
    const points = [0, frame, ...ordered.map(s => s.startFrame), ...all.filter(c => !moving.has(c.issue.id)).flatMap(c => [c.startFrame, c.endFrame])];
    const originX = event.clientX;
    const node = scroll.current!;
    const originalLeft = node.scrollLeft;
    let delta = 0, target = item.layer.id, changed = false;
    let testedDelta: number | undefined, testedTarget: string | undefined;
    let positions = new Map<string, ClipPosition>();
    let invalid = false;
    const place = (source: VideoDocument) => {
      const clip = source === document ? item : segments(source.graph).find(c => c.issue.id === id);
      if (!clip || (edge && clip.layerData.locked)) return source;
      const next = edge ? trimWithRipple(source, clip, edge, delta) : dragClips(source, ids, id, target, delta);
      return removeDanglingTransitions(next);
    };
    pointer(e => {
      const bounds = node.getBoundingClientRect();
      if (e.clientX > bounds.right - 24) node.scrollLeft += Math.min(32, e.clientX - bounds.right + 24);
      else if (e.clientX < bounds.left + label + 16) node.scrollLeft -= Math.min(28, bounds.left + label + 16 - e.clientX);
      const d = e.clientX - originX + node.scrollLeft - originalLeft;
      if (!changed && Math.abs(d) < 3 && Math.abs(e.clientY - event.clientY) < 4) return;
      changed = true;
      delta = Math.round(d / zoom);
      const row = window.document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>("[data-layer]");
      if (!edge) target = row?.dataset.layer ?? item.layer.id;
      let near: number | undefined;
      if (snap) {
        const anchors = edge === "end" ? [item.endFrame] : edge === "start" ? [item.startFrame] : [item.startFrame, item.endFrame];
        let best = 8 / zoom;
        let adjustment = 0;
        for (const p of points) for (const a of anchors) {
          const offset = p - a - delta;
          if (Math.abs(offset) < best) { best = Math.abs(offset); adjustment = offset; near = p; }
        }
        delta += adjustment;
      }
      const relative = offsets.get(parents.get(target) ?? "") ?? 0;
      if (!edge) delta = Math.max(delta, relative - item.startFrame);
      if (edge === "start") delta = Math.min(item.data.durationInFrames - 1, Math.max(relative - item.startFrame, delta));
      if (edge === "end") delta = Math.max(1 - item.data.durationInFrames, delta);
      const start = edge === "end" ? item.startFrame : item.startFrame + delta;
      const end = edge === "start" ? item.endFrame : item.endFrame + delta;
      if (testedDelta !== delta || testedTarget !== target) {
        testedDelta = delta;
        testedTarget = target;
        try {
          const next = place(document);
          invalid = !!findLayerPlacementConflict(next.graph, document.graph);
          positions = new Map();
          for (const clip of segments(next.graph)) {
            if (edge ? clip.issue.id !== id : !moving.has(clip.issue.id)) continue;
            positions.set(clip.issue.id, {
              layerId: clip.layer.id,
              startFrame: clip.startFrame,
              durationInFrames: clip.data.durationInFrames,
            });
          }
        } catch {
          invalid = true;
          positions = new Map(affected.map(clip => [clip.issue.id, clip.issue.id === id
            ? { layerId: target, startFrame: start, durationInFrames: end - start }
            : { layerId: clip.layer.id, startFrame: Math.max(0, clip.startFrame + delta),
                durationInFrames: clip.data.durationInFrames }]));
        }
      }
      setDragPreview({ positions, snap: near, invalid });
      if (follow && edge) onSeek(edge === "start" ? start : end - 1);
    }, () => {
      if (!changed) return;
      const current = props.readDocument();
      const next = place(current);
      const conflict = findLayerPlacementConflict(next.graph, current.graph);
      if (conflict) throw new VideoLayerOverlapError(conflict);
      if (next !== current) onEdit(next);
    });
  };
  const changeSound = (e: React.PointerEvent, clip: SegmentPlacement, kind: "volume" | "fadeInFrames" | "fadeOutFrames") => {
    if (e.button !== 0) return;
    e.stopPropagation();
    if (clip.layerData.locked) return;
    const { volume, fadeInFrames, fadeOutFrames } = clip.data;
    const row = e.currentTarget.closest(".vs-clip")!.getBoundingClientRect();
    const data = { id: clip.issue.id, volume, fadeInFrames, fadeOutFrames };
    let changed = false;
    pointer(move => {
      changed = true;
      const f = Math.max(0, Math.min(clip.data.durationInFrames, Math.round((move.clientX - row.left) / zoom)));
      if (kind === "volume") {
        const value = Math.max(0, Math.min(2.5, (row.bottom - move.clientY) / row.height / 0.32));
        data.volume = Math.abs(value - 1) < 0.08 ? 1 : Math.round(value * 100) / 100;
      } else data[kind] = kind === "fadeInFrames" ? f : clip.data.durationInFrames - f;
      setSound({ ...data });
    }, () => {
      if (!changed) return;
      const { id, ...value } = data;
      onEdit(patchSegments(document, [id], value));
    });
  };
  const background = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget || event.button !== 0) return;
    if (tool === "hand") { pan(event); return; }
    const y = event.clientY, x = event.clientX;
    let moved = false;
    let selection: string[] = [];
    pointer(e => {
      const l = Math.min(x, e.clientX), top = Math.min(y, e.clientY);
      const r = Math.max(x, e.clientX), bottom = Math.max(y, e.clientY);
      moved ||= r - l > 4 || bottom - top > 4;
      if (!moved) return;
      setBox({ x: l, y: top, w: r - l, h: bottom - top });
      selection = Array.from(scroll.current?.querySelectorAll<HTMLElement>("[data-clip]") ?? []).flatMap(el => {
        const b = el.getBoundingClientRect();
        return b.left < r && b.right > l && b.top < bottom && b.bottom > top ? [el.dataset.clip!] : [];
      });
    }, () => {
      if (moved) onSelect(event.shiftKey ? [...new Set([...selected, ...selection])] : selection);
      else { onSeek(address(x)); onSelect([]); }
    });
  };
  const tick = Math.max(1, Math.ceil(52 / Math.max(0.001, fps * zoom)));
  const firstSecond = Math.max(0, Math.floor(viewport.x / zoom / fps / tick) * tick);
  const lastSecond = Math.min(Math.ceil(total / fps), Math.ceil((viewport.x + viewport.w) / zoom / fps) + tick);
  const visible = (c: SegmentPlacement) => selected.includes(c.issue.id) ||
    (c.endFrame * zoom >= viewport.x - 160 && c.startFrame * zoom <= viewport.x + viewport.w + 160);
  const timelineButton = (title: string, action: () => void, child: React.ReactNode, pressed?: boolean) =>
    <button type="button" title={t(title)} aria-label={t(title)} aria-pressed={pressed} onClick={action}>{child}</button>;
  return <section className="vs-timeline" aria-label={t("时间轴")}>
    <div className="vs-timeline-tools">
      <b>{t("时间轴")}</b>
      {timelineButton("Select tool", () => setTool("select"), <MousePointer2 size={15} />, tool === "select")}
      {timelineButton("Razor tool", () => setTool("razor"), <Scissors size={15} />, tool === "razor")}
      {timelineButton("Pan tool", () => setTool("hand"), <Hand size={15} />, tool === "hand")}
      {timelineButton("Split at playhead", () => onCommand("split"), <Scissors size={15} />)}
      {timelineButton("Duplicate", () => onCommand("duplicate"), <Copy size={15} />)}
      {timelineButton("Delete", () => onCommand("delete"), <Trash2 size={15} />)}
      {timelineButton("Ripple delete", () => onCommand("ripple-delete"), <MoveHorizontal size={15} />)}
      {timelineButton("Link clips", () => onCommand("link"), <Link2 size={15} />)}
      {props.canEdit && <button type="button" title={t("Clip actions")} aria-label={t("Clip actions")}
        aria-haspopup="menu" aria-expanded={!!menu?.target.ids} disabled={!selected.length} onClick={event => {
          const { left, bottom } = event.currentTarget.getBoundingClientRect();
          openClipMenu({ x: left, y: bottom + 4 }, selected);
        }}><MoreHorizontal size={16} /></button>}
      <span className="vs-spacer" />
      {timelineButton("吸附", () => setSnap(!snap), <Magnet size={15} />, snap)}
      {timelineButton("Follow trim", () => setFollow(!follow), t("Follow"), follow)}
      {timelineButton("Skim preview", () => setSkim(!skim), t("Skim"), skim)}
      {timelineButton("Audio meters", () => setMeters(!meters), <Volume2 size={15} />, meters)}
      {timelineButton("Fit timeline", () => resize((viewport.w - label - 28) / total), <Maximize size={15} />)}
      {timelineButton("缩小时间轴", () => resize(zoom / 1.4), <ZoomOut size={15} />)}
      <span>{Math.round(zoom * 100)}%</span>
      {timelineButton("放大时间轴", () => resize(zoom * 1.4), <ZoomIn size={15} />)}
      <select aria-label={t("Track height")} value={height} onChange={e => setHeight(Number(e.target.value))}>
        <option value={32}>{t("Compact")}</option><option value={52}>{t("Normal")}</option><option value={74}>{t("Large")}</option>
      </select>
      <button onClick={props.onAddLayer}><Plus size={15} /> {t("图层")}</button>
      {canMark && <button type="button" title={t("Add marker at playhead")}
        onClick={event => {
          const { left, bottom } = event.currentTarget.getBoundingClientRect();
          setMarkerEditor({ x: left, y: bottom + 4, target: { start: frame } });
        }}><Flag size={14} /> {t("Add marker")}</button>}
    </div>
    <div className="vs-timeline-body"><div className={`vs-timeline-scroll tool-${tool}`} ref={scroll}
      onScroll={e => setViewport({ x: e.currentTarget.scrollLeft, w: e.currentTarget.clientWidth })}>
      <div className="vs-timeline-content" style={{ width: width + label }}>
        <div className="vs-ruler">
          <div className="vs-track-label sticky">{t("场景 / 图层")}</div>
          <div className="vs-ruler-content" style={{ width }} aria-label={t("Playhead ruler")}
            onContextMenu={openPointMenu} onPointerDown={e => {
            if (e.button !== 0) return;
            if (tool === "hand") pan(e);
            else { onSeek(address(e.clientX)); pointer(ev => onSeek(address(ev.clientX)), () => {}); }
          }}>
            {Array.from({ length: Math.max(0, Math.floor((lastSecond - firstSecond) / tick) + 1) }, (_, i) => firstSecond + i * tick)
              .map(s => <span key={s} style={{ left: s * fps * zoom }}>{s}s</span>)}
          </div>
        </div>
        {props.interactiveStops && <MarkerTrack document={document} readDocument={props.readDocument}
          canEdit={props.canEdit} sceneId={props.sceneId} frame={frame} ordered={ordered} onSeek={onSeek}
          onEdit={onEdit} onError={onError} address={address} pointer={pointer} zoom={zoom} width={width} />}
        {props.review && <div className="vs-ruler vs-review-ruler">
          <div className="vs-track-label sticky">{t("Review")}</div>
          <div className="vs-ruler-content" style={{ width }} onContextMenu={openPointMenu} onPointerDown={e => {
            if (e.button !== 0 || e.target !== e.currentTarget) return;
            if (!canMark) { onSeek(point(e.clientX)); return; }
            const start = point(e.clientX);
            let end = start;
            let anchor = { x: e.clientX, y: e.clientY };
            pointer(event => {
              end = Math.min(total, address(event.clientX));
              anchor = { x: event.clientX, y: event.clientY };
              setReviewSelection({ start: Math.min(start, end), end: Math.max(start, end) });
            }, () => {
              setReviewSelection(null);
              if (start === end) onSeek(start);
              else setMarkerEditor({ ...anchor, target: { start: Math.min(start, end), end: Math.max(start, end) } });
            }, () => setReviewSelection(null));
          }}>
            {canMark && markerRange?.end !== undefined && <div className="vs-review-range-selection" style={{
              left: markerRange.start * zoom,
              width: (markerRange.end - markerRange.start) * zoom,
            }} />}
            {props.review.spans.map(span => <button key={span.number} className="vs-review-span"
              data-kind={span.kind} title={span.label} onClick={() => onSeek(span.start)}
              style={{ left: span.start * zoom, width: span.end === undefined ? undefined : Math.max(15, (span.end - span.start) * zoom) }}>
              {span.number > 0 ? "#" + span.number : span.label}
              {canMark && span.kind !== "change" && span.end !== undefined && [false, true].map(right =>
                <i key={String(right)} className={right ? "right" : "left"} onPointerDown={e => {
                  if (e.button !== 0) return;
                  e.stopPropagation();
                  let target = right ? span.end! : span.start;
                  pointer(event => { target = address(event.clientX); }, () => {
                    props.review?.resize(span.number, right ? span.start : Math.min(target, span.end! - 1),
                    right ? Math.min(duration(document.graph), Math.max(target, span.start + 1)) : span.end!);
                  });
                }} />)}
            </button>)}
          </div>
        </div>}
        <div className="vs-scene-ruler">
          <div className="vs-track-label sticky">{t("场景")}</div>
          <div style={{ position: "relative", width, height: 25 }} onContextMenu={openPointMenu}>
            {ordered.map(s => <button key={s.issue.id} className="vs-scene-span" onClick={() => onSeek(s.startFrame)}
              title={s.data.name} style={{ left: s.startFrame * zoom, width: s.data.durationInFrames * zoom }}>{s.data.name}</button>)}
          </div>
        </div>
        <div ref={layerSort.rows} style={{ position: "relative" }}>
          {layers.map((layer, index) => {
            const d = nodeData<LayerData>(layer);
            const patch = (values: Partial<LayerData>) => onEdit(updateNode(document, layer.id, values));
            const sorting = layerSort.state?.source === layer.id;
            const moving = sorting && layerSort.state?.offset !== undefined;
            const offset = layerSort.offset(layer.id, index);
            return <div key={layer.id} data-layer={layer.id} data-layer-sorting={sorting || undefined}
              data-layer-moving={moving || undefined} className={`vs-track ${selectedLayerId === layer.id ? "target" : ""}`}
              style={{ height, translate: offset ? `0 ${offset}px` : undefined }}>
              <div className="vs-track-label sticky">
                <button type="button" className="vs-layer-sort-handle" disabled={!props.canEdit || !layerSort.canMove(layer.id)}
                  aria-label={t("Reorder layer {name}", { name: d.name })}
                  aria-description={t("Press Space to pick up or drop, arrow keys to move, and Escape to cancel.")}
                  aria-pressed={sorting}
                  title={t("Drag to reorder layer")}
                  onPointerDown={event => layerSort.start(event, layer.id)}
                  onKeyDown={event => layerSort.keyboard(event, layer.id)}
                  onBlur={layerSort.cancelKeyboard}><GripVertical size={13} /></button>
                <button className="vs-track-name" onClick={() => props.onLayerSelect(layer.id)}
                  onDoubleClick={() => {
                    const name = window.prompt(t("Track name"), d.name);
                    if (name?.trim()) patch({ name: name.trim() });
                  }} title={d.name}>{d.name}</button>
                {timelineButton("显示 / 隐藏", () => patch({ visible: !d.visible }), d.visible ? <Eye size={12} /> : <EyeOff size={12} />)}
                {timelineButton("锁定 / 解锁", () => patch({ locked: !d.locked }), d.locked ? <Lock size={12} /> : <Unlock size={12} />, d.locked)}
                {timelineButton("静音", () => patch({ muted: !d.muted }), d.muted ? <VolumeX size={12} /> : <Volume2 size={12} />, d.muted)}
                {timelineButton("磁性编辑", () => patch({ magnetic: !d.magnetic }), <Magnet size={12} />, d.magnetic)}
                <details className="vs-track-more"><summary title={t("Track options")}><MoreHorizontal size={13} /></summary>
                  <div><button disabled={d.locked} onClick={() => {
                      const count = all.filter(clip => clip.layer.id === layer.id).length;
                      if (!count || window.confirm(t("Remove track with {count} clips?", { count }))) onEdit(removeNode(document, layer.id));
                    }}>{t("Remove track")}</button></div>
                </details>
              </div>
              <div className="vs-track-content" style={{ width, height, opacity: d.visible ? 1 : 0.55 }}
                onPointerDown={background}
                onContextMenu={openPointMenu}
                onPointerMove={e => { if (skim && !e.buttons && !cancelGesture.current && performance.now() - lastSkim.current > 40) {
                  lastSkim.current = performance.now(); onSeek(address(e.clientX));
                } }}
                onDragOver={e => { if (!d.locked) e.preventDefault(); }}
                onDrop={e => { e.preventDefault(); if (!d.locked) props.onDrop(e.dataTransfer, address(e.clientX), layer.id); }}>
                {(grouped.get(layer.id) ?? []).filter(c => previewPositions?.has(c.issue.id) || visible(c)).map(c => {
                  const p = studioClip(c.data);
                  const asset = (p.media && c.data.rendererAssets?.processed) || c.data.asset;
                  const mix = sound?.id === c.issue.id ? sound : c.data;
                  const preview = previewPositions?.get(c.issue.id);
                  const startFrame = preview?.startFrame ?? c.startFrame;
                  const durationInFrames = preview?.durationInFrames ?? c.data.durationInFrames;
                  const overlap = !preview && overlaps.has(c.issue.id);
                  const invalid = Boolean(preview && dragPreview?.invalid);
                  const kind = p.transition ? p.transition.kind : t(c.data.type);
                  const label = `${c.data.name}, ${kind}${overlap ? `, ${t("Overlapping clips")}` : ""}`;
                  return <div data-clip={c.issue.id} data-placement-conflict={overlap || undefined}
                    data-dragging={preview ? true : undefined} data-drag-invalid={invalid || undefined}
                    key={c.issue.id} role="button" tabIndex={0} title={p.transition || overlap ? label : undefined}
                    aria-label={label} aria-pressed={selected.includes(c.issue.id)}
                    className={`vs-clip ${c.data.type} ${p.transition ? "transition" : ""} ${p.adjustment ? "adjustment" : ""} ${selected.includes(c.issue.id) ? "selected" : ""}`}
                    style={{ left: p.transition ? Math.max(0, startFrame * zoom - 8) : startFrame * zoom,
                      width: p.transition ? 17 : Math.max(8, durationInFrames * zoom), height: height - 8 }}
                    onPointerDown={e => clipGesture(e, c)}
                    onKeyDown={e => {
                      if (e.key === "Enter") { onSelect([c.issue.id]); e.stopPropagation(); }
                      if (props.canEdit && (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10"))) {
                        e.preventDefault();
                        e.stopPropagation();
                        const { left, bottom } = e.currentTarget.getBoundingClientRect();
                        openClipMenu({ x: left, y: bottom }, selected.includes(c.issue.id) ? selected : [c.issue.id]);
                      }
                    }}
                    onContextMenu={e => {
                      e.preventDefault();
                      e.stopPropagation();
                      const ids = selected.includes(c.issue.id) ? selected : [c.issue.id];
                      openClipMenu({ x: e.clientX, y: e.clientY }, ids);
                    }}>
                    {asset && height > 36 && <div className="vs-clip-preview"><AssetPreview asset={asset} scope={scope}
                      resolve={() => props.resolveAsset(asset)} time={p.media?.offset ?? c.data.sourceStartSeconds + 0.1} fallback={null} /></div>}
                    <span>{(overlap || invalid) && <AlertTriangle size={12} />}{p.transition ? "◧" :
                      <>{c.data.groupId && "↔ "}{p.adjustment ? "◈ " : c.data.type === "audio" ? "♫ " : ""}{c.data.name}</>}</span>
                    {c.data.type === "audio" && <>
                      <i className="vs-gain-line" title={`${t("Clip gain")} · ${Math.round(mix.volume * 100)}%`}
                        onPointerDown={e => changeSound(e, c, "volume")}
                        style={{ bottom: Math.min(90, Math.max(4, mix.volume * 32)) + "%" }} />
                      <i className="vs-fade-handle" title={t("Fade in")} onPointerDown={e => changeSound(e, c, "fadeInFrames")}
                        style={{ left: Math.max(6, mix.fadeInFrames * zoom) }} />
                      <i className="vs-fade-handle" title={t("Fade out")} onPointerDown={e => changeSound(e, c, "fadeOutFrames")}
                        style={{ right: Math.max(6, mix.fadeOutFrames * zoom) }} />
                    </>}
                    {!p.transition && <i className="vs-trim left" onPointerDown={e => clipGesture(e, c, "start")} />}
                    <i className="vs-trim right" onPointerDown={e => clipGesture(e, c, "end")} />
                    {Object.entries(c.data.keyframes).flatMap(([property, keys]) => Object.values(keys).map(k => <i
                      key={`${property}:${k.id}`} className="vs-key-marker" style={{ left: k.frame * zoom }} />))}
                  </div>;
                })}
              </div>
            </div>;
          })}
          {layerSort.insertion !== undefined && <div className="vs-layer-insertion" style={{ top: layerSort.insertion }} />}
          <span className="vs-sort-announcement" aria-live="polite">
            {layerSort.position && t("Layer position {position} of {count}", { position: layerSort.position, count: layerSort.count })}
          </span>
          {dragPreview?.snap !== undefined && <div className="vs-snap-line" style={{ left: label + dragPreview.snap * zoom }} />}
        </div>
        <div className="vs-playhead" style={{ left: label + frame * zoom }} aria-hidden="true" />
      </div>
    </div>
    {meters && <AudioMeters clips={all} frame={frame} fps={fps} scope={scope} resolve={props.resolveAsset} />}</div>
    {box && <div className="vs-marquee" style={{ left: box.x, top: box.y, width: box.w, height: box.h }} />}
    {menu && <div className="vs-clip-menu" role="menu"
      aria-label={t(menu.target.ids ? "Clip actions" : "Add marker")}
      style={popupPosition(menu, 216, menu.target.ids ? 355 : 68)}>
      {canMark && (["ai", "note"] as const).map(kind => (
        <button type="button" role="menuitem" key={kind} onClick={() => {
          setMarkerEditor({ ...menu, target: { ...menu.target, kind } });
          setMenu(null);
        }}>{kind === "ai" ? <Flag size={14} /> : <StickyNote size={14} />}
          {t(kind === "ai" ? "Mark for AI" : "Add personal note")}</button>
      ))}
      {canMark && menu.target.ids && <hr role="separator" />}
      {menu.target.ids && actionGroups.map((group, index) => <React.Fragment key={group[0][0]}>
        {index > 0 && <hr role="separator" />}
        {group
          .filter(([command]) => props.advanced || !["reverse", "captions", "extract-audio", "merge", "expand", "mirror"].includes(command))
          .map(([command, label]) => <button type="button" role="menuitem" key={command} onClick={() => {
            setMenu(null);
            onCommand(command, menu.target.ids);
          }}>{t(label)}</button>)}
      </React.Fragment>)}
    </div>}
    {markerEditor && canMark && <form className="vs-clip-menu vs-marker-editor" role="dialog"
      aria-label={t("Add marker")} style={popupPosition(markerEditor, 304, 248)}
      onSubmit={async event => {
        event.preventDefault();
        if (savingMarker || !props.review) return;
        const fields = new FormData(event.currentTarget);
        setSavingMarker(true);
        try {
          const saved = await props.review.add({
            ...markerEditor.target,
            note: String(fields.get("note") ?? "").trim(),
            kind: fields.get("kind") === "note" ? "note" : "ai",
          });
          if (saved !== false) setMarkerEditor(current => current === markerEditor ? null : current);
        } catch (error) {
          onError((error as Error).message);
        } finally {
          setSavingMarker(false);
        }
      }}>
      <strong>{t("Add marker")}</strong>
      <div className="vs-marker-target">
        {markerEditor.target.ids && <span>{markerEditor.target.ids.length === 1
          ? all.find(clip => clip.issue.id === markerEditor.target.ids?.[0])?.data.name
          : t("{count} clips", { count: markerEditor.target.ids.length })}</span>}
        <span>
          {formatTimecode(markerEditor.target.start, fps)}
          {markerEditor.target.end !== undefined && " – " + formatTimecode(markerEditor.target.end, fps)}
        </span>
      </div>
      <select name="kind" aria-label={t("Marker type")} defaultValue={markerEditor.target.kind ?? "ai"}>
        <option value="ai">{t("Mark for AI")}</option>
        <option value="note">{t("Personal note")}</option>
      </select>
      <textarea name="note" aria-label={t("Optional note")} placeholder={t("Optional note")} autoFocus rows={2} />
      <div className="vs-marker-actions">
        <button type="button" onClick={() => setMarkerEditor(null)}>{t("Cancel")}</button>
        <button type="submit" className="vs-primary" disabled={savingMarker}>{t("Save marker")}</button>
      </div>
    </form>}
  </section>;
}
