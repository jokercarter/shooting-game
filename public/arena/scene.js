// Morrow Fields scene art.
//
// Everything here is painted by code, pixel by pixel, from the map geometry the
// server sends: ground, water, bridges, walls, obstacles and foliage. One art
// pixel covers 2x2 world px, so a 100px world tile is 50 art px.
//
// Rules the artwork keeps, because the server owns the collision:
//   * a solid never looks smaller than the rectangle that blocks you;
//   * light comes from the upper left, so shadows always fall down-right;
//   * tops lean RAISE px north and go into the overhead list, which is drawn
//     after the pilots. That is what lets a wall hide the boots behind it.
(() => {
  'use strict';
  const WORKER = typeof window === 'undefined';
  const ART = 2, T = 50, COLS = 30, ROWS = 20;
  const AW = COLS * T, AH = ROWS * T;
  const RAISE = 4, FACE = 18;

  // --- numbers ---------------------------------------------------------------
  function hash(x, y, s) {
    let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(s + 11, 2246822519 | 0);
    h = Math.imul(h ^ h >>> 13, 1274126177);
    return (h ^ h >>> 16) >>> 0;
  }
  const rnd = (x, y, s) => hash(x, y, s) / 4294967296;
  function rng(seed) {
    let s = seed >>> 0;
    return () => {
      s = s + 0x6D2B79F5 >>> 0;
      let t = Math.imul(s ^ s >>> 15, s | 1);
      t ^= t + Math.imul(t ^ t >>> 7, t | 61);
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }
  const clamp = (v, lo, hi) => v < lo ? lo : v > hi ? hi : v;
  const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map(v => (v + .5) / 16);
  const bayer = (x, y) => BAYER[(y & 3) << 2 | x & 3];
  // A float level becomes a ramp index; ``soft`` is how wide the dithered seam
  // between two shades is. Small values keep the clusters clean.
  const step = (level, x, y, soft = .3) => Math.floor(level + (bayer(x, y) - .5) * soft + .5);
  function addNoise(out, w, h, cell, seed, amp) {
    const gw = Math.ceil(w / cell) + 2, gh = Math.ceil(h / cell) + 2;
    const lattice = new Float32Array(gw * gh), index = new Uint16Array(w), blend = new Float32Array(w), row = new Float32Array(gw);
    for (let y = 0, i = 0; y < gh; y++) for (let x = 0; x < gw; x++) lattice[i++] = rnd(x, y, seed);
    for (let x = 0; x < w; x++) { const g = x / cell, k = g | 0, t = g - k; index[x] = k; blend[x] = t * t * (3 - 2 * t); }
    for (let y = 0, o = 0; y < h; y++) {
      const g = y / cell, k = g | 0, t = g - k, ty = t * t * (3 - 2 * t), a = k * gw, b = a + gw;
      for (let x = 0; x < gw; x++) row[x] = lattice[a + x] + (lattice[b + x] - lattice[a + x]) * ty;
      for (let x = 0; x < w; x++) { const n = index[x], v = row[n]; out[o++] += amp * (v + (row[n + 1] - v) * blend[x]); }
    }
    return out;
  }
  // Two-pass chamfer distance (in px) to the nearest pixel where mask is 0.
  function distanceTo(mask, w, h, limit) {
    const d = new Uint8Array(w * h);
    for (let i = 0; i < d.length; i++) d[i] = mask[i] ? limit : 0;
    for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) if (d[i]) {
      let v = d[i];
      if (x && d[i - 1] + 1 < v) v = d[i - 1] + 1;
      if (y && d[i - w] + 1 < v) v = d[i - w] + 1;
      d[i] = v;
    }
    for (let y = h - 1, i = w * h - 1; y >= 0; y--) for (let x = w - 1; x >= 0; x--, i--) if (d[i]) {
      let v = d[i];
      if (x < w - 1 && d[i + 1] + 1 < v) v = d[i + 1] + 1;
      if (y < h - 1 && d[i + w] + 1 < v) v = d[i + w] + 1;
      d[i] = v;
    }
    return d;
  }

  // --- colour ------------------------------------------------------------------
  const hex = value => { const n = parseInt(value.slice(1), 16); return (0xff000000 | (n & 255) << 16 | n & 0xff00 | n >>> 16) >>> 0; };
  const ramp = text => text.split(' ').map(hex);
  function mix(a, b, t) {
    const r = (a & 255) + ((b & 255) - (a & 255)) * t, g = (a >>> 8 & 255) + ((b >>> 8 & 255) - (a >>> 8 & 255)) * t;
    const l = (a >>> 16 & 255) + ((b >>> 16 & 255) - (a >>> 16 & 255)) * t;
    return (0xff000000 | l << 16 | g << 8 | r) >>> 0;
  }
  const tint = (c, k) => (0xff000000 | (c >>> 16 & 255) * k[2] << 16 | (c >>> 8 & 255) * k[1] << 8 | (c & 255) * k[0]) >>> 0;

  class Px {
    constructor(w, h) {
      this.w = w; this.h = h; this.img = new ImageData(w, h);
      this.d = new Uint32Array(this.img.data.buffer);
    }
    set(x, y, c) { if (x >= 0 && y >= 0 && x < this.w && y < this.h) this.d[y * this.w + x] = c; }
    get(x, y) { return x >= 0 && y >= 0 && x < this.w && y < this.h ? this.d[y * this.w + x] : 0; }
    mix(x, y, c, t) { if (x >= 0 && y >= 0 && x < this.w && y < this.h) { const i = y * this.w + x; this.d[i] = mix(this.d[i], c, t); } }
    rect(x, y, w, h, c) { for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) this.set(i, j, c); }
    // rows: art as text, key: character -> colour. Dots stay transparent.
    stamp(x, y, rows, key) {
      for (let j = 0; j < rows.length; j++) for (let i = 0; i < rows[j].length; i++) {
        const c = key[rows[j][i]]; if (c) this.set(x + i, y + j, c);
      }
    }
    // Outline every filled region with one ink pixel, inside this buffer.
    outline(ink) {
      const { w, h, d } = this, edge = [];
      for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) if (!d[i] &&
        (x && d[i - 1] || x < w - 1 && d[i + 1] || y && d[i - w] || y < h - 1 && d[i + w])) edge.push(i);
      for (const i of edge) d[i] = ink;
      return this;
    }
    canvas() {
      // The lobby runs this file in a worker, where there is no document.
      const c = WORKER ? new OffscreenCanvas(this.w, this.h) : document.createElement('canvas');
      c.width = this.w; c.height = this.h; c.getContext('2d').putImageData(this.img, 0, 0); return c;
    }
  }

  // --- palettes ------------------------------------------------------------------
  // Dark to light. Shadows lean cool and highlights lean warm, and the ground
  // always sits below the pilots in value so they never have to fight it.
  const PALETTE = {
    tidal: {
      seed: 1337, ink: hex('#0e1a1c'), void: '#0b1415', shadow: [.47, .55, .62],
      ground: ramp('#1f3a2c #29492f #335636 #3e643b #4b7441 #60894a #83a859'),
      soil: ramp('#33291f #43362a #574634 #6d5942 #857053 #a18b68'),
      stone: ramp('#1d262c #2d3a41 #43525a #5d6d73 #7b8a8b #9ba8a2 #c2cbbd'),
      moss: ramp('#25422a #365a31 #4d7539 #6d9446 #97b75a'),
      water: ramp('#0f2f3b #143f4b #1b535c #286d70 #45928a #8cc8b0 #d6f0da'),
      wood: ramp('#2a1d17 #44301f #63472c #84623c #a68152 #c9a672'),
      leaf: ramp('#142d20 #1d4129 #2a5732 #3b7039 #558f43 #7db150 #aed068'),
      reed: ramp('#16301f #1f4427 #2d5a2e #427537 #5f9143 #88b258'),
      bloom: ramp('#e9e6c9 #f2c94f #b9d7ea #d98fb0'), paved: .16, litter: 0, bank: 'soil'
    },
    glass: {
      seed: 2087, ink: hex('#241f14'), void: '#17160d', shadow: [.56, .53, .58],
      ground: ramp('#4a5424 #5b662b #6c7933 #7f8c3b #949f46 #b0b65a #d2d07a'),
      soil: ramp('#4a3522 #61472d #7b5c39 #967347 #b08c58 #cbaa75'),
      stone: ramp('#352e25 #4e4434 #6b5f49 #8b7c60 #ab9a78 #cabb95 #e8ddb9'),
      moss: ramp('#46572a #5c7030 #788c39 #9aa947 #c2c862'),
      water: ramp('#12404a #185260 #216a74 #34898c #62b0a4 #a7d9bf #ecf7dc'),
      wood: ramp('#3a271a #573b24 #785433 #9b7144 #bd925b #dcb880'),
      leaf: ramp('#26391a #365021 #4b6b2a #678835 #89a541 #b0c155 #dade7e'),
      reed: ramp('#5a4a1c #7a6424 #9a802e #b99b3c #d3b851 #ecd87f'),
      bloom: ramp('#fdf3d0 #ffd257 #f39a52 #f6b9b4'), paved: .1, litter: .12, fruit: ramp('#8f3b1c #d9692a #f59a3d #ffd07a'), bank: 'soil'
    },
    ember: {
      seed: 4211, ink: hex('#1a1016'), void: '#120b10', shadow: [.52, .46, .58],
      ground: ramp('#36221f #482d27 #5a3a2f #6c4838 #805843 #996d50 #b98a63'),
      soil: ramp('#2b2023 #3b2d2f #4e3d3d #65514d #80695f #9f8674'),
      stone: ramp('#221b25 #342b36 #4c4149 #67595e #867573 #a89689 #cfc0ab'),
      moss: ramp('#4b2a20 #6b3a22 #8d4d28 #b06a34 #d19249'),
      water: ramp('#191332 #241c48 #342a63 #4c4085 #7565b0 #ad9bdd #ece0fb'),
      wood: ramp('#2a1a18 #452a22 #65402e #875b3d #aa7b52 #cda171'),
      leaf: ramp('#33111a #501820 #742524 #9c3a28 #c4582e #e4833e #f8b863'),
      reed: ramp('#35151b #4e1e20 #6d2c25 #8d402b #ae5b34 #cf8045'),
      bloom: ramp('#f3d9b0 #ffb347 #d98a6a #c9a0d8'), paved: .3, litter: .55, bank: 'stone'
    }
  };

  // --- map geometry ----------------------------------------------------------------
  const CELL = { block: '#', slab: '#', column: '#', tree: 'T', crate: 'C', barrel: 'B', pillar: 'P', rubble: 'R' };
  const SOLID = new Set(['#', 'T', 'C', 'B', 'P', 'R']);
  function gridOf(def) {
    const cells = Array.from({ length: ROWS }, () => new Array(COLS).fill('.'));
    const fill = (rects, mark) => {
      for (const [x, y, w, h] of rects || []) {
        const c0 = Math.max(0, Math.round(x / 100)), r0 = Math.max(0, Math.round(y / 100));
        const c1 = Math.min(COLS, Math.round((x + w) / 100)), r1 = Math.min(ROWS, Math.round((y + h) / 100));
        for (let r = r0; r < r1; r++) for (let c = c0; c < c1; c++) cells[r][c] = mark;
      }
    };
    fill(def.water, '~'); fill(def.bridges, '='); fill(def.cover, ',');
    for (const o of def.obstacles || []) fill([o], CELL[o[4]] || '#');
    return cells;
  }
  // Footpaths join bridges, gates and supply points along the shortest walk, so
  // the worn dirt tells a new player where people actually go.
  function footpaths(def, cells, seed) {
    const nodes = [], add = (x, y) => {
      const c = clamp(Math.floor(x / 100), 0, COLS - 1), r = clamp(Math.floor(y / 100), 0, ROWS - 1);
      if (!SOLID.has(cells[r][c]) && cells[r][c] !== '~' && !nodes.some(n => Math.abs(n % COLS - c) + Math.abs((n / COLS | 0) - r) < 3)) nodes.push(r * COLS + c);
    };
    for (const [x, y, w, h] of def.bridges || []) add(x + w / 2, y + h / 2);
    for (const p of def.portals || []) add(p.x, p.y);
    for (const p of def.support_points || []) add(p[0], p[1]);
    for (const p of def.pickup_points || []) add(p[0], p[1]);
    const cost = i => { const v = cells[i / COLS | 0][i % COLS]; return SOLID.has(v) || v === '~' ? 0 : v === ',' ? 5 : 1; };
    const flood = start => {
      const dist = new Float32Array(COLS * ROWS).fill(1e9), from = new Int16Array(COLS * ROWS).fill(-1), open = [start];
      dist[start] = 0;
      while (open.length) {
        let best = 0; for (let i = 1; i < open.length; i++) if (dist[open[i]] < dist[open[best]]) best = i;
        const at = open.splice(best, 1)[0], c = at % COLS, r = at / COLS | 0;
        for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          if (c + dc < 0 || c + dc >= COLS || r + dr < 0 || r + dr >= ROWS) continue;
          const to = (r + dr) * COLS + c + dc, w = cost(to); if (!w) continue;
          const next = dist[at] + w + rnd(c + dc, r + dr, seed) * .4;
          if (next < dist[to]) { if (dist[to] > 1e8) open.push(to); dist[to] = next; from[to] = at; }
        }
      }
      return { dist, from };
    };
    const lines = [], joined = new Set(nodes.slice(0, 1)), maps = new Map(nodes.map(n => [n, flood(n)]));
    while (joined.size < nodes.length) {
      let best = null;
      for (const a of joined) for (const b of nodes) if (!joined.has(b) && (!best || maps.get(a).dist[b] < best.d)) best = { a, b, d: maps.get(a).dist[b] };
      if (!best || best.d > 1e8) break;
      joined.add(best.b);
      let points = [];
      for (let at = best.b; at >= 0; at = maps.get(best.a).from[at]) {
        const c = at % COLS, r = at / COLS | 0;
        points.push([c * T + 25 + (rnd(c, r, seed + 5) - .5) * 16, r * T + 25 + (rnd(c, r, seed + 6) - .5) * 16]);
      }
      for (let pass = 0; pass < 3; pass++) {
        const next = [points[0]];
        for (let i = 0; i < points.length - 1; i++) {
          const [ax, ay] = points[i], [bx, by] = points[i + 1];
          next.push([ax * .75 + bx * .25, ay * .75 + by * .25], [ax * .25 + bx * .75, ay * .25 + by * .75]);
        }
        next.push(points[points.length - 1]); points = next;
      }
      lines.push(points);
    }
    return lines;
  }

  // --- ground --------------------------------------------------------------------
  const TUFTS = [
    ['.l..', '.l.l', 'dl.l', '.dld'], ['l.l', 'dld', '.d.'], ['..L.', 'l.l.', 'dlld'], ['.l', 'ld'],
    ['l...l', '.l.l.', '.dld.'], ['..l', 'l.l', 'dld'], ['L..', 'l.l', 'dld', '.d.']
  ];
  const LEAVES = [['ab', '.a'], ['a.', 'ba'], ['aa'], ['a', 'b'], ['.a.', 'aba']];
  function paintGround(px, mat, field, pal, S) {
    const { ground, soil, stone } = pal, { broad, fine, path } = field;
    const d = px.d;
    for (let y = 0, i = 0; y < AH; y++) for (let x = 0; x < AW; x++, i++) {
      const wobble = (fine[i] - .5) * 15 + (broad[i] - .5) * 12;
      if (path[i] < 13 + wobble) mat[i] = 1;
      const kind = mat[i];
      if (kind === 1) {
        const worn = 1 - Math.min(1, path[i] / 16);
        d[i] = soil[clamp(step(2.1 + worn * .7 + (fine[i] - .5) * 2.4, x, y, .5), 1, 4)];
      } else d[i] = ground[clamp(step(2.55 + (broad[i] - .5) * 5.4 + (fine[i] - .5) * 1.5, x, y, .42), 1, 4)];
    }
    // Paving: half-tile flagstones beside the ruins, broken up where the grass won.
    for (let r = 1; r < ROWS - 1; r++) for (let c = 1; c < COLS - 1; c++) {
      if (S.cells[r][c] !== '.' && S.cells[r][c] !== ',') continue;
      let walls = 0;
      for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) if ('#PR'.includes(S.cells[r + dr][c + dc])) walls++;
      if (rnd(c, r, pal.seed + 40) > pal.paved * (.45 + walls * .5)) continue;
      for (let half = 0; half < 4; half++) paveSlab(px, mat, field, pal, c * T + (half & 1) * 25, r * T + (half >> 1) * 25);
    }
    // Edges: soil sits a little lower than the turf around it.
    for (let y = 2; y < AH - 2; y++) for (let x = 1, i = y * AW + 1; x < AW - 1; x++, i++) if (mat[i] === 1) {
      if (!mat[i - AW]) { d[i] = soil[0]; if (!mat[i + 1] || !mat[i - 1]) continue; }
      else if (!mat[i - AW * 2]) d[i] = soil[1];
      else if (!mat[i + AW] && fine[i] > .42) d[i] = ground[4];
      else if (!mat[i - 1]) d[i] = soil[1];
    }
    // Turf: blades in clumps, thinning out in between.
    for (let gy = 0; gy < AH / 6; gy++) for (let gx = 0; gx < AW / 6; gx++) {
      const x = gx * 6 + (hash(gx, gy, pal.seed + 1) % 6), y = gy * 6 + (hash(gx, gy, pal.seed + 2) % 6), i = y * AW + x;
      if (x < 2 || y < 5 || x > AW - 7 || y > AH - 5) continue;
      const roll = rnd(gx, gy, pal.seed + 3);
      if (mat[i] === 1) {
        if (roll < .05) { const s = 1 + (hash(gx, gy, 9) & 1); px.rect(x, y, s + 1, s, stone[3]); px.rect(x, y + s, s + 1, 1, soil[0]); px.set(x, y, stone[4]); }
        else if (roll < .16) px.rect(x, y, 2, 1, soil[roll < .1 ? 1 : 4]);
        continue;
      }
      if (mat[i]) continue;
      const lush = field.lush[i];
      if (roll < pal.litter * (.35 + lush)) {
        const c = 2 + hash(gx, gy, 5) % 3;
        px.stamp(x, y, LEAVES[hash(gx, gy, 6) % LEAVES.length], { a: pal.leaf[c], b: pal.leaf[c - 1] });
      } else if (roll < .22 + lush * .62) {
        const base = clamp(step(2.55 + (broad[i] - .5) * 5.4, x, y, 0), 1, 4);
        px.stamp(x, y - 3, TUFTS[hash(gx, gy, 7) % TUFTS.length], { d: ground[base - 1], l: ground[base + 1], L: ground[Math.min(6, base + 2)] });
      }
    }
  }
  function paveSlab(px, mat, field, pal, x0, y0) {
    const { stone } = pal, roll = rnd(x0, y0, pal.seed + 41), tone = 1.9 + rnd(x0, y0, pal.seed + 42) * .8;
    if (roll < .16) return;
    const crack = roll > .72, sx = 6 + hash(x0, y0, 3) % 12;
    for (let v = 0; v < 25; v++) for (let u = 0; u < 25; u++) {
      const x = x0 + u, y = y0 + v, i = y * AW + x, rim = Math.min(u, v, 24 - u, 24 - v);
      if (field.fine[i] * 1.1 + field.broad[i] * .5 - Math.min(rim, 7) * .035 > .87) continue;
      if (rim === 0) { if (field.fine[i] < .62) { mat[i] = 2; px.d[i] = stone[0]; } continue; }
      mat[i] = 2;
      let k = tone + (field.fine[i] - .5) * 1.1;
      if (u === 1 || v === 1) k += .9; else if (u === 23 || v === 23) k -= .8;
      if (crack && Math.abs(u - sx - Math.round(Math.sin(v * .5 + sx) * 1.6 + v * .25)) < 1) k = .4;
      px.d[i] = stone[clamp(step(k, x, y, .35), 0, 4)];
    }
  }

  // --- water and bridges ------------------------------------------------------------
  function paintWater(px, mat, field, pal, S) {
    const { cells } = S, { water, soil, stone } = pal, bank = pal[pal.bank], wet = new Uint8Array(AW * AH);
    let any = false;
    for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) if (cells[r][c] === '~' || cells[r][c] === '=') {
      any = true;
      for (let y = r * T; y < r * T + T; y++) wet.fill(1, y * AW + c * T, y * AW + c * T + T);
    }
    if (!any) return;
    // The shoreline wanders inside the water tiles only. It never spreads past
    // them, because the server stops you exactly at the tile edge.
    let near = distanceTo(wet, AW, AH, 24);
    for (let i = 0; i < wet.length; i++) if (wet[i] && near[i] < 1 + field.fine[i] * 6) wet[i] = 0;
    near = distanceTo(wet, AW, AH, 60);
    for (let x = 0; x < AW; x++) for (let y = 0, depth = 99, i = x; y < AH; y++, i += AW) {
      if (!wet[i]) { depth = 0; continue; }
      depth++; mat[i] = 3;
      const lip = 7 + (field.fine[i] * 4 | 0);
      if (depth <= lip && depth < 14) {
        // North bank: we look at its cut face.
        mat[i] = 6;
        const k = depth === 1 ? 0 : depth < 4 ? 3 : 2 - (depth > lip - 2 ? 1.4 : 0);
        px.d[i] = bank[clamp(step(k + (field.fine[i] - .5) * 2.2, x, y, .4), 0, 4)];
        continue;
      }
      const shore = Math.min(near[i], depth - lip + 1);
      let k = 3.1 - Math.min(shore, 34) * .085 + (field.broad[i] - .5) * 1.3;
      if (shore === 1) k = 1;
      else if (shore <= 3 && field.fine[i] > .4) k = 5.2;
      else if (shore <= 4) k = 3.6;
      px.d[i] = water[clamp(step(k, x, y, .7), 0, 5)];
    }
    S.near = near;
    // Damp rim on the land side.
    for (let y = 1; y < AH - 1; y++) for (let x = 1, i = y * AW + 1; x < AW - 1; x++, i++) {
      if (wet[i] || !(wet[i - 1] || wet[i + 1] || wet[i - AW] || wet[i + AW])) continue;
      px.d[i] = wet[i + AW] ? bank[4] : (pal.bank === 'stone' ? stone : soil)[1];
    }
    // Lily pads and stones, kept out of the middle so the current stays clear.
    for (let n = 0; n < 420; n++) {
      const x = hash(n, 1, pal.seed) % (AW - 12), y = hash(n, 2, pal.seed) % (AH - 12), i = y * AW + x, far = near[i];
      if (mat[i] !== 3 || far < 7 || far > 20 || cells[y / T | 0][x / T | 0] !== '~') continue;
      if (n % 3) px.stamp(x, y, n % 2 ? ['.aab.', 'aaaab', 'daa.b', '.ddd.'] : ['.ab', 'aab', 'dd.'], { a: pal.moss[3], b: pal.moss[4], d: water[0] });
      else rock(px, x + 3, y + 2, 4 + n % 3, 3, n, stone, water[0]);
    }
  }
  // Short glints that swell and fade while they drift with the current.
  function paintRipples(mat, pal, S) {
    let x0 = COLS, y0 = ROWS, x1 = 0, y1 = 0;
    for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) if (S.cells[r][c] === '~') { x0 = Math.min(x0, c); x1 = Math.max(x1, c + 1); y0 = Math.min(y0, r); y1 = Math.max(y1, r + 1); }
    if (x1 <= x0 || !S.near) return null;
    const w = (x1 - x0) * T, h = (y1 - y0) * T, ox = x0 * T, oy = y0 * T, down = h > w, count = 8, frames = Array.from({ length: count }, () => new Px(w, h));
    for (let n = 0; n < w * h / 95; n++) {
      const x = hash(n, 11, pal.seed) % w, y = hash(n, 12, pal.seed) % h, len = 4 + hash(n, 13, pal.seed) % 10, phase = rnd(n, 14, pal.seed), color = pal.water[n % 4 ? 5 : 6];
      for (let f = 0; f < count; f++) {
        const life = (f / count + phase) % 1, reach = Math.round(len * Math.sin(Math.PI * life)), drift = Math.round(life * 6);
        for (let u = 0; u < reach && reach > 1; u++) {
          const px = x + u - (reach >> 1) + (down ? 0 : drift), py = y + (down ? drift : 0), at = (oy + py) * AW + ox + px;
          if (px >= 0 && px < w && py < h && mat[at] === 3 && S.near[at] > 5) frames[f].set(px, py, color);
        }
      }
    }
    return { x: ox, y: oy, frames: frames.map(f => f.canvas()) };
  }
  function paintBridges(px, mat, pal, S, def) {
    const { wood } = pal;
    for (const [bx, by, bw, bh] of def.bridges || []) {
      const x0 = Math.round(bx / ART), y0 = Math.round(by / ART), w = Math.round(bw / ART), h = Math.round(bh / ART);
      const cell = (c, r) => S.cells[clamp(r, 0, ROWS - 1)][clamp(c, 0, COLS - 1)];
      // The river runs north-south when there is water above or below the deck.
      const across = cell((x0 + w / 2) / T | 0, (y0 - 5) / T | 0) === '~' || cell((x0 + w / 2) / T | 0, (y0 + h + 5) / T | 0) === '~';
      for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) {
        const along = across ? x - x0 : y - y0, side = across ? y - y0 : x - x0, span = across ? h : w;
        const plank = along / 9 | 0, in9 = along % 9, tone = rnd(plank, x0 + y0, 71);
        const ragged = 1 + hash(plank, x0, 72) % 3, ragged2 = 1 + hash(plank, y0, 73) % 3;
        if (side < ragged || side >= span - ragged2) continue;
        let k = 2.6 + tone * 1.3;
        if (in9 === 8) k = .3; else if (in9 === 0) k += .8; else if (in9 === 7) k -= .7;
        else if (hash(plank * 7 + in9, side / 11 | 0, 74) % 9 === 0) k -= .8;
        if ((side === ragged + 4 || side === span - ragged2 - 5) && in9 === 4) k = .4;
        px.set(x, y, wood[clamp(step(k, x, y, .4), 0, 5)]); mat[y * AW + x] = 4;
      }
      // Rails: a beam on short posts along both open sides.
      const rail = (x, y, len, down) => {
        for (let t = 0; t < len; t++) for (let q = 0; q < 4; q++) {
          const px0 = down ? x + q : x + t, py0 = down ? y + t : y + q;
          px.set(px0, py0, wood[q === 0 ? 5 : q === 3 ? 1 : (hash(t / 13 | 0, x + y, 75) & 1) + 3]);
          mat[py0 * AW + px0] = 4;
        }
        for (let t = 3; t < len; t += 23) {
          const cx = down ? x - 1 : x + t, cy = down ? y + t : y - 3;
          px.rect(cx, cy, 6, down ? 8 : 9, wood[0]); px.rect(cx + 1, cy + 1, 4, down ? 4 : 5, wood[4]); px.rect(cx + 1, cy + 1, 4, 1, wood[5]);
          px.rect(cx + 1, cy + (down ? 5 : 6), 4, 2, wood[2]);
        }
      };
      if (across) {
        for (let x = x0; x < x0 + w; x++) for (let v = 0; v < 7; v++) { const i = (y0 + h + v) * AW + x; if (mat[i] === 3) px.d[i] = tint(px.d[i], [.45, .5, .6]); }
        rail(x0, y0 + 1, w, false); rail(x0, y0 + h - 5, w, false);
      } else {
        for (let y = y0; y < y0 + h; y++) for (let v = 0; v < 6; v++) { const i = y * AW + x0 + w + v; if (mat[i] === 3) px.d[i] = tint(px.d[i], [.45, .5, .6]); }
        rail(x0 + 1, y0, h, true); rail(x0 + w - 5, y0, h, true);
      }
    }
  }

  // --- solids ------------------------------------------------------------------------
  // A lit lump: the workhorse behind rocks, tree crowns and bushes.
  function lump(px, cx, cy, rx, ry, seed, colors, { base = 2.6, gain = 2.3, rough = .16, grain = 1.1 } = {}) {
    const lo = Math.floor(cx - rx - 2), hi = Math.ceil(cx + rx + 2);
    for (let y = Math.floor(cy - ry - 2); y <= cy + ry + 2; y++) for (let x = lo; x <= hi; x++) {
      const u = (x - cx) / rx, v = (y - cy) / ry, d = u * u + v * v;
      if (d > 1.3) continue;
      const n = rnd(x >> 1, y >> 1, seed) - .5;
      if (d > 1 + n * rough * 4) continue;
      const lit = -(u * .55 + v * .85) + (1 - d) * .35;
      px.set(x, y, colors[clamp(step(base + lit * gain + n * grain, x, y, .7), 0, colors.length - 1)]);
    }
  }
  function rock(px, cx, cy, rx, ry, seed, stone, ink) {
    const s = new Px(Math.ceil(rx * 2 + 6), Math.ceil(ry * 2 + 6));
    const facet = (rnd(seed, 1, 8) - .5) * .7;
    for (let y = 1; y < s.h - 1; y++) for (let x = 1; x < s.w - 1; x++) {
      const u = (x - s.w / 2 + .5) / rx, v = (y - s.h / 2 + .5) / ry;
      // A blend of diamond and circle gives stones flat, chipped sides.
      const d = Math.max(Math.hypot(u, v), (Math.abs(u) + Math.abs(v)) * .8);
      if (d > 1) continue;
      const face = v > .18 + facet * u ? 1.5 : u + v * .4 < -.1 + facet ? 4.4 : 3.3;
      s.set(x, y, stone[clamp(step(face + (rnd(x >> 1, y >> 1, seed) - .5) * .9, x, y, .3), 0, 6)]);
    }
    s.outline(ink);
    blit(px, s, Math.round(cx - s.w / 2), Math.round(cy - s.h / 2));
  }
  function blit(px, sprite, x0, y0) {
    for (let y = 0, i = 0; y < sprite.h; y++) for (let x = 0; x < sprite.w; x++, i++) if (sprite.d[i]) px.set(x0 + x, y0 + y, sprite.d[i]);
  }

  function paintWalls(px, mat, field, pal, S) {
    const { cells } = S, { stone, moss, ink, ground, soil, leaf } = pal;
    const wall = (c, r) => c < 0 || r < 0 || c >= COLS || r >= ROWS || cells[r][c] === '#';
    const CAP = 8;
    for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) {
      if (cells[r][c] !== '#') continue;
      const N = wall(c, r - 1), E = wall(c + 1, r), W = wall(c - 1, r), Z = wall(c, r + 1);
      const NW = wall(c - 1, r - 1), NE = wall(c + 1, r - 1), SW = wall(c - 1, r + 1), SE = wall(c + 1, r + 1);
      const x0 = c * T, y0 = r * T, top = N ? 0 : -RAISE, bottom = Z ? T : T - FACE;
      const put = (u, v, color) => { const x = x0 + u, y = y0 + v; if (x < 0 || y < 0 || x >= AW || y >= AH) return; px.d[y * AW + x] = color; mat[y * AW + x] = 5; };
      const line = (u, v) => { const x = x0 + u, y = y0 + v; if (x >= 0 && y >= 0 && x < AW && y < AH) { px.d[y * AW + x] = ink; mat[y * AW + x] = 5; } };
      for (let v = top; v < bottom; v++) for (let u = 0; u < T; u++) {
        const dn = N ? 99 : v - top, ds = Z ? 99 : bottom - 1 - v, dw = W ? 99 : u, de = E ? 99 : T - 1 - u;
        let edge = Math.min(dn, ds, dw, de);
        if (N && W && !NW) edge = Math.min(edge, Math.max(u, v));
        if (N && E && !NE) edge = Math.min(edge, Math.max(T - 1 - u, v));
        if (Z && W && !SW) edge = Math.min(edge, Math.max(u, T - 1 - v + FACE));
        if (Z && E && !SE) edge = Math.min(edge, Math.max(T - 1 - u, T - 1 - v + FACE));
        const x = x0 + u, y = y0 + v, i = Math.max(0, y) * AW + x, fine = field.fine[i], broad = field.broad[i];
        if (Math.min(dn, ds) + Math.min(dw, de) < 2) { line(u, v); continue; }
        if (edge < CAP) {
          // Capstones: a course of dressed blocks running around the rim.
          const horizontal = Math.min(dn, ds) <= Math.min(dw, de), run = horizontal ? x : y, block = run / 13 | 0, seam = run % 13;
          let k = 4 + rnd(block, horizontal ? r * 2 + (dn < ds ? 0 : 1) : c * 2 + 100 + (dw < de ? 0 : 1), pal.seed + 50) * .9 + (fine - .5) * 1.4;
          if (seam === 0) k = 1.2; else if (seam === 1) k += .5;
          if (edge === 0) k += dn === edge || dw === edge ? 1.2 : -.6;
          else if (edge === CAP - 1) k = 1;
          else if (edge === CAP - 2) k -= .7;
          let color = stone[clamp(step(k, x, y, .35), 0, 6)];
          if (broad > .56 && fine > .56) color = moss[clamp(step(1.7 + (fine - .5) * 5, x, y, .5), 0, 4)];
          put(u, v, color);
        } else {
          // Inside the rim lies a course of broad slabs. It has to read as solid
          // stone: anything greener looks like ground you could walk on.
          const course = y / 13 | 0, sv = y % 13, su = (x + (course & 1) * 12) % 25, slab = (x + (course & 1) * 12) / 25 | 0;
          let k = 2.75 + rnd(slab, course, pal.seed + 52) * .75 + (fine - .5) * 1.1;
          if (su === 0 || sv === 0) k = .9; else if (su === 1 || sv === 1) k += .7; else if (sv === 12 || su === 24) k -= .5;
          if (dn - CAP < 2 && dn < 99 || dw - CAP < 2 && dw < 99) k -= 1.1;
          put(u, v, broad > .54 && fine > .5 ? moss[clamp(step(.6 + (fine - .5) * 5, x, y, .5), 0, 3)] : stone[clamp(step(k, x, y, .35), 0, 5)]);
        }
      }
      if (!Z) paintFace(px, mat, field, pal, x0, y0 + T - FACE, W, E, put, line);
      for (let u = 0; u < T; u++) { if (!N) line(u, top - 1); if (!Z) line(u, T); }
      for (let v = top; v < T; v++) {
        if (!W) { if (x0 && mat[(y0 + v) * AW + x0 - 1] !== 5) line(-1, v); }
        if (!E) line(T, v);
      }
    }
    // Small tufts root in the joints.
    for (let r = 1; r < ROWS - 1; r++) for (let c = 1; c < COLS - 1; c++) if (cells[r][c] === '#') {
      const n = hash(c, r, pal.seed + 60);
      for (let k = 0; k < 2; k++) {
        const x = c * T + 11 + hash(c * 5 + k, r, 61) % 26, y = r * T + 9 + hash(c, r * 5 + k, 62) % 18;
        px.stamp(x, y, TUFTS[(n >>> k) % TUFTS.length], { d: moss[0], l: moss[3], L: moss[4] });
      }
    }
    paintWoods(px, mat, pal, S);
    void ground; void soil; void leaf;
  }
  // Past the outer wall the forest closes in, so the edge of the world reads as
  // a place nobody can go instead of more field.
  function paintWoods(px, mat, pal, S) {
    const outer = new Set(), open = [0];
    while (open.length) {
      const at = open.pop(), c = at % COLS, r = at / COLS | 0;
      if (outer.has(at) || S.cells[r][c] !== '#') continue;
      outer.add(at);
      if (c) open.push(at - 1); if (c < COLS - 1) open.push(at + 1); if (r) open.push(at - COLS); if (r < ROWS - 1) open.push(at + COLS);
    }
    if (!outer.size) return;
    const inside = new Uint8Array(AW * AH);
    for (const at of outer) { const x = at % COLS * T, y = (at / COLS | 0) * T; 
      // Keep the trees off the wall's front face, or the edge loses its height.
      const south = at + COLS, clear = south < COLS * ROWS && S.cells[south / COLS | 0][south % COLS] !== '#' ? FACE : 0;
      for (let v = 0; v < T - clear; v++) inside.fill(1, (y + v) * AW + x, (y + v) * AW + x + T);
    }
    const depth = distanceTo(inside, AW, AH, 40), crowns = [];
    for (let i = 0; i < depth.length; i++) if (depth[i] > 11) px.d[i] = pal.leaf[0];
    for (let gy = -1; gy < AH / 19; gy++) for (let gx = -1; gx < AW / 21; gx++) {
      const x = gx * 21 + 10 + hash(gx + 9, gy + 9, pal.seed + 64) % 11 + (gy & 1) * 9, y = gy * 19 + 9 + hash(gx + 9, gy + 9, pal.seed + 65) % 9;
      const i = clamp(y, 0, AH - 1) * AW + clamp(x, 0, AW - 1);
      if (depth[i] >= 15) crowns.push([x, y, hash(gx + 9, gy + 9, 66), depth[i]]);
    }
    for (const [x, y, n, room] of crowns) {
      const r = Math.min(14 + n % 5, room - 6);
      lump(px, x + 2, y + 4, r + 1, r * .92, n, [pal.ink], { rough: .2 });
      lump(px, x, y, r, r * .86, n + 1, pal.leaf, { base: 1.35 + (n >>> 6) % 3 * .22, gain: 1.65, rough: .22, grain: 1.5 });
    }
  }
  // The south face: lip, shadow under the lip, two brick courses, a dark foot.
  function paintFace(px, mat, field, pal, x0, y0, W, E, put, line) {
    const { stone, moss, soil } = pal, row = Math.round(y0 / T);
    for (let v = 0; v < FACE; v++) for (let u = 0; u < T; u++) {
      const x = x0 + u, y = y0 + v, fine = field.fine[y * AW + x];
      let k;
      if (v < 2) k = v ? 3.4 : 4.7;
      else if (v === 2) k = 0;
      else {
        const course = v < 10 ? 0 : 1, by = course ? v - 10 : v - 3, shift = x + (course ? 8 : 0), brick = shift / 16 | 0, bu = shift % 16;
        k = 2.05 + rnd(brick, row * 2 + course, pal.seed + 55) * 1.05 + (fine - .5) * 1.3;
        if (by === 6 || bu === 0) k = .5; else if (by === 0) k += .8; else if (by === 5) k -= .5;
        if (v >= FACE - 2) k = Math.min(k, 1.1);
        if (!W && u < 2) k += .6; if (!E && u > T - 4) k -= .9;
      }
      let color = stone[clamp(step(k, x, y, .3), 0, 6)];
      if (v > 11 && fine > .6) color = moss[clamp(step(.8 + (fine - .6) * 6, x, y, .5), 0, 3)];
      const edge = (W ? 9 : u) < 1 || (E ? 9 : T - 1 - u) < 1;
      if (v === FACE - 1 && edge) { line(u, T - FACE + v); continue; }
      put(u, T - FACE + v, color);
    }
    // Hanging growth softens the long straight lip.
    for (let n = 0; n < 4; n++) {
      const roll = hash(x0 + n, y0, pal.seed + 57); if (roll % 5 > 1) continue;
      const u = 3 + (roll >>> 4) % (T - 8), len = 5 + (roll >>> 9) % 9;
      for (let v = -1; v < len; v++) {
        const sway = Math.round(Math.sin(v * .8 + n) * .8), k = 3.4 - v * .22;
        px.set(x0 + u + sway, y0 + v, moss[clamp(Math.round(k), 0, 4)]);
        if ((v + n) % 2 === 0) px.set(x0 + u + sway + 1, y0 + v, moss[clamp(Math.round(k) + 1, 0, 4)]);
        if ((v + n) % 3 === 0) px.set(x0 + u + sway - 1, y0 + v, moss[clamp(Math.round(k) - 1, 0, 4)]);
      }
    }
    void soil; void mat;
  }

  // A wooden box seen from above and in front.
  function box(s, x, y, w, topH, faceH, pal, seed) {
    const { wood, stone } = pal;
    for (let v = 0; v < topH; v++) for (let u = 0; u < w; u++) {
      const plank = v * Math.max(2, Math.round(topH / 8)) / topH | 0, rim = Math.min(u, v, w - 1 - u, topH - 1 - v);
      let k = 3.5 + rnd(plank, seed, 81) * .8 + (rnd(u >> 2, v + seed, 82) - .5) * .8;
      if (Math.floor((v + 1) * Math.max(2, Math.round(topH / 8)) / topH) !== plank) k = 1.6;
      if (rim < 4) k = rim === 3 ? 1.4 : 4.4 + (u < 4 || v < 4 ? .5 : -.4);
      s.set(x + u, y + v, wood[clamp(step(k, u, v, .3), 0, 5)]);
    }
    for (let v = 0; v < faceH; v++) for (let u = 0; u < w; u++) {
      const rim = Math.min(u, v, w - 1 - u, faceH - 1 - v), plank = u / 8 | 0;
      let k = 1.9 + rnd(plank, seed, 83) * .8;
      if (u % 8 === 0) k = .5;
      const diagonal = Math.abs((u - 4) * (faceH - 8) / (w - 8) - (v - 4));
      if (diagonal < 2.4) k = diagonal > 1.6 ? .6 : 3;
      if (rim < 4) k = rim === 3 ? .5 : v < 4 ? 3.6 : 2.7;
      s.set(x + u, y + topH + v, wood[clamp(step(k, u, v, .3), 0, 5)]);
    }
    for (const [cx, cy] of [[0, 0], [w - 5, 0], [0, topH + faceH - 5], [w - 5, topH + faceH - 5]]) {
      s.rect(x + cx, y + cy, 5, 5, stone[2]); s.rect(x + cx, y + cy, 5, 1, stone[4]); s.set(x + cx + 2, y + cy + 2, stone[5]);
    }
  }
  function barrel(s, cx, cy, r, tall, pal, seed) {
    const { wood, stone } = pal, ry = r * .52;
    for (let y = -Math.ceil(ry); y <= tall + ry; y++) for (let x = -r; x <= r; x++) {
      const bulge = r * (1 - .05 * Math.abs(y / tall - .5) * 2), u = (x + .5) / bulge; if (Math.abs(u) > 1) continue;
      const rim = Math.sqrt(1 - u * u) * ry;
      if (y < -rim || y > tall + rim) continue;
      let color;
      if (y <= rim) {
        const inner = (x / (r - 2.5)) ** 2 + (y / (ry - 1.6)) ** 2;
        color = inner > 1 ? stone[y < 0 ? 5 : 4] : wood[clamp(step(2.4 + (rnd(x + 40 >> 2, seed, 85) - .4) * 1.4 - (y < -ry * .3 ? 1.4 : 0), x, y + 64, .3), 0, 4)];
      } else {
        const v = (y - rim) / tall, hoop = v > .1 && v < .26 || v > .68 && v < .86;
        const lit = 2.9 - (u + .35) ** 2 * 2.6 + (x % 5 === 0 ? -.8 : 0);
        color = hoop ? stone[clamp(step(lit + .7, x + 64, y, .3), 0, 5)] : wood[clamp(step(lit, x + 64, y, .3), 0, 5)];
      }
      s.set(Math.round(cx + x), Math.round(cy + y), color);
    }
  }
  // Each builder fills a (T + pad*2) square buffer whose tile starts at pad.
  const PAD = 26;
  const BUILD = {
    C(s, pal, seed) {
      if (seed % 3) {
        box(s, PAD + 2, PAD - RAISE, 46, 30, 23, pal, seed);
        for (let v = 0; v < 24; v++) for (let u = 0; u < 26; u++) if (u + v < 44) { const x = PAD + 13 + u, y = PAD - 1 + v; s.d[y * s.w + x] = tint(s.d[y * s.w + x], pal.shadow); }
        const top = new Px(s.w, s.h); box(top, PAD + 7, PAD - 15, 25, 15, 15, pal, seed + 9); top.outline(pal.ink); blit(s, top, 0, 0);
      } else {
        box(s, PAD + 1, PAD - RAISE, 48, 15, 12, pal, seed + 3);
        const low = new Px(s.w, s.h); box(low, PAD + 2, PAD + 17, 22, 15, 16, pal, seed); box(low, PAD + 27, PAD + 14, 21, 17, 17, pal, seed + 5);
        low.outline(pal.ink); blit(s, low, 0, 0);
      }
    },
    B(s, pal, seed) {
      const spots = seed % 2 ? [[14, 3], [37, 6], [13, 26], [36, 29]] : [[25, 1], [12, 14], [38, 15], [25, 29]];
      spots.forEach(([x, y], n) => { const one = new Px(s.w, s.h); barrel(one, PAD + x, PAD + y, 11, 14, pal, seed + n); one.outline(pal.ink); blit(s, one, 0, 0); });
    },
    R(s, pal, seed) {
      const list = [[14, 13, 12, 9], [35, 12, 12, 10], [24, 24, 13, 11], [9, 31, 8, 7], [40, 30, 9, 9], [18, 39, 10, 8], [34, 42, 9, 6], [26, 34, 5, 4]];
      list.forEach(([x, y, rx, ry], n) => rock(s, PAD + x + hash(seed, n, 4) % 3 - 1, PAD + y, rx, ry, seed + n, pal.stone, pal.ink));
      for (let n = 0; n < 9; n++) s.stamp(PAD + 6 + hash(seed, n, 5) % 36, PAD + 6 + hash(seed, n, 6) % 34, ['ab', 'a.'], { a: pal.moss[2], b: pal.moss[3] });
    },
    // Landmark stones. Each map has its own, and each one carries a light.
    P(s, pal, seed, id) {
      const { stone, moss, ink } = pal, cx = PAD + 25;
      const block = (x, y, w, topH, faceH, tone = 0) => {
        const one = new Px(s.w, s.h);
        for (let v = 0; v < topH + faceH; v++) for (let u = 0; u < w; u++) {
          const face = v >= topH, rim = Math.min(u, face ? v - topH : v, w - 1 - u);
          let k = (face ? 2.5 : 4.3) + tone + (rnd(x + u >> 1, y + v >> 1, seed) - .5) * 1.2;
          if (face) { k -= u / w * 1.1; if (rim === 0 && v > topH) k -= .8; if (v === topH) k += 1; } else if (rim === 0) k += .8;
          one.set(x + u, y + v, stone[clamp(step(k, u, v, .3), 0, 6)]);
        }
        one.outline(ink); blit(s, one, 0, 0);
      };
      block(PAD + 3, PAD - RAISE + 2, 44, 34, 15, -.3);
      if (id === 'tidal') {
        const menhir = new Px(s.w, s.h);
        for (let v = 0; v < 58; v++) {
          const half = 13 - Math.max(0, 9 - v) ** 1.35 * .62 + Math.sin(v * .3) * .8, mid = cx + (58 - v) * .05;
          for (let u = Math.ceil(-half); u <= half; u++) {
            const k = 3.7 - (u + 5) / half * 1.35 - v * .012 + (rnd(Math.round(mid + u) >> 1, v >> 1, seed) - .5) * 1.4;
            menhir.set(Math.round(mid + u), PAD - 22 + v, stone[clamp(step(k, u + 64, v, .4), 0, 6)]);
          }
        }
        menhir.outline(ink); blit(s, menhir, 0, 0);
        const rune = hex('#8ff5d2'), glow = hex('#e8fff4');
        s.stamp(cx - 5, PAD - 7, ['....a....', '...aba...', '..a.b.a..', '.a..b..a.', 'a...b...a', '.a.aba.a.', '..a.b.a..', '....b....', '.a..b..a.', '..a.b.a..', '...aba...', '....a....'], { a: rune, b: glow });
        for (let n = 0; n < 60; n++) { const x = cx - 13 + hash(seed, n, 11) % 27, y = PAD - 20 + hash(seed, n, 12) % 56; if (s.get(x, y) !== ink && s.get(x, y) && (y < PAD - 12 || y > PAD + 22) && s.get(x, y) !== rune) s.stamp(x, y, ['ab', 'a.'], { a: moss[2], b: moss[3] }); }
      } else if (id === 'glass') {
        block(cx - 11, PAD + 2, 22, 10, 18);
        const house = new Px(s.w, s.h);
        house.rect(cx - 9, PAD - 14, 18, 17, stone[3]); house.rect(cx - 6, PAD - 11, 12, 12, hex('#ffd98a')); house.rect(cx - 5, PAD - 9, 10, 8, hex('#fff3c4'));
        house.rect(cx - 1, PAD - 11, 2, 12, stone[2]); house.rect(cx - 6, PAD - 6, 12, 1, stone[2]);
        for (let v = 0; v < 9; v++) house.rect(cx - 6 - v, PAD - 23 + v, 12 + v * 2, 1, stone[v === 8 ? 2 : v % 3 ? 4 : 5]);
        house.rect(cx - 2, PAD - 26, 4, 3, stone[5]);
        house.outline(ink); blit(s, house, 0, 0);
      } else {
        block(cx - 13, PAD + 4, 26, 10, 21);
        const column = new Px(s.w, s.h);
        for (let v = 0; v < 24; v++) for (let u = -10; u <= 10; u++) {
          const k = 3.6 - (u + 4) * .13 + (Math.abs(u) % 4 === 0 ? -1 : 0) + (v % 12 === 11 ? -1.5 : 0);
          column.set(cx + u, PAD - 14 + v, stone[clamp(step(k, u + 64, v, .3), 0, 6)]);
        }
        for (let y = -6; y <= 9; y++) for (let x = -14; x <= 14; x++) {
          const e = (x / 14.5) ** 2 + (y < 0 ? (y / 6.5) ** 2 : (y / 9.5) ** 2); if (e > 1) continue;
          const bowl = (x / 11) ** 2 + (y / 4.4) ** 2 < 1;
          column.set(cx + x, PAD - 16 + y, bowl ? hex(rnd(x, y, seed) > .5 ? '#ff9a3c' : '#c8431f') : stone[y < 0 ? 5 : clamp(4 - (x + 6) / 8 | 0, 1, 4)]);
        }
        column.outline(ink); blit(s, column, 0, 0);
      }
    },
    T(s, pal, seed) {
      const { wood, ink } = pal, cx = PAD + 25, one = new Px(s.w, s.h);
      for (let v = 0; v < 25; v++) {
        const half = 7.5 + Math.max(0, v - 13) ** 1.5 * .16;
        for (let u = Math.ceil(-half); u <= half; u++) {
          const groove = (u + (v >> 3)) % 4 === 0 ? -.9 : 0;
          one.set(cx + u, PAD + 14 + v, wood[clamp(step(3.1 - (u + 3) / half * 1.5 + groove - (v < 15 ? 1 : 0), u + 64, v, .3), 0, 4)]);
        }
      }
      [[-13, 1], [-6, 5], [2, 6], [9, 4], [14, 0]].forEach(([dx, dy], n) => {
        for (let q = 0; q < 6; q++) for (let u = -3; u <= 3; u++) {
          const taper = 3.4 - q * .55 - Math.abs(u); if (taper < 0) continue;
          one.set(Math.round(cx + dx + u + dx * q * .09), PAD + 34 + dy + q, wood[clamp(3 - (q >> 1) - (u > 0 ? 1 : 0) - (n > 2 ? 1 : 0) + 1, 0, 4)]);
        }
      });
      one.outline(ink); blit(s, one, 0, 0);
    }
  };
  const LIGHTS = {
    tidal: { dx: 25, dy: -2, r: 210, color: '#58e0b4', pulse: .12 },
    glass: { dx: 25, dy: -5, r: 230, color: '#ffc766', pulse: .05 },
    ember: { dx: 25, dy: -20, r: 270, color: '#ff8a3a', pulse: .2, flame: true }
  };

  // --- foliage that goes over the pilots ------------------------------------------------
  function crown(pal, seed) {
    const w = 88, h = 80, s = new Px(w, h), cx = 44, cy = 40, random = rng(seed * 7919 + 13), lumps = [];
    // An even ring first, so the outline has no bites; the rest falls at random.
    for (let n = 0; n < 30; n++) {
      const rim = n < 10, a = rim ? n / 10 * Math.PI * 2 + random() * .4 : random() * Math.PI * 2, d = rim ? 21 + random() * 4 : Math.sqrt(random()) * 22;
      lumps.push([cx + Math.cos(a) * d * 1.12, cy + Math.sin(a) * d * .98, (rim ? 11 : 9) + random() * 3.5]);
    }
    lumps.sort((a, b) => a[1] - b[1]);
    lumps.forEach(([x, y, r], n) => {
      const lift = -((x - cx) * .5 + (y - cy) * .85) / 34;
      lump(s, x, y, r, r * .86, seed + n, pal.leaf, { base: 2.35 + lift * 1.7, gain: 1.9, rough: .2, grain: 1.5 });
    });
    leafSpray(s, pal.leaf, seed, 150, 34);
    if (pal.fruit) for (let n = 0; n < 15; n++) {
      const x = 14 + hash(seed, n, 21) % 60, y = 12 + hash(seed, n, 22) % 54; if (!s.get(x, y) || !s.get(x + 4, y + 4)) continue;
      s.stamp(x, y, ['.bc.', 'bcdb', 'abbb', '.aa.'], { a: pal.fruit[0], b: pal.fruit[1], c: pal.fruit[2], d: pal.fruit[3] });
    }
    return s.outline(pal.ink);
  }
  function leafSpray(s, leaf, seed, count, spread) {
    for (let n = 0; n < count; n++) {
      const x = hash(seed, n, 31) % s.w, y = hash(seed, n, 32) % s.h; if (!s.get(x, y) || !s.get(x + 2, y + 2)) continue;
      const lift = clamp(3.6 - ((x - s.w / 2) * .5 + (y - s.h / 2) * .85) / spread * 1.9, 1, leaf.length - 1);
      s.stamp(x, y, n % 2 ? ['ab', 'da'] : ['.a', 'ab'], { a: leaf[clamp(Math.round(lift), 0, leaf.length - 1)], b: leaf[clamp(Math.round(lift) + 1, 0, leaf.length - 1)], d: leaf[clamp(Math.round(lift) - 2, 0, leaf.length - 1)] });
    }
  }
  // Cover is tall growth, not a hedge: upright blades say "walk in here", while
  // round shapes are kept for things that stop you. Gates and supply pads get a
  // trodden clearing, so nothing useful is lost in the grass.
  function thicket(pal, w, h, seed, clearings = []) {
    const m = 12, s = new Px(w + m * 2, h + m * 2), { reed, bloom } = pal;
    const bare = (u, v) => clearings.some(([x, y, rx, ry]) => Math.hypot((u - x) / rx, (v - y) / ry) < 1 + (rnd(u >> 1, v >> 1, seed) - .5) * .16);
    for (let v = 0; v < h - 6; v++) for (let u = 3; u < w - 3; u++) if (!bare(u, v + 4)) s.set(m + u, m + v + 4, reed[(u + v) % 3 ? 0 : 1]);
    const rows = Math.round((h - 4) / 6);
    for (let r = 0; r <= rows; r++) for (let u = 0; u < w; u += 2) {
      const n = hash(u + seed, r, 37), edge = Math.min(u, w - u), y = m + 5 + (h - 8) * r / rows + n % 5, tall = 10 + (n >>> 4) % 7 - (edge < 6 ? 3 : 0);
      if (bare(u, y - m)) continue;
      const lean = ((n >>> 8) % 5 - 2) / tall * 1.5, tone = ((n >>> 12) % 5 - 2) * .22 + Math.sin((u + r * 9) * .06 + seed) * .35;
      for (let t = 0; t < tall; t++) {
        const k = .7 + t / tall * 3.6 + tone, x = Math.round(m + u + (n >>> 10) % 2 + lean * t * t / tall);
        s.set(x, Math.round(y) - t, reed[clamp(Math.round(k), 0, 5)]);
        if (t < tall * .55) s.set(x + 1, Math.round(y) - t, reed[clamp(Math.round(k - 1), 0, 5)]);
      }
      if (n % 97 === 0) s.stamp(m + u - 1, Math.round(y) - tall - 1, ['.a.', 'aba', '.a.'], { a: bloom[(n >>> 9) % 4], b: bloom[1] });
    }
    return { sprite: s.outline(pal.ink), margin: m };
  }

  // --- shade -----------------------------------------------------------------------------
  const HEIGHT = { '#': 25, C: 25, B: 20, P: 34, R: 12, T: 0, ',': 9 };
  function castShadows(px, mat, pal, S) {
    const tall = new Uint8Array(AW * AH);
    for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) {
      const h = HEIGHT[S.cells[r][c]] || 0, inset = '#,'.includes(S.cells[r][c]) ? 0 : 3; if (!h) continue;
      for (let y = r * T + inset; y < r * T + T - inset; y++) tall.fill(h, y * AW + c * T + inset, y * AW + c * T + T - inset);
    }
    for (const [cx, cy] of S.trees) for (let y = -30; y <= 30; y++) for (let x = -36; x <= 36; x++) {
      if ((x / 36) ** 2 + (y / 30) ** 2 > 1 + (rnd(cx + x >> 2, cy + y >> 2, 3) - .5) * .35) continue;
      const i = (cy + y) * AW + cx + x; if (cy + y >= 0 && cy + y < AH && cx + x >= 0 && cx + x < AW && tall[i] < 1) tall[i] = 1;
    }
    const open = new Uint8Array(AW * AH);
    for (let i = 0; i < open.length; i++) open[i] = tall[i] > 9 ? 0 : 1;
    const ao = distanceTo(open, AW, AH, 9);
    let above = new Float32Array(AW + 1), here = new Float32Array(AW + 1);
    for (let y = 0, i = 0; y < AH; y++) {
      for (let x = 0; x < AW; x++, i++) {
        const cast = Math.max(0, above[x] - 1.35), own = tall[i];
        here[x + 1] = Math.max(cast, own > 1 ? own : 0);
        // Barrels and rubble leave gaps, and the ground between them is dark.
        const gaps = own === HEIGHT.B || own === HEIGHT.R;
        if (own > 9 && !gaps) continue;
        let k = 0;
        if (gaps) k = 1;
        else if (cast > 1.35 || own === 1) k = cast > 0 && cast < 4 ? .72 : 1;
        else if (ao[i] < 8) k = (8 - ao[i]) * .055 + (bayer(x, y) - .5) * .08;
        if (k > 0) px.d[i] = mix(px.d[i], tint(px.d[i], pal.shadow), Math.min(1, k));
      }
      [above, here] = [here, above];
    }
  }
  const DECOR = {
    fern: ['..a...a..', 'a..a.a..a', '.a.bab.a.', '..babab..', '...bdb...', '....d....'],
    shroom: ['.rrr.', 'rrwrr', 'rwrrr', '..s..', '..s..'], flower: ['.a.', 'aba', '.a.', '.g.', 'gg.'],
    twig: ['w....w.', '.w..w..', '..wwwww', '...d...'], bones: ['.aa..', 'a..aa', '....a']
  };
  function decorate(px, mat, field, pal, S) {
    const { ground, stone, wood, bloom, leaf } = pal;
    for (let n = 0; n < 1100; n++) {
      const x = 60 + hash(n, 3, pal.seed) % (AW - 130), y = 60 + hash(n, 4, pal.seed) % (AH - 130), i = y * AW + x, roll = hash(n, 5, pal.seed) % 100;
      if (mat[i] || mat[i + 6] || mat[i + 5 * AW] || S.cells[y / T | 0][x / T | 0] !== '.') continue;
      const lush = field.lush[i];
      if (roll < 40 && lush > .55) px.stamp(x, y, DECOR.flower, { a: bloom[(n >> 3) % bloom.length], b: bloom[1], g: ground[5] });
      else if (roll < 58 && lush > .5) px.stamp(x, y, DECOR.fern, { a: leaf[5], b: leaf[4], d: leaf[1] });
      else if (roll < 59 && lush < .5) px.stamp(x, y, DECOR.shroom, { r: hex('#9a4a35'), w: hex('#d9c3a0'), s: hex('#b7a684') });
      else if (roll < 72) px.stamp(x, y, DECOR.twig, { w: wood[3], d: wood[1] });
      else if (roll < 84) rock(px, x, y, 3 + n % 3, 2.4 + n % 2, n, stone, stone[0]);
    }
  }

  function bake(id, def = {}) {
    const pal = PALETTE[id] || PALETTE.tidal, cells = gridOf(def), S = { cells, trees: [] };
    const px = new Px(AW, AH), mat = new Uint8Array(AW * AH), overhead = [], lights = [];
    const make = parts => { const out = new Float32Array(AW * AH); for (const [cell, seed, amp] of parts) addNoise(out, AW, AH, cell, pal.seed + seed, amp); return out; };
    const field = {
      broad: make([[120, 1, .5], [46, 2, .32], [19, 3, .18]]), fine: make([[9, 4, .6], [4, 5, .4]]),
      lush: make([[64, 6, .6], [23, 7, .4]]), path: new Float32Array(AW * AH).fill(99)
    };
    for (const points of footpaths(def, cells, pal.seed)) for (let n = 0; n < points.length - 1; n++) {
      const [ax, ay] = points[n], [bx, by] = points[n + 1], dx = bx - ax, dy = by - ay, len = dx * dx + dy * dy || 1, reach = 26;
      const x0 = Math.max(0, Math.min(ax, bx) - reach | 0), x1 = Math.min(AW, Math.max(ax, bx) + reach), y1 = Math.min(AH, Math.max(ay, by) + reach);
      for (let y = Math.max(0, Math.min(ay, by) - reach | 0); y < y1; y++) for (let x = x0, i = y * AW + x0; x < x1; x++, i++) {
        const t = clamp(((x - ax) * dx + (y - ay) * dy) / len, 0, 1), d = Math.hypot(x - ax - dx * t, y - ay - dy * t);
        if (d < field.path[i]) field.path[i] = d;
      }
    }
    for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) if (cells[r][c] === 'T') S.trees.push([c * T + 25, r * T + 25]);
    paintGround(px, mat, field, pal, S);
    paintWater(px, mat, field, pal, S);
    paintBridges(px, mat, pal, S, def);
    const ripples = paintRipples(mat, pal, S);
    decorate(px, mat, field, pal, S);
    castShadows(px, mat, pal, S);
    paintWalls(px, mat, field, pal, S);

    const push = (sprite, x, y, extra) => overhead.push({ c: sprite.canvas(), x, y, ...extra });
    // Wall tops that lean north become strips the pilots can walk behind.
    for (let r = 1; r < ROWS; r++) for (let c = 0; c < COLS; c++) {
      if (cells[r][c] !== '#' || cells[r - 1][c] === '#' || c && cells[r][c - 1] === '#' && cells[r - 1][c - 1] !== '#') continue;
      let end = c; while (end < COLS && cells[r][end] === '#' && cells[r - 1][end] !== '#') end++;
      const strip = new Px((end - c) * T + 2, RAISE + 9), x0 = c * T - 1, y0 = r * T - RAISE - 1;
      for (let y = 0; y < strip.h; y++) for (let x = 0; x < strip.w; x++) if (mat[(y0 + y) * AW + x0 + x] === 5) strip.set(x, y, px.get(x0 + x, y0 + y));
      push(strip, x0, y0, { kind: 'strip', base: r * T * ART + 10 });
    }
    for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) {
      const build = BUILD[cells[r][c]]; if (!build) continue;
      const seed = hash(c, r, pal.seed), s = new Px(T + PAD * 2, T + PAD * 2), x0 = c * T - PAD, y0 = r * T - PAD;
      build(s, pal, seed, PALETTE[id] ? id : 'tidal'); s.outline(pal.ink);
      if (cells[r][c] === 'T') {
        blit(px, s, x0, y0);
        push(crown(pal, seed), c * T + 25 - 44, r * T + 10 - 40, { kind: 'crown', cx: c * T + 25, cy: r * T + 10, r: 34, base: (r * T + 36) * ART });
        continue;
      }
      // Everything above the cut is tall enough to hide a pilot standing behind.
      const cut = PAD + 9, upper = new Px(s.w, cut);
      upper.d.set(s.d.subarray(0, s.w * cut)); blit(px, s, x0, y0);
      push(upper, x0, y0, { kind: 'strip', base: r * T * ART + 10 });
      if (cells[r][c] === 'P') { const glow = LIGHTS[id] || LIGHTS.tidal; lights.push({ ...glow, x: (c * T + glow.dx) * ART, y: (r * T + glow.dy) * ART, seed: seed % 100 }); }
    }
    for (const [n, [x, y, w, h]] of (def.cover || []).entries()) {
      const local = (px, py, rx, ry) => [(px - x) / ART, (py - y) / ART + 5, rx, ry], points = [...(def.pickup_points || []), ...(def.support_points || [])];
      const { sprite, margin } = thicket(pal, Math.round(w / ART), Math.round(h / ART), pal.seed + n * 17,
        [...(def.portals || []).map(p => local(p.x, p.y, 27, 23)), ...points.map(p => local(p[0] ?? p.x, p[1] ?? p.y, 21, 18))]);
      push(sprite, Math.round(x / ART) - margin, Math.round(y / ART) - margin, { kind: 'bush', rect: [x, y, w, h], base: y + h });
    }
    // A crown hangs over the grass beside its trunk, never under it.
    for (const top of overhead) if (top.kind === 'crown') for (const low of overhead) {
      if (low.kind === 'bush' && Math.abs(low.x + low.c.width / 2 - top.cx) < low.c.width / 2 + top.r && Math.abs(low.y + low.c.height / 2 - top.cy) < low.c.height / 2 + top.r) top.base = Math.max(top.base, low.base + 1);
    }
    return { id, ground: px.canvas(), overhead, lights, ripples, cells, void: pal.void };
  }
  if (WORKER) self.onmessage = ({ data: { key, id, def } }) => {
    const scene = bake(id, def), moved = [], take = c => { const image = c.transferToImageBitmap(); moved.push(image); return image; };
    scene.ground = take(scene.ground); for (const o of scene.overhead) o.c = take(o.c);
    if (scene.ripples) scene.ripples.frames = scene.ripples.frames.map(take);
    self.postMessage({ key, scene }, moved);
  };
  else window.MorrowScene = { ART, bake, Px, hex, ramp, hash, rnd, PALETTE };
})();
