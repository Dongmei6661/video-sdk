import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  mkdtemp,
  mkdir,
  readFile,
  rm,
  truncate,
  writeFile,
} from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { RenderInternals } from "@remotion/renderer";
import path from "node:path";
import { tmpdir } from "node:os";
import { chromium } from "playwright-core";
import {
  defaultSegment,
  diffGraph,
  scenes,
  children,
  updateNode,
} from "@prompthon/video-contracts";
import { insertSegment, parseSrt } from "@prompthon/video-editor-ui";
import { startServer } from "./server.mjs";
import { browserExecutable } from "./exports.mjs";

const root = await mkdtemp(path.join(tmpdir(), "promeo-smoke-"));
const catalog = path.join(root, "catalog");
const folder = path.join(root, "中文项目");
const server = await startServer(catalog, 0);
const exec = promisify(execFile);
const cli = async (...args) =>
  JSON.parse(
    (
      await exec(
        process.execPath,
        [fileURLToPath(new URL("cli.mjs", import.meta.url)), ...args],
        { env: { ...process.env, PROMEO_DATA: catalog }, windowsHide: true },
      )
    ).stdout,
  );
let browser;
const api = async (route, body) => {
  const response = await fetch(
    server.origin + "/api/video-local/projects" + route,
    {
      method: body === undefined ? "GET" : "POST",
      headers: {
        Authorization: "Bearer " + server.token,
        "Content-Type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    },
  );
  const result = await response.json();
  assert.ok(response.ok, JSON.stringify(result));
  return result;
};
async function exportProject(route, document, timeout = 180000) {
  let job = await api(route + "/exports", { document });
  const limit = Date.now() + timeout;
  while (["queued", "rendering"].includes(job.status) && Date.now() < limit) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    const response = await fetch(
      server.origin + "/api/video-local/jobs/" + job.id,
      {
        headers: { Authorization: "Bearer " + server.token },
      },
    );
    job = await response.json();
  }
  assert.equal(job.status, "completed", JSON.stringify(job));
  return "Promeo-" + job.id + ".mp4";
}
try {
  browser = await chromium.launch({
    executablePath: browserExecutable(),
    headless: true,
  });
  const page = await browser.newPage({
    locale: "en",
    viewport: { width: 1100, height: 850 },
  });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(server.origin);
  await page.getByRole("button", { name: "New project" }).click();
  await page.getByLabel("Project folder").fill(folder);
  await page.getByLabel("Project name").fill("Smoke test");
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Review", exact: true }).click();
  await page.getByRole("button", { name: "Mark for AI", exact: true }).click();
  await page.getByRole("button", { name: "#1 · 0:00" }).waitFor();
  const { project } = await api("/current");
  const route = "/" + project.id;
  const input = await cli("project", "inspect", "--project", project.id);
  const document = updateNode(
    input.document,
    input.document.graph.rootIssueId,
    { background: "#ee5544" },
  );
  const proposalFile = path.join(root, "proposal.json");
  await writeFile(
    proposalFile,
    JSON.stringify({
      ...input,
      document,
      revision: input.document.graph.revision,
      requestId: randomUUID(),
      title: "New background",
      markers: [1],
    }),
  );
  const round = await cli(
    "proposal",
    "submit",
    proposalFile,
    "--project",
    project.id,
  );
  await page.getByRole("button", { name: "New proposal · Preview" }).click();
  await page.getByText("Candidate R" + round.number).waitFor();
  await page.getByRole("button", { name: "Review", exact: true }).click();
  await page.getByRole("button", { name: "Compare", exact: true }).click();
  await page.locator(".vs-review-comparison").waitFor();
  await page.getByRole("button", { name: "Show current" }).click();
  const reviewed = await cli("project", "inspect", "--project", project.id);
  const handEdit = updateNode(reviewed.document, reviewed.document.graph.rootIssueId, {
    background: "#8844cc",
  });
  await api(route + "/changes?round=" + round.id, diffGraph(reviewed.document.graph, handEdit.graph));
  const refinedBase = await cli("project", "inspect", "--project", project.id);
  const nextFile = path.join(root, "proposal-refined.json");
  await writeFile(nextFile, JSON.stringify({
    ...refinedBase,
    document: updateNode(refinedBase.document, refinedBase.document.graph.rootIssueId, { description: "Refined candidate" }),
    revision: refinedBase.document.graph.revision,
    requestId: randomUUID(),
    title: "Refined draft",
  }));
  const next = await cli("proposal", "submit", nextFile, "--project", project.id);
  await page.getByRole("button", { name: "New proposal · Preview" }).click();
  await page.getByText("Candidate R" + next.number, { exact: true }).waitFor();
  await page.getByRole("button", { name: "Review", exact: true }).click();
  await page.getByRole("button", { name: "Back one round" }).click();
  await page.getByText(/Candidate R1 · Hand edited/).waitFor();
  await page.getByRole("button", { name: "Review", exact: true }).click();
  await page.getByRole("button", { name: "Accept candidate" }).click();
  await page.getByText("Formal version V2").waitFor();
  const savedFormal = await api(route);
  assert.equal(savedFormal.document.graph.issues.find(issue => issue.id === savedFormal.document.graph.rootIssueId).metadata.video.background, "#8844cc");
  await page.getByRole("button", { name: "Undo AI application" }).click();
  await page.getByText("Formal version V3").waitFor();
  assert.deepEqual(errors, []);
  console.log("Browser workflow passed");
  if (process.env.PROMEO_SMOKE_RENDER) {
    const executable = (type) =>
      RenderInternals.getExecutablePath({
        type,
        indent: false,
        logLevel: "error",
        binariesDirectory: null,
      });
    const ffmpeg = process.env.PROMEO_FFMPEG || "ffmpeg";
    const source = path.join(root, "录屏.mp4");
    const pixels = path.join(root, "red.rgb");
    const samples = path.join(root, "tone.pcm");
    const picture = Buffer.alloc(160 * 90 * 3 * 60);
    for (let index = 0; index < picture.length; index += 3)
      picture[index] = 220;
    const wave = Buffer.alloc(88200 * 2);
    for (let index = 0; index < 88200; index++)
      wave.writeInt16LE(
        Math.round(4096 * Math.sin((index * 2 * Math.PI * 440) / 44100)),
        index * 2,
      );
    await Promise.all([writeFile(pixels, picture), writeFile(samples, wave)]);
    await exec(ffmpeg, [
      "-v",
      "error",
      "-f",
      "rawvideo",
      "-pixel_format",
      "rgb24",
      "-video_size",
      "160x90",
      "-framerate",
      "30",
      "-i",
      pixels,
      "-f",
      "s16le",
      "-ar",
      "44100",
      "-ac",
      "1",
      "-i",
      samples,
      "-t",
      "2",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      source,
    ]);
    const { assets } = await cli(
      "assets",
      "import",
      source,
      "--project",
      project.id,
    );
    const snapshot = (await api(route)).document;
    const scene = scenes(snapshot.graph)[0];
    const layer = children(snapshot.graph, scene.issue.id)[0];
    let candidate = insertSegment(snapshot, layer.id, {
      ...defaultSegment("video", 30),
      asset: assets[0],
      durationInFrames: 60,
      width: 1920,
      height: 1080,
    }).document;
    const caption = {
      ...defaultSegment("caption", 30),
      startFrame: 60,
      durationInFrames: 24,
      width: 1920,
      height: 200,
      cues: parseSrt("1\n00:00:00,000 --> 00:00:00,700\nSmoke caption\n", 30),
    };
    candidate = insertSegment(candidate, layer.id, caption).document;
    await api(route + "/proposal", {
      document: candidate,
      direct: true,
      base: snapshot.graph.revision,
      revision: snapshot.graph.revision,
      requestId: randomUUID(),
      title: "Import audio, footage and subtitles",
    });
    const saved = (await api(route)).document;
    const rendered = path.join(
      folder,
      "Exports",
      await exportProject(route, saved),
    );
    const bytes = await readFile(rendered);
    assert.equal(bytes.toString("ascii", 4, 8), "ftyp");
    if (process.env.PROMEO_SMOKE_OUTPUT)
      await writeFile(process.env.PROMEO_SMOKE_OUTPUT, bytes);
    await exec(ffmpeg, [
      "-v",
      "error",
      "-xerror",
      "-i",
      rendered,
      "-f",
      "null",
      "-",
    ]);
    const probe = JSON.parse(
      (
        await exec(executable("ffprobe"), [
          "-v",
          "error",
          "-show_streams",
          "-of",
          "json",
          rendered,
        ])
      ).stdout,
    );
    assert.equal(
      probe.streams.some((stream) => stream.codec_type === "audio"),
      true,
    );
    assert.equal(
      probe.streams.find((stream) => stream.codec_type === "video").width,
      1920,
    );
    await page.reload();
    await page.getByRole("button", { name: /Smoke test/ }).click();
    await page
      .locator(".vs-top-menu > summary")
      .filter({ hasText: /^File$/ })
      .click();
    const srtDownload = page.waitForEvent("download");
    await page.getByRole("button", { name: "Export captions (SRT)" }).click();
    assert.match(
      await readFile(await (await srtDownload).path(), "utf8"),
      /Smoke caption/,
    );
    const archiveDownload = page.waitForEvent("download");
    await page.getByRole("button", { name: "Editable ZIP" }).click();
    const archiveCopy = path.join(root, "portable copy");
    await mkdir(archiveCopy);
    const reopened = await api("/import", {
      path: await (await archiveDownload).path(),
      folder: archiveCopy,
    });
    const reloaded = await api("/" + reopened.id);
    assert.equal(
      reloaded.document.graph.issues.length,
      saved.graph.issues.length,
    );
    const vertical = updateNode(
      reloaded.document,
      reloaded.document.graph.rootIssueId,
      { width: 1080, height: 1920 },
    );
    await api("/" + reopened.id + "/proposal", {
      document: vertical,
      direct: true,
      base: vertical.graph.revision,
      revision: vertical.graph.revision,
      requestId: randomUUID(),
      title: "Vertical preset",
    });
    const verticalFile = path.join(
      archiveCopy,
      "Exports",
      await exportProject(
        "/" + reopened.id,
        (await api("/" + reopened.id)).document,
      ),
    );
    await exec(ffmpeg, [
      "-v",
      "error",
      "-xerror",
      "-i",
      verticalFile,
      "-f",
      "null",
      "-",
    ]);
    const verticalInfo = JSON.parse(
      (
        await exec(executable("ffprobe"), [
          "-v",
          "error",
          "-show_streams",
          "-of",
          "json",
          verticalFile,
        ])
      ).stdout,
    );
    assert.equal(
      verticalInfo.streams.find((stream) => stream.codec_type === "video")
        .height,
      1920,
    );
    await truncate(source, 601 * 1024 * 1024);
    const large = (
      await cli("assets", "import", source, "--project", project.id)
    ).assets[0];
    const access = await api(
      route + "/assets/" + large.id + "/" + large.version + "/access",
    );
    const response = await fetch(access.url, {
      headers: { Authorization: "Bearer " + server.token, Range: "bytes=0-63" },
    });
    assert.equal(response.status, 206);
    assert.equal((await response.arrayBuffer()).byteLength, 64);
    console.log(
      "Landscape and portrait MP4 full decode, audio stream, SRT, ZIP roundtrip, CLI and >600 MiB range streaming passed",
    );
  }
  if (process.env.PROMEO_SMOKE_ARCHIVE) {
    const archiveFolder = path.join(root, "Field Session copy");
    await mkdir(archiveFolder);
    const imported = await api("/import", {
      path: process.env.PROMEO_SMOKE_ARCHIVE,
      folder: archiveFolder,
    });
    const { items } = await api("/" + imported.id + "/assets");
    assert.ok(items.length > 0);
    for (const { asset } of items)
      await api(
        "/" +
          imported.id +
          "/assets/" +
          asset.id +
          "/" +
          asset.version +
          "/access",
      );
    await page.reload();
    await page.getByText(imported.name, { exact: true }).click();
    await page.locator(".vs-play").waitFor();
    await page.locator(".vs-canvas-message").waitFor({ state: "hidden" });
    await page.locator(".vs-play").click();
    await page.locator(".vs-play[aria-label='Pause']").waitFor();
    await page.locator(".vs-play").click();
    assert.deepEqual(errors, []);
    console.log(
      "Field Session archive opened in the editor and all referenced assets resolved (" +
        items.length +
        ")",
    );
    if (process.env.PROMEO_SMOKE_FULL_ARCHIVE) {
      const route = "/" + imported.id;
      const input = await api(route + "/inspect");
      const document = updateNode(input.document, input.document.graph.rootIssueId, {
        name: imported.name + " QA",
      });
      const round = await api(route + "/proposal", {
        ...input,
        document,
        revision: input.document.graph.revision,
        requestId: randomUUID(),
        title: "Field Session review",
      });
      await page.getByRole("button", { name: "New proposal · Preview" }).click();
      await page.getByRole("button", { name: "Review", exact: true }).click();
      await page.getByRole("button", { name: "Accept candidate" }).click();
      await page.getByText("Formal version V" + (round.base + 1)).waitFor();
      const saved = (await api(route)).document;
      const rendered = path.join(archiveFolder, "Exports",
        await exportProject(route, saved, 900000));
      await exec(process.env.PROMEO_FFMPEG || "ffmpeg",
        ["-v", "error", "-xerror", "-i", rendered, "-f", "null", "-"]);
      console.log("Field Session candidate accepted and full MP4 decoded");
    }
  }
} finally {
  await browser?.close();
  await server.close();
  await rm(root, { recursive: true, force: true });
}
