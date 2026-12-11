import React, { useState, useEffect, useRef } from "react";
import { useI18n } from "./i18n.js";
import { clearPreviewCache } from "./asset-preview.js";
import { clearAudioPeaks } from "./audio-peaks.js";
import type { TimelineCommand } from "./timeline.js";
import type { EditorExportOptions, EditorServices } from "@prompthon/video-studio-core";
import { MediaSetup } from "./media-panel.js";

const defaults = {
  select: "v", razor: "b", hand: "h", split: "mod+b", "trim-left": "q", "trim-right": "w",
  copy: "mod+c", cut: "mod+x", paste: "mod+v", duplicate: "mod+d", "ripple-delete": "shift+delete",
  delete: "delete", freeze: "f", mute: "m", snap: "n", skim: "alt+s", undo: "mod+z", redo: "mod+shift+z",
  save: "mod+s", export: "mod+e", "review-mark": "shift+m",
};
export type Shortcut = keyof typeof defaults;
export const editorShortcuts = Object.keys(defaults) as Shortcut[];
export type Settings = {
  theme: "system" | "light" | "dark";
  left: number;
  right: number;
  timeline: number;
  side: "normal" | "swap";
  library: boolean;
  inspector: boolean;
  keyframes: boolean;
  snap: boolean;
  follow: boolean;
  quality: "full" | "half" | "quarter";
  skim: boolean;
  shortcuts: Record<Shortcut, string>;
};
export const defaultWorkbench: Settings = {
  theme: "system", left: 265, right: 302, timeline: 270, side: "normal", library: true, inspector: true,
  keyframes: false, snap: true, follow: false, skim: false, quality: "full", shortcuts: defaults,
};
export function useWorkbench(scope: string) {
  const key = `prompthon:workbench:${scope}`;
  const load = () => {
    try {
      const value = JSON.parse(localStorage.getItem(key) ?? "{}");
      return { ...defaultWorkbench, ...value, shortcuts: { ...defaults, ...value.shortcuts } } as Settings;
    } catch { return defaultWorkbench; }
  };
  const [entry, setEntry] = useState(() => ({ key, settings: load() }));
  const settings = entry.key === key ? entry.settings : load();
  const setSettings = (change: React.SetStateAction<Settings>) => setEntry(current => ({
    key, settings: typeof change === "function" ? change(current.key === key ? current.settings : settings) : change,
  }));
  useEffect(() => {
    if (entry.key !== key) return;
    try { localStorage.setItem(key, JSON.stringify(entry.settings)); } catch {}
  }, [key, entry]);
  return [settings, setSettings] as const;
}
export function keyChord(e: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey">) {
  const key = e.key.toLowerCase();
  if (["meta", "control", "shift", "alt"].includes(key)) return "";
  return [e.metaKey || e.ctrlKey ? "mod" : "", e.shiftKey ? "shift" : "", e.altKey ? "alt" : "", key].filter(Boolean).join("+");
}
const names: Partial<Record<Shortcut, string>> = {
  select: "Select tool", razor: "Razor tool", hand: "Pan tool", split: "Split at playhead", "trim-left": "Trim left",
  "trim-right": "Trim right", "ripple-delete": "Ripple delete", snap: "吸附", skim: "Skim preview",
};
export const isTimelineShortcut = (value: Shortcut): value is Shortcut & TimelineCommand =>
  ["split", "trim-left", "trim-right", "copy", "cut", "paste", "duplicate", "delete", "ripple-delete", "freeze", "mute"].includes(value);

export function WorkbenchSettings({ settings, onChange, services, initial, workspace }: {
  settings: Settings; onChange: (change: Settings) => void;
  services?: EditorServices; initial?: "appearance" | "shortcuts" | "models" | "workspace";
  workspace?: React.ReactNode;
}) {
  const { t } = useI18n();
  const [tab, setTab] = useState(initial ?? "appearance");
  const [binding, setBinding] = useState<Shortcut>();
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const patch = (value: Partial<Settings>) => onChange({ ...settings, ...value });
  return <div>
    <div className="vs-tabs">
      {(["appearance", "shortcuts", ...(services ? ["models"] : []), ...(workspace ? ["workspace"] : [])] as const).map(value =>
        <button key={value} type="button" aria-pressed={tab === value} onClick={() => { setTab(value as typeof tab); setBinding(undefined); }}>{t(value)}</button>)}
    </div>
    {tab === "appearance" && <div className="vs-settings-appearance">
      <label className="vs-field">{t("Theme")} <select value={settings.theme}
        onChange={e => patch({ theme: e.target.value as Settings["theme"] })}>
        <option value="system">{t("System")}</option><option value="light">{t("Light")}</option><option value="dark">{t("Dark")}</option>
      </select></label>
      {([["library", "Media library"], ["inspector", "Inspector"], ["keyframes", "Keyframe panel"]] as const).map(([name, label]) =>
        <label className="vs-row" key={name}><input type="checkbox" checked={settings[name]} onChange={e => patch({ [name]: e.target.checked })} />{t(label)}</label>)}
      <div className="vs-row">
        <button onClick={() => patch({ side: settings.side === "normal" ? "swap" : "normal" })}>{t("Swap side panels")}</button>
        <button onClick={() => patch({ left: defaultWorkbench.left, right: defaultWorkbench.right, timeline: defaultWorkbench.timeline, side: "normal", library: true, inspector: true, keyframes: false })}>{t("Reset layout")}</button>
        <button onClick={() => { clearPreviewCache(); clearAudioPeaks(); setMessage(t("Preview cache cleared")); }}>{t("Clear preview cache")}</button>
      </div>
    </div>}
    {tab === "shortcuts" && <div className="vs-key-settings">
      {editorShortcuts.map(command => <div className="vs-row" key={command}>
        <span>{t(names[command] ?? command)}</span><span className="vs-spacer" />
        <button type="button" onClick={() => { setBinding(command); setError(""); }}
          onKeyDown={e => {
            if (binding !== command) return;
            const chord = keyChord(e);
            e.preventDefault();
            e.stopPropagation();
            if (chord === "escape") { setBinding(undefined); return; }
            if (!chord) return;
            const occupied = editorShortcuts.find(key => key !== command && settings.shortcuts[key] === chord);
            if (occupied) { setError(t("Shortcut already used.")); return; }
            patch({ shortcuts: { ...settings.shortcuts, [command]: chord } });
            setBinding(undefined); setError("");
          }}>{binding === command ? t("Press keys…") : settings.shortcuts[command]}</button>
        <button type="button" aria-label={t("Reset") + " " + command}
          onClick={() => {
            const occupied = editorShortcuts.find(key => key !== command && settings.shortcuts[key] === defaults[command]);
            if (occupied) { setError(t("Shortcut already used.")); return; }
            patch({ shortcuts: { ...settings.shortcuts, [command]: defaults[command] } }); setError("");
          }}>↺</button>
      </div>)}
      <button onClick={() => { patch({ shortcuts: { ...defaults } }); setError(""); }}>{t("Reset shortcuts")}</button>
    </div>}
    {tab === "models" && services && <MediaSetup services={services.media} />}
    {tab === "workspace" && workspace}
    {error && <p className="vs-error" role="alert">{error}</p>}
    {message && <p role="status">{message}</p>}
  </div>;
}
export function PanelDivider({ orientation, label, value, min, max, reversed, onResize }: {
  orientation: "horizontal" | "vertical"; label: string; value: number; min: number; max: number;
  reversed?: boolean; onResize: (value: number) => void;
}) {
  const resize = (amount: number) => onResize(Math.min(max, Math.max(min, Math.round(value + (reversed ? -amount : amount)))));
  return <div className={`vs-divider ${orientation}`} role="separator" tabIndex={0}
    aria-label={label} aria-orientation={orientation} aria-valuemin={min} aria-valuemax={max} aria-valuenow={value}
    onKeyDown={e => {
      const minus = orientation === "vertical" ? "ArrowLeft" : "ArrowUp";
      const plus = orientation === "vertical" ? "ArrowRight" : "ArrowDown";
      if (e.key === plus || e.key === minus) { e.preventDefault(); resize(e.key === plus ? 16 : -16); }
    }}
    onPointerDown={e => {
      if (e.button !== 0) return;
      e.preventDefault();
      const prop = orientation === "vertical" ? "clientX" : "clientY";
      const start = e[prop];
      const el = e.currentTarget;
      el.setPointerCapture(e.pointerId);
      const move = (event: PointerEvent) => resize(event[prop] - start);
      const stop = () => {
        el.removeEventListener("pointermove", move); el.removeEventListener("pointerup", stop); el.removeEventListener("pointercancel", stop);
      };
      el.addEventListener("pointermove", move);
      el.addEventListener("pointerup", stop, { once: true });
      el.addEventListener("pointercancel", stop, { once: true });
    }} />;
}

export function ExportOptions({ name, width, height, fps, total, frame, range, available, cloud, preview, onExport, onArchive, onHistory }: {
  name: string; width: number; height: number; fps: number; total: number; frame: number; range?: [number, number];
  available: boolean; cloud: boolean; preview?: React.ReactNode; onExport: (options: EditorExportOptions) => void; onArchive: () => void;
  onHistory?: () => void;
}) {
  const { t } = useI18n();
  const [format, setFormat] = useState<EditorExportOptions["format"] | "zip">("mp4");
  const [trim, setTrim] = useState(false);
  const [start, setStart] = useState(range?.[0] ?? 0);
  const [end, setEnd] = useState(range?.[1] ?? total);
  const [filename, setFilename] = useState(name.replace(/[\\/:*?"<>|]/g, "-").slice(0, 100));
  const [quality, setQuality] = useState<NonNullable<EditorExportOptions["quality"]>>("standard");
  const [scale, setScale] = useState<0.5 | 1>(1);
  const [saveToBinding, setSaveToBinding] = useState(cloud);
  const startFrame = format === "png" ? frame : trim ? start : 0;
  const endFrame = format === "png" ? frame + 1 : trim ? end : total;
  const bitrate = (quality === "draft" ? 4 : quality === "high" ? 14 : 8) * width * height * scale * scale / 2073600;
  const size = Math.max(0, (endFrame - startFrame) / fps * bitrate / 8);
  const even = [width,height].every(n => Math.floor(n * scale) % 2 === 0);
  const valid = typeof filename === "string" && filename.trim().length > 0 && endFrame > startFrame &&
    startFrame >= 0 && endFrame <= total && (format !== "mp4" || even);
  return <form onSubmit={e => {
    e.preventDefault();
    if (format === "zip") onArchive();
    else if (valid && available) onExport({ format, name: filename.trim(), startFrame, endFrame, quality, scale, saveToBinding });
  }}>
    {preview && <div className="vs-export-preview">{preview}</div>}
    <p className="vs-export-summary">{width} × {height} · {fps} fps · {(total / fps).toFixed(2)}s</p>
    <div className="vs-two">
      <label className="vs-field">{t("Format")}<select value={format} onChange={e => setFormat(e.target.value as typeof format)}>
        <option value="mp4">H.264 MP4</option><option value="zip">{t("Editable ZIP")}</option><option value="wav">WAV</option><option value="png">PNG</option>
      </select></label>
      {format !== "zip" && <label className="vs-field">{t("File name")}<input required value={filename} maxLength={120} onChange={e => setFilename(e.target.value)} /></label>}
    </div>
    {(format === "mp4" || format === "png") && <div className="vs-two">
      <label className="vs-field">{t("Resolution")}<select value={scale} onChange={e => setScale(Number(e.target.value) as 1 | 0.5)}>
        <option value={1}>{width} × {height}</option><option value={0.5}>{Math.floor(width / 2)} × {Math.floor(height / 2)}</option>
      </select></label>
      {format === "mp4" && <label className="vs-field">{t("Quality")}<select value={quality} onChange={e => setQuality(e.target.value as typeof quality)}>
        <option value="draft">{t("Draft")}</option><option value="standard">{t("Standard")}</option><option value="high">{t("High")}</option>
      </select></label>}
    </div>}
    {format === "png" && <p>{t("Export the current frame")} · {frame}</p>}
    {(format === "mp4" || format === "wav") && <>
      <label className="vs-row"><input type="checkbox" checked={trim} onChange={e => setTrim(e.target.checked)} />{t("Export range")}</label>
      {trim && <div className="vs-two">
        <label className="vs-field">{t("Start frame")}<input type="number" min={0} max={total - 1} value={start} onChange={e => setStart(Math.floor(Number(e.target.value)))} /></label>
        <label className="vs-field">{t("End frame (exclusive)")}<input type="number" min={1} max={total} value={end} onChange={e => setEnd(Math.floor(Number(e.target.value)))} /></label>
      </div>}
    </>}
    {format !== "zip" && cloud && <label className="vs-row"><input type="checkbox" checked={saveToBinding}
      onChange={e => setSaveToBinding(e.target.checked)} />{t("Also save to project storage")}</label>}
    {format !== "zip" && (!available || format === "mp4" && !even) &&
      <p className="vs-error">{t(!available ? "Resolve missing media before exporting." : "MP4 needs even output dimensions.")}</p>}
    <div className="vs-row">
      <button className="vs-primary" disabled={(format !== "zip" && !valid) || !available}>{t("Export")}{format === "mp4" ? ` · ~${size.toFixed(1)} MB` : ""}</button>
      {onHistory && <button type="button" onClick={onHistory}>{t("Recent export")}</button>}
    </div>
  </form>;
}
export function TimecodeField({ value, onCommit }: { value: string; onCommit: (value: string) => void }) {
  const { t } = useI18n();
  const focus = useRef(false);
  const [draft, setDraft] = useState(value);
  useEffect(() => { if (!focus.current) setDraft(value); }, [value]);
  return <input className="vs-timecode" aria-label={t("Playhead timecode")} value={draft}
    onFocus={e => { focus.current = true; e.target.select(); }}
    onBlur={() => { focus.current = false; if (draft !== value) onCommit(draft); setDraft(value); }}
    onKeyDown={e => { if (e.key === "Enter") e.currentTarget.blur(); }}
    onChange={e => setDraft(e.target.value)} />;
}
