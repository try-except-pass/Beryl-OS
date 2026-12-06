// Render SVG (or HTML) files to PNG with headless Edge, one browser for all of them.
// usage: node art/render.mjs job.json      job.json: [{"in": "x.svg", "out": "x.png", "w": 1000, "h": 500, "bg": null}]
//        "bg": null keeps transparency; otherwise a CSS colour. "css" (optional) is added to the page.
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const jobs = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const port = process.env.RENDER_PORT || '9342';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const profile = mkdtempSync(join(tmpdir(), 'edge-art-'));
const edge = spawn('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', [
  '--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--disable-gpu',
  '--no-first-run', '--force-color-profile=srgb', 'about:blank'], { stdio: 'ignore' });
try {
  let page;
  for (let i = 0; i < 60 && !page; i++) {
    await sleep(500);
    try { page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.type === 'page'); } catch {}
  }
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise(r => ws.onopen = r);
  let id = 0; const pending = new Map();
  ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id) pending.get(m.id)?.(m.result ?? m.error); };
  const send = (method, params = {}) => new Promise(r => { pending.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
  await send('Page.enable');
  const { frameTree } = await send('Page.getFrameTree');
  for (const j of jobs) {
    await send('Emulation.setDeviceMetricsOverride', { width: j.w, height: j.h, deviceScaleFactor: 1, mobile: false });
    await send('Emulation.setDefaultBackgroundColorOverride', j.bg ? {} : { color: { r: 0, g: 0, b: 0, a: 0 } });
    const body = readFileSync(j.in, 'utf8');
    const html = `<!doctype html><meta charset="utf-8"><style>html,body{margin:0;padding:0;background:${j.bg || 'transparent'}}` +
      `body>svg{display:block;width:${j.w}px;height:${j.h}px}${j.css || ''}</style>${body}`;
    await send('Page.setDocumentContent', { frameId: frameTree.frame.id, html });
    await sleep(600);
    const s = await send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: j.w, height: j.h, scale: 1 } });
    writeFileSync(j.out, Buffer.from(s.data, 'base64'));
    console.log('rendered', j.out);
  }
  await send('Browser.close');
  ws.close();
} finally {
  await sleep(800); edge.kill();
  try { rmSync(profile, { recursive: true, force: true }); } catch {}
}
process.exit(0);
