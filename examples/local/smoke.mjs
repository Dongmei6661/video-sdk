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
  segments,
} from "@prompthon/video-contracts";
import { addLayer, insertSegment, parseSrt } from "@prompthon/video-editor-ui";
import { align } from "./review.mjs";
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
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: server.origin });
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(server.origin);
  await page.getByRole("button", { name: "New project" }).click();
  let selection = folder;
  const pickerKinds = [];
  await page.route("**/projects/pick-path", route => {
    pickerKinds.push(route.request().postDataJSON().kind);
    return route.fulfill({ json: { path: selection } });
  });
  await page.getByRole("button", { name: "Browse…" }).click();
  await page.waitForFunction(value => document.querySelector('[name="folder"]').value === value, folder);
  selection = null;
  await page.getByRole("button", { name: "Browse…" }).click();
  await page.waitForFunction(() => !document.querySelector('.local-path button').disabled);
  assert.equal(await page.getByLabel("Project folder").inputValue(), folder);
  assert.deepEqual(pickerKinds, ["folder", "folder"]);
  await page.getByLabel("Project name").fill("Smoke test");
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByLabel("Playhead ruler").click({ button: "right", position: { x: 12, y: 12 } });
  await page.getByRole("menuitem", { name: "Mark for AI" }).click();
  const markerForm = page.getByRole("dialog", { name: "Add marker" });
  await markerForm.getByLabel("Optional note").fill("Review the opening");
  await markerForm.getByRole("button", { name: "Save marker" }).click();
  await markerForm.waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "Review", exact: true }).click();
  await page.getByRole("button", { name: "#1 · 0:00" }).waitFor();
  assert.equal(await page.getByLabel("Note #1").inputValue(), "Review the opening");
  const { project } = await api("/current");
  const route = "/" + project.id;
  const initial = (await api(route)).document;
  const layer = children(initial.graph, scenes(initial.graph)[0].issue.id)[0];
  const title = insertSegment(initial, layer.id, {
    ...defaultSegment("text", 30), name: "Opening title", startFrame: 0, durationInFrames: 30,
  });
  await api(route + "/changes", diffGraph(initial.graph, title.document.graph));
  const logoFile = path.join(root, "logo.png");
  await writeFile(logoFile, Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2i0AAAAASUVORK5CYII=", "base64",
  ));
  const [logo] = (await api(route + "/assets/path", { paths: [logoFile] })).assets;
  const input = await cli("project", "inspect", "--project", project.id);
  const colored = updateNode(
    input.document,
    input.document.graph.rootIssueId,
    { background: "#ee5544" },
  );
  const first = updateNode(colored, title.issue.id, { color: "#ffd386" });
  const titles = insertSegment(first, layer.id, {
    ...defaultSegment("caption", 30), name: "Second title", startFrame: 40, durationInFrames: 30,
  }).document;
  const overlay = addLayer(titles, scenes(titles.graph)[0].issue.id);
  const document = insertSegment(overlay.document, overlay.issue.id, {
    ...defaultSegment("image", 30), name: "Reusable logo", asset: logo, startFrame: 45, durationInFrames: 25,
  }).document;
  const moved = updateNode(document, title.issue.id, { startFrame: 6 });
  assert.deepEqual(align(document, moved, 12, 0, title.issue.id), { frame: 18, exact: true });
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
  assert.deepEqual(round.markerNumbers, [1]);
  await page.getByRole("button", { name: "#1 · 0:00" }).click();
  await page.getByText("Changes for marker #1 (1)", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Text color Opening title" }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Added Second title" }).count(), 0);
  await page.getByLabel("Select for AI #1").click();
  await page.getByRole("button", { name: "Copy feedback for Codex" }).click();
  await page.getByText("Feedback copied for Codex").waitFor();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  assert.ok(copied.includes(round.id) && copied.includes(project.id));
  assert.match(copied, /--ids 1\b/);
  assert.match(copied, /Review the opening/);
  await page.getByRole("button", { name: "Compare at marker", exact: true }).click();
  await page.getByText(/Comparison version · Previous round/).waitFor();
  await page.locator(".vs-play").click();
  await page.locator(".vs-play[aria-label='Pause']").waitFor();
  await page.locator(".vs-play").click();
  await page.getByRole("button", { name: "Next frame", exact: true }).click();
  assert.equal(await page.locator(".vs-source-monitor, .vs-review-comparison").count(), 0);
  await page.getByRole("button", { name: "Show current marker view", exact: true }).click();
  const opening = page.locator(".vs-clip").filter({ hasText: "Opening title" });
  const second = page.locator(".vs-clip").filter({ hasText: "Second title" });
  await opening.click();
  await second.click({ modifiers: ["Shift"] });
  assert.equal(await opening.getAttribute("aria-pressed"), "true");
  assert.equal(await second.getAttribute("aria-pressed"), "true");
  const clipMenu = page.getByRole("menu", { name: "Clip actions" });
  await page.getByRole("button", { name: "Clip actions" }).click();
  await clipMenu.getByRole("menuitem", { name: "Mark for AI" }).waitFor();
  await clipMenu.getByRole("menuitem", { name: "Split at playhead" }).waitFor();
  await page.keyboard.press("Escape");
  await clipMenu.waitFor({ state: "hidden" });
  await opening.click();
  await second.click({ modifiers: ["Shift"] });
  await second.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Add personal note" }).click();
  await markerForm.getByText("2 clips", { exact: true }).waitFor();
  await markerForm.getByLabel("Optional note").fill("Check both titles");
  await markerForm.getByRole("button", { name: "Save marker" }).click();
  await markerForm.waitFor({ state: "hidden" });
  const reviewTrack = page.locator(".vs-review-ruler .vs-ruler-content");
  await reviewTrack.scrollIntoViewIfNeeded();
  const rangeStart = await reviewTrack.evaluate(element => {
    const { left, top } = element.getBoundingClientRect();
    const y = top + 19;
    for (let offset = 25; offset < 65; offset++) {
      const x = left + offset;
      if (document.elementFromPoint(x, y) === element) return { x, y };
    }
    return null;
  });
  assert.ok(rangeStart, "Expected an empty position on the review track");
  await page.mouse.move(rangeStart.x, rangeStart.y);
  await page.mouse.down();
  await page.mouse.move(rangeStart.x + 25, rangeStart.y, { steps: 4 });
  await page.mouse.up();
  await markerForm.getByLabel("Optional note").fill("Shorten this section");
  await markerForm.getByRole("button", { name: "Save marker" }).click();
  await markerForm.waitFor({ state: "hidden" });
  const { markers } = await api(route + "/review");
  assert.equal(markers[1].kind, "note");
  assert.equal(markers[1].note, "Check both titles");
  assert.equal(markers[1].ids.length, 2);
  assert.equal(markers[2].kind, "ai");
  assert.equal(markers[2].note, "Shorten this section");
  assert.ok(markers[2].end > markers[2].start);
  await opening.press("Enter");
  await second.click({ modifiers: ["Shift"] });
  await page.locator(".vs-clip").filter({ hasText: "Reusable logo" }).click({ modifiers: ["Shift"] });
  await page.locator(".local-components > summary").click();
  await page.getByLabel("Component name").fill("Field Session outro");
  await page.getByRole("button", { name: "Save selected clips" }).click();
  await page.locator(".local-status").filter({ hasText: /Component saved/ }).waitFor()
    .catch(async (error) => { throw new Error(await page.locator(".local-status").textContent() || error.message); });
  const { items: components } = await api("/components");
  assert.equal(components[0].count, 3);
  await page.locator(".local-components > summary").click();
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
  await page.getByText("Formal version V" + (input.base + 1)).waitFor();
  const savedFormal = await api(route);
  assert.equal(savedFormal.document.graph.issues.find(issue => issue.id === savedFormal.document.graph.rootIssueId).metadata.video.background, "#8844cc");
  await page.getByRole("button", { name: "Undo AI application" }).click();
  await page.getByText("Formal version V" + (input.base + 2)).waitFor();
  const target = await api("", {
    folder: path.join(root, "Component destination"), name: "Component destination", width: 1920, height: 1080, fps: 30,
  });
  const targetRoute = "/" + target.id;
  await page.reload();
  await page.getByRole("button", { name: /^Component destination/ }).click();
  await page.locator(".local-components > summary").click();
  await page.getByRole("button", { name: "Insert component Field Session outro" }).click();
  await page.locator(".local-status").filter({ hasText: /Component inserted at playhead/ }).waitFor()
    .catch(async (error) => { throw new Error(await page.locator(".local-status").textContent() || error.message); });
  const pasted = (await api(targetRoute)).document;
  const pastedClips = segments(pasted.graph);
  assert.deepEqual(pastedClips.map(clip => [clip.data.name, clip.startFrame]), [
    ["Opening title", 0], ["Second title", 40], ["Reusable logo", 45],
  ]);
  assert.equal(pastedClips[0].data.color, "#ffd386");
  assert.notEqual(pastedClips[0].issue.id, title.issue.id);
  const access = await api(targetRoute + "/assets/" + logo.id + "/" + logo.version + "/access");
  const logoResponse = await fetch(access.url, { headers: { Authorization: "Bearer " + server.token } });
  assert.deepEqual(Buffer.from(await logoResponse.arrayBuffer()), await readFile(logoFile));
  const renamed = updateNode(pasted, pastedClips[0].issue.id, { text: "Next event" });
  await api(targetRoute + "/changes", diffGraph(pasted.graph, renamed.graph));
  await page.reload();
  await page.getByRole("button", { name: /^Component destination/ }).click();
  await page.locator(".vs-clip").filter({ hasText: "Reusable logo" }).waitFor();
  assert.equal(segments((await api(targetRoute)).document.graph)[0].data.text, "Next event");
  const invalidInsert = await fetch(server.origin + "/api/video-local/projects" + targetRoute + "/components/" + components[0].id, {
    method: "POST",
    headers: { Authorization: "Bearer " + server.token, "Content-Type": "application/json" },
    body: JSON.stringify({ revision: pasted.graph.revision, start: 5 }),
  });
  assert.equal(invalidInsert.status, 409);
  assert.equal(segments((await api(targetRoute)).document.graph).length, 3);
  assert.deepEqual(errors, []);
  console.log("Browser workflow passed, including marker-focused review, Codex clipboard and reusable clips with media");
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
    const fieldRoute = "/" + imported.id;
    const field = (await api(fieldRoute)).document;
    const openingClips = segments(field.graph).filter(clip => clip.startFrame < 30 && clip.endFrame <= 240);
    const fieldSelection = [
      openingClips.find(clip => clip.data.type === "image"),
      openingClips.find(clip => clip.data.type === "text"),
    ];
    assert.ok(fieldSelection.every(Boolean), "Field Session cover must contain an image and a title");
    const reusable = await api(fieldRoute + "/components", {
      name: "Field Session cover", ids: fieldSelection.map(clip => clip.issue.id),
    });
    const destination = await api("", {
      folder: path.join(root, "Field cover reuse"), name: "Field cover reuse", ...reusable.format,
    });
    const destRoute = "/" + destination.id;
    const base = (await api(destRoute)).document;
    const applied = await api(destRoute + "/components/" + reusable.id, { start: 30, revision: base.graph.revision });
    assert.equal(segments(applied.document.graph).length, 2);
    if (process.env.PROMEO_SMOKE_COMPONENT_EXPORT) {
      const rendered = path.join(destination.folder, "Exports", await exportProject(destRoute, applied.document));
      const ffmpeg = process.env.PROMEO_FFMPEG || RenderInternals.getExecutablePath({
        type: "ffmpeg", indent: false, logLevel: "error", binariesDirectory: null,
      });
      await exec(ffmpeg, ["-v", "error", "-xerror", "-i", rendered,
        "-c:v", "rawvideo", "-c:a", "pcm_s16le", "-f", "null", "-"]);
      console.log("Field Session cover component inserted into a clean project and full MP4 decoded");
    }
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
