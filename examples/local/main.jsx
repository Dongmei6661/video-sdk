import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createRoot } from "react-dom/client";
import {
  createLocalHost,
  jsonRequest,
  VideoEditor,
  I18nProvider,
  LocaleSwitcher,
  useI18n,
} from "@prompthon/video-editor-ui";
import { projectData, segments } from "@prompthon/video-contracts";
import "@prompthon/video-editor-ui/styles.css";
import "./local.css";
import { summarize, align, changesForMarker } from "./review.mjs";

const api = (route, body) =>
  jsonRequest("/api/video-local/projects" + route, body);
const presets = {
  "YouTube 1080p": [1920, 1080],
  "Vertical 1080p": [1080, 1920],
  Square: [1080, 1080],
  "4K": [3840, 2160],
  Custom: [1920, 1080],
};

function PathField({ name, label, placeholder, busy, execute }) {
  const { t } = useI18n();
  const [value, setValue] = useState("");
  return <div className="local-path">
    <label>{label}
      <input name={name} required value={value} placeholder={placeholder}
        onChange={event => setValue(event.target.value)} />
    </label>
    <button type="button" disabled={busy} onClick={() => void execute(async () => {
      const result = await api("/pick-path", { kind: name === "folder" ? "folder" : "archive" });
      if (result.path) setValue(result.path);
    })}>{t("Browse…")}</button>
  </div>;
}

function App() {
  const { t } = useI18n();
  const [projects, setProjects] = useState([]);
  const [project, setProject] = useState(null);
  const [error, setError] = useState("");
  const [mode, setMode] = useState("");
  const [preset, setPreset] = useState("YouTube 1080p");
  const [busy, setBusy] = useState(false);

  async function enter(item) {
    await api("/" + item.id + "/activate", {});
    const snapshot = await api("/" + item.id);
    setProject({ ...item, initial: snapshot.document });
  }

  useEffect(() => {
    if (project) return;
    api("")
      .then((result) => setProjects(result.items))
      .catch((problem) => setError(problem.message));
  }, [project]);

  async function execute(work) {
    setBusy(true);
    setError("");
    try {
      await work();
    } catch (problem) {
      setError(problem.message);
    } finally {
      setBusy(false);
    }
  }

  if (project)
    return (
      <Workspace
        key={project.id}
        project={project}
        home={() => setProject(null)}
      />
    );
  return (
    <main className="local-home">
      <header>
        <b>Promeo</b>
        <LocaleSwitcher />
        <h1>{t("Projects")}</h1>
      </header>
      <div className="local-actions">
        {[
          ["create", "New project"],
          ["open", "Open folder"],
          ["import", "Import project archive"],
        ].map(([value, name]) => (
          <button
            disabled={busy}
            key={value}
            onClick={() => setMode(value)}
            aria-pressed={mode === value}
          >
            {t(name)}
          </button>
        ))}
      </div>
      {mode && (
        <form
          key={mode}
          className="local-form"
          onSubmit={(event) => {
            event.preventDefault();
            const values = Object.fromEntries(
              new FormData(event.currentTarget),
            );
            void execute(async () => {
              const [width, height] = presets[preset];
              const payload =
                mode === "create"
                  ? {
                      folder: values.folder,
                      name: values.name,
                      width: Number(values.width ?? width),
                      height: Number(values.height ?? height),
                      fps: Number(values.fps ?? 30),
                    }
                  : values;
              await enter(
                await api(mode === "create" ? "" : "/" + mode, payload),
              );
            });
          }}
        >
          <PathField name="folder" label={t("Project folder")} placeholder=".../Episode-001" busy={busy} execute={execute} />
          {mode === "import" && <PathField name="path" label={t("Archive path")} placeholder="... .prompthon.zip" busy={busy} execute={execute} />}
          {mode === "create" && (
            <>
              <label>
                {t("Project name")}
                <input name="name" required />
              </label>
              <label>
                {t("Project preset")}
                <select
                  value={preset}
                  onChange={(event) => setPreset(event.target.value)}
                >
                  {Object.keys(presets).map((name) => (
                    <option key={name}>{name}</option>
                  ))}
                </select>
              </label>
              {preset === "Custom" && (
                <div className="local-actions">
                  <label>
                    {t("Width")}
                    <input
                      name="width"
                      type="number"
                      min={16}
                      max={7680}
                      defaultValue={1920}
                      required
                    />
                  </label>
                  <label>
                    {t("Height")}
                    <input
                      name="height"
                      type="number"
                      min={16}
                      max={7680}
                      defaultValue={1080}
                      required
                    />
                  </label>
                  <label>
                    {t("Frame rate")}
                    <input
                      name="fps"
                      type="number"
                      min={1}
                      max={120}
                      step="any"
                      defaultValue={30}
                      required
                    />
                  </label>
                </div>
              )}
            </>
          )}
          <button disabled={busy}>{t("Continue")}</button>
        </form>
      )}
      {error && <p role="alert">{error}</p>}
      <h2>{t("Recent projects")}</h2>
      <div className="local-projects">
        {projects.map((item) => (
          <article key={item.id}>
            <button
              onClick={() => void execute(() => enter(item))}
              disabled={busy}
            >
              {item.thumbnail && (
                <img
                  alt=""
                  loading="lazy"
                  src={
                    "/api/video-local/projects/" +
                    [
                      item.id,
                      "assets",
                      item.thumbnail.id,
                      item.thumbnail.version,
                      "file",
                    ]
                      .map(encodeURIComponent)
                      .join("/")
                  }
                />
              )}
              <strong>{item.name}</strong>
              <span>
                {item.width} × {item.height} · {item.fps} fps
              </span>
              <time dateTime={item.updatedAt}>
                {new Date(item.updatedAt).toLocaleString()}
              </time>
              {item.active && <span>{t("Awaiting review")}</span>}
            </button>
            <button
              onClick={() =>
                void execute(async () => {
                  await api("/" + item.id + "/forget", {});
                  setProjects((items) =>
                    items.filter((old) => old.id !== item.id),
                  );
                })
              }
            >
              {t("Remove from recent")}
            </button>
          </article>
        ))}
      </div>
    </main>
  );
}

function ComponentMenu({ selected, frame, route, suffix, flush, perform, notify }) {
  const { t } = useI18n();
  const [items, setItems] = useState([]);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  async function run(work) {
    setBusy(true);
    try {
      await perform(work);
    } finally {
      setBusy(false);
    }
  }
  const load = async () => setItems((await api("/components")).items);
  return (
    <details className="vs-top-menu local-components" onToggle={(event) => {
      if (event.currentTarget.open) void perform(load);
    }}>
      <summary>{t("Components")}</summary>
      <div>
        <form onSubmit={(event) => {
          event.preventDefault();
          void run(async () => {
            await flush();
            await api(route + "/components" + suffix, { name, ids: selected });
            setName("");
            await load();
            notify(t("Component saved"));
          });
        }}>
          <input aria-label={t("Component name")} placeholder={t("Component name")}
            value={name} onChange={(event) => setName(event.target.value)} required maxLength={120} />
          <button disabled={busy || !selected.length}>{t("Save selected clips")}</button>
        </form>
        {items.map((item) => (
          <div className="local-component-row" key={item.id}>
            <div><strong>{item.name}</strong>
              <small>{item.format.width} × {item.format.height} · {item.format.fps} fps · {t("{count} clips", { count: item.count })}</small>
            </div>
            <button disabled={busy} aria-label={t("Insert component {name}", { name: item.name })}
              onClick={() => void run(async () => {
                await flush();
                const snapshot = await api(route + suffix);
                await api(route + "/components/" + item.id + suffix, {
                  revision: snapshot.document.graph.revision, start: frame,
                });
                notify(t("Component inserted at playhead"));
              })}>{t("Insert at playhead")}</button>
          </div>
        ))}
      </div>
    </details>
  );
}

function Workspace({ project, home }) {
  const { t } = useI18n();
  const route = "/" + project.id;
  const [review, setReview] = useState(null);
  const [round, setRound] = useState(null);
  const [comparison, setComparison] = useState(null);
  const [compareTarget, setCompareTarget] = useState("previous");
  const [loop, setLoop] = useState(null);
  const [dismissed, setDismissed] = useState(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [notes, setNotes] = useState({});
  const [focusedMarker, setFocusedMarker] = useState(null);
  const [feedback, setFeedback] = useState("");
  const changeList = useRef(null);
  const save = useRef(null);
  const loaded = useRef(project.initial);

  const refresh = useCallback(async () => {
    const data = await api(route + "/review");
    setReview((previous) =>
      JSON.stringify(previous) === JSON.stringify(data) ? previous : data,
    );
    return data;
  }, [route]);
  useEffect(() => {
    let active = true;
    const update = () =>
      void refresh().catch((problem) => {
        if (active) setError(problem.message);
      });
    update();
    const timer = setInterval(update, 1200);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [refresh]);

  const currentRound = review?.rounds.find((item) => item.id === round);
  const suffix = round ? "?round=" + encodeURIComponent(round) : "";
  const host = useMemo(() => {
    const local = createLocalHost({
      scope: "promeo:" + project.id + ":" + (round ?? "formal"),
    });
    if (!round) return local;
    return {
      ...local,
      projects: {
        ...local.projects,
        get: (id) => api("/" + id + suffix),
        apply: (id, change, context) =>
          api("/" + id + "/changes" + suffix, {
            ...change,
            localIntent: context?.intent,
          }),
        watch: (id, update) => {
          const source = new EventSource(
            "/api/video-local/projects/" + id + "/events" + suffix,
          );
          source.addEventListener("project", (event) =>
            update(JSON.parse(event.data)),
          );
          return () => source.close();
        },
      },
      exports: {
        ...local.exports,
        create: (id, document) =>
          api("/" + id + "/exports" + suffix, { document }),
      },
    };
  }, [project.id, round, suffix]);

  async function perform(work) {
    setError("");
    try {
      await work();
      return true;
    } catch (problem) {
      setError(problem.message);
      return false;
    }
  }

  async function flush() {
    if (save.current && !(await save.current()))
      throw new Error("Resolve the pending edit before switching versions.");
  }

  async function switchTo(id) {
    const snapshot = await api(
      route + (id ? "?round=" + encodeURIComponent(id) : ""),
    );
    loaded.current = snapshot.document;
    setComparison(null);
    setLoop(null);
    setFocusedMarker(null);
    setFeedback("");
    setRound(id);
  }

  const markers = review?.markers ?? [];
  const ancestors = new Set([null]);
  let parent = currentRound;
  while (parent) {
    ancestors.add(parent.id);
    parent = review.rounds.find((item) => item.id === parent.parent);
  }
  const visible = markers.filter((marker) => ancestors.has(marker.round));
  const changes = currentRound
    ? summarize(currentRound.baseline, currentRound.draft)
    : [];
  const focus = visible.find((marker) => marker.number === focusedMarker);
  const shownChanges = focus ? changesForMarker(changes, focus) : changes;
  const selectedFeedback = visible.filter((marker) =>
    marker.kind === "ai" && marker.selected && marker.status !== "resolved",
  );
  useEffect(() => {
    if (focusedMarker !== null) changeList.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [focusedMarker]);
  const currentClips = new Map(
    segments(
      (comparison?.document ?? currentRound?.draft ?? review?.formal ?? project.initial).graph,
    ).map((clip) => [clip.issue.id, clip]),
  );
  const markerStart = (marker) =>
    marker.ids.some((id) => currentClips.has(id))
      ? Math.min(
          ...marker.ids
            .filter((id) => currentClips.has(id))
            .map((id) => currentClips.get(id).startFrame),
        )
      : marker.start;
  const comparisonLoop = comparison && loop ? {
    start: align(currentRound.draft, comparison.document, loop.start, loop.before?.start, loop.id).frame,
    end: align(currentRound.draft, comparison.document, loop.end - 1, loop.before && loop.before.end - 1, loop.id).frame + 1,
  } : loop;
  const updateMarkers = (input) =>
    perform(async () => {
      await api(route + "/markers", input);
      await refresh();
    });
  const format = (frame) => {
    const seconds = Math.floor(
      frame / projectData((currentRound?.draft ?? project.initial).graph).fps,
    );
    return (
      Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0")
    );
  };
  async function transition(action) {
    await flush();
    const data = await refresh();
    const active = data.rounds.find((item) => item.id === round);
    const result = await api(route + "/review", {
      action,
      id: round,
      revision: active?.draft.graph.revision,
    });
    await refresh();
    await switchTo(action === "accept" ? null : result.active);
  }

  async function copyFeedback() {
    await flush();
    const data = await refresh();
    if ((data.active ?? null) !== round)
      throw new Error(t("Open the active candidate before copying feedback."));
    const snapshot = await api(route + suffix);
    const latest = data.markers.filter((marker) =>
      selectedFeedback.some(({ number }) => marker.number === number) && marker.status !== "resolved",
    );
    if (!latest.length) throw new Error(t("Select at least one unresolved AI marker."));
    const ids = latest.map(({ number }) => number).join(",");
    const inspect = "corepack pnpm --silent promeo project inspect --project " + project.id + (round ? "" : " --formal");
    const text = [
      project.name + " · " + (currentRound ? t("Candidate") + " R" + currentRound.number : t("Formal version")),
      t("Project ID") + " " + project.id,
      t("Revision") + " " + snapshot.document.graph.revision,
      ...(round ? [t("Candidate ID") + " " + round] : []),
      "",
      t("Read the latest project and the selected AI markers, then submit a candidate from that version. If the active candidate changed, confirm which round to use."),
      inspect,
      "corepack pnpm --silent promeo markers list --project " + project.id + " --ids " + ids,
      "",
      ...latest.map((marker) => "#" + marker.number + " · " + format(markerStart(marker)) +
        (marker.end === undefined ? "" : "–" + format(marker.end)) +
        ((notes[marker.number] ?? marker.note) ? " · " + (notes[marker.number] ?? marker.note) : "")),
    ].join("\n");
    try {
      await navigator.clipboard.writeText(text);
      setFeedback("");
      setMessage(t("Feedback copied for Codex"));
    } catch {
      setFeedback(text);
    }
  }

  return (
    <>
      {(error || message) && (
        <div className="local-status" role={error ? "alert" : "status"}>
          {t(error || message)}
          <button
            aria-label={t("Dismiss")}
            onClick={() => {
              setError("");
              setMessage("");
            }}
          >
            ×
          </button>
        </div>
      )}
      <VideoEditor
        key={host.scope}
        initial={loaded.current}
        host={host}
        onHome={() =>
          void perform(async () => {
            await api(route + "/deactivate", {});
            home();
          })
        }
        workspaceNavigation={(safeSave, { selected, frame }) => {
          save.current = safeSave;
          return (
            <div className="local-ribbon">
              <span>
                {comparison && t("Comparison version") + " · " + (comparison.label ?? t("Previous round")) + " / "}
                {currentRound
                  ? t("Candidate") +
                    " R" +
                    currentRound.number +
                    (currentRound.draft.graph.revision !==
                    currentRound.raw.graph.revision
                      ? " · " + t("Hand edited")
                      : "")
                  : t("Formal version") +
                    " V" +
                    (review?.formal.graph.revision ??
                      project.initial.graph.revision)}
              </span>
              {!comparison && <ComponentMenu key={suffix} selected={selected} frame={frame}
                route={route} suffix={suffix} flush={flush} perform={perform} notify={setMessage} />}
              {review?.active && round !== review.active && (
                <>
                  <button
                    onClick={() =>
                      void perform(async () => {
                        await flush();
                        await switchTo(review.active);
                      })
                    }
                  >
                    {t(
                      dismissed === review.active
                        ? "Pending review"
                        : "New proposal · Preview",
                    )}
                  </button>
                  {dismissed !== review.active && (
                    <button onClick={() => setDismissed(review.active)}>
                      {t("Later")}
                    </button>
                  )}
                </>
              )}
              {round && (
                <button
                  onClick={() =>
                    void perform(async () => {
                      await flush();
                      await switchTo(null);
                    })
                  }
                >
                  {t("View formal project")}
                </button>
              )}
              {!round &&
                review?.history.at(-1)?.source === "ai" &&
                review.history.length > 1 && (
                  <button
                    onClick={() =>
                      void perform(async () => {
                        const revision = review.formal.graph.revision;
                        const id = review.history.at(-2).id;
                        await flush();
                        await api(route + "/restore", {
                          id,
                          expectedRevision: revision,
                        });
                        await refresh();
                      })
                    }
                  >
                    {t("Undo AI application")}
                  </button>
                )}
            </div>
          );
        }}
        review={{
          spans: [
            ...visible
              .filter((marker) => marker.status !== "resolved")
              .map((marker) => ({
                number: marker.number,
                start: markerStart(marker),
                end: marker.end,
                label: marker.note,
                kind: marker.kind,
              })),
            ...shownChanges
              .filter((change) => !change.deleted)
              .map((change, index) => ({
                number: -index - 1,
                start: change.start,
                end: change.end,
                label: change.labels.join(", "),
                kind: "change",
              })),
          ],
          comparison,
          returnFrame: (from, to, frame) => align(from, to, frame, undefined, focus?.ids[0]).frame,
          loop: comparisonLoop?.start < comparisonLoop?.end ? comparisonLoop : null,
          add: (target) =>
            perform(async () => {
              await flush();
              await api(route + "/markers", {
                action: "add",
                ...target,
                round,
              });
              void refresh().catch((problem) => setError(problem.message));
            }),
          resize: (number, start, end) =>
            void updateMarkers({ action: "update", number, start, end }),
          checkpoint: round
            ? undefined
            : (safeSave) =>
                void perform(async () => {
                  if (!(await safeSave())) return;
                  await api(route + "/checkpoint", {});
                  await refresh();
                  setMessage(t("Checkpoint saved"));
                }),
          panel: ({ document, frame, seek, select }) => {
            const previous =
              compareTarget === "formal"
                ? review?.formal
                : compareTarget === "raw"
                  ? currentRound?.raw
                  : (review?.rounds.find(
                      (item) => item.id + ":raw" === compareTarget,
                    )?.raw ??
                    review?.rounds.find((item) => item.id === compareTarget)
                      ?.draft ??
                    currentRound?.baseline);
            function toggleCompare(marker = null) {
              if (comparison) {
                setComparison(null);
                return;
              }
              if (!previous) return;
              const result = align(
                document,
                previous,
                marker ? markerStart(marker) : frame,
                shownChanges[0]?.before?.start,
                marker?.ids.find((id) => currentClips.has(id)),
              );
              setComparison({ document: previous, frame: result.frame, label: compareTarget === "previous" ? t("Previous round") : compareTarget === "formal" ? t("Formal version") : compareTarget === "raw" ? t("AI original") : "R" + review.rounds.find(item => compareTarget.split(":")[0] === item.id)?.number });
              if (!result.exact)
                setMessage(
                  t("Matched using project time or the changed area."),
                );
            }
            function markerRow(marker) {
              return (
                <div className="local-marker" key={marker.number}>
                  {marker.kind === "ai" && (
                    <input
                      type="checkbox"
                      aria-label={t("Select for AI") + " #" + marker.number}
                      checked={!!marker.selected}
                      onChange={(event) =>
                        void updateMarkers({
                          action: "update",
                          number: marker.number,
                          selected: event.target.checked,
                        })
                      }
                    />
                  )}
                  <button
                    onClick={() => {
                      if (currentRound && marker.kind === "ai") {
                        setFocusedMarker(marker.number);
                        setLoop(null);
                      }
                      select(marker.ids.filter((id) => currentClips.has(id)));
                      seek(markerStart(marker));
                    }}
                  >
                    #{marker.number} · {format(markerStart(marker))}
                    {marker.end !== undefined && "–" + format(marker.end)}
                  </button>
                  {marker.ids.some((id) => !currentClips.has(id)) && (
                    <small>{t("Clip missing")}</small>
                  )}
                  <input
                    aria-label={t("Note") + " #" + marker.number}
                    placeholder={t("Optional note")}
                    value={notes[marker.number] ?? marker.note}
                    onChange={(event) =>
                      setNotes({
                        ...notes,
                        [marker.number]: event.target.value,
                      })
                    }
                    onBlur={() => {
                      if (
                        notes[marker.number] !== undefined &&
                        notes[marker.number] !== marker.note
                      )
                        void updateMarkers({
                          action: "update",
                          number: marker.number,
                          note: notes[marker.number],
                        });
                    }}
                  />
                  {marker.kind === "ai" && (
                    <>
                      <small>
                        {t(
                          {
                            pending: "Pending",
                            review: "Awaiting review",
                            refine: "Refine",
                            resolved: "Resolved",
                          }[marker.status],
                        )}
                      </small>
                      <button
                        onClick={() =>
                          void updateMarkers({
                            action: "update",
                            number: marker.number,
                            status:
                              marker.status === "resolved"
                                ? "pending"
                                : "resolved",
                          })
                        }
                      >
                        {t(marker.status === "resolved" ? "Reopen" : "Resolve")}
                      </button>
                      {marker.status === "review" && (
                        <button
                          onClick={() =>
                            void updateMarkers({
                              action: "update",
                              number: marker.number,
                              status: "refine",
                            })
                          }
                        >
                          {t("Refine")}
                        </button>
                      )}
                    </>
                  )}
                  <button
                    onClick={() =>
                      void updateMarkers({
                        action: "remove",
                        number: marker.number,
                      })
                    }
                  >
                    {t("Delete")}
                  </button>
                </div>
              );
            }
            return (
              <section
                className="local-review"
                aria-label={t("Review")}
                onKeyDown={(event) => {
                  if (event.altKey && event.key.toLowerCase() === "b") {
                    event.preventDefault();
                    toggleCompare();
                  }
                }}
              >
                {currentRound && (
                  <>
                    <h3>
                      R{currentRound.number} · {currentRound.title}
                    </h3>
                    {currentRound.note && <p>{currentRound.note}</p>}
                    <label>
                      {t("Compare with")}{" "}
                      <select
                        value={compareTarget}
                        onChange={(event) => {
                          setCompareTarget(event.target.value);
                          setComparison(null);
                        }}
                      >
                        <option value="previous">{t("Previous round")}</option>
                        <option value="formal">{t("Formal version")}</option>
                        <option value="raw">{t("AI original")}</option>
                        {review.rounds
                          .filter((item) => item.id !== round)
                          .flatMap((item) => [
                            <option key={item.id} value={item.id}>
                              R{item.number}
                            </option>,
                            <option
                              key={item.id + ":raw"}
                              value={item.id + ":raw"}
                            >
                              R{item.number} · {t("AI original")}
                            </option>,
                          ])}
                      </select>
                    </label>
                    <button aria-keyshortcuts="Alt+B" onClick={() => toggleCompare()}>
                      {t(comparison ? "Show current" : "Compare")}
                    </button>
                    {!comparison && (
                      <div className="local-actions">
                        {review.active === round && (
                          <>
                            <button
                              onClick={() =>
                                void perform(() => transition("accept"))
                              }
                            >
                              {t("Accept candidate")}
                            </button>
                            <button
                              onClick={() =>
                                void perform(() => transition("back"))
                              }
                            >
                              {t(
                                currentRound.parent
                                  ? "Back one round"
                                  : "Return to formal project",
                              )}
                            </button>
                            <button
                              onClick={() => {
                                if (confirm(t("Discard this proposal group?")))
                                  void perform(() => transition("discard"));
                              }}
                            >
                              {t("Discard group")}
                            </button>
                          </>
                        )}
                      </div>
                    )}
                    <details open ref={changeList}>
                      <summary>
                        {focus ? t("Changes for marker {number}", { number: "#" + focus.number }) : t("Changes")}
                        {" "}({shownChanges.length})
                      </summary>
                      {focus && <>
                        {currentRound.markerNumbers?.includes(focus.number) && <small>{t("Linked to this submission")}</small>}
                        <button onClick={() => toggleCompare(focus)}>{t(comparison ? "Show current marker view" : "Compare at marker")}</button>
                        <button onClick={() => setFocusedMarker(null)}>{t("Show all changes")}</button>
                        {!shownChanges.length && <p>{t("No timeline changes matched this marker.")}</p>}
                      </>}
                      {shownChanges.map((change) => (
                        <div key={change.id} className="local-actions">
                          <button
                            onClick={() => {
                              if (change.deleted)
                                setComparison({
                                  document: currentRound.baseline,
                                  frame: change.start,
                                  label: t("Previous round"),
                                });
                              else {
                                seek(comparison ? align(currentRound.draft, comparison.document, change.start, change.before?.start, change.id).frame : change.start);
                              }
                            }}
                          >
                            {change.labels.map(t).join(" · ")} {change.name}
                          </button>
                          {!change.deleted && (
                            <button
                              onClick={() => {
                                setLoop(
                                  loop?.start === change.start &&
                                    loop?.end === change.end
                                    ? null
                                    : change,
                                );
                                seek(comparison ? align(currentRound.draft, comparison.document, change.start, change.before?.start, change.id).frame : change.start);
                              }}
                            >
                              {t(
                                loop?.start === change.start &&
                                  loop?.end === change.end
                                  ? "Stop loop"
                                  : "Loop",
                              )}
                            </button>
                          )}
                        </div>
                      ))}
                    </details>
                  </>
                )}
                <details open>
                  <summary>{t("AI markers")}</summary>
                  {visible
                    .filter(
                      (marker) =>
                        marker.kind === "ai" && marker.status !== "resolved",
                    )
                    .map(markerRow)}
                  <button disabled={!selectedFeedback.length || Boolean(comparison) || (review?.active ?? null) !== round}
                    onClick={() => void perform(copyFeedback)}>{t("Copy feedback for Codex")}</button>
                  {feedback && <textarea readOnly aria-label={t("Feedback for Codex")} value={feedback}
                    onFocus={(event) => event.currentTarget.select()} />}
                  <button
                    disabled={
                      !visible.some(
                        (marker) =>
                          marker.selected &&
                          marker.kind === "ai" &&
                          marker.status !== "resolved",
                      )
                    }
                    onClick={() =>
                      void updateMarkers({
                        action: "update",
                        status: "resolved",
                        numbers: visible
                          .filter(
                            (marker) => marker.selected && marker.kind === "ai",
                          )
                          .map((marker) => marker.number),
                      })
                    }
                  >
                    {t("Resolve selection")}
                  </button>
                </details>
                <details>
                  <summary>{t("Resolved")}</summary>
                  {visible
                    .filter(
                      (marker) =>
                        marker.kind === "ai" && marker.status === "resolved",
                    )
                    .map(markerRow)}
                </details>
                <details>
                  <summary>{t("Personal notes")}</summary>
                  {visible
                    .filter((marker) => marker.kind === "note")
                    .map(markerRow)}
                </details>
                <details>
                  <summary>{t("History")}</summary>
                  {!round && (
                    <button
                      onClick={() => {
                        const name = prompt(t("Checkpoint name"));
                        if (name)
                          void perform(async () => {
                            await flush();
                            await api(route + "/checkpoint", { name });
                            await refresh();
                          });
                      }}
                    >
                      {t("Save named checkpoint")}
                    </button>
                  )}
                  {review?.rounds.map((item) => (
                    <div className="local-actions" key={item.id}>
                      <button
                        onClick={() =>
                          setComparison({ document: item.raw, frame, label: "R" + item.number + " · " + t("AI original") })
                        }
                      >
                        R{item.number} · {t("AI original")} · {t(item.status)}
                      </button>
                      <button
                        onClick={() =>
                          setComparison({ document: item.draft, frame, label: "R" + item.number })
                        }
                      >
                        {t("Preview draft")}
                      </button>
                      {item.id !== review.active && item.id !== round &&
                        !review.rounds.some(candidate => candidate.parent === item.id) &&
                        !markers.some(marker => marker.round === item.id) && (
                        <button onClick={() => {
                          if (confirm(t("Remove this history entry?")))
                            void perform(async () => {
                              await api(route + "/prune", { round: item.id });
                              setComparison(null);
                              await refresh();
                            });
                        }}>{t("Remove")}</button>
                      )}
                    </div>
                  ))}
                  {[...(review?.history ?? [])].reverse().map((item) => (
                    <div className="local-actions" key={item.id}>
                      <button
                        onClick={() =>
                          void perform(async () =>
                            setComparison({
                              document: await api(
                                route + "/version/" + item.id,
                              ),
                              frame, label: "V" + item.revision,
                            }),
                          )
                        }
                      >
                        V{item.revision} · {t(item.source)} {item.name} ·{" "}
                        {new Date(item.time).toLocaleString()}
                      </button>
                      <button
                        onClick={() =>
                          void perform(async () => {
                            await flush();
                            const data = await refresh();
                            await api(route + "/restore", {
                              id: item.id,
                              expectedRevision: data.formal.graph.revision,
                            });
                            await switchTo(null);
                            await refresh();
                          })
                        }
                      >
                        {t("Restore")}
                      </button>
                      {review.history.at(-1)?.id !== item.id && (
                        <button
                          onClick={() => {
                            if (confirm(t("Remove this history entry?")))
                              void perform(async () => {
                                await api(route + "/prune", { id: item.id });
                                await refresh();
                              });
                          }}
                        >
                          {t("Remove")}
                        </button>
                      )}
                    </div>
                  ))}
                </details>
                {comparison && (
                  <button onClick={() => setComparison(null)}>
                    {t("Close comparison")}
                  </button>
                )}
              </section>
            );
          },
        }}
      />
    </>
  );
}

createRoot(document.getElementById("root")).render(
  <I18nProvider>
    <App />
  </I18nProvider>,
);
