import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { copyFile, mkdir, realpath, stat, rm } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { fail } from "./projects.mjs";

const require = createRequire(import.meta.url);
const rendererRequire = createRequire(require.resolve("@remotion/renderer"));
const probe =
  process.env.PROMEO_FFPROBE ||
  rendererRequire("@remotion/renderer").RenderInternals.getExecutablePath({
    type: "ffprobe",
    indent: false,
    logLevel: "error",
    binariesDirectory: null,
  });
const exec = promisify(execFile);
const mime = {
  mp4: "video/mp4",
  mov: "video/quicktime",
  m4v: "video/mp4",
  webm: "video/webm",
  mkv: "video/x-matroska",
  wav: "audio/wav",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  ogg: "audio/ogg",
  aac: "audio/aac",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  svg: "image/svg+xml",
  json: "application/json",
  lottie: "application/json",
  ttf: "font/ttf",
  otf: "font/otf",
  woff: "font/woff",
  woff2: "font/woff2",
  srt: "application/x-subrip",
  cube: "text/plain",
};

export function mimeFor(file) {
  return (
    mime[path.extname(file.split("?")[0]).slice(1).toLowerCase()] ??
    "application/octet-stream"
  );
}

async function fingerprint(file) {
  const info = await stat(file);
  if (!info.isFile()) fail("Select a media file.");
  const digest = createHash("sha256");
  for await (const chunk of createReadStream(file)) digest.update(chunk);
  const after = await stat(file);
  if (info.size !== after.size || info.mtimeMs !== after.mtimeMs)
    fail("The media file changed during import.", 409);
  return {
    size: info.size,
    sha256: digest.digest("hex"),
    modified: info.mtimeMs,
  };
}

function location(folder, file) {
  const relative = path.relative(folder, file);
  return relative.startsWith(".." + path.sep) || path.isAbsolute(relative)
    ? file
    : relative;
}

export async function importMedia(project, input, upload) {
  const storage = path.join(project.folder, "Promeo", "assets");
  const name = path.basename(input.name || input.path || "media");
  let staged;
  try {
    if (upload) {
      await mkdir(storage, { recursive: true });
      staged = path.join(storage, randomUUID() + path.extname(name));
      await pipeline(upload, createWriteStream(staged, { flags: "wx" }));
    } else if (!path.isAbsolute(input.path ?? ""))
      fail("Enter an absolute media path.");
    const source = staged ?? (await realpath(input.path));
    const fingerprinted = await fingerprint(source);
    const previous = project
      .read()
      .assets.find(
        (row) =>
          row.asset.sha256 === fingerprinted.sha256 && row.asset.name === name,
      );
    if (previous && (input.policy !== "copy" || previous.policy === "copy")) {
      try {
        await mediaPath(project, previous);
        return previous.asset;
      } catch {
        /* Import again to repair the unavailable location. */
      }
    }
    const mimeType = mimeFor(name);
    let metadata = {};
    if (
      /^(audio|video|image)\//.test(mimeType) &&
      mimeType !== "image/svg+xml"
    ) {
      const { stdout } = await exec(
        probe,
        ["-v", "error", "-show_format", "-show_streams", "-of", "json", source],
        { windowsHide: true },
      );
      const info = JSON.parse(stdout);
      const video = info.streams.find(
        (stream) => stream.codec_type === "video",
      );
      const durationSeconds = Number(info.format.duration);
      metadata = {
        width: video?.width,
        height: video?.height,
        durationSeconds:
          Number.isFinite(durationSeconds) && durationSeconds > 0
            ? durationSeconds
            : undefined,
      };
    }
    if (!staged && input.policy === "copy") {
      await mkdir(storage, { recursive: true });
      staged = path.join(storage, randomUUID() + path.extname(name));
      await copyFile(source, staged);
    }
    const file = staged ?? source;
    const current = await stat(file);
    const asset = previous?.asset ?? {
      id: randomUUID(),
      version: "1",
      name,
      mimeType,
      sha256: fingerprinted.sha256,
      size: fingerprinted.size,
      ...metadata,
    };
    const row = {
      asset,
      file: location(project.folder, file),
      origin: file,
      modified: current.mtimeMs,
      policy: staged ? "copy" : "reference",
      category: input.category || "media",
      revision: 1,
    };
    project.mutate((state) => {
      const same = state.assets.findIndex(
        (item) =>
          item.asset.id === asset.id && item.asset.version === asset.version,
      );
      if (same < 0) state.assets.push(row);
      else state.assets[same] = row;
    });
    staged = undefined;
    return asset;
  } finally {
    if (staged) await rm(staged, { force: true });
  }
}

export async function mediaPath(project, row) {
  if (!row) fail("Media was not registered.", 404);
  const file = path.resolve(project.folder, row.file);
  const info = await stat(file).catch(() => null);
  if (
    !info?.isFile() ||
    info.size !== row.asset.size ||
    info.mtimeMs !== row.modified
  )
    fail("Reconnect missing or changed media: " + row.asset.name, 404);
  return file;
}

export async function relink(project, row, file) {
  if (!path.isAbsolute(file)) fail("Enter an absolute media path.");
  file = await realpath(file);
  const info = await fingerprint(file);
  if (info.sha256 !== row.asset.sha256)
    fail("The file does not match the original media.");
  project.mutate((state) => {
    const updated = state.assets.find(
      (item) =>
        item.asset.id === row.asset.id &&
        item.asset.version === row.asset.version,
    );
    Object.assign(updated, {
      file: location(project.folder, file),
      origin: file,
      modified: info.modified,
      policy: "reference",
    });
  });
  return row.asset;
}

export async function streamFile(request, response, file, contentType) {
  const { size } = await stat(file);
  const { range } = request.headers;
  let start = 0,
    end = size - 1;
  if (range) {
    const parsed = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (parsed && (parsed[1] || parsed[2])) {
      start = parsed[1]
        ? Number(parsed[1])
        : Math.max(0, size - Number(parsed[2]));
      end = parsed[1] && parsed[2] ? Math.min(end, Number(parsed[2])) : end;
    } else start = size;
    if (start >= size || start > end) {
      response.writeHead(416, { "Content-Range": "bytes */" + size }).end();
      return;
    }
  }
  response.writeHead(range ? 206 : 200, {
    "Content-Type": contentType,
    "Accept-Ranges": "bytes",
    "Content-Length": end - start + 1,
    ...(range
      ? { "Content-Range": "bytes " + start + "-" + end + "/" + size }
      : {}),
  });
  if (request.method === "HEAD" || !size) response.end();
  else {
    const stream = createReadStream(file, { start, end });
    response.on("close", () => stream.destroy());
    stream.on("error", () => response.destroy());
    stream.pipe(response);
  }
}
