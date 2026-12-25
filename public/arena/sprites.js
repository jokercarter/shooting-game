// Morrow Fields sprites: pilots, husks, weapons, pickups, shots and blasts.
//
// Same rules as scene.js: one art pixel covers 2x2 world px, light falls from
// the upper left, every figure carries one ink outline. Sprites are painted
// once, enlarged four times without smoothing, and cached, so the game can
// rotate and scale them without the pixels crawling.
(() => {
  'use strict';
  const { Px, hex, ramp, hash, rnd } = window.MorrowScene;
  const UP = 4, INK = hex('#141a22');
  const clamp = (v, lo, hi) => v < lo ? lo : v > hi ? hi : v;
  const cache = new Map();
  const memo = (key, make) => { let v = cache.get(key); if (v === undefined) { v = make(); cache.set(key, v); } return v; };

  function blend(a, b, t) {
    const m = s => Math.round((a >>> s & 255) + ((b >>> s & 255) - (a >>> s & 255)) * t);
    return (0xff000000 | m(16) << 16 | m(8) << 8 | m(0)) >>> 0;
  }
  // Five shades around one colour: shadows lean to night blue, lights to cream.
  const shades = color => memo('shade|' + color, () => {
    const c = hex(/^#[0-9a-f]{6}$/i.test(color) ? color : '#e6c96f'), night = hex('#1b1434'), cream = hex('#fff6d8');
    return [blend(c, night, .66), blend(c, night, .36), c, blend(c, cream, .38), blend(c, cream, .72)];
  });
  function enlarge(px) {
    const small = px.canvas(), c = document.createElement('canvas'); c.width = px.w * UP; c.height = px.h * UP;
    const g = c.getContext('2d'); g.imageSmoothingEnabled = false; g.drawImage(small, 0, 0, c.width, c.height);
    c.artW = px.w; c.artH = px.h; return c;
  }
  function silhouette(px, color) {
    const out = new Px(px.w, px.h); for (let i = 0; i < px.d.length; i++) if (px.d[i]) out.d[i] = color; return out;
  }
  const blit = (to, from, x, y) => { for (let v = 0; v < from.h; v++) for (let u = 0; u < from.w; u++) { const c = from.d[v * from.w + u]; if (c) to.set(x + u, y + v, c); } };

  // A lit ball in clean bands. ``c`` runs dark to light.
  function ball(s, cx, cy, rx, ry, c, { top = -99, bottom = 99, lift = 0 } = {}) {
    for (let y = Math.floor(cy - ry); y <= cy + ry; y++) for (let x = Math.floor(cx - rx); x <= cx + rx; x++) {
      const u = (x + .5 - cx) / rx, v = (y + .5 - cy) / ry, d = u * u + v * v;
      if (d > 1 || y < cy + top || y > cy + bottom) continue;
      const lit = -(u * .5 + v * .8) + (1 - d) * .25, n = c.length;
      s.set(x, y, c[clamp((lit > .62 ? n - 1 : lit > .05 ? n - 2 : lit > -.5 ? n - 3 : n - 4) + lift, 0, n - 1)]);
    }
  }

  // --- pilots ------------------------------------------------------------------
  const FACE = ramp('#8e5a44 #c98f68 #ecbd8f #fbdfb4'), EYE = hex('#231a2a'), WHITE = hex('#ffffff');
  const KIT = {
    wayfinder: { legs: ramp('#1f2733 #323d4c #47566a'), scarf: ramp('#a9a27c #e9e2bd'), pack: ramp('#33402f #4d5f41 #6e8257 #93a673') },
    orchard: { legs: ramp('#26384a #38526b #50708c'), scarf: ramp('#8f2f2a #d0503c'), pack: ramp('#5a4128 #7e5d38 #a47e4d #c9a468') },
    ember: { legs: ramp('#2b1c22 #432b31 #5f3f42'), scarf: ramp('#a34a1e #f08f3a'), pack: ramp('#3a2a2a #574040 #785a54 #9a796c') },
    gear: { legs: ramp('#2c2a33 #44414e #605d6d'), scarf: ramp('#7a5a26 #d9a441'), pack: ramp('#4a2e1c #6d452a #96643d #bd8855') }
  };
  const HAT = {
    wayfinder(s, cx, cy, side) {
      const c = ramp('#1b3527 #2b5338 #447844 #6fa05a #9cc476'), lean = side === 'side' ? -4 : side === 'up' ? -2 : 3;
      ball(s, cx + lean, cy - 7.6, 3.4, 3, c);
      ball(s, cx, cy - 3.6, 7, 5, c, { bottom: side === 'up' ? 6 : 2.4 });
      if (side === 'up') ball(s, cx, cy - 1, 7, 5.6, c, { lift: -1 });
      const reach = side === 'side' ? 2.4 : 0;
      ball(s, cx + reach, cy - 1.6, 8.6, 1.9, c, { lift: side === 'up' ? -1 : 0 });
      s.stamp(Math.round(cx - (side === 'side' ? 3 : 7)), Math.round(cy - 11), ['a...', 'ba..', 'bab.', '.ba.', '..b.', '..b.'], { a: hex('#ffd27a'), b: hex('#d9603c') });
    },
    orchard(s, cx, cy, side) {
      const c = ramp('#7a5a24 #ab8237 #d3ac50 #eed07a #fbeaa8');
      ball(s, cx + (side === 'side' ? 1 : 0), cy - 2, 10.6, 3.5, c);
      for (let u = -9; u < 10; u += 3) s.set(Math.round(cx + u), Math.round(cy - 1.4 + Math.abs(u) % 2), c[1]);
      ball(s, cx, cy - 5.4, 5.8, 4.4, c, { bottom: 2.6 });
      for (let u = -5; u <= 5; u++) { s.set(Math.round(cx + u), Math.round(cy - 3.6), hex('#a5352b')); s.set(Math.round(cx + u), Math.round(cy - 4.6), hex(u < 0 ? '#e0634a' : '#c24a38')); }
    },
    ember(s, cx, cy, side) {
      const c = ramp('#2c1220 #4d1c2a #7a2c30 #a8443a #cf6a4c'), horn = { a: hex('#e9cf98'), b: hex('#a87f50') };
      s.stamp(Math.round(cx - 9), Math.round(cy - 13), ['a..a..', 'a..a..', 'ba.ab.', '.baab.', '..bab.', '...ba.', '....b.'], horn);
      s.stamp(Math.round(cx + 4), Math.round(cy - 13), ['..a..a', '..a..a', '.ba.ab', '.baab.', '.bab..', '.ab...', '.b....'], horn);
      ball(s, cx - (side === 'side' ? 1 : 0), cy - 1, 7.9, 7.6, c);
      if (side === 'up') { s.stamp(Math.round(cx - 3), Math.round(cy - 3), ['..a..', 'a.a.a', '.aaa.', 'aaaaa', '..b..', '..b..'], { a: hex('#f0953e'), b: hex('#a85a24') }); return; }
      const ox = side === 'side' ? 3.4 : 0;
      for (let y = -4; y <= 6; y++) for (let x = -6; x <= 6; x++) if (((x + .5) / (side === 'side' ? 3.9 : 5.2)) ** 2 + (y / 4.6) ** 2 <= 1) s.set(Math.round(cx + ox + x), Math.round(cy + 1.6 + y), y < -2 ? hex('#2a1420') : FACE[y < 0 ? 0 : 1]);
    },
    gear(s, cx, cy, side) {
      const c = ramp('#332014 #553522 #7f5434 #a97747 #cf9f66'), brass = { a: hex('#f6cf6b'), b: hex('#a9742c'), l: hex('#8fe9f2'), L: hex('#e4fdff') };
      ball(s, cx, cy - 2.4, 7.2, 5.8, c, { bottom: side === 'up' ? 7 : 1.6 });
      if (side === 'up') { ball(s, cx, cy, 7, 5.6, c, { lift: -1 }); for (let u = -6; u <= 6; u++) s.set(cx + u, cy - 3, brass.b); return; }
      const lens = ['.aaa.', 'aLlla', 'allla', 'bllla', '.bbb.'];
      if (side === 'side') { ball(s, cx - 2, cy + 1.6, 2.4, 3.6, c, { lift: -1 }); for (let u = -7; u < 3; u++) s.set(Math.round(cx + u), Math.round(cy - 4), brass.b); s.stamp(Math.round(cx + 2), Math.round(cy - 6), lens, brass); }
      else { for (const x of [-6.6, 6.6]) ball(s, cx + x, cy + 1.4, 1.7, 3.4, c, { lift: -1 }); for (let u = -7; u < 7; u++) s.set(Math.round(cx + u), Math.round(cy - 4), brass.b); s.stamp(Math.round(cx - 6), Math.round(cy - 6), lens, brass); s.stamp(Math.round(cx + 1), Math.round(cy - 6), lens, brass); }
    }
  };
  const PW = 34, PH = 40, FEET = 35, CX = 17;
  function drawFigure(skin, hue, side, frame, dead, husk) {
    const kit = KIT[skin] || KIT.wayfinder, coat = husk ? ramp('#2b3a34 #435447 #63755a #8a9a72 #b2c08e') : shades(hue);
    const legs = husk ? ramp('#2a332c #3f4b3c #58674f') : kit.legs, boots = husk ? legs : ramp('#1b1620 #33293a #54465a');
    const body = new Px(PW, PH), walking = frame > 0, step = walking ? frame - 1 : 0, bob = walking && step % 2 ? -1 : 0;
    // Legs first; the coat hangs over them.
    const foot = (x, lift) => {
      body.rect(Math.round(x - 1.5), FEET - 6 - lift, 3, 4, legs[1]); body.rect(Math.round(x - 1.5), FEET - 6 - lift, 1, 4, legs[2]);
      body.rect(Math.round(x - 1.5) - (side === 'side' ? 0 : 0), FEET - 2 - lift, side === 'side' ? 4 : 3, 2, boots[1]); body.set(Math.round(x - 1.5), FEET - 2 - lift, boots[2]);
    };
    if (side === 'side') { const s = [[-1.6, 2, 0, 0], [-4, 4, 0, 0], [-1, 1, 2, 0], [4, -4, 0, 0], [1, -1, 0, 2]][frame] || [-1.6, 2, 0, 0]; foot(CX + s[0], s[2]); foot(CX + s[1], s[3]); }
    else { foot(CX - 3, step === 1 && walking ? 2 : 0); foot(CX + 3, step === 3 && walking ? 2 : 0); }
    const ty = FEET - 9.5 + bob, wide = side === 'side' ? 5.4 : 6.6;
    if (side === 'side' && !husk) { ball(body, CX - 5.6, ty - .5, 3.4, 4.6, kit.pack); body.rect(CX - 9, Math.round(ty - 5), 6, 2, kit.pack[3]); }
    ball(body, CX, ty, wide, 5.8, coat);
    for (let u = -Math.round(wide) + 1; u < wide - 1; u++) { body.set(Math.round(CX + u), Math.round(ty + 3), legs[0]); }
    if (side === 'up' && !husk) { ball(body, CX, ty - .5, 5, 5, kit.pack); body.rect(CX - 5, Math.round(ty - 6), 10, 3, kit.pack[2]); body.rect(CX - 5, Math.round(ty - 6), 10, 1, kit.pack[3]); body.rect(CX - 1, Math.round(ty), 2, 2, kit.scarf[1]); }
    if (side === 'down') { body.rect(CX - 1, Math.round(ty + 3), 2, 1, hex('#f2cf6a')); for (let v = -3; v < 3; v++) body.set(CX, Math.round(ty + v), coat[1]); }
    if (side !== 'side') for (const x of [-1, 1]) ball(body, CX + x * 7, ty + 1 + (walking ? x * (step - 1.5) * .5 : 0), 2.1, 3.3, coat, { lift: x > 0 ? -1 : 0 });
    if (!husk) for (let u = -4; u <= 4; u++) { body.set(CX + u, Math.round(ty - 5), kit.scarf[u < 1 ? 1 : 0]); if (side !== 'up') body.set(CX + u, Math.round(ty - 4), kit.scarf[0]); }
    body.outline(INK);

    const head = new Px(PW, PH), hx = CX + (side === 'side' ? .6 : 0), hy = FEET - 19 + bob;
    if (husk) {
      const flesh = ramp('#4a5b46 #7c8f68 #aebd8c #d6deb4'), cap = ramp('#34182f #5c2643 #93405a #cc6a68 #f0a184');
      ball(head, hx, hy + 1.6, 5.8, 5, flesh);
      ball(head, hx, hy - 4, 10.4, 6.6, cap, { bottom: 3.4 });
      for (const [x, y, r] of [[-5, -6, 1.6], [2, -8, 1.9], [6, -4, 1.4], [-1, -4, 1.1]]) ball(head, hx + x, hy + y, r, r, ramp('#cdb79a #efe0c4 #fff6e2 #fff6e2'));
      if (side !== 'up') for (const x of side === 'side' ? [3] : [-3, 2]) { head.rect(Math.round(hx + x), Math.round(hy + 1), 2, 2, hex('#ffe45e')); head.set(Math.round(hx + x), Math.round(hy + 1), WHITE); }
    } else {
      if (skin !== 'ember') ball(head, hx, hy, 6.4, 5.9, side === 'up' ? ramp('#3a2419 #55361f #744c2a #95683b') : FACE);
      HAT[skin in HAT ? skin : 'wayfinder'](head, Math.round(hx), Math.round(hy), side);
      if (side !== 'up') for (const x of side === 'side' ? [3] : [-3, 2]) {
        const ex = Math.round(hx + x), ey = Math.round(hy + 1);
        if (dead) { head.set(ex, ey, EYE); head.set(ex + 1, ey + 1, EYE); head.set(ex + 1, ey, FACE[1]); head.set(ex, ey + 1, FACE[1]); }
        else { head.rect(ex, ey, 2, 3, skin === 'ember' ? hex('#ffb648') : EYE); head.set(ex, ey, skin === 'ember' ? hex('#fff0b8') : WHITE); }
      }
    }
    blit(body, head.outline(INK), 0, 0);
    return body;
  }
  const figure = (skin, hue, side, frame, dead, husk) => memo(['fig', skin, husk ? '' : hue, side, frame, dead, husk].join('|'), () => drawFigure(skin, hue, side, frame, dead, husk));
  // ``flash`` returns the same pose as a white cut-out, used the instant a shot lands.
  const pilot = (skin, hue, side, frame, { dead = false, husk = false, flash = false } = {}) =>
    memo(['pilot', skin, husk ? '' : hue, side, frame, dead, husk, flash].join('|'), () => {
      const px = figure(skin, hue, side, frame, dead, husk);
      return enlarge(flash ? silhouette(px, hex('#fff8e6')) : px);
    });

  // --- weapons ------------------------------------------------------------------------
  // m/M/n metal, w/W/v wood, y/Y brass, c/C/d the weapon's own colour, g glow.
  const GUNS = {
    pulse: ['....nMMMMMMMm.........', '..nmmmmmmmmmmMMMMMm...', 'vwmmcCcCcCcmmmmmmmcC..', 'wWmmdcdcdcdmnnnnnndCg.', 'vwnnnnnnnnnn......dc..', '.v..wW...nm...........', '....vw................'],
    lobber: ['...........nMMMMMm..', '.vwW.nMMMMmMMMMMMMn.', 'vwWWwmmcCCmmmmmmmmd.', 'vwwwwnccCcdnmmmmmmd.', '.vv..ndccd..nnnnnn..', '.....wWn.n..........', '.....vw.............'],
    flame: ['.....mMMMMm..........', '.vw.nmmmmmmMMMMMMMm..', 'vwWwmcCCcmmmmmmmmmyY.', 'vwwwnccccnnnnnnnnnyc.', '.v..dCCccd.....mm..g.', '....dccccd..nmm......', '.....dddd............'],
    rotary: ['....nMMMm.............', '..nmmmmmmmMMMMMMMMMMm.', 'vwmmcCCcmmnnnnnnnnnnn.', 'wWmccCCccmMMMMMMMMMMm.', 'vwmmdccdmmnnnnnnnnnnn.', '.vnmmmmmmmMMMMMMMMMMm.', '...wW.nn..............', '...vw.................'],
    flare: ['..nMMMMMMMMMMMMm......', '.nmmmmmmmmmmmmmmMcC...', 'nmmmcCcmmmmmmmmmmccCC.', 'nmmmdcdmmmmmmmmmnccCCg', '.nnnnnnnnnnnnnnnndcc..', '....wW....nw..........', '....vw................'],
    prism: ['...............cC.....', '.....yYy......cCCg....', '.vwWWyYYywWWWYccCgCc..', 'vwwwwyyyywwwwyccCCcc..', '.vv.wW.yy.....dcccd...', '....vw.........dcd....'],
    seeker: ['.........n............', '...nMMMMMMMMMMMMm.....', '.v.mmmmmmmmmmmmmMcCg..', 'vwwmyYYymnnnnnnmmdccC.', 'wWwmyyyymmmmmmmmMcCg..', '.vwnnnnnnnnnnnnnndccC.', '....wW.....nn.........', '....vw................'],
    cursor: ['.....cCCc.............', '.....cgCc....nm.......', '..nMMMnnMMMMMMMMm.....', '.nmmmmmmmmmmmmmmmMcC..', '.nmmnnnmmmmnnnmmmccCCg', '..nnnnwWnnnnn.nnndcc..', '......vw..............'],
    scatter: ['.......nMMMMMMMMMMMm..', '.vwWWwmmmmmmmmmmmmmmC.', 'vwWWWwwnnnnnnnnnnnnnc.', 'vwwwwwwmwWWWWWwmmmmmC.', '.vvv.wW.vvvvvv.nnnnn..', '.....vw...............'],
    rapid_flare: ['....nMMMMMMMMMmcC.....', '...nmmmmmmmmmmmccCg...', '.vwmccmnnnnnnnmcC.....', 'vwWmcCmmmmmmmmmccCg...', '.wwmddmnnnnnnnmcC.....', '..vnnnmmmmmmmmmccCg...', '....wWnnnnnnnnn.......', '....vw................'],
    rapid_lobber: ['...........nMMMMMm....', '.vwWwmMMMMMmmmmmmmm...', 'vwWWwmmyYYymnnnnnnnd..', 'vwwwwmyyYYyymMMMMMMm..', '.vv..nycCCcynnnnnnnd..', '....wWyyccyy..........', '....vw.yyyy...........'],
    healing_wave: ['.............wW.......', '...vwWWWwwwwWW..cC....', '.vwWWwwwwwWWw..cCgC...', 'vwwwwdCCdwwwwwWcgCCc..', 'vwwwwdccdwwwwWw.cCCc..', '.vv.wwwwvv..wwW..cc...', '....vw........w.......'],
    energy_sniper: ['.......nMMMMMn...........', '........ncCcn............', '.vwwwnmMMMMMMMMMMMMMMMMc.', 'vwWWWwmmcCcCcCcmnnnnnnnCg', 'vwwwwwnnnnnnnnnnMm.....c.', '.vvvv..wW...nn...........', '.......vw................'],
    bug: ['......cCCc............', '....ccCCgCcmMMm.......', '.vw.cCCCccccmmmMMm....', 'vwWwdccccccdmcCcmmm...', 'vwwwwdccccdnmdcdmmn...', '.vv.wWnnnn..nnnnn.....', '....vw................']
  };
  const METAL = { n: '#37414f', m: '#67768a', M: '#a9b9c8' }, WOOD = { v: '#432a1c', w: '#7d5232', W: '#b27c4a' }, BRASS = { y: '#a9772e', Y: '#f0c660' };
  function gunPixels(key, color, hands) {
    const rows = GUNS[key] || GUNS.pulse, c = shades(color), s = new Px(rows[0].length + 2, rows.length + 4);
    const palette = { c: c[2], C: c[3], d: c[1], g: WHITE };
    for (const set of [METAL, WOOD, BRASS]) for (const k in set) palette[k] = hex(set[k]);
    s.stamp(1, 2, rows, palette);
    s.outline(INK);
    if (hands) for (const [x, y] of [[6.5, rows.length + .5], [13.5, rows.length - .5]]) { const h = new Px(s.w, s.h); ball(h, x, y, 1.6, 1.5, FACE); h.outline(INK); blit(s, h, 0, 0); }
    return s;
  }
  const weapon = (key, color, hands = false) => memo('gun|' + key + '|' + color + '|' + hands, () => enlarge(gunPixels(key, color, hands)));

  // --- things on the ground ----------------------------------------------------------------
  const item = kind => memo('item|' + kind, () => {
    const s = new Px(20, 20);
    if (kind === 'health') s.stamp(2, 2, ['.....nnnnnn.....', '....nn....nn....', '.aaaaaaaaaaaaaa.', 'aACCCCCCCCCCCCca', 'aACCCCCrrCCCCCca', 'aACCCCCrRCCCCCca', 'aACCCrrrRrrCCCca', 'aACCCRRRRRRCCCca', 'aACCCCCrRCCCCCca', 'aACCCCCRRCCCCCca', 'acccccccccccccca', 'abbbbbbbbbbbbbba', '.bbbbbbbbbbbbbb.'],
      { n: hex('#6b4a3a'), a: hex('#a9372f'), A: WHITE, C: hex('#fff3df'), c: hex('#dcc3a4'), r: hex('#ff6a58'), R: hex('#d53c36'), b: hex('#74222a') });
    else for (let y = 0; y < 16; y++) {
      const half = y < 9 ? 7 : 7 - (y - 8) ** 1.35 * .62; if (half < .5) continue;
      for (let x = -Math.round(half); x <= Math.round(half); x++) {
        const rim = Math.round(half) - Math.abs(x) < 2 || y < 2, chevron = Math.abs(y - 6 - Math.abs(x) * -.7) < 1.4 || Math.abs(y - 11 - Math.abs(x) * -.7) < 1.2;
        s.set(10 + x, 2 + y, hex(rim ? x < 0 || y < 1 ? '#e3f4fb' : '#8fb0c2' : chevron ? '#e8fbff' : x < 0 ? '#4fb4dd' : '#2f83b8'));
      }
    }
    return enlarge(s.outline(INK));
  });
  // The plate a supply point sits on.
  const pad = color => memo('pad|' + color, () => {
    const s = new Px(34, 22), c = shades(color), stone = ramp('#2c343c #46525c #63717a #8b989c');
    for (let y = 0; y < 22; y++) for (let x = 0; x < 34; x++) {
      const u = (x - 16.5) / 15.6, top = Math.hypot(u, (y - 9) / 8), side = Math.hypot(u, (y - 12) / 8);
      if (top <= 1) { const spoke = Math.abs(Math.atan2(y - 9, u * 8) * 4 / Math.PI % 1) < .16; s.set(x, y, top > .86 ? stone[y < 9 ? 3 : 2] : top > .72 ? c[y < 9 ? 2 : 1] : top > .62 ? stone[0] : spoke ? stone[1] : stone[2]); }
      else if (side <= 1) s.set(x, y, stone[x % 7 ? 0 : 1]);
    }
    return enlarge(s.outline(INK));
  });
  const GATE = { tidal: '#54e0b0', glass: '#4fd0ea', ember: '#b67af2' };
  const gate = map => memo('gate|' + map, () => {
    const s = new Px(42, 34), stone = map === 'glass' ? ramp('#4b4132 #6f624b #978663 #c3b288') : map === 'ember' ? ramp('#2c2430 #4a3f4b #6d5f66 #9a8a87') : ramp('#28333a #43525a #64757b #93a29f'), c = shades(GATE[map] || GATE.tidal);
    for (let y = 0; y < 34; y++) for (let x = 0; x < 42; x++) {
      const u = (x - 20.5) / 20, a = Math.atan2((y - 14) / 13.4, u), turn = (a / Math.PI + 1) * 6, top = Math.hypot(u, (y - 14) / 13.4), low = Math.hypot(u, (y - 18) / 13.4), block = Math.floor(turn);
      if (top > 1) { if (low <= 1) s.set(x, y, stone[turn % 1 < .1 ? 0 : 1]); continue; }
      if (top < .66) { s.set(x, y, c[0]); continue; }
      const rune = block % 2 && Math.abs(top - .83) < .07 && Math.abs(turn % 1 - .5) < .22;
      s.set(x, y, top < .71 || turn % 1 < .1 ? stone[0] : rune ? c[3] : stone[clamp((y < 12 ? 3 : 2) - (block % 3 ? 0 : 1), 0, 3)]);
    }
    return enlarge(s.outline(INK));
  });
  const vortex = (map, frame) => memo('vortex|' + map + '|' + frame, () => {
    const s = new Px(28, 20), c = shades(GATE[map] || GATE.tidal);
    for (let y = 0; y < 20; y++) for (let x = 0; x < 28; x++) {
      const u = (x - 13.5) / 13, v = (y - 9.5) / 8.7, d = Math.hypot(u, v); if (d > 1) continue;
      const k = Math.sin(Math.atan2(v, u) * 3 + d * 7.5 - frame / 8 * Math.PI * 2) * 1.35 + (1 - d) * 3.1 + .6;
      s.set(x, y, d < .17 ? WHITE : c[clamp(Math.round(k), 0, 4)]);
    }
    return enlarge(s);
  });
  const flag = (team, frame) => memo('flag|' + team + '|' + frame, () => {
    const s = new Px(28, 34), c = shades(team ? '#ff8b69' : '#55caff');
    s.rect(4, 3, 2, 29, hex('#8a6a44')); s.rect(4, 3, 1, 29, hex('#c9a068')); s.rect(3, 1, 4, 3, hex('#f3cf6c')); ball(s, 5, 32, 4, 1.8, ramp('#2c343c #46525c #63717a #8b989c'));
    for (let u = 0; u < 18; u++) { const wave = Math.round(Math.sin(u * .5 - frame * Math.PI / 2) * (u / 9)); for (let v = 0; v < 12; v++) s.set(6 + u, 4 + wave + v, c[clamp(2 + (Math.cos(u * .5 - frame * Math.PI / 2) > .3 ? 1 : 0) - (v > 9 ? 1 : 0), 0, 4)]); }
    for (let v = 0; v < 5; v++) s.rect(11, 8 + v + Math.round(Math.sin(2.5 - frame * Math.PI / 2) * .6), 5, 1, c[4]);
    return enlarge(s.outline(INK));
  });

  // --- shots, flashes and blasts ----------------------------------------------------------------
  const SHOTS = {
    needle: ['....dcccC.....', '.dccCCCCggggg.', 'dccCCCggggggWg', '.dccCCCCggggg.', '....dcccC.....'],
    thorn: ['.dcCC..', 'dccCCgg', '.dcCC..'], shard: ['..cC.', 'dcCgg', 'dccCg', '..dc.'],
    facet: ['....C....', '...cCC...', '.dccCgC..', 'dccCCggCg', '.dccCgC..', '...dcC...', '....d....'],
    rocket: ['.dd..........', '.ddnnnnnn....', 'ddcmMMMMMmcC.', 'dccmmmmmmmccCg', 'ddcnnnnnnndcc.', '.ddnnnnnn....', '.dd..........'],
    orb: ['..dccd..', '.dcCCCc.', 'dcCggCCc', 'cCgWWgCc', 'cCgWWgCc', 'dcCggCCc', '.dcCCCc.', '..dccd..'],
    mite: ['..d..d.d..', '.CC.cc....', 'CCCccccd.d', '.dccgccccd', 'CCCccccd.d', '.CC.cc....', '..d..d.d..'],
    bomb: ['...nnnn...', '.nnmmmmnn.', '.nmMMmmmn.', 'nmMMmmmmmn', 'nccccccccn', 'ndddddddcn', 'nnmmmmmnnn', '.nnmmmnnn.', '...nnnn...'],
    lance: ['......dcccccccccccC...', 'dccCCCCCCCgggggggggggg', 'dccCCCCCCCgggggggggggg', '......dcccccccccccC...'],
    pulseorb: ['...cCCc...', '..cCggCc..', '.cCgWWgCc.', 'cCgWWWWgCc', 'cCgWWWWgCc', '.cCgWWgCc.', '..cCggCc..', '...cCCc...']
  };
  const shot = (shape, color) => memo('shot|' + shape + '|' + color, () => {
    const rows = SHOTS[shape] || SHOTS.needle, c = shades(color), s = new Px(Math.max(...rows.map(r => r.length)) + 2, rows.length + 2);
    s.stamp(1, 1, rows, { c: c[2], C: c[3], d: c[1], g: c[4], W: WHITE, n: hex('#2b2f3a'), m: hex('#5b6474'), M: hex('#a7b3c2') });
    if (['rocket', 'bomb', 'mite'].includes(shape)) s.outline(INK);
    return enlarge(s);
  });
  // A soft round light, tinted. Drawn additively it reads as glow.
  const glow = color => memo('glow|' + color, () => {
    const c = document.createElement('canvas'); c.width = c.height = 96;
    const g = c.getContext('2d'), n = parseInt(color.slice(1), 16), rgb = (n >> 16) + ',' + (n >> 8 & 255) + ',' + (n & 255), fade = g.createRadialGradient(48, 48, 0, 48, 48, 48);
    fade.addColorStop(0, 'rgba(' + rgb + ',1)'); fade.addColorStop(.25, 'rgba(' + rgb + ',.52)'); fade.addColorStop(.6, 'rgba(' + rgb + ',.13)'); fade.addColorStop(1, 'rgba(' + rgb + ',0)');
    g.fillStyle = fade; g.fillRect(0, 0, 96, 96); return c;
  });
  const flash = (color, frame) => memo('flash|' + color + '|' + frame, () => {
    const s = new Px(24, 19), c = shades(color);
    for (let y = 0; y < 19; y++) for (let x = 0; x < 24; x++) {
      const u = x / 23, v = Math.abs(y - 9), spike = [8.6, 7.4, 6][frame] * (1 - u) ** (1.1 + frame * .3) * (.55 + .45 * Math.abs(Math.cos(Math.atan2(y - 9, x + 2) * (5 + frame)))), k = 1 - v / Math.max(.01, spike);
      if (k > 0) s.set(x, y, k > .62 && u < .6 ? WHITE : k > .3 ? c[4] : c[3]);
    }
    return enlarge(s);
  });
  // Fire frames: a noisy disc that flares, tears open from the middle and cools
  // from white through the weapon's colour into smoke.
  const FRAMES = 12;
  function noise(x, y, seed) {
    const i = Math.floor(x), j = Math.floor(y), u = x - i, v = y - j, a = u * u * (3 - 2 * u), b = v * v * (3 - 2 * v);
    const p = rnd(i, j, seed), q = rnd(i + 1, j, seed), r = rnd(i, j + 1, seed), t = rnd(i + 1, j + 1, seed);
    return p + (q - p) * a + (r + (t - r) * a - p - (q - p) * a) * b;
  }
  const FIRE = ramp('#3a2f35 #5a4a4c #8f2f20 #d8541f #ff9a2e #ffd766 #fffbe0');
  function heat(color) {
    if (!color) return FIRE;
    const c = shades(color); return [FIRE[0], FIRE[1], c[0], c[1], c[2], c[3], WHITE];
  }
  const blast = (radius, color, frame, variant = 0) => memo(['blast', radius, color, frame, variant].join('|'), () => {
    const size = radius * 2 + 10, s = new Px(size, size), c = heat(color), t = (frame + .6) / FRAMES, R = radius * (.42 + .62 * (1 - (1 - Math.min(1, t * 1.9)) ** 3)), mid = size / 2, seed = 300 + variant * 17;
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const u = (x + .5 - mid) / R, v = (y + .5 - mid) / R, d = Math.hypot(u, v); if (d > 1.12) continue;
      const push = 1 + t * .5, n = noise(u * 3.1 / push + 9, v * 3.1 / push + 9 + t * 1.2, seed) * .62 + noise(u * 7.5 / push + 5, v * 7.5 / push + 5 + t * 2, seed + 1) * .38;
      const body = 1.04 - d + (n - .5) * .8 - Math.max(0, t - .26) * 1.18 * (1.3 - d * .5); if (body <= 0) continue;
      if (t > .72 && (hash(x >> 1, y >> 1, seed) & 255) / 255 > 2.1 - t * 1.6) continue;
      const temp = 1.32 - t * 1.75 - d * .42 + (n - .5) * 1.05;
      s.set(x, y, c[temp > .86 ? 6 : temp > .62 ? 5 : temp > .38 ? 4 : temp > .14 ? 3 : temp > -.06 ? 2 : temp > -.4 ? 1 : 0]);
    }
    return enlarge(s);
  });
  // Little tongues of fire for the flamethrower and the braziers.
  const flame = (size, frame, color) => memo(['flame', size, frame, color].join('|'), () => {
    const w = size, h = Math.round(size * 1.4), s = new Px(w, h), c = heat(color);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const v = 1 - y / (h - 1), u = (x + .5 - w / 2) / (w / 2) + Math.sin(v * 4 + frame * 1.6) * v * .28, n = noise(x / w * 4 + 3, y / h * 4 + frame * .75, 77);
      const body = 1 - Math.abs(u) / Math.max(.05, (1 - v) ** .55 * Math.min(1, (v + .12) * 4) * .95) + (n - .5) * .7 - v * .25;
      if (body > .02) s.set(x, y, c[body > .72 ? 6 : body > .5 ? 5 : body > .26 ? 4 : 3]);
    }
    return enlarge(s);
  });
  const puff = (tone, frame) => memo('puff|' + tone + '|' + frame, () => {
    const s = new Px(18, 18), c = tone === 'dust' ? ramp('#8d7f63 #a89a7a #c4b795 #ddd3b3') : ramp('#47454c #5e5c62 #7b7979 #9c9993');
    for (let y = 0; y < 18; y++) for (let x = 0; x < 18; x++) {
      const d = Math.hypot(x - 8.5, y - 8.5) / 8.4 + (noise(x / 3.6 + frame * 5, y / 3.6, 55) - .5) * .6; if (d > .94) continue;
      const lit = (8.5 - x) * .035 + (8.5 - y) * .085 + (noise(x / 3 + 9, y / 3 + frame * 4, 56) - .5) * .9;
      s.set(x, y, c[lit > .42 ? 3 : lit > .05 ? 2 : lit > -.38 ? 1 : 0]);
    }
    return enlarge(s);
  });
  const scorch = variant => memo('scorch|' + variant, () => {
    const s = new Px(64, 48);
    for (let y = 0; y < 48; y++) for (let x = 0; x < 64; x++) {
      const a = Math.atan2((y - 24) / 22, (x - 32) / 30), d = Math.hypot((x - 32) / 30, (y - 24) / 22) + (noise(Math.cos(a) * 3 + 6, Math.sin(a) * 3 + 6, 90 + variant) - .5) * .7 + (rnd(x >> 1, y >> 1, variant) - .5) * .22;
      if (d < .92) s.set(x, y, d < .42 ? hex('#17110f') : d < .68 ? hex('#221a16') : hex('#33281f'));
    }
    return enlarge(s);
  });

  window.MorrowSprites = {
    ART: 2, UP, FRAMES, PILOT: { w: PW, h: PH, cx: CX, cy: FEET - 8 }, GATE,
    pilot, weapon, item, pad, gate, vortex, flag, shot, glow, flash, blast, flame, puff, scorch, shades, size: () => cache.size
  };
})();
