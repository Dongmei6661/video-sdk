#!/usr/bin/env node
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";

const directory = process.env.PROMEO_DATA || path.join(homedir(), ".promeo");
const connectionFile = path.join(directory, "connection.json");
const [group, verb, ...args] = process.argv.slice(2);
const flags = new Map();
const positional = [];
for (let index = 0; index < args.length; index++) {
  const arg = args[index];
  if (
    ["--copy", "--selected", "--direct", "--formal", "--pending"].includes(arg)
  )
    flags.set(arg, true);
  else if (
    arg.startsWith("--") &&
    args[index + 1] &&
    !args[index + 1].startsWith("--")
  )
    flags.set(arg, args[++index]);
  else if (arg.startsWith("--")) throw new Error("Missing argument for " + arg);
  else positional.push(arg);
}

async function connect() {
  const read = async () => {
    const info = JSON.parse(await readFile(connectionFile, "utf8"));
    if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(info.origin))
      throw new Error("Unexpected service address.");
    const response = await fetch(info.origin + "/api/video-local/projects", {
      headers: { Authorization: "Bearer " + info.token },
      signal: AbortSignal.timeout(1000),
    });
    if (!response.ok) throw new Error("Local service is unavailable.");
    return info;
  };
  try {
    return await read();
  } catch {}
  const child = spawn(
    process.execPath,
    [fileURLToPath(new URL("server.mjs", import.meta.url))],
    {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    },
  );
  child.unref();
  for (let attempt = 0; attempt < 35; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 200));
    try {
      return await read();
    } catch {}
  }
  throw new Error("Cannot connect to the Promeo local service.");
}

async function main() {
  if (!group || group === "--help")
    return {
      usage: [
        "project current | list | create --folder PATH --name NAME [--width N --height N --fps N] | open PATH | inspect [--formal]",
        "assets list | import PATH... [--copy]",
        "markers list [--ids 1,2 | --selected | --pending]",
        "proposal inspect | submit FILE [--direct]",
        "history list | export",
        "Use --project ID to select a project explicitly.",
      ],
    };
  const { origin, token } = await connect();
  const api = async (route, input) => {
    const response = await fetch(origin + "/api/video-local/projects" + route, {
      method: input === undefined ? "GET" : "POST",
      headers: {
        Authorization: "Bearer " + token,
        ...(input === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: input === undefined ? undefined : JSON.stringify(input),
      signal: AbortSignal.timeout(300000),
    });
    const result = await response.json();
    if (!response.ok)
      throw Object.assign(
        new Error(result.error?.message ?? "Submission saved as stale."),
        { detail: result },
      );
    return result;
  };
  if (group === "project" && verb === "list") return api("");
  if (group === "project" && verb === "open")
    return api("/open", { folder: path.resolve(positional[0]) });
  if (group === "project" && verb === "create")
    return api("", {
      folder: path.resolve(flags.get("--folder") || process.cwd()),
      name: flags.get("--name") || path.basename(process.cwd()),
      width: Number(flags.get("--width") ?? 1920),
      height: Number(flags.get("--height") ?? 1080),
      fps: Number(flags.get("--fps") ?? 30),
    });
  let id = flags.get("--project");
  if (!id) {
    const [list, current] = await Promise.all([api(""), api("/current")]);
    const cwd = process.cwd();
    const nearby = list.items.filter((item) => {
      const relative = path.relative(item.folder, cwd);
      return (
        relative === "" ||
        (!relative.startsWith(".." + path.sep) &&
          relative !== ".." &&
          !path.isAbsolute(relative))
      );
    });
    if (
      nearby.length > 1 ||
      (nearby[0] && current.project && nearby[0].id !== current.project.id)
    )
      throw new Error(
        "Project targets disagree. Select one with --project ID.",
      );
    id = nearby[0]?.id ?? current.project?.id;
  }
  if (!id) throw new Error("Open a project or supply --project ID.");
  const route = "/" + encodeURIComponent(id);
  const inspect = async () => {
    if (!flags.has("--formal")) return api(route + "/inspect");
    const snapshot = await api(route);
    return {
      id,
      base: snapshot.document.graph.revision,
      parent: null,
      document: snapshot.document,
    };
  };
  const command = [group, verb].filter(Boolean).join(" ");
  switch (command) {
    case "project current":
      return (await api("")).items.find((item) => item.id === id) ?? { id };
    case "project inspect":
      return inspect();
    case "assets list":
      return api(route + "/assets");
    case "assets import": {
      if (!positional.length)
        throw new Error("Provide at least one media path.");
      return api(route + "/assets/path", {
        paths: positional.map((file) => path.resolve(file)),
        policy: flags.has("--copy") ? "copy" : "reference",
      });
    }
    case "markers list": {
      const review = await api(route + "/review");
      const explicit = flags.get("--ids")?.split(",").map(Number);
      return review.markers.filter(
        (marker) =>
          marker.kind === "ai" &&
          (explicit
            ? explicit.includes(marker.number)
            : marker.status !== "resolved" &&
              (flags.has("--selected") ? marker.selected : true)),
      );
    }
    case "proposal inspect":
      return api(route + "/review");
    case "proposal submit": {
      const input = JSON.parse(await readFile(positional[0], "utf8"));
      if (input.document?.projectId !== id)
        throw new Error(
          "The proposal does not belong to the selected project.",
        );
      if (
        !Number.isSafeInteger(input.revision) ||
        !Number.isSafeInteger(input.base)
      )
        throw new Error(
          "Supply the observed draft revision and formal baseline from project inspect.",
        );
      return api(route + "/proposal", {
        ...input,
        requestId: input.requestId ?? randomUUID(),
        direct: flags.has("--direct"),
      });
    }
    case "history list":
      return api(route + "/history");
    case "export": {
      const snapshot = await api(route);
      return api(route + "/exports", { document: snapshot.document });
    }
    default:
      throw new Error("Unknown command. Use --help.");
  }
}

try {
  console.log(JSON.stringify(await main(), null, 2));
} catch (error) {
  console.error(
    JSON.stringify({
      error: error.message,
      candidate: error.detail?.id,
      status: error.detail?.status,
    }),
  );
  process.exitCode = 1;
}
