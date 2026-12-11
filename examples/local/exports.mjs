import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { bundle } from "@remotion/bundler";
import {
  makeCancelSignal,
  renderMedia,
  selectComposition,
} from "@remotion/renderer";
import {
  duration,
  projectData,
  referencedAssets,
} from "@prompthon/video-contracts";
import { fail } from "./projects.mjs";
import { mediaPath } from "./media.mjs";

export function browserExecutable() {
  return [
    process.env.PROMEO_BROWSER,
    ...["PROGRAMFILES", "PROGRAMFILES(X86)", "LOCALAPPDATA"]
      .filter((key) => process.env[key])
      .flatMap((key) =>
        [
          "Google/Chrome/Application/chrome.exe",
          "Microsoft/Edge/Application/msedge.exe",
        ].map((relative) => path.join(process.env[key], relative)),
      ),
  ].find((candidate) => candidate && existsSync(candidate));
}

export class Exports {
  jobs = new Map();
  queue = Promise.resolve();
  serveUrl;

  async create(project, document, origin) {
    const { width, height, fps } = projectData(document.graph);
    if (
      width % 2 ||
      height % 2 ||
      width > 4096 ||
      height > 4096 ||
      !Number.isInteger(fps) ||
      duration(document.graph) < 1
    )
      fail(
        "MP4 requires even dimensions up to 4096 pixels and an integer frame rate.",
      );
    const rows = project.read().assets;
    const media = {};
    const job = {
      id: randomUUID(),
      projectId: document.projectId,
      revision: document.graph.revision,
      status: "queued",
      progress: 0,
      cloudStatus: "not-required",
      cancel: makeCancelSignal(),
      files: new Map(),
    };
    for (const asset of referencedAssets(document.graph)) {
      const row = rows.find(
        (item) =>
          item.asset.id === asset.id && item.asset.version === asset.version,
      );
      const file = await mediaPath(project, row);
      const token = randomUUID();
      job.files.set(token, { file, asset });
      media[asset.id + "@" + asset.version] =
        origin + "/render-media/" + job.id + "/" + token;
    }
    this.jobs.set(job.id, job);
    this.queue = this.queue.then(async () => {
      if (job.status === "cancelled") return;
      try {
        const directory = path.join(project.folder, "Exports");
        await mkdir(directory, { recursive: true });
        job.file = path.join(directory, "Promeo-" + job.id + ".mp4");
        job.status = "rendering";
        this.serveUrl ??= await bundle({
          entryPoint: fileURLToPath(
            new URL("render-entry.tsx", import.meta.url),
          ),
          gitSource: null,
          enableCaching: false,
        });
        if (job.status === "cancelled") return;
        const inputProps = { document, media };
        const browser = browserExecutable();
        const composition = await selectComposition({
          serveUrl: this.serveUrl,
          id: "Promeo",
          inputProps,
          browserExecutable: browser,
          logLevel: "error",
        });
        if (job.status === "cancelled") return;
        await renderMedia({
          composition,
          serveUrl: this.serveUrl,
          inputProps,
          browserExecutable: browser,
          logLevel: "error",
          codec: "h264",
          outputLocation: job.file,
          concurrency: 2,
          cancelSignal: job.cancel.cancelSignal,
          onProgress: ({ progress }) => {
            job.progress = progress;
          },
        });
        if (job.status !== "cancelled") {
          job.status = "completed";
          job.downloadUrl =
            origin + "/api/video-local/jobs/" + job.id + "/download";
        }
      } catch (error) {
        if (job.status !== "cancelled") {
          job.status = "failed";
          job.error = error.message;
        }
      } finally {
        job.files.clear();
        if (job.file && job.status !== "completed")
          await rm(job.file, { force: true }).catch(() => {});
      }
    });
    return this.get(job.id);
  }

  get(id) {
    const job = this.jobs.get(id);
    if (!job) fail("Export job was not found.", 404);
    const { files, cancel, file, ...summary } = job;
    return summary;
  }

  cancel(id) {
    this.get(id);
    const job = this.jobs.get(id);
    if (["queued", "rendering"].includes(job.status)) {
      job.status = "cancelled";
      job.files.clear();
      job.cancel.cancel();
    }
    return this.get(id);
  }
}
