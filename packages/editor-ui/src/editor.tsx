"use client";
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Play,
  Pause,
  SkipBack,
  SkipForward,
  Undo2,
  Redo2,
  Download,
  Share2,
  Code2,
  Plus,
  ChevronDown,
  Check,
  Cloud,
  Film,
  X,
  FolderOpen,
  FileJson,
  History,
  Settings as SettingsIcon,
  StepForward,
  StepBack,
  ChevronLeft,
  ChevronRight,
} from "lucide-react";
import { VideoPlayer, VideoThumbnail, type PlayerRef } from "@prompthon/video-renderer/player";
import {
  duration,
  assertPublishableInteractionMarkers,
  resolveInteractionMarkers,
  projectData,
  renderingAssets,
  referencedAssets,
  segments,
  scenes,
  nodeData,
  parentId,
  children,
  defaultSegment,
  clone,
  id,
  parseDocument,
  diffGraph,
  hasChanges,
  updateNode,
  VIDEO_KINDS,
  clipTransitionKinds,
  studioClip,
  supportsStudioClip,
  updateStudioClip,
  findLayerPlacementConflict,
  type Json,
  type Cue,
  type StudioClip,
  type VideoDocument,
  type SegmentData,
  type AssetRef,
  type Publication,
  type LayerData,
} from "@prompthon/video-contracts";
import { effectFilter, type RendererRegistry } from "@prompthon/video-renderer";
import { RendererInstaller } from "./renderer-installer.js";
import { ConflictReview } from "./conflicts.js";
import { Library, panels } from "./library.js";
import { Inspector } from "./inspector.js";
import { Timeline, type TimelineCommand, type TimelineTool } from "./timeline.js";
import {
  addScene,
  addLayer,
  insertSegment,
  patchSegments,
  duplicateSegments,
} from "./commands.js";
import { useStudio } from "./use-studio.js";
import type { EditorReview } from "./review-ports.js";
import { importAsset, localAsset } from "./assets.js";
import { stored, persist } from "./storage.js";
import {
  projectArchive,
  importArchive,
  download,
  remapTeamAssets,
} from "./archive.js";
import type { StudioTransport } from "./transport.js";
import { legacyTransportCapabilities } from "./transport.js";
import { PromeoBrand } from "./brand.js";
import { mediaOperations, type EditorExportOptions, type EditorServices, type MediaOperation, type MediaRange, type MediaTask, type MediaTaskInput, type StudioHost } from "@prompthon/video-studio-core";
import {
  addAdjustment, deleteClips, expandCompound, formatTimecode, freezeAt, mergeClips, parseTimecode,
  patchStudio, putTransition, removeDanglingTransitions, rippleTrim, selectedClips, setLinked, splitAt,
  toggleAudio, transitionLimit, transitionPair,
} from "./studio-commands.js";
import { copyClips, pasteClips } from "./clip-clipboard.js";
import { AdvancedInspector } from "./advanced-inspector.js";
import { CurvePanel } from "./curve-panel.js";
import { StudioShelves, effectsFromLook } from "./studio-library.js";
import { MediaPanel, MediaResolveContext, Voiceover, mediaLabels } from "./media-panel.js";
import { ExportOptions, PanelDivider, TimecodeField, WorkbenchSettings, isTimelineShortcut, keyChord, useWorkbench, editorShortcuts } from "./workbench.js";
import { serializeSrt } from "./captions.js";
import { usePreviewProxies } from "./proxies.js";
import { SoundLibrary } from "./sound-library.js";
import { CanvasGuides } from "./canvas-guides.js";
import { replaceAssetRefs } from "@prompthon/video-studio-core";
import { HostTransport } from "./host.js";
import { LocalAssets } from "./local-assets.js";
import {
  I18nProvider,
  LocaleSwitcher,
  useI18n,
  type LocaleProps,
} from "./i18n.js";
const jobRunning = (job: { status?: string } | null) => job && ["queued", "rendering"].includes(job.status ?? "");

export interface VideoEditorProps extends LocaleProps {
  interactiveStops?: boolean;
  host?: StudioHost;
  initial: VideoDocument;
  transport?: StudioTransport;
  registry?: RendererRegistry;
  teamName?: string;
  onHome?: () => void;
  localExportBase?: string;
  editorServices?: EditorServices;
  workspaceNavigation?: (save: () => Promise<boolean>, context: { selected: string[]; frame: number }) => React.ReactNode;
  workspaceSettings?: React.ReactNode;
  review?: EditorReview;
}
export function VideoEditor(props: VideoEditorProps) {
  return (
    <I18nProvider
      locale={props.locale}
      defaultLocale={props.defaultLocale}
      onLocaleChange={props.onLocaleChange}
    >
      <VideoEditorContent {...props} />
    </I18nProvider>
  );
}
function VideoEditorContent({
  initial,
  interactiveStops = false,
  transport: legacyTransport,
  host,
  registry,
  teamName,
  onHome,
  localExportBase = "",
  editorServices,
  workspaceNavigation,
  workspaceSettings,
  review,
}: VideoEditorProps) {
  const transport = useMemo(
    () => (host ? new HostTransport(host, initial.projectId) : legacyTransport),
    [host, legacyTransport, initial.projectId],
  );
  const capabilities =
    host?.capabilities ?? legacyTransportCapabilities(legacyTransport);
  const { t: tr } = useI18n();
  const studio = useStudio(initial, transport),
    document = review?.comparison?.document ?? studio.document,
    p = projectData(document.graph),
    [panel, setPanel] = useState("media"),
    [selected, setSelected] = useState<string[]>([]),
    [targetLayerId, setTargetLayerId] = useState(""),
    [sceneId, setSceneId] = useState(
      () => scenes(initial.graph)[0]?.issue.id ?? "",
    ),
    [frame, setFrame] = useState(0),
    [playing, setPlaying] = useState(false),
    [dialog, setDialog] = useState(""),
    [source, setSource] = useState(""),
    [assets, setAssets] = useState<Array<{ asset: AssetRef; url?: string }>>(
      [],
    ),
    [urls, setUrls] = useState<Record<string, string>>({}),
    [assetError, setAssetError] = useState(""),
    [history, setHistory] = useState<
      Array<{ revision: number; actorId: string; createdAt: string }>
    >([]),
    [publication, setPublication] = useState<Publication>(
      studio.snapshot.publication,
    ),
    [busy, setBusy] = useState(""),
    [job, setJob] = useState<any>(null),
    [canvasScale, setCanvasScale] = useState(0),
    [ghost, setGhost] = useState<Partial<SegmentData> | null>(null),
    player = useRef<PlayerRef>(null),
    canvas = useRef<HTMLDivElement>(null),
    projectInput = useRef<HTMLInputElement>(null),
    alive = useRef(true),
    retryFiles = useRef<File[]>([]),
    retryProject = useRef<File | null>(null);
  const [tool, setTool] = useState<TimelineTool>("select");
  const [audition, setAudition] = useState<string | null>(null);
  const [sourceMedia, setSourceMedia] = useState<{ asset: AssetRef; url: string } | null>(null);
  const sourceRequest = useRef(0);
  const [voiceFrame, setVoiceFrame] = useState(0);
  const [canvasTool, setCanvasTool] = useState<"transform" | "crop" | "mask">("transform");
  const [guides, setGuides] = useState<{ x?: boolean; y?: boolean }>({});
  const [lastExport, setLastExport] = useState<EditorExportOptions>();
  const [settingsPage, setSettingsPage] = useState<"appearance" | "shortcuts" | "models" | "workspace">("appearance");
  const [mediaRequest, setMediaRequest] = useState<{
    operation: MediaOperation; position: number; id?: string; original?: string; range?: MediaRange;
    parameters?: Partial<MediaTaskInput>; frames?: number; binOnly?: boolean;
  }>();
  const surface = useRef<HTMLDivElement>(null);
  const action = useRef<(command: TimelineCommand, ids?: string[]) => void>(() => {});
  const rootScope = host?.scope ?? transport?.identity ?? "draft";
  const [view, setView] = useWorkbench(rootScope);
  const snap = view.snap;
  const setSnap = (value: boolean) => setView(current => ({ ...current, snap: value }));
  const advanced = !!editorServices;
  const [compactPanel, setCompactPanel] = useState<"library" | "inspector" | "preview">("preview");
  const [reviewTab, setReviewTab] = useState(false);
  const [mediaRefresh, setMediaRefresh] = useState(0);
  const total = useMemo(() => duration(document.graph), [document.graph]),
    all = useMemo(() => segments(document.graph), [document.graph]),
    active = all.find((s) => s.issue.id === selected[0]),
    assetKey = renderingAssets(document.graph)
      .map((a) => `${a.id}@${a.version}`)
      .sort()
      .join("|"),
    assetScope = transport
      ? `${transport.identity}:${transport.teamId}`
      : `local:${initial.projectId}`;
  const edit = (next: VideoDocument) => !review?.comparison && studio.edit(removeDanglingTransitions(next));
  const markerTimeline = useMemo(() => resolveInteractionMarkers(document.graph), [document.graph]);
  const report = (error: unknown) => studio.setError(error instanceof Error ? error.message : String(error));
  const run = (operation: () => void) => { try { operation(); } catch (error) { report(error); } };
  const resolveMedia = useCallback(async (asset: AssetRef) =>
    transport ? (await transport.assetAccess(asset)).url : localAsset(asset), [transport]);
  const openSettings = (page: typeof settingsPage = "appearance") => { setSettingsPage(page); setDialog("settings"); };

  useEffect(() => {
    void stored<any>(`export:${assetScope}:${initial.projectId}`).then(
      (value) => {
        if (value?.id) setJob(value);
      },
    );
  }, [assetScope, initial.projectId]);
  useEffect(() => {
    if (job) void persist(`export:${assetScope}:${initial.projectId}`, job);
  }, [job, assetScope, initial.projectId]);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    const ref = player.current;
    if (!ref) return;
    const update = ({ detail }: any) => setFrame(detail.frame),
      play = () => setPlaying(true),
      pause = () => setPlaying(false);
    ref.addEventListener("frameupdate", update);
    ref.addEventListener("play", play);
    ref.addEventListener("pause", pause);
    return () => {
      ref.removeEventListener("frameupdate", update);
      ref.removeEventListener("play", play);
      ref.removeEventListener("pause", pause);
    };
  }, [studio.ready, assetError, assetKey, urls, sourceMedia]);
  useEffect(() => {
    if (review?.loop && playing && frame >= Math.min(review.loop.end, duration(document.graph) - 1))
      player.current?.seekTo(review.loop.start);
  }, [frame, playing, document, review?.loop]);
  const lastComparison = useRef<EditorReview["comparison"]>(undefined);
  const pendingSeek = useRef<number | null>(null);
  useEffect(() => {
    const current = review?.comparison ?? undefined;
    if (lastComparison.current !== current) {
      pendingSeek.current = current?.frame ?? review?.returnFrame?.(
        lastComparison.current!.document, studio.document, frame,
      ) ?? frame;
      lastComparison.current = current;
      ++sourceRequest.current;
      setSourceMedia(null);
    }
    if (pendingSeek.current !== null && player.current && !sourceMedia) {
      const target = Math.max(0, Math.min(total - 1, pendingSeek.current));
      player.current.seekTo(target);
      setFrame(target);
      pendingSeek.current = null;
    }
  }, [review?.comparison, urls, sourceMedia, total]);
  useEffect(() => {
    if (!scenes(document.graph).some((s) => s.issue.id === sceneId))
      setSceneId(scenes(document.graph)[0]?.issue.id ?? "");
    setSelected((prev) =>
      prev.filter((key) => document.graph.issues.some((i) => i.id === key)),
    );
  }, [document, sceneId]);
  useEffect(() => {
    let active = true;
    let localUrls: string[] = [];
    const resolve = async () => {
      try {
        const required = renderingAssets(document.graph),
          next: Record<string, string> = {};
        let nextAsset = 0;
        await Promise.all(
          Array.from({ length: Math.min(4, required.length) }, async () => {
            while (nextAsset < required.length) {
              const asset = required[nextAsset++]!;
              const url = transport
                ? (await transport.assetAccess(asset)).url
                : await localAsset(asset);
              next[`${asset.id}@${asset.version}`] = url;
              if (!transport) localUrls.push(url);
            }
          }),
        );
        if (active) {
          setUrls(next);
          setAssetError("");
        }
      } catch (e) {
        if (active) setAssetError((e as Error).message);
      }
    };
    void resolve();
    const timer = setInterval(() => void resolve(), 240000);
    return () => {
      active = false;
      clearInterval(timer);
      localUrls.forEach((u) => URL.revokeObjectURL(u));
    };
  }, [assetKey, transport, mediaRefresh]);
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const list = transport
          ? (await transport.assets()).items.filter(
              (item) =>
                !["source", "renderer", "template", "publication"].includes(
                  item.category,
                ),
            )
          : ((await stored<Array<{ asset: AssetRef }>>(
              `library:${assetScope}`,
            )) ?? []);
        if (!active) return;
        const mergeLibrary = (
          entries: Array<{ asset: AssetRef; url?: string }>,
        ) =>
          setAssets((current) => [
            ...new Map(
              [...current, ...entries].map((item) => [
                `${item.asset.id}@${item.asset.version}`,
                item,
              ]),
            ).values(),
          ]);
        mergeLibrary(list.map(({ asset }) => ({ asset })));
        const result = [];
        for (const { asset } of list) {
          if (!active) return;
          let url: string | undefined;
          if (asset.mimeType.startsWith("image/"))
            url = transport
              ? (await transport.assetAccess(asset)).url
              : await localAsset(asset);
          result.push({ asset, url });
        }
        if (active) mergeLibrary(result);
      } catch (e) {
        studio.setError((e as Error).message);
      }
    })();
    return () => {
      active = false;
    };
  }, [assetScope, transport]);
  const previewAssets = useMemo(() => renderingAssets(document.graph), [document.graph]);
  const proxies = usePreviewProxies(editorServices?.media, initial.projectId, previewAssets, view.quality);
  const resolver = useCallback(
    (a: AssetRef) => (view.quality !== "full" ? proxies.urls[`${a.id}@${a.version}`] : undefined) ?? urls[`${a.id}@${a.version}`] ?? "",
    [urls, proxies.urls, view.quality],
  );
  const seek = (f: number) => {
    ++sourceRequest.current;
    if (sourceMedia) setSourceMedia(null);
    const value = Math.max(0, Math.min(total - 1, Math.round(f)));
    if (interactiveStops && markerTimeline.stops.length) player.current?.pause();
    player.current?.seekTo(value);
    setFrame(value);
  };
  useEffect(() => {
    if (studio.revoked) player.current?.pause();
  }, [studio.revoked]);
  const previewAsset = async (asset: AssetRef) => {
    if (!/^(video|image|audio)\//.test(asset.mimeType)) return;
    if (review?.comparison) return;
    const request = ++sourceRequest.current;
    player.current?.pause();
    try {
      const url = await resolveMedia(asset);
      if (alive.current && request === sourceRequest.current) setSourceMedia({ asset, url });
    } catch (error) { if (request === sourceRequest.current) report(error); }
  };
  useEffect(() => { if (!sourceMedia && player.current) player.current.seekTo(frame); }, [sourceMedia]);
  const place = (source: VideoDocument, requested: string | undefined, position: number, fresh?: boolean) => {
    const list = scenes(source.graph);
    const currentScene = list.find(s => s.issue.id === sceneId && position >= s.startFrame && position < s.endFrame)
      ?? [...list].reverse().find(s => position >= s.startFrame) ?? list[0];
    const target = requested ?? (!fresh ? active?.layer.id ?? targetLayerId : "");
    let layer = source.graph.issues.find(i => i.id === target && i.kind === VIDEO_KINDS.layer);
    if (layer && nodeData<LayerData>(layer).locked) {
      if (requested) throw new Error("Unlock the selected track first.");
      layer = undefined;
    }
    if (layer && !requested && ![currentScene?.issue.id, source.graph.rootIssueId].includes(parentId(source.graph, layer.id) ?? "")) layer = undefined;
    if (!layer) {
      const action = addLayer(source, currentScene?.issue.id ?? null);
      source = action.document;
      layer = action.issue;
    }
    return { source, layer, origin: list.find(s => s.issue.id === parentId(source.graph, layer.id))?.startFrame ?? 0 };
  };
  const attach = (type: SegmentData["type"], patch: Partial<SegmentData>, position = frame, requested?: string, fresh?: boolean) => {
    const staged = place(studio.latest(), requested, position, fresh);
    const data = {
      ...defaultSegment(type, p.fps), durationInFrames: Math.max(1, Math.round(p.fps * 5)),
      startFrame: Math.max(0, position - staged.origin), ...patch,
    };
    let layerId = staged.layer.id;
    let result = insertSegment(staged.source, layerId, data);
    if (!requested && findLayerPlacementConflict(result.document.graph, staged.source.graph)) {
      const parent = parentId(staged.source.graph, layerId);
      const layer = addLayer(staged.source, parent === staged.source.graph.rootIssueId ? null : parent ?? null);
      layerId = layer.issue.id;
      result = insertSegment(layer.document, layerId, data);
    }
    if (!edit(result.document)) return;
    ++sourceRequest.current;
    setSourceMedia(null);
    setTargetLayerId(layerId);
    setSelected([result.issue.id]);
    return result.issue.id;
  };
  const insert = (type: SegmentData["type"], patch: Partial<SegmentData> = {}) => run(() => { attach(type, patch); });
  const assetType = (asset: AssetRef): SegmentData["type"] =>
    asset.mimeType.startsWith("video/") ? "video" : asset.mimeType.startsWith("audio/") ? "audio" :
    asset.mimeType === "application/json" ? "lottie" : "image";
  const assetData = (asset: AssetRef): Partial<SegmentData> => ({
    asset, name: asset.name, x: 0, y: 0, width: p.width, height: p.height,
    durationInFrames: Math.max(1, Math.round((asset.durationSeconds ?? 5) * p.fps)),
  });
  const storeAsset = async (file: File, category?: string) => {
    const asset = transport ? await transport.upload(file, category) : await importAsset(file, transport);
    setAssets(current => [...new Map([...current, { asset }].map(a => [`${a.asset.id}@${a.asset.version}`, a])).values()]);
    if (!transport) {
      const key = `library:${assetScope}`;
      const current = await stored<Array<{ asset: AssetRef }>>(key) ?? [];
      await persist(key, [...new Map([...current, { asset }].map(a => [`${a.asset.id}@${a.asset.version}`, a])).values()]);
    }
    return asset;
  };
  const mediaSignature = (data: SegmentData) => JSON.stringify([
    data.type, data.asset?.id, data.asset?.version, data.sourceStartSeconds, data.durationInFrames, data.speed, data.freeze, studioClip(data).media,
  ]);
  const startMedia = (operation: MediaOperation, ids = selected, parameters?: Partial<MediaTaskInput>) => {
    if (!editorServices) throw new Error("This tool needs the local Studio.");
    const position = frame;
    if (operation === "speech") {
      setMediaRequest({ operation, position: active?.data.type === "text" ? active.startFrame : position,
        parameters: { text: active?.data.type === "text" ? active.data.text : "", ...parameters } });
    } else {
      const target = selectedClips(studio.latest(), ids)[0];
      if (!target?.data.asset || !supportsStudioClip(target.data) || target.layerData.locked)
        throw new Error("Select a media clip on an unlocked track.");
      const d = target.data, profile = studioClip(d), original = d.asset!;
      const source = profile.media && d.rendererAssets?.processed;
      const previous = profile.media?.recipe === operation ? profile.media.parameters : undefined;
      const reedit = previous && d.rendererAssets?.processedInput;
      const working = operation === "retime" ? original : reedit || source || original;
      const sourceStart = operation === "retime" ? d.sourceStartSeconds : reedit ?
        Number(previous.sourceStart ?? 0) : source ? profile.media!.offset : d.sourceStartSeconds;
      const sourceDuration = operation === "retime"
        ? Math.min(600, Math.max(1 / p.fps, (original.durationSeconds ?? d.durationInFrames / p.fps * 4) - sourceStart))
        : reedit ? Number(previous.sourceDuration ?? d.durationInFrames / p.fps)
        : source ? d.durationInFrames / p.fps : d.durationInFrames / p.fps * d.speed;
      setMediaRequest({ operation, position: target.startFrame, id: target.issue.id, original: mediaSignature(d),
        range: { asset: working, sourceStart, sourceDuration: Math.max(0.001, sourceDuration), fps: p.fps, still: d.type === "image" },
        parameters: { ...(previous as Partial<MediaTaskInput> | undefined), ...parameters }, frames: d.durationInFrames });
    }
    player.current?.pause();
    setDialog("media-task");
  };
  const useAsset = (asset: AssetRef, position = frame, layer?: string) => run(() => {
    if (asset.mimeType.startsWith("font/")) {
      if (selected.length) edit(patchSegments(studio.latest(), selected, { fontAsset: asset, fontFamily: `asset-${asset.id}` }));
      return;
    }
    if (asset.mimeType === "application/x-cube-lut") { startMedia("lut", selected, { lut: asset }); return; }
    if (advanced && /\.(mkv|avi|mpg|mpeg|ts|m2ts|mts|flv|wmv)$/i.test(asset.name)) {
      setMediaRequest({ operation: "transcode", position,
        range: { asset, sourceStart: 0, sourceDuration: asset.durationSeconds ?? 86400, fps: p.fps } });
      setDialog("media-task");
      return;
    }
    attach(assetType(asset), assetData(asset), position, layer);
  });
  const upload = async (files: FileList | File[], target?: { frame: number; layer: string }) => {
    const values = Array.from(files);
    retryFiles.current = values;
    setBusy("导入素材…");
    try {
      const imported: AssetRef[] = [];
      for (const file of values) imported.push(await storeAsset(file));
      if (target && imported.length === 1) useAsset(imported[0]!, target.frame, target.layer);
      else if (target && imported.length > 1) {
        const staged = place(studio.latest(), target.layer, target.frame);
        let next = staged.source;
        let cursor = Math.max(0, target.frame - staged.origin);
        const newSelected: string[] = [];
        for (const asset of imported.filter(a => /^(video|audio|image)\//.test(a.mimeType) && !/\.(mkv|avi|mpg|mpeg|ts|m2ts|mts|flv|wmv)$/i.test(a.name))) {
          const data = { ...defaultSegment(assetType(asset), p.fps), ...assetData(asset), startFrame: cursor };
          const inserted = insertSegment(next, staged.layer.id, data);
          next = inserted.document;
          newSelected.push(inserted.issue.id);
          cursor += data.durationInFrames;
        }
        if (newSelected.length && edit(next)) setSelected(newSelected);
      }
      retryFiles.current = [];
    } catch (e) { report(e); }
    finally { setBusy(""); }
  };
  const newLayer = (global = false) => {
    if (review?.comparison) return;
    const added = addLayer(studio.latest(), global ? null : sceneId || null);
    edit(added.document);
    setTargetLayerId(added.issue.id);
    setSelected([]);
  };
  const applyMedia = (job: MediaTask, input: MediaTaskInput) => run(() => {
    if (!mediaRequest) return;
    const current = studio.latest();
    const target = mediaRequest.id ? selectedClips(current, [mediaRequest.id])[0] : undefined;
    const a = job.asset;
    if (a) setAssets(values => [...new Map([...values, { asset: a }].map(row => [`${row.asset.id}@${row.asset.version}`, row])).values()]);
    if (mediaRequest.id && (!target || target.layerData.locked || mediaSignature(target.data) !== mediaRequest.original)) {
      throw new Error("The clip changed during processing. Apply the new media from the library.");
    }
    if (job.cues?.length && target) {
      const frames = target.data.durationInFrames;
      const ratio = frames / Math.max(1, (input.range?.sourceDuration ?? frames / p.fps) * p.fps);
      const cues = Object.fromEntries(job.cues.map(c => {
        const startFrame = Math.min(frames - 1, Math.max(0, Math.round(c.startFrame * ratio)));
        const endFrame = Math.min(frames, Math.max(startFrame + 1, Math.round(c.endFrame * ratio)));
        const words = Object.fromEntries(Object.entries(c.words ?? {}).flatMap(([id, word]) => {
          const start = Math.max(startFrame, Math.min(endFrame - 1, Math.round(word.startFrame * ratio)));
          const end = Math.min(endFrame, Math.max(start + 1, Math.round(word.endFrame * ratio)));
          return end > start ? [[id, { ...word, startFrame: start, endFrame: end }]] : [];
        }));
        return [c.id, { ...c, startFrame, endFrame, words }];
      }));
      attach("caption", { durationInFrames: frames, cues, name: tr("Captions"), captionStyle: "highlight" }, target.startFrame, undefined, true);
    } else if (a && input.operation === "extract-audio") {
      void resolveMedia(a).then(async url => {
        const response = await fetch(url);
        if (!response.ok) throw new Error("The processed audio is unavailable.");
        download(await response.blob(), a.name);
      }).catch(report);
    } else if (a && (input.operation === "speech" || input.operation === "transcode")) {
      if (!mediaRequest.binOnly)
        attach(assetType(a), assetData(a), mediaRequest.position, undefined, input.operation === "speech");
    } else if (a && target) {
      const d = target.data;
      const { requestId: _id, range: _range, sample: _sample, lut: _lut, ...parameters } = input;
      const next = updateStudioClip({ ...d, freeze: false, loop: false,
        rendererAssets: { ...d.rendererAssets, processed: a, processedInput: input.range!.asset, ...(input.lut ? { lut: input.lut } : {}) },
      }, { media: {
        offset: 0, fps: p.fps, frames: Math.max(1, Math.round((a.durationSeconds ?? d.durationInFrames / p.fps) * p.fps)),
        recipe: input.operation, parameters: JSON.parse(JSON.stringify({
          ...parameters, sourceStart: input.range?.sourceStart, sourceDuration: input.range?.sourceDuration,
        })) as Record<string, Json>,
      } });
      edit(patchSegments(current, [target.issue.id], next));
    }
    setDialog("");
    setMediaRequest(undefined);
  });
  const addLook = (name?: string, location = frame) => run(() => {
    const added = addAdjustment(studio.latest(), sceneId, location, name ? effectsFromLook(name) : []);
    edit(added.document); setSelected([added.issue.id]); setAudition(null);
  });
  const applyLook = (name: string, ids = selected) => run(() => {
    if (panel === "filters" || !ids.length) { addLook(name); return; }
    edit(patchStudio(studio.latest(), ids, d => ({ effects: [...(studioClip(d).effects ?? []), ...effectsFromLook(name)].slice(0, 32) })));
    setAudition(null);
  });
  const addTransition = (kind: NonNullable<StudioClip["transition"]>["kind"], ids = selected) => run(() => {
    const result = putTransition(studio.latest(), ids, kind);
    edit(result.document); setSelected([result.issueId]);
  });
  const placeDrop = (transfer: DataTransfer, position: number, layer: string) => run(() => {
    if (review?.comparison) return;
    if (transfer.files.length) { void upload(Array.from(transfer.files), { frame: position, layer }); return; }
    const assetKey = transfer.getData("application/x-prompthon-asset");
    const asset = assets.find(a => `${a.asset.id}@${a.asset.version}` === assetKey)?.asset;
    if (asset) { useAsset(asset, position, layer); return; }
    const transition = transfer.getData("application/x-prompthon-transition") as typeof clipTransitionKinds[number];
    const lane = all.filter(c => c.layer.id === layer && ["video", "image"].includes(c.data.type));
    if (advanced && clipTransitionKinds.includes(transition)) {
      const pairs = lane.flatMap(a => lane.filter(b => a.endFrame === b.startFrame).map(b => [a,b] as const)).sort((a,b) => Math.abs(a[1].startFrame-position) - Math.abs(b[1].startFrame-position));
      if (!pairs[0]) throw new Error("Drop on a cut between two adjacent visual clips.");
      addTransition(transition, pairs[0].map(c => c.issue.id)); return;
    }
    const look = transfer.getData("application/x-prompthon-look");
    if (advanced && look) { addLook(look, position); return; }
    const effect = transfer.getData("application/x-prompthon-effect");
    if (advanced && effect) {
      const clip = lane.find(c => c.startFrame <= position && position < c.endFrame);
      if (clip) {
        edit(patchStudio(studio.latest(), [clip.issue.id], d => ({ effects: [...(studioClip(d).effects ?? []), ...effectsFromLook(effect)].slice(0, 32) })));
        setSelected([clip.issue.id]);
      }
    }
  });
  const onCommand = (command: TimelineCommand, ids = selected) => run(() => {
    if (review?.comparison) return;
    const original = studio.latest();
    const clips = selectedClips(original, ids);
    const first = clips[0];
    const simple = (values: Partial<SegmentData>) => edit(patchSegments(original, ids, values));
    switch (command) {
      case "copy": case "cut":
        if (command === "cut" && clips.some(c => c.layerData.locked)) throw new Error("Unlock the selected track first.");
        if (copyClips(original, ids, rootScope, p.fps, resolveMedia) && command === "cut") {
          edit(deleteClips(original, ids)); setSelected([]);
        }
        break;
      case "paste": {
        const position = frame, layer = targetLayerId;
        setBusy("Copying clips…");
        void pasteClips(rootScope, initial.projectId, p.fps, storeAsset).then(list => {
          if (!alive.current) return;
          let next = studio.latest();
          const keys: string[] = [];
          for (const item of list) {
            const request = layer || item.layer;
            const location = place(next, request, position + item.frame);
            const result = insertSegment(location.source, location.layer.id, {
              ...item.data, startFrame: Math.max(0, position + item.frame - location.origin),
            });
            next = result.document; keys.push(result.issue.id);
          }
          if (keys.length && edit(next)) setSelected(keys);
        }).catch(report).finally(() => setBusy(""));
        break;
      }
      case "duplicate": {
        const result = duplicateSegments(original, ids);
        if (edit(result.document)) setSelected(result.selected);
        break;
      }
      case "split": edit(splitAt(original, ids, frame)); break;
      case "trim-left": case "trim-right": edit(rippleTrim(original, ids, frame, command === "trim-left" ? "start" : "end")); break;
      case "delete": case "ripple-delete": edit(deleteClips(original, ids, command === "ripple-delete")); setSelected([]); break;
      case "link": case "unlink": edit(setLinked(original, ids, command === "link")); break;
      case "freeze": edit(freezeAt(original, ids, frame)); break;
      case "fit": case "fill": simple({ x: 0, y: 0, width: p.width, height: p.height, fit: command === "fit" ? "contain" : "cover" }); break;
      case "rotate": edit(clips.reduce((d, c) => patchSegments(d, [c.issue.id], { rotation: (c.data.rotation + 90) % 360 }), original)); break;
      case "mirror": if (advanced) edit(patchStudio(original, ids, d => ({ flipX: studioClip(d).flipX ? undefined : true }))); break;
      case "mute": edit(clips.reduce((next, c) => patchSegments(next, [c.issue.id],
        advanced && supportsStudioClip(c.data) ? updateStudioClip({
          ...c.data, volume: c.data.volume ? 0 : studioClip(c.data).gainBeforeMute ?? 1,
        }, { gainBeforeMute: c.data.volume || undefined }) : { volume: c.data.volume ? 0 : 1 }), original)); break;
      case "detach": if (advanced && first) edit(toggleAudio(original, first.issue.id)); break;
      case "reverse": case "captions": case "extract-audio": startMedia(command, ids); break;
      case "merge": {
        if (!advanced) break;
        const value = mergeClips(original, ids); edit(value.document); setSelected([value.issue.id]); break;
      }
      case "expand": {
        if (!first) break;
        const value = expandCompound(original, first.issue.id); edit(value.document); setSelected(value.selected); break;
      }
    }
  });
  action.current = onCommand;
  const setKey = (property: string, value: number) => run(() => {
    if (!active || active.layerData.locked) return;
    const at = Math.max(0, Math.min(active.data.durationInFrames - 1, frame - active.startFrame));
    const keys = active.data.keyframes[property] ?? {};
    const existing = Object.values(keys).find(key => key.frame === at)?.id ?? id();
    edit(patchSegments(studio.latest(), [active.issue.id], { keyframes: {
      ...active.data.keyframes, [property]: { ...keys, [existing]: { id: existing, frame: at, value, ease: "smooth" } },
    } }));
  });
  const goCut = (direction: -1 | 1) => {
    const cuts = [0, total - 1, ...all.flatMap(c => [c.startFrame, c.endFrame])].filter(f => direction < 0 ? f < frame : f > frame);
    seek(cuts.length ? (direction < 0 ? Math.max(...cuts) : Math.min(...cuts)) : frame);
  };
  useEffect(() => {
    const listener = (e: KeyboardEvent) => {
      const root = surface.current;
      if (!root || !root.contains(window.document.activeElement) || e.defaultPrevented ||
          e.target instanceof HTMLElement && e.target.closest("input,textarea,select,[contenteditable], [role=separator]")) return;
      if (dialog) { if (e.key === "Escape") setDialog(""); return; }
      if (e.target instanceof HTMLButtonElement && (e.code === "Space" || e.key === "Enter")) return;
      if (e.code === "Space") { e.preventDefault(); player.current?.toggle(); return; }
      const chord = keyChord(e);
      const command = editorShortcuts.find(k => view.shortcuts[k] === chord) ??
        (chord === "s" ? "split" : chord === "backspace" ? "delete" : undefined);
      if (review?.comparison && command) return;
      if (review && !review.comparison && chord === view.shortcuts["review-mark"]) {
        e.preventDefault();
        if (!e.repeat) review.add({ start: player.current?.getCurrentFrame() ?? frame });
        return;
      }
      if (command) {
        e.preventDefault();
        if (isTimelineShortcut(command)) action.current(command);
        else if (command === "undo") void studio.undo();
        else if (command === "redo") void studio.redo();
        else if (command === "save") {
          if (review?.checkpoint) review.checkpoint(studio.save);
          else void studio.save();
        }
        else if (command === "export") setDialog("export-setup");
        else if (command === "snap") setSnap(!snap);
        else if (command === "skim") setView(v => ({ ...v, skim: !v.skim }));
        else if (["select", "razor", "hand"].includes(command)) setTool(command as TimelineTool);
        return;
      }
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") { e.preventDefault(); seek(frame + (e.key === "ArrowLeft" ? -1 : 1)); }
      if (e.key === "ArrowUp" || e.key === "ArrowDown") { e.preventDefault(); goCut(e.key === "ArrowUp" ? -1 : 1); }
      if (e.key === "Escape") { setSelected([]); setAudition(null); }
    };
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  });
  const showHistory = async () => {
    setDialog("history");
    try {
      if (transport) setHistory((await transport.history()).items);
    } catch (e) {
      studio.setError((e as Error).message);
    }
  };
  const canvasDrag = (
    event: React.PointerEvent,
    mode: "move" | "resize" | "rotate",
  ) => {
    if (!active || active.layerData.locked) return;
    event.preventDefault();
    event.stopPropagation();
    const start = { x: event.clientX, y: event.clientY },
      rect = canvas.current!.getBoundingClientRect(),
      scale = p.width / rect.width,
      data = active.data,
      center = { x: rect.left + (data.x + data.width / 2) / scale, y: rect.top + (data.y + data.height / 2) / scale },
      angle = (clientX: number, clientY: number) => Math.atan2(clientY - center.y, clientX - center.x) * 180 / Math.PI;
    let patch: Partial<SegmentData> = {};
    const move = (e: PointerEvent) => {
      const dx = (e.clientX - start.x) * scale, dy = (e.clientY - start.y) * scale;
      if (mode === "move") {
        let x = Math.round(data.x + dx), y = Math.round(data.y + dy);
        const centerX = (p.width - data.width) / 2, centerY = (p.height - data.height) / 2;
        const gx = e.shiftKey && Math.abs(x - centerX) < 12 * scale;
        const gy = e.shiftKey && Math.abs(y - centerY) < 12 * scale;
        if (gx) x = Math.round(centerX);
        if (gy) y = Math.round(centerY);
        setGuides({ x: gx, y: gy });
        patch = { x, y };
      } else if (mode === "resize") {
        const a = data.rotation * Math.PI / 180;
        const width = Math.max(1, Math.round(data.width + dx * Math.cos(a) + dy * Math.sin(a)));
        const height = e.shiftKey ? width * data.height / data.width
          : Math.max(1, Math.round(data.height - dx * Math.sin(a) + dy * Math.cos(a)));
        patch = { width, height };
      } else {
        const turn = Math.round(data.rotation + angle(e.clientX,e.clientY) - angle(start.x,start.y));
        patch = { rotation: e.shiftKey ? Math.round(turn/15)*15 : turn };
      }
      setGhost(patch);
    };
    const cleanup = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cleanup);
      setGhost(null);
      setGuides({});
    };
    const up = () => {
      cleanup();
      if (!Object.keys(patch).length) return;
      let next = document;
      for (const key of selected) {
        const clip = all.find((s) => s.issue.id === key);
        if (!clip) continue;
        const deltaX = (patch.x ?? active.data.x) - active.data.x,
          deltaY = (patch.y ?? active.data.y) - active.data.y;
        const own =
          mode === "move"
            ? { x: clip.data.x + deltaX, y: clip.data.y + deltaY }
            : mode === "resize"
              ? {
                  width:
                    (clip.data.width * (patch.width ?? active.data.width)) /
                    active.data.width,
                  height:
                    (clip.data.height * (patch.height ?? active.data.height)) /
                    active.data.height,
                }
              : {
                  rotation:
                    clip.data.rotation +
                    (patch.rotation ?? active.data.rotation) -
                    active.data.rotation,
                };
        next = patchSegments(next, [key], own);
      }
      edit(next);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up, { once: true });
    window.addEventListener("pointercancel", cleanup, { once: true });
  };
  const archive = async () => {
    setBusy("收集工程与素材…");
    try {
      if (review) {
        const bytes = referencedAssets(document.graph).map(asset => asset.size);
        if (bytes.some(size => size > 550 * 1024 * 1024) ||
            bytes.reduce((sum, size) => sum + size, 0) + JSON.stringify(document).length * 3 + 65536 > 600 * 1024 * 1024)
          throw new Error(tr("This project exceeds the portable archive limit. Keep it in its local project folder."));
      }
      download(
        await projectArchive(document, transport),
        `${p.name}.prompthon.zip`,
      );
    } catch (e) {
      studio.setError((e as Error).message);
    } finally {
      setBusy("");
    }
  };
  const importProject = async (file: File) => {
    retryProject.current = file;
    setBusy("导入工程…");
    try {
      let incoming = await importArchive(file, transport?.identity);
      if (transport)
        incoming = await remapTeamAssets(
          incoming,
          transport,
          transport.identity,
        );
      const oldRoot = incoming.graph.rootIssueId,
        newRoot = document.graph.rootIssueId;
      incoming.projectId = document.projectId;
      incoming.teamId = document.teamId;
      incoming.graph.applicationId = document.graph.applicationId;
      incoming.graph.rootIssueId = newRoot;
      incoming.graph.issues = incoming.graph.issues.map((i) =>
        i.id === oldRoot ? { ...i, id: newRoot, path: newRoot } : i,
      );
      incoming.graph.edges = incoming.graph.edges.map((e) => ({
        ...e,
        dependentId: e.dependentId === oldRoot ? newRoot : e.dependentId,
      }));
      if (!edit(incoming)) return;
      retryProject.current = null;
    } catch (e) {
      studio.setError((e as Error).message);
    } finally {
      setBusy("");
    }
  };
  const exportMp4 = async (options?: EditorExportOptions) => {
    setBusy("准备固定版本导出…");
    try {
      if (host?.exports) {
        if (!(await studio.save()))
          throw new Error("Save the project before exporting.");
        const saved = await host.projects.get(initial.projectId);
        setJob(options && editorServices
          ? await editorServices.export(initial.projectId, saved.document, options)
          : await host.exports.create(initial.projectId, saved.document));
        setLastExport(options);
        setDialog("export");
        return;
      }
      const zip = await projectArchive(document, transport),
        response = await fetch(`${localExportBase}/api/video-local/jobs`, {
          method: "POST",
          body: zip,
          headers: { "Content-Type": "application/zip" },
        }),
        result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "本地导出服务不可用");
      setJob(result);
      setDialog("export");
    } catch (e) {
      studio.setError((e as Error).message);
    } finally {
      setBusy("");
    }
  };
  useEffect(() => {
    if (
      !job ||
      (!["queued", "rendering"].includes(job.status) &&
        !["pending", "uploading"].includes(job.cloudStatus))
    )
      return;
    const timer = setInterval(async () => {
      try {
        if (host?.exports) {
          const result = await host.exports.get(job.id);
          if (alive.current) setJob(result);
          return;
        }
        const response = await fetch(
            `${localExportBase}/api/video-local/jobs/${job.id}`,
          ),
          result = await response.json();
        if (alive.current) setJob(result);
      } catch {}
    }, 1500);
    return () => clearInterval(timer);
  }, [job, localExportBase, host]);
  const selectedData = active ? { ...active.data, ...ghost } : null;
  const profile = active ? studioClip(active.data) : null;
  const pair = profile?.transition ? transitionPair(document, selected) : null;
  const updateActive = (patch: Partial<SegmentData>) => active && run(() =>
    edit(patchSegments(studio.latest(), [active.issue.id], patch)));
  const changeProfile = (patch: Partial<StudioClip>) => active && run(() =>
    edit(patchStudio(studio.latest(), [active.issue.id], () => patch)));
  const resetMedia = () => active && run(() => {
    const { processed: _processed, processedInput: _input, lut: _lut, ...other } = active.data.rendererAssets ?? {};
    updateActive(updateStudioClip({ ...active.data, rendererAssets: other }, { media: undefined }));
  });
  const curvePanel = active && <CurvePanel properties={active.data.keyframes} frames={active.data.durationInFrames}
    onChange={(property, keys) => updateActive({ keyframes: { ...active.data.keyframes, [property]: keys } })} />;
  const exportSetup = advanced ? () => setDialog("export-setup") : () => void exportMp4();
  const navigateHome = () => {
    if (!onHome) return;
    void studio.save().then(saved => { if (saved) onHome(); else report(new Error("Resolve the pending save before switching projects.")); }).catch(report);
  };
  const safeSave = async () => {
    if (studio.conflict || studio.revoked || !await studio.save()) {
      report(new Error("Resolve the pending save before switching projects."));
      return false;
    }
    return true;
  };
  const studioStyles = {
    "--vs-library-width": `${view.left}px`, "--vs-inspector-width": `${view.right}px`,
    "--vs-timeline-height": `${view.timeline}px`,
  } as React.CSSProperties;
  const desiredPanel = !["filters","effects","adjustments","transitions"].includes(panel);
  const sceneRange = all.filter(c => selected.includes(c.issue.id));
  const range: [number, number] | undefined = sceneRange.length
    ? [Math.min(...sceneRange.map(c => c.startFrame)), Math.max(...sceneRange.map(c => c.endFrame))] : undefined;
  const downloadCaptions = () => {
    const cues: Cue[] = all.filter(c => c.data.type === "caption" && c.layerData.visible).flatMap(c =>
      Object.values(c.data.cues).map(q => ({ ...q, startFrame: q.startFrame + c.startFrame, endFrame: q.endFrame + c.startFrame })));
    if (!cues.length) { report(new Error("Add captions before exporting SRT.")); return; }
    download(new Blob([serializeSrt(cues, p.fps)], { type: "text/plain" }), `${p.name}.srt`);
  };
  return (
    <div className={`vs-studio vs-workbench theme-${view.theme}`} ref={surface} tabIndex={-1}
      style={studioStyles} data-layout={view.side} data-library={view.library} data-inspector={view.inspector}
      data-compact={compactPanel} onPointerDown={e => {
        if (e.target instanceof HTMLElement && !e.target.closest("button,input,select,textarea,[tabindex],summary,video,audio"))
          surface.current?.focus({ preventScroll: true });
      }}>
      <header className="vs-header">
        <button className="vs-brand" onClick={navigateHome} title={tr("工程列表")}>
          <PromeoBrand />
        </button>
        <span className="vs-header-divider" />
        <div className="vs-project-name">
          <small>
            {teamName ??
              (host ? tr(host.label) : transport?.label) ??
              tr("本地工作区")}
          </small>
          <b>{p.name}</b>
        </div>
        <span className="vs-state">
          <Cloud size={13} />
          {tr(studio.status)}
        </span>
        <span className="vs-spacer" />
        <button
          title={tr("撤销")}
          disabled={!studio.canUndo}
          onClick={() => void studio.undo()}
        >
          <Undo2 size={16} />
        </button>
        <button
          title={tr("恢复")}
          disabled={!studio.canRedo}
          onClick={() => void studio.redo()}
        >
          <Redo2 size={16} />
        </button>
        <button
          onClick={() => {
            setSource(JSON.stringify(document, null, 2));
            setDialog("source");
          }}
        >
          <Code2 size={16} /> {tr("源码")}{" "}
        </button>
        <button onClick={() => setDialog("project")}>
          <FolderOpen size={16} /> {tr("工程")}{" "}
        </button>
        {capabilities.publication && (
          <button
            disabled={!studio.snapshot.capabilities.publish || studio.revoked}
            onClick={() => {
              setPublication(studio.snapshot.publication);
              setDialog("publish");
            }}
          >
            <Share2 size={16} /> {tr("发布")}{" "}
          </button>
        )}
        {capabilities.localPaths && host?.assets.importPath && (
          <button onClick={() => setDialog("local-files")}>
            {tr("Import local paths")}
          </button>
        )}
        <details className="vs-top-menu">
          <summary>{tr("File")}</summary><div>
            <button onClick={navigateHome} disabled={!onHome}>{tr("工程列表")}</button>
            <button onClick={() => void studio.save()}>{tr("Save")}</button>
            <button onClick={() => void archive()}>{tr("Editable ZIP")}</button>
            <button onClick={downloadCaptions}>{tr("Export captions (SRT)")}</button>
          </div>
        </details>
        <details className="vs-top-menu">
          <summary>{tr("Edit")}</summary><div>
            <button onClick={() => onCommand("cut")}>{tr("Cut")}</button>
            <button onClick={() => onCommand("copy")}>{tr("Copy")}</button>
            <button onClick={() => onCommand("paste")}>{tr("Paste")}</button>
            <button onClick={() => onCommand("split")}>{tr("Split at playhead")}</button>
          </div>
        </details>
        <details className="vs-top-menu">
          <summary>{tr("View")}</summary><div>
            <button onClick={() => setView(v => ({ ...v, library: !v.library }))}>{tr("Media library")}</button>
            <button onClick={() => setView(v => ({ ...v, inspector: !v.inspector }))}>{tr("Inspector")}</button>
            <button onClick={() => setView(v => ({ ...v, keyframes: !v.keyframes }))}>{tr("Keyframe panel")}</button>
            <button onClick={() => setView(v => ({ ...v, side: v.side === "normal" ? "swap" : "normal" }))}>{tr("Swap side panels")}</button>
          </div>
        </details>
        <button type="button" className="vs-icon" title={tr("设置")} aria-label={tr("设置")} onClick={() => openSettings()}><SettingsIcon size={17} /></button>
        <LocaleSwitcher />
        <button
          className="vs-primary"
          disabled={Boolean(busy)}
          onClick={exportSetup}
        >
          <Download size={15} /> {tr(advanced ? "Export" : "导出 MP4")}{" "}
        </button>
      </header>
      {workspaceNavigation?.(safeSave, { selected, frame })}
      <nav className="vs-compact-panel-tabs" aria-label={tr("Workspace panels")}>
        {(["library", "preview", "inspector"] as const).map(key => <button key={key}
          aria-pressed={compactPanel === key} onClick={() => {
            if (key === "library") setView(v => ({ ...v, library: true }));
            if (key === "inspector") setView(v => ({ ...v, inspector: true }));
            setCompactPanel(key);
          }}>{tr(key === "library" ? "Media library" : key === "inspector" ? "Inspector" : "Preview")}</button>)}
      </nav>
      <main className="vs-main">
        {view.library && <div className="vs-library-dock"><nav className="vs-rail">
          {panels.filter(([key]) => advanced || !["filters","effects","adjustments","transitions"].includes(key)).map(([key, label, Icon]) => (
            <button
              key={key}
              title={tr(label)}
              aria-label={tr("{panel} panel", { panel: tr(label) })}
              className={panel === key ? "active" : ""}
              onClick={() => { setPanel(key); setAudition(null); }}
            >
              <Icon size={19} />
              <span>{tr(label)}</span>
            </button>
          ))}
        </nav>
        {desiredPanel ? <Library
          panel={panel}
          document={document}
          sceneId={sceneId}
          onScene={(key) => {
            setSceneId(key);
            setTargetLayerId("");
            setSelected([]);
            seek(
              scenes(document.graph).find((s) => s.issue.id === key)!
                .startFrame,
            );
          }}
          onEdit={edit}
          onInsert={insert}
          assets={assets}
          onUpload={upload}
          onAsset={useAsset}
          onPreview={(asset) => void previewAsset(asset)}
          onVoiceover={advanced ? () => { setVoiceFrame(frame); player.current?.pause(); setDialog("voiceover"); } : undefined}
          onSpeech={advanced ? () => run(() => startMedia("speech")) : undefined}
          soundLibrary={editorServices?.audioLibrary && <SoundLibrary service={editorServices.audioLibrary}
            project={initial.projectId} assets={assets.map(row => row.asset)} onUse={(asset, kind) => {
              setAssets(values => [...new Map([...values, { asset }].map(row => [`${row.asset.id}@${row.asset.version}`, row])).values()]);
              if (kind === "voice") run(() => startMedia("speech", selected, { sample: asset, voice: "sample" }));
              else run(() => attach("audio", assetData(asset), frame, undefined, true));
            }} />}
          snap={snap}
          setSnap={setSnap}
          onHistory={() => void showHistory()}
          transportIdentity={assetScope}
          transport={transport}
        /> : <aside className="vs-library">
          <div className="vs-panel-title">{tr(panels.find(row => row[0] === panel)?.[1] ?? panel)}</div>
          <div className="vs-library-scroll"><StudioShelves key={panel}
            panel={panel as "filters" | "effects" | "adjustments" | "transitions"}
            audition={audition} onAudition={setAudition} onApply={applyLook} onTransition={addTransition}
            onAdjustment={() => addLook()} onProcess={kind => run(() => startMedia(kind))}
            onLut={file => void storeAsset(file, "lut").then(asset => startMedia("lut", selected, { lut: asset })).catch(report)}
            scope={rootScope} /></div>
        </aside>}
        <PanelDivider orientation="vertical" label={tr("Resize media library")} value={view.left} min={195} max={540}
          reversed={view.side === "swap"} onResize={left => setView(v => ({ ...v, left }))} />
        </div>}
        <section className="vs-center">
          <div className="vs-canvas-toolbar">
            <span className="vs-muted">
              {p.width} × {p.height} · {p.fps} {tr("FPS")}{" "}
            </span>
            {sourceMedia && <button onClick={() => seek(frame)}>{tr("Return to timeline")}</button>}
            {advanced && active && ["video","image","shape","text","lottie"].includes(active.data.type) &&
              <select aria-label={tr("Canvas tool")} value={canvasTool === "mask" && !profile?.masks?.length ? "transform" : canvasTool}
                onChange={e => setCanvasTool(e.target.value as typeof canvasTool)}>
                <option value="transform">{tr("Transform")}</option><option value="crop">{tr("Crop")}</option>
                <option value="mask" disabled={!profile?.masks?.length}>{tr("Mask")}</option>
              </select>}
            {audition && <button onClick={() => setAudition(null)}>{tr("Clear preview")} · {tr(audition)}</button>}
            <span className="vs-spacer" />
            <select
              aria-label={tr("目标图层")}
              value={active?.layer.id ?? targetLayerId}
              onChange={(e) => {
                setTargetLayerId(e.target.value);
                setSelected([]);
              }}
            >
              <option value="">{tr("自动新建图层")}</option>
              {document.graph.issues
                .filter(
                  (i) =>
                    i.kind === VIDEO_KINDS.layer &&
                    [sceneId, document.graph.rootIssueId].includes(
                      parentId(document.graph, i.id) ?? "",
                    ),
                )
                .map((i) => (
                  <option key={i.id} value={i.id}>
                    {tr(
                      parentId(document.graph, i.id) ===
                        document.graph.rootIssueId
                        ? "◎ 全片 · "
                        : "",
                    )}
                    {nodeData<LayerData>(i).name}
                  </option>
                ))}
            </select>
            <button
              onClick={() => {
                const result = addScene(document);
                edit(result.document);
                setSceneId(parentId(result.document.graph, result.issue.id)!);
                setSelected([]);
              }}
            >
              <Plus size={14} /> {tr("场景")}{" "}
            </button>
            {advanced && <select aria-label={tr("Preview quality")} value={view.quality}
              onChange={e => setView(current => ({ ...current, quality: e.target.value as typeof view.quality }))}>
              <option value="full">{tr("Full quality")}</option><option value="half">{tr("Half quality")}</option>
              <option value="quarter">{tr("Quarter quality")}</option>
            </select>}
            {proxies.active && <span role="status" className="vs-muted">{tr("Preparing proxies…")}</span>}
            {proxies.error && <span title={proxies.error} className="vs-muted">{tr("Using original media")}</span>}
            <select
              title={tr("画布缩放")}
              value={canvasScale}
              onChange={(e) => setCanvasScale(Number(e.target.value))}
            >
              {[0, 25, 50, 75, 100].map((v) => (
                <option key={v} value={v}>
                  {v === 0 ? tr("Fit") : `${tr(v)}%`}
                </option>
              ))}
            </select>
          </div>
          <div className={`vs-canvas-space ${canvasScale ? "fixed-zoom" : ""}`}>
            <div
              className="vs-canvas"
              ref={canvas}
              style={{
                aspectRatio: `${p.width}/${p.height}`,
                width: canvasScale ? `${p.width * canvasScale / 100}px` : `min(100%, ${(100 * p.width) / p.height}cqh)`,
                filter: audition ? effectFilter(effectsFromLook(audition)) : undefined,
              }}
            >
              {sourceMedia ? <div className="vs-source-monitor">
                {sourceMedia.asset.mimeType.startsWith("video/") ? <video controls src={sourceMedia.url} /> :
                 sourceMedia.asset.mimeType.startsWith("audio/") ? <audio controls src={sourceMedia.url} /> :
                 <img alt={sourceMedia.asset.name} src={sourceMedia.url} />}
                <span>{tr("Source")} · {sourceMedia.asset.name}</span>
              </div> : assetKey
                .split("|")
                .filter(Boolean)
                .some((k) => !urls[k]) && !assetError ? (
                <div className="vs-canvas-message">{tr("载入素材…")}</div>
              ) : assetError ? (
                <div className="vs-canvas-message" role="alert">
                  {tr(assetError)}
                  <small>{tr("重新上传缺失素材后重试。")}</small>
                  {capabilities.localPaths && host?.assets.relink && <button onClick={() => setDialog("local-files")}>{tr("Reconnect")}</button>}
                </div>
              ) : (
                <VideoPlayer
                  ref={player}
                  document={document}
                  resolveAsset={resolver}
                  registry={registry}
                  controls={false}
                  interactiveStops={interactiveStops}
                  sectionLabels={{ previous: tr("Previous"), next: tr("Next") }}
                />
              )}
              {!sourceMedia && !review?.comparison && <div
                className="vs-canvas-hit"
                onPointerDown={(e) => {
                  if (e.target === e.currentTarget) setSelected([]);
                }}
              >
                {all
                  .filter(
                    (s) =>
                      s.layerData.visible &&
                      !s.layerData.locked &&
                      s.data.type !== "audio" && !studioClip(s.data).transition && !studioClip(s.data).adjustment &&
                      s.data.type !== "zoom" &&
                      frame >= s.startFrame &&
                      frame < s.endFrame,
                  )
                  .map((s) => (
                    <div
                      key={s.issue.id}
                      className="vs-hit-target"
                      title={s.data.name}
                      style={{
                        left: `${(s.data.x / p.width) * 100}%`,
                        top: `${(s.data.y / p.height) * 100}%`,
                        width: `${(s.data.width / p.width) * 100}%`,
                        height: `${(s.data.height / p.height) * 100}%`,
                        transform: `rotate(${s.data.rotation}deg)`,
                        zIndex: s.z,
                      }}
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        setSelected(
                          e.shiftKey
                            ? [...new Set([...selected, s.issue.id])]
                            : [s.issue.id],
                        );
                      }}
                    />
                  ))}
                {guides.x && <i className="vs-align-guide vertical" />}
                {guides.y && <i className="vs-align-guide horizontal" />}
                {selectedData && !active!.layerData.locked && active!.data.type !== "audio" &&
                  !profile?.transition && !profile?.adjustment &&
                  frame >= active!.startFrame &&
                  frame < active!.endFrame && (
                    <div
                      className="vs-selection"
                      style={{
                        left: `${(selectedData.x / p.width) * 100}%`,
                        top: `${(selectedData.y / p.height) * 100}%`,
                        width: `${(selectedData.width / p.width) * 100}%`,
                        height: `${(selectedData.height / p.height) * 100}%`,
                        transform: `rotate(${selectedData.rotation}deg)`,
                      }}
                      onPointerDown={(e) => { if (canvasTool === "transform") canvasDrag(e, "move"); }}
                    >
                      {canvasTool === "transform" || (canvasTool === "mask" && !profile?.masks?.length) ? <><span
                        className="vs-rotate-handle"
                        onPointerDown={(e) => canvasDrag(e, "rotate")}
                      >
                        ↻
                      </span>
                      <i
                        className="vs-resize-handle"
                        onPointerDown={(e) => canvasDrag(e, "resize")}
                      /></> : <CanvasGuides key={active!.issue.id} display={canvasTool} data={active!.data}
                        onCrop={crop => updateActive({ crop })} onMask={masks => changeProfile({ masks })} />}
                    </div>
                  )}
              </div>}
              {!sourceMedia && !review?.comparison && !all.length && (
                <div className="vs-canvas-welcome">
                  <Film size={34} />
                  <h2>{tr("让想法成为画面")}</h2>
                  <p>{tr("导入素材，或从原创模板开始")}</p>
                  <button onClick={() => setPanel("templates")}>
                    {" "}
                    {tr("浏览模板 →")}{" "}
                  </button>
                </div>
              )}
            </div>
          </div>
          <div className="vs-playback-controls">
            <button title={tr("Previous cut")} aria-label={tr("Previous cut")} onClick={() => goCut(-1)}><ChevronLeft size={15} /></button>
            <button title={tr("Previous frame")} aria-label={tr("Previous frame")} onClick={() => seek(frame - 1)}><StepBack size={15} /></button>
            <button title={tr("回到开头")} onClick={() => seek(0)}>
              <SkipBack size={15} />
            </button>
            <button
              className="vs-play"
              aria-label={tr(playing ? "暂停" : "播放")}
              onClick={() => player.current?.toggle()}
            >
              {playing ? <Pause size={17} /> : <Play size={17} />}
            </button>
            <button title={tr("跳到结尾")} onClick={() => seek(total - 1)}>
              <SkipForward size={15} />
            </button>
            <button title={tr("Next frame")} aria-label={tr("Next frame")} onClick={() => seek(frame + 1)}><StepForward size={15} /></button>
            <button title={tr("Next cut")} aria-label={tr("Next cut")} onClick={() => goCut(1)}><ChevronRight size={15} /></button>
            {advanced && <button title={tr("Export current frame")} onClick={() => void exportMp4({
              format: "png", name: p.name.replace(/[\\/:*?"<>|]/g, "-").slice(0, 100),
              startFrame: frame, endFrame: frame + 1,
            })}>PNG</button>}
            <span className="vs-time">
              <TimecodeField value={formatTimecode(frame, p.fps)} onCommit={time => {
                const next = parseTimecode(time.trim(), p.fps);
                if (next === null) report(new Error("Enter HH:MM:SS:FF or seconds."));
                else seek(next);
              }} />
              <span> / {formatTimecode(total, p.fps)}</span>
            </span>
            <span className="vs-spacer" />
            <span className="vs-muted vs-small">
              {capabilities.teamCollaboration
                ? tr("Team 协作")
                : host
                  ? tr("Local workspace")
                  : tr("草稿保存在此浏览器")}{" "}
              {tr("· JSON 即时播放")}{" "}
            </span>
          </div>
        </section>
        {view.inspector && <div className="vs-inspector-dock">
          <PanelDivider orientation="vertical" label={tr("Resize inspector")} value={view.right} min={215} max={570}
            reversed={view.side === "normal"} onResize={right => setView(v => ({ ...v, right }))} />
          {review && <div className="vs-review-tabs" role="group" aria-label={tr("Review")}>
            <button aria-pressed={!reviewTab} onClick={() => setReviewTab(false)}>{tr("Inspector")}</button>
            <button aria-pressed={reviewTab} onClick={() => setReviewTab(true)}>{tr("Review")}</button>
          </div>}
          {review && reviewTab ? review.panel({ document: studio.document, frame, seek, select: setSelected }) : <>
          <Inspector document={document} selected={selected} onEdit={edit} frame={frame} sceneId={sceneId}
            curve={!view.keyframes ? curvePanel : undefined}
            advancedPanel={advanced && active && profile && supportsStudioClip(active.data) ?
              <AdvancedInspector key={active.issue.id} data={active.data} dirtyProfile={profile} lock={active.layerData.locked}
                update={changeProfile} patch={updateActive}
                effectKey={(id, value) => setKey(`studio.effect.${id}`, value)}
                maskKey={(id, key, value) => setKey(`studio.mask.${id}.${key}`, value)}
                process={operation => run(() => startMedia(operation))}
                reprocess={profile.media && mediaOperations.includes(profile.media.recipe as MediaOperation)
                  ? () => run(() => startMedia(profile.media!.recipe as MediaOperation, [active.issue.id], {
                    ...(active.data.rendererAssets?.lut ? { lut: active.data.rendererAssets.lut } : {}),
                  })) : undefined}
                resetMedia={resetMedia} expand={() => onCommand("expand")}
                durationLimit={pair ? transitionLimit(document, ...pair) : 0}
                colors={assets.filter(a => a.asset.mimeType.startsWith("image/")).map(({ asset }) => ({ id: asset.id, name: asset.name }))}
                pickBackdrop={value => {
                  const asset = assets.find(a => a.asset.id === value)?.asset;
                  if (asset) updateActive(updateStudioClip({ ...active.data, rendererAssets: { ...active.data.rendererAssets, backdrop: asset } }, { backdrop: { kind: "image" } }));
                }} /> : undefined}
          />
          {view.keyframes && <section className="vs-keyframe-dock">
            <div className="vs-panel-title">{tr("Keyframe panel")}</div>{curvePanel ?? <p>{tr("Select a clip first.")}</p>}
          </section>}
          </>}
        </div>}
      </main>
      <PanelDivider orientation="horizontal" label={tr("Resize timeline")} value={view.timeline} min={146} max={510}
        reversed onResize={timeline => setView(v => ({ ...v, timeline }))} />
      <Timeline interactiveStops={interactiveStops} sceneId={sceneId} document={document} readDocument={review?.comparison ? () => document : studio.latest} canEdit={!studio.revoked && !review?.comparison} selected={selected} onSelect={ids => {
        setSelected(ids);
        if (sourceMedia) seek(frame);
        if (ids[0]) setTargetLayerId(parentId(document.graph, ids[0]) ?? "");
      }} onLayerSelect={key => { setTargetLayerId(key); setSelected([]); }}
        selectedLayerId={active?.layer.id ?? targetLayerId} onEdit={edit} frame={frame} onSeek={seek}
        onAddLayer={() => newLayer()} snap={snap} setSnap={setSnap}
        tool={tool} setTool={setTool}
        follow={view.follow} setFollow={follow => setView(v => ({ ...v, follow }))}
        skim={view.skim} setSkim={skim => setView(v => ({ ...v, skim }))}
        onCommand={onCommand} onError={report} onDrop={placeDrop} scope={assetScope}
        resolveAsset={resolveMedia} advanced={advanced} review={review} />
      <footer className="vs-footer">
        <span className="vs-live-dot" />
        {tr(busy || studio.status)}
        <span className="vs-spacer" />
        {selected.length
          ? tr("Selected: {count}", { count: selected.length })
          : tr("点击片段编辑")}
      </footer>
      {(studio.error || assetError) && (
        <div className="vs-toast" role="alert">
          <span>{tr(studio.error || assetError)}</span>
          <button
            onClick={() => {
              studio.setError("");
              if (retryFiles.current.length) void upload(retryFiles.current);
              else if (retryProject.current)
                void importProject(retryProject.current);
              else void studio.save();
            }}
          >
            {" "}
            {tr("重试")}{" "}
          </button>
          <button onClick={() => studio.setError("")}>×</button>
        </div>
      )}
      {dialog && (
        <div className="vs-modal-backdrop">
          <div role="dialog" aria-modal="true" className={`vs-modal ${["source","media-task","export-setup","settings"].includes(dialog) ? "wide" : ""}`}>
            <div className="vs-panel-title">
              {tr(
                (
                  {
                    source: "工程源码",
                    project: "工程文件",
                    publish: "发布与播放",
                    history: "修订历史",
                    export: "Export",
                    "export-setup": "Export",
                    settings: "设置",
                    "media-task": mediaRequest ? mediaLabels[mediaRequest.operation] ?? mediaRequest.operation : "Media processing",
                    voiceover: "Record voiceover",
                    "local-files": "Import local paths",
                  } as Record<string, string>
                )[dialog] ?? "",
              )}
              <button aria-label={tr("关闭")} onClick={() => setDialog("")}>
                <X size={17} />
              </button>
            </div>
            <div className="vs-modal-body">
              {dialog === "settings" && <WorkbenchSettings settings={view} onChange={setView}
                services={editorServices} initial={settingsPage} workspace={workspaceSettings} />}
              {dialog === "export-setup" && advanced && <ExportOptions
                name={p.name} width={p.width} height={p.height} fps={p.fps} total={total} frame={frame}
                preview={!assetError && !assetKey.split("|").filter(Boolean).some(key => !urls[key]) ?
                  <VideoThumbnail document={document} frame={frame} registry={registry} resolveAsset={resolver} /> : undefined}
                range={range} available={studio.ready && !assetError && !studio.conflict && !jobRunning(job)}
                cloud={host?.label === "Own S3"}
                onExport={options => void exportMp4(options)} onArchive={() => void archive()}
                onHistory={job ? () => setDialog("export") : undefined} />}
              {dialog === "export-setup" && !advanced && <div className="vs-row">
                <button onClick={() => void archive()}>{tr("Editable ZIP")}</button>
                <button onClick={() => void exportMp4()}>{tr("导出 MP4")}</button>
              </div>}
              {dialog === "media-task" && mediaRequest && editorServices && <MediaResolveContext.Provider value={{ resolve: resolveMedia }}>
                <MediaPanel key={`${mediaRequest.operation}:${mediaRequest.id ?? ""}`} service={editorServices.media}
                  project={initial.projectId} operation={mediaRequest.operation} range={mediaRequest.range} frames={mediaRequest.frames}
                  stored={mediaRequest.parameters} media={assets.map(item => item.asset)} onTools={() => openSettings("models")}
                  onApply={applyMedia} />
              </MediaResolveContext.Provider>}
              {dialog === "voiceover" && <Voiceover onTake={async (file, seconds) => {
                const asset = await storeAsset(file, "voiceover");
                if (!alive.current) return;
                const durationInFrames = Math.max(1, Math.round((asset.durationSeconds ?? seconds) * p.fps));
                attach("audio", { ...assetData(asset), durationInFrames }, voiceFrame, undefined, true);
                setDialog("");
              }} />}
              {dialog === "source" && (
                <>
                  <p className="vs-muted">
                    {" "}
                    {tr(
                      "修改 JSON 后执行协议校验。React 扩展须安装并注册匹配版本；前端与 Skill 的源码随工作区提供。",
                    )}{" "}
                  </p>
                  <textarea
                    className="vs-source"
                    aria-label={tr("工程 JSON 源码")}
                    value={source}
                    onChange={(e) => setSource(e.target.value)}
                  />
                  <button
                    className="vs-primary"
                    onClick={() => {
                      try {
                        const next = parseDocument(JSON.parse(source));
                        if (
                          next.projectId !== document.projectId ||
                          next.teamId !== document.teamId ||
                          next.graph.rootIssueId !== document.graph.rootIssueId
                        )
                          throw new Error("工程身份不可更改；请使用导入工程");
                        edit(next);
                        setDialog("");
                      } catch (e) {
                        studio.setError((e as Error).message);
                      }
                    }}
                  >
                    {" "}
                    {tr("校验并应用")}{" "}
                  </button>
                  <button
                    onClick={() =>
                      download(
                        new Blob([source], { type: "application/json" }),
                        "document.json",
                      )
                    }
                  >
                    {" "}
                    {tr("下载源码")}{" "}
                  </button>
                  <RendererInstaller
                    document={document}
                    transport={transport}
                    registry={registry}
                  />
                </>
              )}
              {dialog === "project" && (
                <>
                  {host?.projectUrl && (
                    <a
                      className="vs-list-item"
                      href={host.projectUrl}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {tr("Open in Community")} ↗
                    </a>
                  )}
                  <button
                    className="vs-list-item"
                    onClick={() => {
                      void archive();
                      setDialog("");
                    }}
                  >
                    <Download size={16} /> {tr("下载完整工程包（含素材）")}{" "}
                  </button>
                  <button
                    className="vs-list-item"
                    onClick={() =>
                      download(
                        new Blob([JSON.stringify(document, null, 2)], {
                          type: "application/json",
                        }),
                        "document.json",
                      )
                    }
                  >
                    <FileJson size={16} /> {tr("下载工程 JSON")}{" "}
                  </button>
                  <input
                    ref={projectInput}
                    type="file"
                    accept=".zip,.json"
                    hidden
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void importProject(f);
                      e.target.value = "";
                    }}
                  />
                  <button
                    className="vs-list-item"
                    onClick={() => projectInput.current?.click()}
                  >
                    <FolderOpen size={16} /> {tr("导入工程包 / JSON")}{" "}
                  </button>
                  <button
                    className="vs-list-item"
                    onClick={() => {
                      setDialog("");
                      void showHistory();
                    }}
                  >
                    <History size={16} /> {tr("查看修订历史")}{" "}
                  </button>
                  <button
                    className="vs-list-item"
                    disabled={!job}
                    onClick={() => setDialog("export")}
                  >
                    {" "}
                    {tr("查看最近的 MP4 导出")}{" "}
                  </button>
                  <button
                    className="vs-list-item"
                    onClick={() => newLayer(true)}
                  >
                    <Plus size={16} /> {tr("添加贯穿全片的图层 / 音轨")}{" "}
                  </button>
                </>
              )}
              {dialog === "publish" && (
                <>
                  {markerTimeline.stranded.length > 0 && <p role="alert">{tr("video_marker_repair_required")}</p>}
                  <p>{tr("所有当前 Team 成员均可编辑和发布。")}</p>
                  <label className="vs-field">
                    <span>{tr("播放可见性")}</span>
                    <select
                      value={publication.visibility}
                      onChange={(e) =>
                        setPublication({
                          ...publication,
                          visibility: e.target.value as any,
                        })
                      }
                    >
                      <option value="team">{tr("Team only")}</option>
                      <option value="public">{tr("Public")}</option>
                    </select>
                  </label>
                  <label className="vs-field">
                    <span>{tr("更新方式")}</span>
                    <select
                      value={publication.mode}
                      onChange={(e) =>
                        setPublication({
                          ...publication,
                          mode: e.target.value as any,
                        })
                      }
                    >
                      <option value="snapshot">{tr("发布快照")}</option>
                      <option value="live">{tr("跟随最新提交")}</option>
                    </select>
                  </label>
                  <p className="vs-muted">
                    {publication.mode === "snapshot"
                      ? tr("快照固定当前已提交版本。后续草稿不会改变它。")
                      : tr("播放页自动读取最新有效提交。")}
                    {publication.visibility === "public"
                      ? tr("任何拥有链接的人都可播放。")
                      : tr("仅当前 Team 成员可播放。")}
                  </p>
                  <button
                    className="vs-primary"
                    onClick={async () => {
                      try {
                        assertPublishableInteractionMarkers(studio.latest().graph);
                        if (!(await studio.save())) return;
                        const current = await transport!.get();
                        if (
                          hasChanges(
                            diffGraph(
                              current.document.graph,
                              studio.document.graph,
                            ),
                          )
                        ) {
                          studio.setError(
                            "请等待同步完成，核对最新版本后再发布。",
                          );
                          return;
                        }
                        const result = await transport!.publish(
                          {
                            ...publication,
                            version: current.publication.version,
                          },
                          current.cursor,
                        );
                        await studio.replace(result);
                        setPublication(result.publication);
                        setDialog("");
                      } catch (e) {
                        studio.setError((e as Error).message);
                      }
                    }}
                  >
                    {" "}
                    {tr("发布当前提交 / 应用设置")}{" "}
                  </button>
                  {studio.snapshot.publication.publishedAt && (
                    <a
                      className="vs-list-item"
                      href={`/video/play/${document.projectId}`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {" "}
                      {tr("打开只读播放页 ↗")}{" "}
                    </a>
                  )}
                </>
              )}
              {dialog === "history" && (
                <>
                  {transport ? (
                    history.map((h) => (
                      <div className="vs-history-row" key={h.revision}>
                        <b>
                          {tr("版本")} {h.revision}
                        </b>
                        <span>{new Date(h.createdAt).toLocaleString()}</span>
                        <button
                          onClick={async () => {
                            try {
                              const result = await transport.restore(
                                h.revision,
                                studio.snapshot.cursor,
                              );
                              await studio.replace(result);
                              setDialog("");
                            } catch (e) {
                              studio.setError((e as Error).message);
                            }
                          }}
                        >
                          {" "}
                          {tr("恢复为新提交")}{" "}
                        </button>
                      </div>
                    ))
                  ) : (
                    <p>
                      {" "}
                      {tr(
                        "本地草稿可使用撤销 / 恢复。连接 Team 工程后可查看服务端修订历史。",
                      )}{" "}
                    </p>
                  )}
                </>
              )}
              {dialog === "export" && job && (
                <>
                  <p>
                    {" "}
                    {tr("固定工程版本")} {job.revision} · {tr(job.status)}
                  </p>
                  <progress value={job.progress ?? 0} max="1" />
                  <p className="vs-muted">
                    {tr(job.message ?? "在本地渲染，保留源码与音轨。")}
                  </p>
                  {job.status === "completed" && (
                    <a
                      className="vs-primary"
                      href={
                        job.downloadUrl ??
                        `${localExportBase}/api/video-local/jobs/${job.id}/file`
                      }
                      download
                    >
                      {" "}
                      {tr("Download export")}{job.filename ? ` · ${job.filename}` : ""}{" "}
                    </a>
                  )}
                  {["queued", "rendering"].includes(job.status) && (
                    <button
                      onClick={async () => {
                        if (host?.exports) {
                          setJob(await host.exports.cancel(job.id));
                          return;
                        }
                        await fetch(
                          `${localExportBase}/api/video-local/jobs/${job.id}/cancel`,
                          { method: "POST" },
                        );
                      }}
                    >
                      {" "}
                      {tr("取消导出")}{" "}
                    </button>
                  )}
                  {["failed", "cancelled"].includes(job.status) && (
                    <>
                      <pre className="vs-error">{tr(job.error ?? "")}</pre>
                      <button onClick={() => void exportMp4(lastExport)}>
                        {tr("重新导出")}
                      </button>
                    </>
                  )}
                  {job.cloudStatus && (
                    <p>
                      {tr("Cloud save")}: {tr(job.cloudStatus)}
                    </p>
                  )}
                  {job.cloudError && (
                    <p className="vs-error">{tr(job.cloudError)}</p>
                  )}
                  {job.cloudStatus === "failed" && host?.exports && (
                    <button
                      onClick={async () =>
                        setJob(await host.exports!.retryUpload(job.id))
                      }
                    >
                      {tr("Retry cloud save")}
                    </button>
                  )}
                </>
              )}
              {dialog === "local-files" && host && (
                <LocalAssets
                  batch={!!review}
                  onRelink={() => setMediaRefresh(value => value + 1)}
                  host={host}
                  projectId={initial.projectId}
                  onReplace={(old, asset) => {
                    setAssets((current) => [...current, { asset }]);
                    edit(replaceAssetRefs(document, old, asset));
                  }}
                  onAsset={(asset) => {
                    setAssets((current) => [...current, { asset }]);
                    useAsset(asset);
                  }}
                />
              )}
            </div>
          </div>
        </div>
      )}
      {studio.conflict && (
        <div className="vs-modal-backdrop">
          <div className="vs-modal wide">
            <div className="vs-panel-title">
              {tr("提交存在冲突 · 双方内容已保留")}
            </div>
            <div className="vs-modal-body">
              <p>
                {tr("同一字段被同时修改。选择后会基于远端的新版本重新提交。")}
              </p>
              <ConflictReview
                base={studio.conflict.pending.base}
                remote={studio.conflict.remote}
                local={document}
                detail={studio.conflict.detail}
              />
              <div className="vs-row">
                <button onClick={() => studio.resolve(false)}>
                  {tr("采用远端")}
                </button>
                <button
                  className="vs-primary"
                  onClick={() => studio.resolve(true)}
                >
                  {" "}
                  {tr("保留本地变更并重新提交")}{" "}
                </button>
                <button
                  onClick={() =>
                    download(
                      new Blob(
                        [
                          JSON.stringify(
                            {
                              base: studio.conflict!.pending.base,
                              remote: studio.conflict!.remote,
                              local: document,
                            },
                            null,
                            2,
                          ),
                        ],
                        { type: "application/json" },
                      ),
                      "conflict-recovery.json",
                    )
                  }
                >
                  {" "}
                  {tr("下载双方内容")}{" "}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
      {studio.revoked && (
        <div className="vs-modal-backdrop">
          <div className="vs-modal">
            <div className="vs-panel-title">{tr("Team 访问已撤销")}</div>
            <p>
              {" "}
              {tr(
                "当前账号已不能读取或提交此工程。未提交修改保留在本地，可联系 Team 成员恢复权限。",
              )}{" "}
            </p>
            <button onClick={onHome}>{tr("返回工程列表")}</button>
          </div>
        </div>
      )}
    </div>
  );
}
