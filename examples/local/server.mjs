import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { mkdir, readFile, stat, writeFile, rm } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readVideoArchive } from "@prompthon/video-renderer/archive";
import {
  localProjectSnapshot,
  restoredDocument,
} from "@prompthon/video-studio-core";
import {
  Projects,
  fail,
  draftOf,
  applyEditorChange,
  appendHistory,
  roundOf,
  submit,
  review,
  changeMarkers,
} from "./projects.mjs";
import {
  importMedia,
  mediaPath,
  relink,
  streamFile,
  mimeFor,
} from "./media.mjs";
import { pickPath } from "./picker.mjs";
import { Exports } from "./exports.mjs";
import { Components } from "./components.mjs";

export const workspaceDirectory =
  process.env.PROMEO_DATA || path.join(homedir(), ".promeo");

async function jsonBody(request) {
  if (request.method === "GET") return {};
  if (request.headers["content-type"]?.split(";")[0] !== "application/json")
    fail("Expected JSON.");
  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > 32 * 1024 * 1024) fail("Project JSON exceeds 32 MiB.", 413);
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks));
}

function send(response, value, status = 200) {
  response
    .writeHead(status, { "Content-Type": "application/json" })
    .end(JSON.stringify(value));
}

async function importProject(projects, input) {
  if (
    !path.isAbsolute(input.path ?? "") ||
    !path.isAbsolute(input.folder ?? "")
  )
    fail("Enter absolute archive and project paths.");
  if ((await stat(input.path)).size > 600 * 1024 * 1024)
    fail("The archive exceeds 600 MiB.", 413);
  const { document, assets } = await readVideoArchive(
    await readFile(input.path),
  );
  document.projectId = randomUUID();
  document.teamId = null;
  const directory = path.join(input.folder, "Promeo", "assets");
  if (existsSync(path.join(input.folder, "Promeo", "project.sqlite")))
    fail("This folder already contains a project.", 409);
  await mkdir(directory, { recursive: true });
  const copies = [];
  const staged = [];
  try {
    for (const { asset, bytes } of assets.values()) {
      const file = path.join(
        directory,
        randomUUID() + path.extname(asset.name),
      );
      staged.push(file);
      await writeFile(file, bytes, { flag: "wx" });
      copies.push({
        asset,
        file: path.relative(input.folder, file),
        origin: file,
        modified: (await stat(file)).mtimeMs,
        policy: "copy",
        category: asset.category ?? "media",
        revision: 1,
      });
    }
    return projects.open(input.folder, { document, assets: copies }).summary();
  } catch (error) {
    await Promise.all(
      staged.map((file) => rm(file, { force: true }).catch(() => {})),
    );
    throw error;
  }
}

export async function startServer(
  directory = workspaceDirectory,
  port = Number(process.env.PROMEO_PORT || 5180),
) {
  const projects = new Projects(directory);
  const exports = new Exports();
  const components = new Components(projects.catalog, directory);
  const token = randomUUID();
  const staticRoot = fileURLToPath(new URL("dist/", import.meta.url));
  const subscriptions = new Set();
  let origin;

  async function route(request, response) {
    if (request.headers.host !== new URL(origin).host)
      fail("Unexpected host.", 403);
    const url = new URL(request.url, origin);
    const parts = url.pathname
      .split("/")
      .filter(Boolean)
      .map(decodeURIComponent);
    const method = request.method;
    const post = method === "POST";
    if (!["GET", "HEAD", "POST"].includes(method))
      fail("Method unavailable.", 405);
    if (parts[0] === "render-media" && parts.length === 3 && !post) {
      const media = exports.jobs.get(parts[1])?.files.get(parts[2]);
      if (!media) fail("Render media unavailable.", 404);
      response.setHeader("Access-Control-Allow-Origin", "*");
      return streamFile(request, response, media.file, media.asset.mimeType);
    }
    if (request.headers.origin && request.headers.origin !== origin)
      fail("Unexpected origin.", 403);

    if (parts[0] !== "api") {
      if (
        post ||
        (parts.length && (parts[0] !== "assets" || parts.length !== 2))
      )
        fail("Page unavailable.", 404);
      const name = parts.length ? path.basename(parts[1]) : "index.html";
      const file = path.join(staticRoot, parts.length ? "assets" : "", name);
      if (!existsSync(file)) fail("Build the local web app first.", 404);
      if (!parts.length)
        response.setHeader(
          "Set-Cookie",
          "promeo=" + token + "; HttpOnly; SameSite=Strict; Path=/",
        );
      return streamFile(
        request,
        response,
        file,
        {
          ".html": "text/html; charset=utf-8",
          ".js": "text/javascript",
          ".css": "text/css",
        }[path.extname(file)] ?? mimeFor(file),
      );
    }
    if (parts[1] !== "video-local") fail("Unknown API.", 404);
    if (
      request.headers.authorization !== "Bearer " + token &&
      !request.headers.cookie?.split(/;\s*/).includes("promeo=" + token)
    )
      fail("Open the local app or connect with the CLI.", 401);

    const [, , resource, id, action, assetId, version, operation] = parts;
    if (resource === "jobs") {
      if (
        action === "download" &&
        !post &&
        exports.get(id).status === "completed"
      )
        return streamFile(
          request,
          response,
          exports.jobs.get(id).file,
          "video/mp4",
        );
      return send(
        response,
        post && action === "cancel" ? exports.cancel(id) : exports.get(id),
      );
    }
    if (resource !== "projects") fail("Unknown API.", 404);
    if (id === "components" && !post) return send(response, { items: components.list() });
    if (id === "pick-path" && post) {
      const { kind } = await jsonBody(request);
      return send(response, { path: await pickPath(kind) });
    }
    if (!id) {
      if (!post) return send(response, { items: projects.list() });
      const input = await jsonBody(request);
      if (!input.folder || !input.name?.trim())
        fail("Name and project folder are required.");
      if (!path.isAbsolute(input.folder))
        fail("Enter an absolute project folder path.");
      mkdirSync(input.folder, { recursive: true });
      return send(response, projects.open(input.folder, input).summary(), 201);
    }
    if (id === "open" && post)
      return send(
        response,
        projects.open((await jsonBody(request)).folder).summary(),
      );
    if (id === "import" && post)
      return send(
        response,
        await importProject(projects, await jsonBody(request)),
        201,
      );
    if (id === "current" && !post) {
      const active = projects.catalog
        .prepare("SELECT id FROM active WHERE slot=1")
        .get();
      return send(response, {
        project: active ? projects.get(active.id).summary() : null,
      });
    }
    const project = projects.get(id);
    const round = url.searchParams.get("round") || undefined;
    if (action === "activate" && post) {
      await jsonBody(request);
      projects.catalog
        .prepare("INSERT OR REPLACE INTO active VALUES (1,?)")
        .run(id);
      return send(response, project.summary());
    }
    if (action === "deactivate" && post) {
      await jsonBody(request);
      projects.catalog.prepare("DELETE FROM active WHERE id=?").run(id);
      return send(response, { ok: true });
    }
    if (action === "forget" && post) {
      await jsonBody(request);
      projects.catalog.prepare("DELETE FROM active WHERE id=?").run(id);
      projects.catalog.prepare("DELETE FROM projects WHERE id=?").run(id);
      project.db.close();
      projects.opened.delete(id);
      return send(response, { ok: true });
    }
    if (action === "events" && !post) {
      response.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
      });
      let previous;
      const push = () => {
        try {
          const document = draftOf(project.read(), round);
          if (document.graph.revision === previous) return;
          previous = document.graph.revision;
          response.write(
            "event: project\ndata: " +
              JSON.stringify(localProjectSnapshot(document)) +
              "\n\n",
          );
        } catch {
          response.end();
        }
      };
      const timer = setInterval(push, 300);
      subscriptions.add(response);
      response.on("close", () => {
        clearInterval(timer);
        subscriptions.delete(response);
      });
      return push();
    }
    if (action === "assets") {
      if (post && assetId === "upload")
        return send(response, {
          asset: await importMedia(
            project,
            {
              name: url.searchParams.get("name"),
              category: url.searchParams.get("category"),
              policy: "copy",
            },
            request,
          ),
        });
      if (post && assetId === "path") {
        const input = await jsonBody(request);
        if (Array.isArray(input.paths)) {
          const assets = [];
          for (const file of input.paths)
            assets.push(await importMedia(project, { ...input, path: file }));
          return send(response, { assets });
        }
        return send(response, { asset: await importMedia(project, input) });
      }
      const state = project.read();
      if (!assetId) {
        const query = url.searchParams.get("q")?.toLowerCase() ?? "";
        return send(response, {
          items: state.assets
            .filter((row) => row.asset.name.toLowerCase().includes(query))
            .map((row) => ({ ...row, origin: path.resolve(project.folder, row.file) })),
        });
      }
      const row = state.assets.find(
        (row) => row.asset.id === assetId && row.asset.version === version,
      );
      if (!row) fail("Asset unavailable.", 404);
      if (operation === "relink" && post)
        return send(response, {
          asset: await relink(project, row, (await jsonBody(request)).path),
        });
      const file = await mediaPath(project, row);
      if (operation === "access" && !post)
        return send(response, {
          asset: row.asset,
          version,
          url:
            origin +
            "/api/video-local/projects/" +
            [id, "assets", assetId, version, "file"]
              .map(encodeURIComponent)
              .join("/"),
          expiresIn: 3600,
        });
      if (operation === "file" && !post) {
        response.setHeader(
          "Content-Security-Policy",
          "default-src 'none'; sandbox",
        );
        return streamFile(request, response, file, row.asset.mimeType);
      }
      fail("Unknown asset operation.", 404);
    }
    if (!post) {
      const state = project.read();
      switch (action) {
        case "review":
          return send(response, {
            rounds: state.rounds,
            active: state.active,
            markers: state.markers,
            formal: state.document,
            history: state.history.map(({ document, ...entry }) => ({
              ...entry,
              revision: document.graph.revision,
            })),
          });
        case "history":
          return send(response, {
            items: state.history.map((entry) => ({
              ...entry,
              revision: entry.document.graph.revision,
              actorId: entry.source,
              createdAt: entry.time,
              document: undefined,
            })),
          });
        case "version": {
          const entry = state.history.find((item) => item.id === assetId);
          if (!entry) fail("History entry unavailable.", 404);
          return send(response, entry.document);
        }
        case "inspect":
          return send(response, {
            id,
            folder: project.folder,
            base:
              roundOf(state, round ?? state.active)?.base ??
              state.document.graph.revision,
            parent: round ?? state.active,
            document: draftOf(state, round ?? state.active),
            active: state.active,
          });
        case undefined:
          return send(response, localProjectSnapshot(draftOf(state, round)));
        default:
          fail("Unknown project operation.", 404);
      }
    }
    const input = await jsonBody(request);
    switch (action) {
      case "components":
        return send(response, assetId
          ? await components.insert(project, round, assetId, input)
          : await components.save(project, round, input), 201);
      case "changes":
        return send(
          response,
          project.mutate((state) => applyEditorChange(state, round, input)),
        );
      case "proposal": {
        const candidate = project.mutate((state) => submit(state, input));
        return send(
          response,
          candidate,
          candidate.status === "stale" ? 409 : 201,
        );
      }
      case "review":
        return send(
          response,
          project.mutate((state) => {
            review(state, input);
            return { active: state.active };
          }),
        );
      case "markers":
        return send(
          response,
          project.mutate((state) => changeMarkers(state, input)),
        );
      case "checkpoint":
        return send(
          response,
          project.mutate((state) => {
            if (round) fail("Checkpoints apply to the formal project.");
            appendHistory(
              state,
              state.document,
              "checkpoint",
              String(input.name || "Checkpoint"),
            );
            return { ok: true };
          }),
        );
      case "restore":
        return send(
          response,
          project.mutate((state) => {
            if (input.expectedRevision !== state.document.graph.revision)
              fail("The project changed.", 409);
            const entry = input.id
              ? state.history.find((item) => item.id === input.id)
              : state.history.findLast(
                  (item) => item.document.graph.revision === input.revision,
                );
            if (!entry) fail("History entry unavailable.", 404);
            appendHistory(
              state,
              restoredDocument(state.document, entry.document),
              "restore",
              entry.name,
            );
            return localProjectSnapshot(state.document);
          }),
        );
      case "prune":
        return send(
          response,
          project.mutate((state) => {
            if (input.round) {
              const child = state.rounds.find((item) => item.parent === input.round);
              const anchored = state.markers.some((item) => item.round === input.round);
              if (state.active === input.round || child || anchored)
                fail("This candidate is still used by review history or a marker.", 409);
              state.rounds = state.rounds.filter((item) => item.id !== input.round);
              return { ok: true };
            }
            if (state.history.at(-1).id === input.id)
              fail("The current version must be kept.");
            state.history = state.history.filter(
              (entry) => entry.id !== input.id,
            );
            return { ok: true };
          }),
        );
      case "exports": {
        const saved = draftOf(project.read(), round);
        if (input.document?.graph?.revision !== saved.graph.revision)
          fail("Save or refresh the current project before export.", 409);
        return send(
          response,
          await exports.create(project, saved, origin),
          201,
        );
      }
      default:
        fail("Unknown project operation.", 404);
    }
  }

  const server = createServer((request, response) => {
    response.setHeader("X-Content-Type-Options", "nosniff");
    void route(request, response).catch((error) => {
      if (response.headersSent) return response.destroy();
      send(
        response,
        {
          error: {
            code: error.code || "promeo_request_failed",
            message: error.message,
          },
        },
        error.status ?? (error.code === "ENOENT" ? 404 : 400),
      );
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  origin = "http://127.0.0.1:" + server.address().port;
  writeFileSync(
    path.join(directory, "connection.json"),
    JSON.stringify({ origin, token }),
    { mode: 0o600 },
  );
  async function close() {
    for (const response of subscriptions) response.end();
    await new Promise((resolve) => server.close(resolve));
    projects.close();
    await rm(path.join(directory, "connection.json"), { force: true });
  }
  return { origin, token, close };
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const service = await startServer();
  console.log("Promeo · " + service.origin);
  process.once("SIGINT", () => {
    void service.close();
  });
}
