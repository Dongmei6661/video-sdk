import { useCallback, useEffect, useRef, useState } from "react";
import {
  assertLayerPlacement,
  assertInteractionMarkerEdit,
  assertPublishableInteractionMarkers,
  clone,
  diffGraph,
  hasChanges,
  overlayDraft,
  parseDocument,
  validateGraph,
  type AssetRef,
  type VideoDocument,
  type VideoSnapshot,
} from "@prompthon/video-contracts";
import {
  localSnapshot,
  VideoApiError,
  type StudioTransport,
} from "./transport.js";
import { stored, persist } from "./storage.js";
import {
  acknowledgedHistory,
  historyOperation,
  type History,
  type Pending,
} from "./history.js";
export function useStudio(initial: VideoDocument, transport?: StudioTransport) {
  const [document, setDocument] = useState(initial),
    [snapshot, setSnapshot] = useState<VideoSnapshot>(localSnapshot(initial)),
    [status, setStatus] = useState("载入中"),
    [error, setError] = useState(""),
    [conflict, setConflict] = useState<{
      pending: Pending;
      remote: VideoDocument;
      detail: unknown;
    } | null>(null),
    [revoked, setRevoked] = useState(false),
    [ready, setReady] = useState(false),
    [past, setPast] = useState<History[]>([]),
    [future, setFuture] = useState<History[]>([]);
  const current = useRef(initial),
    base = useRef(initial),
    pending = useRef<Pending | null>(null),
    busy = useRef(false),
    inFlight = useRef<Promise<boolean> | null>(null),
    undoQueue = useRef<Promise<void>>(Promise.resolve()),
    readyRef = useRef(false),
    undoPast = useRef<History[]>([]),
    undoFuture = useRef<History[]>([]);
  const key = transport
    ? `${transport.identity}:${transport.teamId}:${transport.projectId}`
    : `local:${initial.projectId}`;
  const publishedLive = !!transport && snapshot.publication.mode === "live" && !!snapshot.publication.publishedAt;
  const adopt = useCallback((d: VideoDocument) => {
    current.current = d;
    setDocument(d);
  }, []);
  const history = (h: History[], f: History[]) => {
    undoPast.current = h;
    undoFuture.current = f;
    setPast(h);
    setFuture(f);
  };
  useEffect(() => {
    let active = true,
      unsubscribe = () => {};
    setReady(false);
    readyRef.current = false;
    (async () => {
      try {
        const canonical = transport
          ? await transport.get()
          : localSnapshot(initial);
        if (!active) return;
        base.current = canonical.document;
        setSnapshot(canonical);
        const cached = await stored<{
          document: VideoDocument;
          base: VideoDocument;
          pending: Pending | null;
        }>(key);
        if (!active) return;
        if (cached && (!transport || cached.pending || hasChanges(diffGraph(cached.base.graph, cached.document.graph)))) {
          parseDocument(cached.document);
          adopt(cached.document);
          if (transport) {
            base.current = cached.base;
            pending.current = cached.pending;
          } else base.current = cached.document;
        } else adopt(canonical.document);
        setReady(true);
        readyRef.current = true;
        setStatus(
          transport
            ? transport.capabilities?.teamCollaboration
              ? "已连接 Team"
              : "已连接本地工作区"
            : "本地草稿 · 自动保存",
        );
        if (transport)
          unsubscribe = transport.subscribe(
            (s) => {
              setSnapshot(s);
              if (
                busy.current ||
                pending.current ||
                hasChanges(diffGraph(base.current.graph, current.current.graph))
              )
                return;
              base.current = s.document;
              adopt(s.document);
              setStatus("已同步");
            },
            (e) => {
              setRevoked(true);
              setError(e.message);
              setStatus("访问已撤销");
            },
          );
      } catch (e) {
        setError((e as Error).message);
        setStatus("载入失败");
      }
    })();
    return () => {
      active = false;
      if (readyRef.current)
        void persist(key, {
          document: current.current,
          base: base.current,
          pending: pending.current,
        }).catch(() => {});
      readyRef.current = false;
      unsubscribe();
    };
  }, [key, transport, initial, adopt]);
  const save = useCallback((): Promise<boolean> => {
    if (inFlight.current) return inFlight.current;
    if (!readyRef.current || revoked || conflict) return Promise.resolve(false);
    const change = diffGraph(base.current.graph, current.current.graph);
    if (!pending.current && !hasChanges(change)) return Promise.resolve(true);
    const operation = pending.current ?? {
      base: clone(base.current),
      submitted: clone(current.current),
      change,
    };
    if (!pending.current) {
      try {
        validateGraph(operation.submitted.graph);
        assertInteractionMarkerEdit(operation.submitted.graph, base.current.graph);
        if (publishedLive) assertPublishableInteractionMarkers(operation.submitted.graph);
        assertLayerPlacement(operation.submitted.graph, base.current.graph);
      } catch (error) {
        setError((error as Error).message);
        setStatus("有冲突 · 内容已保留");
        return persist(key, { document: current.current, base: base.current, pending: null })
          .then(() => false, () => false);
      }
    }
    busy.current = true;
    pending.current = operation;
    setStatus(transport ? "提交中…" : "保存中…");
    const task = (async () => {
      try {
        await persist(key, {
          document: current.current,
          base: base.current,
          pending: operation,
        });
        if (transport) {
          const result = await transport.apply(
            operation.change,
            operation.intent,
          );
          const next = overlayDraft(
            operation.submitted,
            current.current,
            result.document,
          );
          base.current = result.document;
          adopt(next);
          setSnapshot(result);
          history(
            ...acknowledgedHistory(
              undoPast.current,
              undoFuture.current,
              operation,
              result.document,
            ),
          );
        } else {
          base.current = operation.submitted;
          setSnapshot(localSnapshot(operation.submitted));
        }
        pending.current = null;
        await persist(key, {
          document: current.current,
          base: base.current,
          pending: null,
        });
        const dirty = hasChanges(diffGraph(base.current.graph, current.current.graph));
        setStatus(dirty ? "Unsaved changes" : transport ? "已同步" : "本地已保存");
        setError("");
        return true;
      } catch (e) {
        const err = e as Error;
        setError(err.message);
        if (e instanceof VideoApiError && e.status === 409 && transport) {
          try {
            const remote = await transport.get();
            if (e.detail.code === "video_layer_overlap_conflict" || e.detail.code === "video_marker_conflict") {
              const next = overlayDraft(operation.base, current.current, remote.document);
              pending.current = null;
              setSnapshot(remote);
              let adoptable = true;
              // A concurrent insertion at the same frame cannot be stored as a valid draft.
              // Keep the author's original working copy and certified base so a move can retry.
              try { validateGraph(next.graph); } catch { adoptable = false; }
              if (adoptable) { base.current = remote.document; adopt(next); }
              await persist(key, { document: current.current, base: base.current, pending: null });
            } else {
              setConflict({ pending: operation, remote: remote.document, detail: e.detail });
            }
            setStatus("有冲突 · 内容已保留");
          } catch (refreshError) {
            setError((refreshError as Error).message);
            if (
              refreshError instanceof VideoApiError &&
              [401, 403, 404].includes(refreshError.status)
            ) {
              setRevoked(true);
              setStatus("访问已撤销");
            } else setStatus("读取冲突版本失败 · 内容已保留，可重试");
          }
        } else if (
          e instanceof VideoApiError &&
          [401, 403, 404].includes(e.status)
        ) {
          setRevoked(true);
          setStatus("访问已撤销");
        } else setStatus("离线 / 保存失败 · 可重试");
        return false;
      } finally {
        busy.current = false;
        inFlight.current = null;
      }
    })();
    inFlight.current = task;
    return task;
  }, [key, transport, adopt, revoked, conflict, publishedLive]);
  useEffect(() => {
    if (!ready || conflict || revoked) return;
    const timer = setTimeout(() => void save(), 700);
    return () => clearTimeout(timer);
  }, [document, ready, save, conflict, revoked]);
  useEffect(() => {
    const online = () => void save();
    window.addEventListener("online", online);
    return () => window.removeEventListener("online", online);
  }, [save]);
  const edit = useCallback(
    (update: VideoDocument | ((d: VideoDocument) => VideoDocument)) => {
      if (revoked) return false;
      try {
        const next =
          typeof update === "function"
            ? update(clone(current.current))
            : update;
        validateGraph(next.graph);
        assertInteractionMarkerEdit(next.graph, current.current.graph);
        assertLayerPlacement(next.graph, current.current.graph);
        if (!transport)
          history(
            [
              ...undoPast.current,
              { before: clone(current.current), after: clone(next) },
            ].slice(-100),
            [],
          );
        adopt(next);
        setStatus("Unsaved changes");
        return true;
      } catch (e) {
        setError((e as Error).message);
        return false;
      }
    },
    [transport, revoked, adopt],
  );
  const undo = (redo = false) => {
    const task = undoQueue.current
      .then(async () => {
        if (!readyRef.current || conflict || revoked) return;
        if (transport) {
          // Finish a retained request and any edits made during its submission
          // before choosing the history entry. Rapid shortcuts are queued.
          do {
            if (!(await save()) || !readyRef.current) return;
          } while (
            pending.current ||
            hasChanges(diffGraph(base.current.graph, current.current.graph))
          );
          const entry = (redo ? undoFuture.current : undoPast.current).at(-1);
          if (!entry) return;
          const operation = historyOperation(entry, current.current, redo);
          assertLayerPlacement(operation.submitted.graph, current.current.graph);
          pending.current = operation;
          adopt(operation.submitted);
          await save();
        } else {
          if (inFlight.current && !(await inFlight.current)) return;
          if (!readyRef.current) return;
          const entry = (redo ? undoFuture.current : undoPast.current).at(-1);
          if (!entry) return;
          const before = redo ? entry.before : entry.after,
            wanted = redo ? entry.after : entry.before;
          const next = overlayDraft(before, wanted, current.current);
          assertLayerPlacement(next.graph, current.current.graph);
          adopt(next);
          if (redo)
            history(
              [...undoPast.current, entry],
              undoFuture.current.slice(0, -1),
            );
          else
            history(undoPast.current.slice(0, -1), [
              ...undoFuture.current,
              entry,
            ]);
          await save();
        }
      })
      .catch((e) => {
        setError((e as Error).message);
      });
    undoQueue.current = task;
    return task;
  };
  const resolve = (local: boolean) => {
    if (!conflict) return;
    const next = local
      ? overlayDraft(conflict.pending.base, current.current, conflict.remote)
      : conflict.remote;
    base.current = conflict.remote;
    const change = diffGraph(base.current.graph, next.graph);
    pending.current =
      local && hasChanges(change)
        ? {
            base: clone(base.current),
            submitted: clone(next),
            change,
            intent: conflict.pending.intent,
          }
        : null;
    setConflict(null);
    adopt(next);
    setStatus(local ? "已按选择重建变更" : "已采用远端");
    void persist(key, {
      document: next,
      base: base.current,
      pending: pending.current,
    });
  };
  const replace = async (s: VideoSnapshot) => {
    base.current = s.document;
    pending.current = null;
    setSnapshot(s);
    adopt(s.document);
    await persist(key, {
      document: s.document,
      base: s.document,
      pending: null,
    });
  };
  return {
    document,
    latest: () => current.current,
    snapshot,
    status,
    error,
    setError,
    conflict,
    revoked,
    ready,
    edit,
    save,
    undo: () => undo(),
    redo: () => undo(true),
    canUndo:
      past.length > 0 ||
      Boolean(
        transport && hasChanges(diffGraph(base.current.graph, document.graph)),
      ),
    canRedo: future.length > 0,
    resolve,
    replace,
  };
}
