"""Measure how the arena bots really play, without a browser or a network.

The script drives the production ``run_room`` loop on a fake clock, so a match
runs as fast as the simulation allows while every rule (movement, collision,
damage, pickups, flags) stays the one the live server uses. A scripted pilot
stands in for the human. It shares no code with the bots, which is what makes a
before/after comparison fair: only the bots change between two versions.

    python -m tools.simulate_bots
    python -m tools.simulate_bots --json output/bots.json --seed 7
    python -m tools.simulate_bots --only coop --rounds 1 --scale 0.5

Every scenario is played ``--rounds`` times with neighbouring seeds. The summary
pools the rounds; the per-bot rows show the first one, ``--json`` keeps them all.

* ``px/min``   distance walked per minute alive (teleports and respawns excluded)
* ``tiles``    different 100 px map tiles one bot stood on
* ``stuck``    share of living time spent pressed against geometry, or milling
               about on one spot with no enemy anywhere near
* ``jerks``    walking direction thrown around by more than 100 degrees, per minute
* ``hit``      trigger pulls that hurt an enemy / trigger pulls
* ``you k/d``  kills and deaths of the scripted human, ``acc`` is its hit rate
* ``life``     seconds the human lived per death (``+`` when it never died)
* ``ring``     zombie modes: of six directions around a human under pressure,
               how many had an infected within 450 px
* ``bot ms``   time all bots together spent deciding, per simulation tick
"""
from __future__ import annotations

import argparse
import asyncio
import json
import math
import os
import random
import sys
import time
from collections import deque
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
# Never touch the real career database, whatever the scripted pilots do.
os.environ["ARENA_DB"] = os.devnull

from backend import arena  # noqa: E402

TILE = 100
SCENARIOS = (
    # key, mode, map, humans, seconds
    ("ffa-tidal", "normal", "tidal", 1, 120),
    ("ffa-glass", "normal", "glass", 1, 120),
    ("team-ember", "team_dm", "ember", 1, 120),
    ("ctf-tidal", "ctf", "tidal", 1, 240),
    ("infected-glass", "zombie_dm", "glass", 1, 90),
    ("coop-tidal", "zombie_coop", "tidal", 1, 60),
    # Eight humans push the room to its 90 Hz tier: the tightest tick budget.
    ("coop-90hz", "zombie_coop", "glass", 8, 10),
)


class FakeClock:
    """A stand-in for ``time`` inside the arena module."""

    def __init__(self, start=10_000.0):
        self.now = start

    def monotonic(self):
        return self.now

    perf_counter = staticmethod(time.perf_counter)
    time = staticmethod(time.time)


# reaction in seconds, aim error in degrees, share of the correct lead
PILOTS = {"newcomer": (.45, 6.0, 0.0), "regular": (.32, 4.0, .7)}


class ScriptedPilot:
    """Stands in for the person: roams between weapons, strafes and shoots.

    Neither version dodges, heals or uses an ability. The newcomer does not even
    lead its shots, so its numbers are a floor for what a person can do.
    """

    VIEW = (620, 430)

    def __init__(self, player, seed, kind="newcomer"):
        self.player = player
        self.reaction, error, self.lead = PILOTS[kind]
        self.aim_error = math.radians(error)
        self.velocity = (0.0, 0.0)
        self.foe_at = None
        self.rng = random.Random(seed)
        self.route = []
        self.map_id = None
        self.foe = None
        self.foe_since = 0.0
        self.next_look = 0.0
        self.error = 0.0
        self.next_error = 0.0
        self.strafe = 1
        self.next_strafe = 0.0
        self.next_route = 0.0

    def update(self, room, now):
        me = self.player
        me.last_input = now
        if me.dead_until > now:
            self.foe, self.route = None, []
            return
        if now >= self.next_look:
            self.next_look = now + .1
            self._look(room, now)
        if now >= self.next_error:
            self.next_error = now + .4
            self.error = self.rng.gauss(0, self.aim_error)
        self._choose_weapon(now)
        foe = room.players.get(self.foe) if self.foe else None
        if foe is None:
            me.firing = False
            self._roam(room, now)
            return
        dx, dy = foe.x - me.x, foe.y - me.y
        distance = math.hypot(dx, dy) or 1
        weapon = arena.WEAPONS[me.weapon]
        ahead = self.lead * distance / (weapon["speed"] * arena.PROJECTILE_SPEED_SCALE)
        angle = math.atan2(dy + self.velocity[1] * ahead, dx + self.velocity[0] * ahead) + self.error
        me.aim_x, me.aim_y = me.x + math.cos(angle) * distance, me.y + math.sin(angle) * distance
        me.firing = now - self.foe_since >= self.reaction
        if now >= self.next_strafe:
            self.next_strafe = now + self.rng.uniform(.6, 1.3)
            self.strafe = -self.strafe
        pull = -.6 if distance < 200 else .6 if distance > 380 else 0
        me.move_x = -dy / distance * self.strafe + dx / distance * pull
        me.move_y = dx / distance * self.strafe + dy / distance * pull

    def _look(self, room, now):
        me, best, best_distance = self.player, None, 1e9
        for other in room.players.values():
            if (other is me or other.dead_until > now or
                    abs(other.x - me.x) > self.VIEW[0] or abs(other.y - me.y) > self.VIEW[1] or
                    not arena._can_damage(room, me, other) or
                    not arena._pair_visibility(me, other, room.map_id, now) or
                    not arena.has_line_of_sight(room.map_id, me.x, me.y, other.x, other.y)):
                continue
            distance = math.hypot(other.x - me.x, other.y - me.y)
            if other.id == self.foe:
                distance *= .6      # people finish what they started
            if distance < best_distance:
                best, best_distance = other.id, distance
        spot = (room.players[best].x, room.players[best].y, now) if best else None
        if best != self.foe:
            self.foe, self.foe_since, self.velocity = best, now, (0.0, 0.0)
        elif spot and now > self.foe_at[2]:
            elapsed = now - self.foe_at[2]
            self.velocity = tuple(max(-200, min(200, (new - old) / elapsed))
                                  for new, old in zip(spot[:2], self.foe_at[:2]))
        self.foe_at = spot

    def _choose_weapon(self, now):
        me = self.player
        if me.is_zombie or me.switch_until > now:
            return
        for key in ("rotary", "scatter", "rapid_flare", "flare", "seeker", "prism",
                    "energy_sniper", "pulse"):
            ammo = me.ammo[key]
            if key in me.owned_weapons and (ammo["mag"] != 0 or ammo["reserve"] != 0):
                if me.weapon != key:
                    me.weapon = key
                    me.switch_until = now + arena.WEAPON_SWITCH_DELAY
                return

    def _roam(self, room, now):
        me = self.player
        if room.map_id != self.map_id or now >= self.next_route or not self.route:
            self.map_id = room.map_id
            self.next_route = now + 25
            goals = arena.MAPS[room.map_id]["pickup_points"]
            goal = self.rng.choice(goals)
            self.route = _tile_route(room.map_id, (me.x, me.y), goal[:2])
        while self.route and math.hypot(self.route[0][0] - me.x, self.route[0][1] - me.y) < 22:
            self.route.pop(0)
        if not self.route:
            me.move_x = me.move_y = 0
            return
        dx, dy = self.route[0][0] - me.x, self.route[0][1] - me.y
        length = math.hypot(dx, dy) or 1
        me.move_x, me.move_y = dx / length, dy / length
        me.aim_x, me.aim_y = self.route[0]


_WALKABLE: dict = {}


def _walkable_tiles(map_id):
    if map_id not in _WALKABLE:
        portals = {(int(p["x"] // TILE), int(p["y"] // TILE))
                   for p in arena.MAPS[map_id].get("portals", ())}
        _WALKABLE[map_id] = {
            (col, row) for row in range(arena.HEIGHT // TILE) for col in range(arena.WIDTH // TILE)
            if (col, row) not in portals and
            not arena.collides(map_id, col * TILE + TILE / 2, row * TILE + TILE / 2)}
    return _WALKABLE[map_id]


def _tile_route(map_id, start, goal):
    """Plain four-way breadth-first route; deliberately not the bots' planner."""
    free = _walkable_tiles(map_id)
    first = min(free, key=lambda t: math.hypot(t[0] * TILE + 50 - start[0], t[1] * TILE + 50 - start[1]))
    last = (int(goal[0] // TILE), int(goal[1] // TILE))
    parents, queue = {first: None}, deque([first])
    while queue:
        tile = queue.popleft()
        if tile == last:
            break
        col, row = tile
        for step in ((col + 1, row), (col - 1, row), (col, row + 1), (col, row - 1)):
            if step in free and step not in parents:
                parents[step] = tile
                queue.append(step)
    if last not in parents:
        return []
    route, tile = [], last
    while tile is not None:
        route.append((tile[0] * TILE + 50, tile[1] * TILE + 50))
        tile = parents[tile]
    return route[::-1]


class BotTrack:
    """Per-bot counters collected while the match runs."""

    def __init__(self):
        self.distance = 0.0
        self.alive = 0.0
        self.stuck = 0.0
        self.jerks = 0
        self.heading = None
        self.tiles = set()
        self.last = None
        self.trail = deque()
        self.last_shot = -99.0
        self.shots = 0
        self.hits = 0
        self.river = 0


class Recorder:
    """Wraps the arena hooks for one match and undoes every patch afterwards."""

    def __init__(self, room, pilots, clock, seconds):
        self.room, self.pilots, self.clock = room, pilots, clock
        self.ends = clock.now + seconds
        self.tracks = {}
        self.shot_of = {}
        self.landed = set()
        self.context = None
        self.tick_cost = 0.0
        self.costs = []
        self.ticks = 0
        self.human_damage = 0
        self.human_alive = 0.0
        self.ring_sum = self.ring_samples = 0
        self.flag_events = {"taken": 0, "returned": 0, "captured": 0}
        self._feed_seen = 0
        self._saved = {}

    def _patch(self, name, value):
        self._saved[name] = getattr(arena, name)
        setattr(arena, name, value)

    def __enter__(self):
        think = arena._choose_bot_input
        spawn, hurt, impact = arena._spawn_projectile, arena._hurt, arena._impact
        detonate, river = arena._detonate_energy_orb, arena._fall_into_water
        clock_ns = time.perf_counter

        def timed_think(*args, **kwargs):
            started = clock_ns()
            result = think(*args, **kwargs)
            self.tick_cost += clock_ns() - started
            return result

        def counted_spawn(room, player, now):
            before = len(room.projectiles)
            spawn(room, player, now)
            fresh = room.projectiles[before:]
            if fresh:
                track = self._track(player)
                track.shots += 1
                track.last_shot = now
                for projectile in fresh:
                    self.shot_of[projectile["id"]] = (player.id, track.shots)

        def tagged_impact(room, projectile, now, target=None):
            previous, self.context = self.context, projectile["id"]
            try:
                impact(room, projectile, now, target)
            finally:
                self.context = previous

        def tagged_detonate(room, orb, now, **kwargs):
            previous, self.context = self.context, orb["id"]
            try:
                detonate(room, orb, now, **kwargs)
            finally:
                self.context = previous

        def watched_hurt(room, source, target, amount, now, **kwargs):
            before = target.feedback_id
            health = target.hp
            hurt(room, source, target, amount, now, **kwargs)
            if target.feedback_id == before or source.id == target.id:
                return
            if not target.is_bot:
                self.human_damage += max(0, health - max(0, target.hp))
            shot = self.shot_of.get(self.context)
            if shot and shot not in self.landed:
                self.landed.add(shot)
                self._track(source).hits += 1

        def counted_river(room, player, now):
            alive = player.dead_until <= now
            river(room, player, now)
            if alive and player.is_bot:
                self._track(player).river += 1

        async def silent_broadcast(*_args, **_kwargs):
            return None

        async def fake_sleep(seconds):
            self._between_ticks(seconds)

        self._patch("time", self.clock)
        self._patch("asyncio", SimpleNamespace(sleep=fake_sleep))
        self._patch("broadcast", silent_broadcast)
        self._patch("_choose_bot_input", timed_think)
        self._patch("_spawn_projectile", counted_spawn)
        self._patch("_impact", tagged_impact)
        self._patch("_detonate_energy_orb", tagged_detonate)
        self._patch("_hurt", watched_hurt)
        self._patch("_fall_into_water", counted_river)
        return self

    def __exit__(self, *_exc):
        for name, value in self._saved.items():
            setattr(arena, name, value)

    def _track(self, player):
        return self.tracks.setdefault(player.id, BotTrack())

    def _between_ticks(self, seconds):
        """Runs where the live loop would sleep: close one tick, open the next."""
        if self.ticks:
            self.costs.append(self.tick_cost)
        self.tick_cost = 0.0
        self.ticks += 1
        step = max(seconds, 1e-6)
        self._observe(self.clock.now, step)
        self.clock.now += step
        if self.clock.now >= self.ends or self.room.winner:
            arena.rooms.pop(self.room.code, None)
            return
        for pilot in self.pilots:
            pilot.update(self.room, self.clock.now)

    def _observe(self, now, step):
        for event in self.room.feed:
            if event["id"] <= self._feed_seen:
                continue
            self._feed_seen = event["id"]
            for key, text in (("taken", "took the opposing flag"),
                              ("returned", "returned the home flag"),
                              ("captured", "captured the flag")):
                if event["content"].endswith(text):
                    self.flag_events[key] += 1
        infected = [p for p in self.room.players.values() if p.is_zombie and p.dead_until <= now]
        for player in self.room.players.values():
            if not player.is_bot:
                if player.dead_until <= now and not player.is_zombie:
                    self.human_alive += step
                    self._observe_ring(player, infected)
                continue
            track = self._track(player)
            if player.dead_until > now:
                track.last = None
                track.trail.clear()
                continue
            track.alive += step
            track.tiles.add((int(player.x // TILE), int(player.y // TILE)))
            moved = 0.0
            if track.last is not None:
                moved = math.hypot(player.x - track.last[0], player.y - track.last[1])
                if moved > 160:  # portal hop: a new place, not a walk
                    track.trail.clear()
                    moved = 0.0
                track.distance += moved
                if moved > 40 * step and player.knockback_until <= now and player.dash_until <= now:
                    heading = math.atan2(player.y - track.last[1], player.x - track.last[0])
                    if track.heading is not None and math.cos(heading - track.heading) < -.17:
                        track.jerks += 1
                    track.heading = heading
            wants = math.hypot(player.move_x, player.move_y) > .01
            pressed = track.last is not None and wants and moved < 161 * step * .2
            track.last = (player.x, player.y)
            track.trail.append((now, player.x, player.y))
            while track.trail and now - track.trail[0][0] > 3:
                track.trail.popleft()
            milling = False
            if now - track.trail[0][0] > 2.8 and now - track.last_shot > 3:
                _, old_x, old_y = track.trail[0]
                milling = (math.hypot(player.x - old_x, player.y - old_y) < 60 and
                           not self._enemy_near(player, now))
            if pressed or milling:
                track.stuck += step

    def _enemy_near(self, player, now):
        """Holding a position close to an enemy is a choice, not a problem."""
        return any(other.dead_until <= now and
                   math.hypot(other.x - player.x, other.y - player.y) < 450 and
                   arena._can_damage(self.room, player, other)
                   for other in self.room.players.values() if other is not player)

    def _observe_ring(self, human, infected):
        """Count the directions a cornered human cannot walk without meeting one."""
        close = [math.atan2(p.y - human.y, p.x - human.x) for p in infected
                 if math.hypot(p.x - human.x, p.y - human.y) < 450]
        if len(close) >= 3:
            self.ring_sum += len({int((angle + math.pi) / math.tau * 6) % 6 for angle in close})
            self.ring_samples += 1


def _percentile(values, share):
    ordered = sorted(values)
    return ordered[min(len(ordered) - 1, round((len(ordered) - 1) * share))] if ordered else 0.0


def run_match(key, mode, map_id, humans, seconds, seed, kind="newcomer"):
    random.seed(f"{key}:{seed}")
    clock = FakeClock()
    room = arena.Room(code="SIM" + str(seed), map_id=map_id, mode=mode, started_at=clock.now)
    # Player timestamps default to the real clock, so build everybody while the
    # arena module already reads the fake one.
    real_time, arena.time = arena.time, clock
    try:
        arena._make_flags(room)
        arena._make_pickups(room)
        arena._make_resources(room)
        pilots = []
        for index in range(humans):
            x, y = arena.safe_spawn(map_id, room.players.values())
            pilot = arena.Player(id=f"pilot-{index}", name=f"Pilot {index}", x=x, y=y, hue="#fff",
                                 team=arena._assign_team(room))
            room.players[pilot.id] = pilot
            if not index:
                arena._populate_bots(room)
            pilots.append(ScriptedPilot(pilot, random.random(), kind))
    finally:
        arena.time = real_time
    arena.rooms[room.code] = room
    started = time.perf_counter()
    with Recorder(room, pilots, clock, seconds) as recorder:
        begin = clock.now
        asyncio.run(arena.run_room(room))
        played = clock.now - begin
    arena.rooms.pop(room.code, None)

    bots = [player for player in room.players.values() if player.is_bot]
    rows = []
    for bot in bots:
        track = recorder.tracks.get(bot.id, BotTrack())
        alive = max(track.alive, 1e-6)
        brain = getattr(bot, "brain", None)
        rows.append({
            "name": bot.name,
            "style": f"{brain.traits.name} {brain.skill:.2f}" if brain is not None else "-",
            "px_per_min": round(track.distance / alive * 60),
            "tiles": len(track.tiles), "stuck": round(track.stuck / alive, 4),
            "jerks_per_min": round(track.jerks / alive * 60, 1),
            "shots": track.shots, "hits": track.hits, "kills": bot.kills,
            "deaths": bot.deaths, "river_deaths": track.river, "captures": bot.captures,
            "alive": round(alive, 1),
        })
    people = [pilot.player for pilot in pilots]
    return {
        "key": key, "mode": mode, "map": map_id, "humans": humans, "seed": seed,
        "seconds": round(played, 1), "ended_early": bool(room.winner), "winner": room.winner,
        "bots": rows,
        "human_kills": sum(p.kills for p in people), "human_deaths": sum(p.deaths for p in people),
        "human_shots": sum(recorder.tracks[p.id].shots for p in people if p.id in recorder.tracks),
        "human_hits": sum(recorder.tracks[p.id].hits for p in people if p.id in recorder.tracks),
        "human_damage_taken": recorder.human_damage, "human_alive": round(recorder.human_alive, 1),
        "ring": recorder.ring_sum / recorder.ring_samples if recorder.ring_samples else None,
        "flags": recorder.flag_events,
        "tick_samples": [cost * 1000 for cost in recorder.costs],
        "wall_seconds": round(time.perf_counter() - started, 2),
    }


def summarise(matches):
    """Pool the rounds of one scenario into a single line."""
    bots = [bot for match in matches for bot in match["bots"]]
    alive = sum(bot["alive"] for bot in bots) or 1e-6
    shots, hits = sum(bot["shots"] for bot in bots), sum(bot["hits"] for bot in bots)
    costs = [cost for match in matches for cost in match["tick_samples"]]
    rings = [match["ring"] for match in matches if match["ring"] is not None]
    deaths = sum(match["human_deaths"] for match in matches)
    human_shots = sum(match["human_shots"] for match in matches)
    return {
        "key": matches[0]["key"], "rounds": len(matches),
        "seconds": sum(match["seconds"] for match in matches),
        "px_per_min": sum(bot["px_per_min"] * bot["alive"] for bot in bots) / alive,
        "tiles": sum(bot["tiles"] for bot in bots) / max(1, len(bots)),
        "stuck": sum(bot["stuck"] * bot["alive"] for bot in bots) / alive,
        "jerks_per_min": sum(bot["jerks_per_min"] * bot["alive"] for bot in bots) / alive,
        "shots": shots, "hits": hits, "hit_rate": hits / shots if shots else 0.0,
        "kills": sum(bot["kills"] for bot in bots),
        "river": sum(bot["river_deaths"] for bot in bots),
        "human_kills": sum(match["human_kills"] for match in matches), "human_deaths": deaths,
        "human_hit_rate": sum(match["human_hits"] for match in matches) / max(1, human_shots),
        "human_life": sum(match["human_alive"] for match in matches) / max(1, deaths),
        "ring": sum(rings) / len(rings) if rings else None,
        "flags": {name: sum(match["flags"][name] for match in matches)
                  for name in ("taken", "returned", "captured")},
        "tick_ms": {"ticks": len(costs), "mean": sum(costs) / max(1, len(costs)),
                    "p50": _percentile(costs, .5), "p95": _percentile(costs, .95),
                    "p99": _percentile(costs, .99), "max": max(costs, default=0.0)},
    }


def print_report(results, per_bot):
    print(f"{'scenario':<15}{'time':>6}{'px/min':>8}{'tiles':>7}{'stuck':>8}{'jerks':>7}"
          f"{'shots':>7}{'hit':>6}{'kills':>7}{'river':>7}"
          f"{'you k/d':>9}{'acc':>6}{'life':>7}{'ring':>6}{'flags t/r/c':>13}"
          f"{'bot ms p50':>12}{'p95':>7}{'p99':>7}{'max':>7}")
    for matches in results:
        total = summarise(matches)
        tick, flags = total["tick_ms"], total["flags"]
        flag_text = f"{flags['taken']}/{flags['returned']}/{flags['captured']}" \
            if matches[0]["mode"] == "ctf" else "-"
        score = f"{total['human_kills']}/{total['human_deaths']}"
        life = f"{total['human_life']:.0f}s" + ("" if total["human_deaths"] else "+")
        ring = f"{total['ring']:.1f}" if total["ring"] is not None else "-"
        print(f"{total['key']:<15}{total['seconds']:>5.0f}s{total['px_per_min']:>8.0f}"
              f"{total['tiles']:>7.1f}{total['stuck']:>8.1%}{total['jerks_per_min']:>7.0f}"
              f"{total['shots']:>7}{total['hit_rate']:>6.0%}{total['kills']:>7}{total['river']:>7}"
              f"{score:>9}{total['human_hit_rate']:>6.0%}{life:>7}{ring:>6}{flag_text:>13}"
              f"{tick['p50']:>12.3f}{tick['p95']:>7.3f}{tick['p99']:>7.3f}{tick['max']:>7.2f}")
    if not per_bot:
        return
    for matches in results:
        match = matches[0]
        print(f"\n{match['key']}, seed {match['seed']}, every bot:")
        print(f"  {'bot':<9}{'style':<16}{'alive':>6}{'px/min':>8}{'tiles':>7}{'stuck':>8}"
              f"{'jerks':>7}{'shots':>7}{'hit':>6}{'kills':>7}{'deaths':>8}{'river':>7}")
        for bot in match["bots"]:
            rate = bot["hits"] / bot["shots"] if bot["shots"] else 0
            print(f"  {bot['name']:<9}{bot['style']:<16}{bot['alive']:>5.0f}s{bot['px_per_min']:>8}"
                  f"{bot['tiles']:>7}{bot['stuck']:>8.1%}{bot['jerks_per_min']:>7.0f}"
                  f"{bot['shots']:>7}{rate:>6.0%}{bot['kills']:>7}{bot['deaths']:>8}{bot['river_deaths']:>7}")


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--seed", type=int, default=1)
    parser.add_argument("--rounds", type=int, default=3, help="matches per scenario")
    parser.add_argument("--scale", type=float, default=1.0, help="multiply every match length")
    parser.add_argument("--only", default="", help="run scenarios whose name contains this text")
    parser.add_argument("--pilot", choices=PILOTS, default="newcomer",
                        help="who stands in for the person")
    parser.add_argument("--jobs", type=int, default=1,
                        help="processes to spread the matches over; the timings are only "
                             "trustworthy with 1")
    parser.add_argument("--json", type=Path, help="also write the raw numbers here")
    parser.add_argument("--brief", action="store_true", help="hide the per-bot rows")
    args = parser.parse_args()

    started = time.perf_counter()
    rounds = max(1, args.rounds)
    plan = [(key, mode, map_id, humans, seconds * args.scale, args.seed + round_index, args.pilot)
            for key, mode, map_id, humans, seconds in SCENARIOS if args.only in key
            for round_index in range(rounds)]
    if not plan:
        parser.error("no scenario matches --only " + args.only)
    if args.jobs > 1:
        with ProcessPoolExecutor(args.jobs) as pool:
            matches = list(pool.map(run_match, *zip(*plan)))
    else:
        matches = [run_match(*match) for match in plan]
    results = [matches[index:index + rounds] for index in range(0, len(matches), rounds)]
    print_report(results, not args.brief)
    print(f"\nwall time {time.perf_counter() - started:.1f}s")
    if args.json:
        args.json.parent.mkdir(parents=True, exist_ok=True)
        slim = [{k: v for k, v in match.items() if k != "tick_samples"}
                for matches in results for match in matches]
        args.json.write_text(json.dumps({"summary": [summarise(matches) for matches in results],
                                         "matches": slim}, indent=1), encoding="utf-8")
        print("wrote", args.json)


if __name__ == "__main__":
    main()
