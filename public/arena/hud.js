/* Morrow Fields · HUD presentation layer.
   game.js owns the HUD text, bars and state classes. This file only watches
   what it writes and mirrors it into data attributes and CSS variables that
   game.css styles: large current health with a trailing ghost bar, low-health
   level, rounded ammo, dry weapons, tier marks, feed colours. It never touches
   the network, the simulation or any existing text, and the HUD stays complete
   if it does not load. */
(() => {
  'use strict';
  const find = selector => document.querySelector(selector);
  const frame = find('.arena-frame'), vitals = find('.vitals');
  if (!frame || !vitals || !window.MutationObserver) return;

  const TEXT = {childList: true, characterData: true, subtree: true};
  const STYLE = {attributes: true, attributeFilter: ['style']};
  // game.js rewrites the HUD ten times a second, so skip writes that change nothing.
  function mark(node, name, value) {
    const next = value === null ? null : String(value);
    if (node.getAttribute('data-' + name) === next) return;
    if (next === null) node.removeAttribute('data-' + name);
    else node.setAttribute('data-' + name, next);
  }
  function vary(node, name, value) {
    if (node.style.getPropertyValue(name) !== String(value)) node.style.setProperty(name, value);
  }
  function watch(node, options, update) {
    if (!node) return;
    new MutationObserver(update).observe(node, options);
    update([]);
  }

  // ----- Health: number, level, notches and the ghost of the last hit -----
  const HP_PER_NOTCH = 20, LOW = .3, CRITICAL = .15, GHOST_HOLD_MS = 320;
  const percent = share => Number((share * 100).toFixed(1)) + '%';
  const healthNumber = find('#health-number');
  let shownShare = 1, ghostTimer = 0;
  watch(healthNumber, TEXT, () => {
    const [now, max] = healthNumber.textContent.split('/').map(Number.parseFloat);
    if (!(max > 0) || !Number.isFinite(now)) return;
    const share = Math.max(0, Math.min(1, now / max));
    mark(healthNumber, 'now', Math.ceil(now));
    mark(healthNumber, 'max', Math.round(max));
    const level = now <= 0 ? 'down' : share <= CRITICAL ? 'critical' : share <= LOW ? 'low' : 'steady';
    mark(vitals, 'level', level);
    mark(frame, 'health', level);
    vary(vitals, '--notches', max / HP_PER_NOTCH);
    if (share < shownShare) {
      // Hold the pre-hit length, then let CSS slide it down to the live value.
      if (!vitals.hasAttribute('data-hit')) vary(vitals, '--ghost', percent(shownShare));
      mark(vitals, 'hit', '');
      clearTimeout(ghostTimer);
      ghostTimer = setTimeout(() => {
        mark(vitals, 'hit', null);
        vary(vitals, '--ghost', percent(shownShare));
      }, GHOST_HOLD_MS);
    }
    shownShare = share;
  });

  // ----- Energy: dim an ability the pilot cannot pay for yet -----
  const energyFill = find('#energy-fill'), priced = document.querySelectorAll('.ability[data-cost]');
  watch(energyFill, STYLE, () => {
    const energy = Number.parseFloat(energyFill.style.width);
    if (!Number.isFinite(energy)) return;
    for (const tile of priced) mark(tile, 'short', energy < Number(tile.dataset.cost) ? '' : null);
  });

  // ----- Ammo: "12 / 60" becomes a large and a small number -----
  // Weapons that never empty their magazine report a huge count; show ∞.
  const ENDLESS = 1000;
  function splitAmmo(node) {
    const match = /^(-?\d+) \/ (-?\d+)$/.exec(node.textContent.trim());
    if (!match) {mark(node, 'now', null); mark(node, 'reserve', null); return null}
    const mag = Number(match[1]), reserve = Number(match[2]), endless = mag < 0 || mag > ENDLESS;
    mark(node, 'now', endless ? '∞' : mag);
    mark(node, 'reserve', endless ? null : reserve);
    return endless ? null : mag + reserve;
  }
  const ammo = find('#ammo'), rack = find('#weapon-list');
  watch(ammo, TEXT, () => splitAmmo(ammo));
  watch(rack, TEXT, () => {
    for (const slot of rack.children) {
      const label = slot.querySelector('.weapon-ammo');
      if (label) mark(slot, 'stock', splitAmmo(label) === 0 ? 'empty' : null);
    }
  });

  // ----- Stat points and tiers -----
  const points = find('#upgrade-points'), upgrades = find('.upgrade-grid');
  watch(points, TEXT, () => {
    const count = Number(/\d+/.exec(points.textContent)?.[0] ?? 0);
    mark(points, 'points', count);
    mark(points, 'label', count === 1 ? 'stat point to spend' : 'stat points to spend');
  });
  watch(upgrades, TEXT, () => {
    for (const button of upgrades.children) {
      vary(button, '--tier', Number.parseInt(button.querySelector('.upgrade-tier')?.textContent, 10) || 0);
    }
  });

  // ----- Match plate: link state and the last half minute -----
  const matchState = find('.match-state'), stateLabel = find('#state-label'), timer = find('#timer');
  const LINK = {RECONNECTING: 'busy', 'LINK LOST': 'down'};
  watch(stateLabel, TEXT, () => mark(matchState, 'link', LINK[stateLabel.textContent.trim()] ?? null));
  watch(timer, TEXT, () => {
    const [minutes, seconds] = timer.textContent.split(':').map(Number);
    const left = timer.title.startsWith('Time left') ? minutes * 60 + seconds : Infinity;
    mark(matchState, 'urgent', left <= 30 ? '' : null);
  });

  // ----- Hit direction: replay the glow even when two hits share a side -----
  const direction = find('#damage-direction');
  watch(direction, {childList: true}, records => {
    if (records.length) mark(direction, 'beat', direction.dataset.beat === 'a' ? 'b' : 'a');
  });

  // ----- Feed: colour a line by what it means to this pilot -----
  const feed = find('#feed');
  const pilotName = () => find('.score-row.me span')?.textContent ?? null;
  function kindOf(text) {
    const me = pilotName(), kill = text.split(' tagged out ');
    if (kill.length === 2) return kill[1] === me ? 'lost' : kill[0] === me ? 'mine' : 'kill';
    if (/ caught their own blast$| fell into the river$/.test(text)) return me && text.startsWith(me + ' ') ? 'lost' : 'kill';
    return /^[^:]{1,18}: /.test(text) ? 'chat' : 'note';
  }
  watch(feed, {childList: true}, () => {
    for (const line of feed.children) if (!line.dataset.kind) mark(line, 'kind', kindOf(line.textContent));
  });

  // ----- Guide: the top bar sits above the modal, so it dims with the field -----
  const guide = find('#onboarding'), topbar = find('.game-topbar');
  watch(guide, {attributes: true, attributeFilter: ['class']}, () => mark(topbar, 'behind', guide.classList.contains('hidden') ? null : ''));

  document.documentElement.classList.add('hud-live');
})();
