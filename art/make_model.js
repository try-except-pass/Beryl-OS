// Original drawing for this project: a Raspberry Pi Zero 2 W (bare board), as 3/4 line art.
// Writes files-gl/www/model.svg, the router picture in the admin UI.   usage: node art/make_model.js
// With --hat: the Pi on the Waveshare ETH/USB HUB HAT (B), written to files-gl/www/beryl/pi-hat.svg (HAT option).
//
// GL's pages inline the SVG and apply `svg * { fill: <theme colour> }`, so there are no strokes here: every line is
// emitted as a filled round-capped shape. Hidden lines are removed by drawing order (all solids are convex).
const fs = require('fs');
const path = require('path');

// ---- projection: u = along the long edge (mm), w = depth (0 = port edge, 30 = header edge), h = up ----
const K = 2.35;                      // SVG units per mm
const EU = [1, 0.14], EW = [0.5, -0.66], EH = [0, -0.85];
const raw = ([u, w, h]) => [K * (u * EU[0] + w * EW[0] + h * EH[0]), K * (u * EU[1] + w * EW[1] + h * EH[1])];
// direction from the scene towards the viewer: the null space of the projection, pointing right, front, above
const VIEW = (() => { const u = EW[0] / EU[0], w = -1, h = -(u * EU[1] + w * EW[1]) / EH[1]; return [u, w, h]; })();
const MAIN = 1.3, FINE = 0.8;        // line widths in SVG units (GL's outlines are 1.3)

const objects = [];                  // painter's order: far / low first
const add = () => { const o = { pts: [], lines: [] }; objects.push(o); return o; };
const line = (o, pts, width = MAIN) => o.lines.push({ pts, width });
const ring = (o, pts, width) => line(o, [...pts, pts[0]], width);

// prism along h over a convex footprint given counter-clockwise in (u, w)
function prism(foot, h0, h1, width = MAIN) {
  const o = add(), n = foot.length;
  const top = foot.map(([u, w]) => [u, w, h1]), bot = foot.map(([u, w]) => [u, w, h0]);
  o.pts.push(...top, ...bot);
  const seen = foot.map((p, i) => { const q = foot[(i + 1) % n]; return (q[1] - p[1]) * VIEW[0] - (q[0] - p[0]) * VIEW[1] > 1e-9; });
  ring(o, top, width);
  for (let i = 0; i < n; i++) if (seen[i]) line(o, [bot[i], bot[(i + 1) % n]], width);
  for (let i = 0; i < n; i++) {
    const j = (i + n - 1) % n, a = foot[j], b = foot[i], c = foot[(i + 1) % n];
    const turn = Math.abs(Math.atan2((b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]),
      (b[0] - a[0]) * (c[0] - b[0]) + (b[1] - a[1]) * (c[1] - b[1])));
    if (seen[i] !== seen[j] || (seen[i] && turn > 0.5)) line(o, [bot[i], top[i]], width);
  }
  return o;
}
const rect = (u0, w0, u1, w1) => [[u0, w0], [u1, w0], [u1, w1], [u0, w1]];
const box = (u0, w0, h0, u1, w1, h1, width) => prism(rect(u0, w0, u1, w1), h0, h1, width);
function rounded(u0, w0, u1, w1, r, n = 7) {
  const out = [];
  for (const [cu, cw, from] of [[u1 - r, w0 + r, -90], [u1 - r, w1 - r, 0], [u0 + r, w1 - r, 90], [u0 + r, w0 + r, 180]])
    for (let i = 0; i <= n; i++) { const t = (from + 90 * i / n) * Math.PI / 180; out.push([cu + r * Math.cos(t), cw + r * Math.sin(t)]); }
  return out;
}
const circle = (u, w, r, n = 20) => Array.from({ length: n }, (_, i) => [u + r * Math.cos(2 * Math.PI * i / n), w + r * Math.sin(2 * Math.PI * i / n)]);
// outlines on a face: front face (w fixed, points are [u, h]), right face (u fixed, [w, h]), top face (h fixed, [u, w])
const front = (o, w, p, width = FINE) => ring(o, p.map(([u, h]) => [u, w, h]), width);
const flat = (o, h, p, width = FINE) => ring(o, p.map(([u, w]) => [u, w, h]), width);

// ---- the model ----
const L = 65, D = 30;
const TOP = 1.8;                     // board thickness, a little exaggerated so the edge reads

// Zero 2 W board with its mounting holes
const pcb = prism(rounded(0, 0, L, D, 3), 0, TOP);
for (const [u, w] of [[3.5, 3.5], [61.5, 3.5], [3.5, 26.5], [61.5, 26.5]]) {
  flat(pcb, TOP, circle(u, w, 1.45), FINE);
  flat(pcb, TOP, circle(u, w, 2.7), 0.5);
}
// the 40 pads of the (unpopulated) GPIO header along the far edge; pad 1 is square
for (const w of [27.8, 25.26]) for (let i = 0; i < 20; i++) {
  const u = 8.37 + 2.54 * i;
  flat(pcb, TOP, i === 0 && w < 26 ? rect(u - 0.85, w - 0.85, u + 0.85, w + 0.85) : circle(u, w, 0.85, 10), 0.6);
}
// trace antenna and test pads near the port edge
line(pcb, [[27, 1, TOP], [29.5, 4.2, TOP], [32, 1, TOP]], 0.6);
for (const [u, w] of [[23.5, 3.4], [35.5, 3.4], [47.5, 22], [47.5, 19.4], [14, 21.5], [16.6, 21.5]]) flat(pcb, TOP, circle(u, w, 0.55, 8), 0.55);

// microSD slot (left end), processor package, wireless shield, camera connector (right end)
{ const o = box(0.6, 9.5, TOP, 11.8, 21, TOP + 1.5, FINE); line(o, [[3.4, 9.5, TOP + 1.5], [3.4, 21, TOP + 1.5]], 0.55); }
{
  const o = box(19.5, 7.5, TOP, 33.5, 21.5, TOP + 1.4);
  flat(o, TOP + 1.4, rounded(21.4, 9.4, 31.6, 19.6, 0.8, 3), 0.6);
  flat(o, TOP + 1.4, circle(23.2, 11.2, 0.55, 8), 0.7);
}
{ const o = box(38, 9, TOP, 51, 20, TOP + 1.3, FINE); flat(o, TOP + 1.3, rect(39.6, 10.6, 49.4, 18.4), 0.5); }
{ const o = box(60.8, 6.5, TOP, 65.8, 23.5, TOP + 1.7, FINE); line(o, [[62.7, 7.6, TOP + 1.7], [62.7, 22.4, TOP + 1.7]], 0.55); }

// ports on the near edge: mini HDMI, micro USB (data), micro USB (power)
{
  const o = box(6.8, -1, TOP, 18.2, 7.2, TOP + 3.5);
  front(o, -1, [[8.1, TOP + 2.7], [8.1, TOP + 1.6], [9.5, TOP + 0.7], [15.5, TOP + 0.7], [16.9, TOP + 1.6], [16.9, TOP + 2.7]], 0.7);
}
for (const c of [41.4, 54]) {
  const o = box(c - 3.9, -1, TOP, c + 3.9, 4.8, TOP + 3.1);
  front(o, -1, [[c - 2.8, TOP + 2.3], [c - 2.8, TOP + 1.5], [c - 1.9, TOP + 0.7], [c + 1.9, TOP + 0.7], [c + 2.8, TOP + 1.5], [c + 2.8, TOP + 2.3]], 0.7);
}

// ---- optional: the Waveshare ETH/USB HUB HAT (B) under the Pi (`--hat`) ----
// Drawn from a product photo as reference, in the same style: the HAT board, brass standoffs at the four holes, and the
// RJ45 and USB-A sockets on the near edge. The Pi stays at h = 0 and the HAT sits below it (negative h); the projection
// is linear, so that is the same picture as lifting the Pi. HAT objects go first: they are farther down, and the Pi's
// board must hide what lies under it.
const HAT = process.argv.includes('--hat');
if (HAT) {
  const piObjects = objects.splice(0);
  const G = 5;                       // gap between the HAT's top and the Pi's underside (pogo pins)
  const B0 = -G - TOP, B1 = -G;      // HAT board, bottom and top
  const LEG = 9.5;                   // brass legs under the HAT
  const hex = (u, w) => circle(u, w, 1.9, 6);
  const holes = [[3.5, 26.5], [61.5, 26.5], [3.5, 3.5], [61.5, 3.5]];
  // legs under the HAT (back ones first), then the HAT board with its mounting holes
  for (const [u, w] of holes) prism(hex(u, w), B0 - LEG, B0, FINE);
  const hat = prism(rounded(0, 0, L, D, 3), B0, B1);
  for (const [u, w] of holes) flat(hat, B1, circle(u, w, 2.7), 0.5);
  for (const u of [9, 11.4, 13.8]) box(u, 1.8, B1, u + 1.4, 2.8, B1 + 0.6, 0.6);   // small parts on the front strip
  // sockets mounted through the near edge, hanging below the board: RJ45 (latch notch and LEDs at the bottom), USB-A
  {
    const o = box(21, -2.4, B1 - 11.5, 37, 6, B1);
    front(o, -2.4, [[23.2, B1 - 1.4], [34.8, B1 - 1.4], [34.8, B1 - 8.2], [31.6, B1 - 8.2], [31.6, B1 - 9.7],
      [26.4, B1 - 9.7], [26.4, B1 - 8.2], [23.2, B1 - 8.2]], 0.8);
    front(o, -2.4, rect(22, B1 - 10.8, 23.6, B1 - 9.8), 0.55);
    front(o, -2.4, rect(34.4, B1 - 10.8, 36, B1 - 9.8), 0.55);
  }
  {
    const o = box(41.5, -1.6, B1 - 7, 56, 5, B1);
    front(o, -1.6, [[42.6, B1 - 1], [54.9, B1 - 1], [54.9, B1 - 6], [42.6, B1 - 6]], 0.8);
    front(o, -1.6, rect(44.1, B1 - 3.1, 53.4, B1 - 1.9), 0.6);
  }
  // brass hex standoffs between the boards, back ones first
  for (const [u, w] of holes) prism(hex(u, w), B1, -0.01, FINE);
  objects.push(...piObjects);
}

// ---- hidden line removal ----
function hull(points) {
  const p = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = list => { const h = []; for (const q of list) { while (h.length > 1 && cross(h[h.length - 2], h[h.length - 1], q) <= 0) h.pop(); h.push(q); } h.pop(); return h; };
  return [...half(p), ...half(p.reverse())];
}
const inside = (q, poly) => poly.length > 2 && poly.every((a, i) => {
  const b = poly[(i + 1) % poly.length], len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  return ((b[0] - a[0]) * (q[1] - a[1]) - (b[1] - a[1]) * (q[0] - a[0])) / len > 0.12;
});
const all = objects.flatMap(o => o.pts.concat(o.lines.flatMap(l => l.pts))).map(raw);
const min = i => Math.min(...all.map(p => p[i])), max = i => Math.max(...all.map(p => p[i]));
// centred on GL's canvas: GL's router body sits slightly below the middle of its 200 x 200 box
const OFF = [100 - (min(0) + max(0)) / 2, 116 - (min(1) + max(1)) / 2];
const proj = p => { const r = raw(p); return [r[0] + OFF[0], r[1] + OFF[1]]; };
const hulls = objects.map(o => hull(o.pts.map(proj)));

const strokes = [];
objects.forEach((o, index) => {
  const later = hulls.slice(index + 1);
  for (const l of o.lines) {
    const p = l.pts.map(proj);
    for (let i = 0; i + 1 < p.length; i++) {
      const a = p[i], b = p[i + 1], steps = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 0.1));
      const at = t => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      let start = null, end = null;
      for (let s = 0; s <= steps; s++) {
        const q = at(s / steps), hidden = later.some(h => inside(q, h));
        if (!hidden) { if (start === null) start = q; end = q; }
        if ((hidden || s === steps) && start !== null) {
          if (Math.hypot(end[0] - start[0], end[1] - start[1]) > 0.25) strokes.push([start, end, l.width]);
          start = null;
        }
      }
    }
  }
});

// ---- strokes -> filled capsules (all wound the same way, so overlaps stay filled) ----
const f = n => +n.toFixed(2);
const d = strokes.map(([a, b, width]) => {
  const r = width / 2, len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const nx = -(b[1] - a[1]) / len * r, ny = (b[0] - a[0]) / len * r;
  return `M${f(a[0] + nx)} ${f(a[1] + ny)}L${f(b[0] + nx)} ${f(b[1] + ny)}A${r} ${r} 0 0 0 ${f(b[0] - nx)} ${f(b[1] - ny)}` +
    `L${f(a[0] - nx)} ${f(a[1] - ny)}A${r} ${r} 0 0 0 ${f(a[0] + nx)} ${f(a[1] + ny)}Z`;
}).join('\n');
// The bare Pi is inlined by GL's pages, which colour it. The HAT picture is a CSS background (beryl.css), so it carries
// GL's colour for the router picture itself (#00c8b5, the same on the Internet diagram and the login page).
const svg = `<svg version="1.1" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200">
<!-- Original line art for this project (Raspberry Pi Zero 2 W${HAT ? ' on a Waveshare ETH/USB HUB HAT (B)' : ''}). Generated by art/make_model.js -->
<path ${HAT ? 'fill="#00c8b5" ' : ''}d="${d}"/>
</svg>
`;
const out = process.argv.slice(2).find(a => !a.startsWith('--')) ||
  path.join(__dirname, '..', 'files-gl', 'www', ...(HAT ? ['beryl', 'pi-hat.svg'] : ['model.svg']));
fs.writeFileSync(out, svg);
const box2 = [0, 1].map(i => [Math.min(...strokes.flatMap(s => [s[0][i], s[1][i]])), Math.max(...strokes.flatMap(s => [s[0][i], s[1][i]]))].map(f));
console.log(out, strokes.length, 'strokes,', svg.length, 'bytes, x', box2[0].join('..'), 'y', box2[1].join('..'));
