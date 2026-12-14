#!/usr/bin/env node
/**
 * 60-second demo capture for the zero-key local preview.
 *
 * Zero dependencies. Uses the system Chromium in headless mode, driven over
 * raw CDP with Node's built-in WebSocket (Node >= 22), then stitches the real
 * screenshots into docs/assets/demo.mp4 + demo.gif with ffmpeg.
 *
 * Reproducible by anyone:
 *   node packages/preview/scripts/capture-demo.mjs
 *
 * Requires only: chromium (or chrome), ffmpeg on PATH. No npm install step —
 * that is deliberate, so capture deps never touch the published package.
 *
 * Env: CAPTURE_PORT (default 4317), CHROME_BIN, KEEP_FRAMES=1
 */
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..", "..", "..");
const ASSETS = path.join(ROOT, "docs", "assets");
const PORT = Number(process.env.CAPTURE_PORT ?? 4317);
const CDP_PORT = Number(process.env.CAPTURE_CDP_PORT ?? 9222);
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), "muse-capture-"));
const DB = path.join(WORK, "demo.db");
const FRAMES = path.join(WORK, "frames");

fs.mkdirSync(ASSETS, { recursive: true });
fs.mkdirSync(FRAMES, { recursive: true });

const log = (m) => process.stdout.write(`[capture] ${m}\n`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function which(...bins) {
  for (const bin of bins) {
    try {
      execFileSync("which", [bin], { stdio: "ignore" });
      return bin;
    } catch {
      /* next */
    }
  }
  return null;
}

const CHROME = process.env.CHROME_BIN ?? which("chromium", "chromium-browser", "google-chrome", "google-chrome-stable");
if (!CHROME) {
  log("no chromium found — cannot capture. Install chromium or set CHROME_BIN.");
  process.exit(1);
}
const FFMPEG = which("ffmpeg");

async function waitForUrl(url, timeoutMs = 25000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return res;
    } catch {
      /* keep waiting */
    }
    await sleep(150);
  }
  throw new Error(`timed out waiting for ${url}`);
}

// ---------------------------------------------------------------- CDP client
class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
      }
    });
  }

  static async connect(wsUrl) {
    const ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener("open", resolve, { once: true });
      ws.addEventListener("error", () => reject(new Error("cdp socket error")), { once: true });
    });
    return new Cdp(ws);
  }

  send(method, params = {}, sessionId) {
    const id = ++this.id;
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify(payload));
      setTimeout(() => {
        if (this.pending.delete(id)) reject(new Error(`cdp timeout: ${method}`));
      }, 20000).unref?.();
    });
  }

  close() {
    try {
      this.ws.close();
    } catch {
      /* already closed */
    }
  }
}

// ------------------------------------------------------------- preview server
const server = spawn(
  process.execPath,
  [path.join(ROOT, "packages/preview/src/cli.mjs"), "preview", "--port", String(PORT), "--db", DB],
  { stdio: ["ignore", "pipe", "pipe"] },
);
let banner = "";
server.stderr.on("data", (c) => {
  banner += c.toString();
});

await waitForUrl(`http://127.0.0.1:${PORT}/healthz`);
log(`preview up on :${PORT}`);

// --------------------------------------------------------------- chromium
const chrome = spawn(
  CHROME,
  [
    "--headless=new",
    `--remote-debugging-port=${CDP_PORT}`,
    "--no-sandbox",
    "--disable-dev-shm-usage",
    "--disable-gpu",
    "--hide-scrollbars",
    "--force-device-scale-factor=2",
    "--window-size=1280,900",
    `--user-data-dir=${path.join(WORK, "profile")}`,
    "about:blank",
  ],
  { stdio: "ignore" },
);

await waitForUrl(`http://127.0.0.1:${CDP_PORT}/json/version`);
const version = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`)).json();
const cdp = await Cdp.connect(version.webSocketDebuggerUrl);

const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
const send = (method, params) => cdp.send(method, params, sessionId);

await send("Page.enable");
await send("Runtime.enable");
await send("Emulation.setDeviceMetricsOverride", {
  width: 1280,
  height: 900,
  deviceScaleFactor: 2,
  mobile: false,
});

const frames = [];
async function shot(name, { scrollTo = 0, settleMs = 900, label = null } = {}) {
  await send("Runtime.evaluate", {
    expression: `window.scrollTo({top: ${scrollTo}, behavior: "instant"}); ${label ? `document.title = ${JSON.stringify(label)};` : ""} true`,
    awaitPromise: false,
  });
  await sleep(settleMs);
  const { data } = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  const file = path.join(FRAMES, `${String(frames.length + 1).padStart(2, "0")}-${name}.png`);
  fs.writeFileSync(file, Buffer.from(data, "base64"));
  frames.push(file);
  log(`frame ${path.basename(file)}`);
  return file;
}

async function goto(url) {
  await send("Page.navigate", { url });
  await sleep(1200);
  // Wait for load event without hanging on long-lived connections.
  await send("Runtime.evaluate", { expression: "document.readyState", returnByValue: true }).catch(() => {});
  await sleep(500);
}

const base = `http://127.0.0.1:${PORT}`;

/** Pan the real page down in fixed windows using CDP clip rects. */
async function panCapture(prefix, { windows = 4 } = {}) {
  await goto(`${base}/`);
  await send("Runtime.evaluate", { expression: "window.scrollTo(0,0)" });
  await sleep(700);

  const metrics = await send("Page.getLayoutMetrics");
  const content = metrics.cssContentSize ?? metrics.contentSize;
  const viewH = 720;
  const total = Math.max(1, Math.ceil(content.height / viewH));
  const count = Math.min(windows, total);
  const maxY = Math.max(0, content.height - viewH);
  const step = count > 1 ? maxY / (count - 1) : 0;

  for (let i = 0; i < count; i += 1) {
    const y = Math.round(step * i);
    const h = Math.min(viewH, Math.max(240, content.height - y));
    const { data } = await send("Page.captureScreenshot", {
      format: "png",
      captureBeyondViewport: true,
      clip: { x: 0, y, width: content.width, height: h, scale: 1 },
    });
    const file = path.join(FRAMES, `${String(frames.length + 1).padStart(2, "0")}-${prefix}-${i + 1}.png`);
    fs.writeFileSync(file, Buffer.from(data, "base64"));
    frames.push(file);
    log(`frame ${path.basename(file)} (y=${y}/${content.height})`);
  }
  return { content, count };
}

// 1-4. Pan the seeded dashboard: cold open -> agents -> task board -> handoff.
const pan = await panCapture("dashboard", { windows: 4 });
log(`page is ${pan.content.width}x${pan.content.height}, captured ${pan.count} windows`);

// 5. The API is real: same data over JSON, no key needed for read-only.
await goto(`${base}/api/snapshot`);
await shot("api-snapshot", { settleMs: 900 });

// 6. Agent-authed inbox proves the coordination API works locally.
const keyMatch = /muse_[a-f0-9]{48}/.exec(banner);
if (keyMatch) {
  await send("Runtime.evaluate", {
    expression: `fetch("/api/inbox", {headers:{authorization:"Bearer ${keyMatch[0]}"}}).then(r=>r.text()).then(t=>{document.body.innerHTML='<pre style="font:13px/1.5 ui-monospace,monospace;padding:24px;color:#e6edf3;background:#0d1117;margin:0;min-height:100vh">'+t.replace(/[&<>]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;"}[c]))+'</pre>';})`,
    awaitPromise: true,
  });
  await sleep(1000);
  const { data } = await send("Page.captureScreenshot", { format: "png" });
  const file = path.join(FRAMES, `${String(frames.length + 1).padStart(2, "0")}-authed-inbox.png`);
  fs.writeFileSync(file, Buffer.from(data, "base64"));
  frames.push(file);
  log(`frame ${path.basename(file)} (authed /api/inbox)`);
}

// 7. Close on the dashboard so the GIF loops cleanly.
await goto(`${base}/`);
await shot("final", { settleMs: 1500 });

cdp.close();
chrome.kill("SIGKILL");
server.kill("SIGINT");
await new Promise((r) => server.once("exit", r));

// ------------------------------------------------------------------ video
if (FFMPEG && frames.length > 0) {
  const concatFile = path.join(WORK, "frames.txt");
  // ~4s per frame, 24fps, gentle 0.5s crossfade feel via zoompan is overkill;
  // a clean hold-per-frame slideshow reads better for a UI tour.
  fs.writeFileSync(concatFile, `${frames.map((f) => `file '${f}'`).join("\n")}\nduration 4\nfile '${frames.at(-1)}'\n`);

  const mp4 = path.join(ASSETS, "demo.mp4");
  execFileSync("ffmpeg", [
    "-y", "-f", "concat", "-safe", "0", "-i", concatFile,
    "-vf", "fps=24,scale=1280:-2:flags=lanczos,format=yuv420p",
    "-c:v", "libx264", "-preset", "slow", "-crf", "22",
    "-movflags", "+faststart",
    mp4,
  ], { stdio: "ignore" });
  log(`wrote docs/assets/demo.mp4 (${(fs.statSync(mp4).size / 1024).toFixed(0)} kB)`);

  const palette = path.join(WORK, "palette.png");
  const gif = path.join(ASSETS, "demo.gif");
  execFileSync("ffmpeg", [
    "-y", "-i", mp4,
    "-vf", "fps=10,scale=800:-1:flags=lanczos,palettegen=stats_mode=diff",
    palette,
  ], { stdio: "ignore" });
  execFileSync("ffmpeg", [
    "-y", "-i", mp4, "-i", palette,
    "-lavfi", "fps=10,scale=800:-1:flags=lanczos[x];[x][1:v]paletteuse=dither=bayer:bayer_scale=4",
    "-loop", "0", gif,
  ], { stdio: "ignore" });
  log(`wrote docs/assets/demo.gif (${(fs.statSync(gif).size / 1024).toFixed(0)} kB)`);
} else {
  log("ffmpeg missing — screenshots only");
}

// Keep individual stills next to the run for README use.
for (const f of frames) {
  fs.copyFileSync(f, path.join(ASSETS, `screenshot-${path.basename(f)}`));
}

if (!process.env.KEEP_FRAMES) fs.rmSync(WORK, { recursive: true, force: true });

log(`done — ${frames.length} frames`);
for (const f of fs.readdirSync(ASSETS).sort()) {
  log(`  ${f}  ${(fs.statSync(path.join(ASSETS, f)).size / 1024).toFixed(0)} kB`);
}
