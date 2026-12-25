"""Arena bots: how they find their way, what they notice and how they fight.

A bot plays through the controls a person has. On every tick it fills in a move
vector, an aim point and the trigger of its ``Player``; weapon switches, reloads
and abilities go through the arena's own functions and pay the same delays and
energy. It never acts on anything a person in its place could not see: enemies
beyond one screen, behind a wall or concealed in grass do not exist for it until
they show themselves, and between two looks it only extrapolates.

The work is split so that a crowded room stays cheap:

* ``NavMap``    one per map, built once: where a pilot fits, and cached routes.
* ``Director``  one per room: lists shared by a tick, the thinking budget, and
                what squad mates call out to each other.
* ``Brain``     one per bot: ``think`` runs a few times a second and makes the
                decisions, ``act`` runs on every tick and only steers, turns and
                pulls the trigger.
"""
from __future__ import annotations

import math
import random
from array import array
from bisect import bisect_left
from dataclasses import dataclass

# ``arena`` imports this module as well. Nothing below may touch its attributes
# while the module loads, only once a room is running.
from . import arena

TILE = 100                      # the maps are authored on a 30x20 grid of these
COLS, ROWS = 30, 20
NODES = COLS * ROWS
CELL = 10                       # resolution of the clearance rasters, world px
GRID_W, GRID_H = COLS * TILE // CELL, ROWS * TILE // CELL
BODY = 16                       # radius ``arena.collides`` uses for a pilot
MARGIN = 7                      # extra room a planned route keeps from walls
STRAIGHT, DIAGONAL = 5, 7       # route costs between neighbouring tiles
UNIT_PX = TILE / STRAIGHT
GATE_COST = 8                   # a portal hop is worth a small detour
FAR = 60_000                    # "no way there"; fits the unsigned shorts of a route

SIGHT_X, SIGHT_Y = 620, 430     # what a 1440x1000 browser window shows
HEARING = 850                   # gunfire carries a little past the screen edge
WALK_SPEED = 150                # conservative pace for travel-time estimates
ARRIVED = 14                    # close enough to a point to stop walking
POINT_BLANK = 230               # an infected shot from this close strikes back

RING = 290                      # how far a pack of infected keeps from its prey

EIGHT_WAYS = tuple((math.cos(k * math.pi / 4), math.sin(k * math.pi / 4)) for k in range(8))
RING_WAYS = tuple((k * math.tau / 48, math.cos(k * math.tau / 48), math.sin(k * math.tau / 48))
                  for k in range(48))


def _lerp(low, high, share):
    return low + (high - low) * share


def _wrap(angle):
    """Fold an angle into -pi..pi."""
    return (angle + math.pi) % math.tau - math.pi


# --- characters ----------------------------------------------------------------
@dataclass(frozen=True, slots=True)
class Traits:
    """How a bot likes to play. Skill is separate: a bold bot can be a poor shot."""
    name: str
    nerve: float        # share of health below which it breaks off a fight
    reach: float        # scales the comfortable range of every weapon
    chase: float        # seconds it keeps looking for somebody who got away
    greed: float        # how far it goes out of its way for loot
    wards: bool         # saves its energy for the shield instead of repairs
    loves: tuple = ()


RAIDER = Traits("raider", nerve=.16, reach=.78, chase=6.5, greed=.8, wards=True,
                loves=("scatter", "flame", "rotary", "rapid_flare"))
WARDEN = Traits("warden", nerve=.42, reach=1.12, chase=2.5, greed=1.0, wards=True,
                loves=("prism", "flare", "lobber", "rapid_lobber"))
MARKSMAN = Traits("marksman", nerve=.32, reach=1.35, chase=3.5, greed=.9, wards=False,
                  loves=("energy_sniper", "cursor", "prism"))
MAGPIE = Traits("magpie", nerve=.27, reach=1.0, chase=4.5, greed=1.7, wards=False)
INFECTED = Traits("infected", nerve=0, reach=1.0, chase=7.0, greed=0, wards=False)
PERSONALITIES = (RAIDER, WARDEN, MARKSMAN, MAGPIE)
SKILLS = (.1, .3, .45, .65)
# In team modes the first pilot joins team 0, which then also gets bots 0 and 2.
# The outnumbered side is given the steadier pair; guards aim better than raiders.
TEAM_SKILLS = (.25, .4, .5, .6)


@dataclass(frozen=True, slots=True)
class Tactic:
    """How to use one weapon. Distances are world px, limits follow its real range."""
    near: float
    far: float
    limit: float        # no shot beyond this distance
    safe: float         # no shot closer than this: the blast would reach the bot
    power: float        # how much the bots value it
    burst: tuple = ()   # rounds per trigger pull for automatic weapons


# The healing beam is missing on purpose: bots leave it for people.
TACTICS = {
    "pulse": Tactic(200, 360, 560, 0, 1.0),
    "lobber": Tactic(140, 230, 275, 0, 1.0),
    "flame": Tactic(45, 115, 175, 0, 1.35, (10, 22)),
    "rotary": Tactic(150, 320, 500, 0, 1.7, (6, 14)),
    "flare": Tactic(220, 400, 540, 130, 1.3),
    "prism": Tactic(200, 360, 540, 0, 1.1),
    "seeker": Tactic(230, 420, 520, 120, 1.05),
    "cursor": Tactic(230, 420, 520, 120, 1.3),
    "scatter": Tactic(55, 140, 260, 0, 1.6),
    "rapid_flare": Tactic(190, 360, 520, 100, 1.65),
    "rapid_lobber": Tactic(140, 230, 275, 0, 1.25),
    "energy_sniper": Tactic(300, 480, 580, 0, 1.3),
    "bug": Tactic(140, 235, 275, 125, 1.3),
}


def usable(weapon_key):
    """Whether a bot knows what to do with a weapon lying on the ground."""
    return weapon_key in TACTICS


# --- navigation ----------------------------------------------------------------
def _raster(geometry, radius, *, solids=True, water=True, edges=True, props=True):
    """Mark every cell whose centre a pilot of ``radius`` may not stand on."""
    grid = bytearray(GRID_W * GRID_H)

    def paint(left, top, right, bottom, value=1):
        first = max(0, math.floor(left / CELL - .5) + 1)
        last = min(GRID_W - 1, math.ceil(right / CELL - .5) - 1)
        if last < first:
            return
        run = bytes([value]) * (last - first + 1)
        for row in range(max(0, math.floor(top / CELL - .5) + 1),
                         min(GRID_H - 1, math.ceil(bottom / CELL - .5) - 1) + 1):
            start = row * GRID_W + first
            grid[start:start + len(run)] = run

    if water:
        for x, y, width, height in geometry.get("water", ()):
            paint(x - radius, y - radius, x + width + radius, y + height + radius)
        # A footprint resting fully on a bridge is dry, as in ``arena.in_water``.
        for x, y, width, height in geometry.get("bridges", ()):
            paint(x + radius, y + radius, x + width - radius, y + height - radius, 0)
    if solids:
        for obstacle in geometry.get("obstacles", ()):
            x, y, width, height = arena._visual_obstacle_rect(obstacle)
            paint(x - radius, y - radius, x + width + radius, y + height + radius)
        for prop in geometry.get("props", ()) if props else ():
            if prop["kind"] in arena.BLOCKING_PROP_KINDS:
                _stamp(grid, prop["x"], prop["y"], radius + prop["size"] * .34)
    if edges:
        edge = radius + 18
        width, height = COLS * TILE, ROWS * TILE
        paint(-CELL, -CELL, width + CELL, edge)
        paint(-CELL, height - edge, width + CELL, height + CELL)
        paint(-CELL, -CELL, edge, height + CELL)
        paint(width - edge, -CELL, width + CELL, height + CELL)
    # Solid rows below the map. Rows above it have negative indices and land here
    # too, so a probe that leaves the map hits a wall instead of an error.
    return grid + b"\x01" * (GRID_W * 12)


def _stamp(grid, x, y, reach):
    for row in range(max(0, int((y - reach) // CELL)), min(GRID_H, int((y + reach) // CELL) + 1)):
        for col in range(max(0, int((x - reach) // CELL)), min(GRID_W, int((x + reach) // CELL) + 1)):
            if math.hypot((col + .5) * CELL - x, (row + .5) * CELL - y) < reach:
                grid[row * GRID_W + col] = 1


class NavMap:
    """Where a pilot fits on one map, and how to walk from anywhere to anywhere.

    Routes live on the authored 30x20 tile grid. One search from a goal answers
    the question for every starting tile at once, so all of them are prepared
    here (a tenth of a second per map, before the first tick of a room) and
    walking costs a table lookup. Clearance is checked on a finer raster built
    from the same rectangles ``arena.collides`` tests.
    """

    def __init__(self, map_id):
        geometry = arena.MAPS[map_id]
        self.map_id = map_id
        self.body = _raster(geometry, BODY)
        self.roomy = _raster(geometry, BODY + MARGIN)
        self.flight = _raster(geometry, 9, water=False)
        # Cells lying completely inside the walls ``arena.has_line_of_sight`` tests.
        self.dense = _raster(geometry, 2 - CELL / 2, water=False, edges=False, props=False)
        self.shore = _raster(geometry, 80, solids=False, edges=False)
        self.spot = tuple((node % COLS * TILE + TILE / 2, node // COLS * TILE + TILE / 2)
                          for node in range(NODES))
        self.open = [not self.body[int(y // CELL) * GRID_W + int(x // CELL)] for x, y in self.spot]
        gates = {gate["id"]: gate for gate in geometry.get("portals", ())}
        self.twin = {self._tile(gate["x"], gate["y"]):
                     self._tile(gates[gate["pair"]]["x"], gates[gate["pair"]]["y"])
                     for gate in gates.values() if gate["pair"] in gates}
        for gate in gates.values():
            # Nobody should stumble into a portal while walking past it.
            _stamp(self.roomy, gate["x"], gate["y"], gate["radius"] + 15 + 8)
        self.links = [self._links(node) for node in range(NODES)]
        self.floor = [node for node in range(NODES) if self.open[node] and node not in self.twin]
        # For points inside a solid tile: the walkable tiles closest to it.
        self._beside = [() if self.open[node] else sorted(self.floor, key=lambda other: math.dist(
            self.spot[node], self.spot[other]))[:8] for node in range(NODES)]
        # Plain walking costs between every portal and every tile.
        self._walks = {gate: self._search(gate, False)[0] for gate in self.twin}
        self._routes = {(node, True): self._search(node, True)
                        for node in range(NODES) if self.open[node]}
        self._spans = bytearray(NODES * NODES)
        self.grass = [(x + width / 2, y + height / 2)
                      for x, y, width, height in geometry.get("cover", ())]
        self.sights = [(x, y) for x, y, _ in geometry.get("pickup_points", ())]
        self.sights += [(x, y) for x, y, _ in geometry.get("support_points", ())]
        self.sights += [(x + width / 2, y + height / 2)
                        for x, y, width, height in geometry.get("bridges", ())]
        middle = self.anchor(COLS * TILE / 2, ROWS * TILE / 2)
        self.sights.append(self.spot[middle])
        # Evenly spread posts for a horde that combs the map.
        self.posts = [self.spot[node] for node in self.floor
                      if node % COLS % 3 == 1 and node // COLS % 3 == 1]
        self._touchable = {}

    @staticmethod
    def _tile(x, y):
        col = min(COLS - 1, max(0, int(x // TILE)))
        return min(ROWS - 1, max(0, int(y // TILE))) * COLS + col

    def _links(self, node):
        if not self.open[node]:
            return ()
        col, row = node % COLS, node // COLS
        links = []
        for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1), (1, 1), (1, -1), (-1, 1), (-1, -1)):
            if not (0 <= col + dx < COLS and 0 <= row + dy < ROWS):
                continue
            other = node + dy * COLS + dx
            if not self.open[other] or (node in self.twin and other in self.twin):
                continue
            if dx and dy:
                # Never cut the corner of a wall, the river or a portal.
                sides = (node + dx, node + dy * COLS)
                if not all(self.open[side] and side not in self.twin for side in sides):
                    continue
            links.append((other, DIAGONAL if dx and dy else STRAIGHT))
        return tuple(links)

    def anchor(self, x, y):
        """The walkable tile a point belongs to, or the closest one if it is solid."""
        node = self._tile(x, y)
        if self.open[node]:
            return node
        spot = self.spot
        return min(self._beside[node], key=lambda other: (spot[other][0] - x) ** 2 +
                                                         (spot[other][1] - y) ** 2)

    def route(self, goal, gates=True):
        """Cost to ``goal`` and the next tile on the way there, for every tile.

        ``gates=False`` ignores the portals, for a bot that just used one. Few
        bots ever need that, so those routes are only searched on demand.
        """
        found = self._routes.get((goal, gates))
        if found is None:
            found = self._routes[goal, gates] = self._search(goal, gates)
        return found

    def _search(self, goal, gates):
        """Flood outward from the goal. Costs are small integers: buckets beat a heap."""
        cost, hop = [FAR] * NODES, [-1] * NODES
        links, twin = self.links, self.twin
        ring = [[] for _ in range(16)]      # no step costs more than DIAGONAL + GATE_COST
        cost[goal] = total = 0
        ring[0].append(goal)
        waiting = 1

        def spread(source, paid):
            """Offer the neighbours of a tile the way through it."""
            fresh = 0
            for other, step in links[source]:
                reach = paid + step
                if reach < cost[other]:
                    cost[other], hop[other] = reach, source
                    ring[reach & 15].append(other)
                    fresh += 1
            return fresh

        # Where portals drop somebody off, and the walk that is left from there.
        # Only the walk: portals need a while to recharge, so a route that enters
        # one and comes straight back through it exists on paper only.
        drops = sorted((self._walks[gate][goal], gate) for gate in twin
                       if gates and gate != goal and self._walks[gate][goal] < FAR)
        while waiting or drops:
            if not waiting:
                total = max(total, drops[0][0])
            while drops and drops[0][0] <= total:
                waiting += spread(twin[drops.pop(0)[1]], total + GATE_COST)
            bucket, ring[total & 15] = ring[total & 15], []
            waiting -= len(bucket)
            for node in bucket:
                # Skip tiles that got a shorter way meanwhile. Nobody walks across
                # a portal either: stepping on it is a jump.
                if cost[node] == total and (node == goal or node not in twin):
                    waiting += spread(node, total)
            total += 1
        return array("H", cost), array("h", hop)

    def distance(self, x, y, goal_x, goal_y, gates=True):
        """Walking distance in px along the cached route to a goal."""
        return self.route(self.anchor(goal_x, goal_y), gates)[0][self.anchor(x, y)] * UNIT_PX

    def clear(self, x1, y1, x2, y2):
        """Whether a pilot can walk this straight line without brushing anything."""
        dx, dy = x2 - x1, y2 - y1
        steps = int(max(abs(dx), abs(dy)) / 12) + 1
        step_x, step_y = dx / (steps * CELL), dy / (steps * CELL)
        grid_x, grid_y = x1 / CELL, y1 / CELL
        roomy, body, last = self.roomy, self.body, steps - 2
        for index in range(steps):
            grid_x += step_x
            grid_y += step_y
            cell = int(grid_y) * GRID_W + int(grid_x)
            # Close to either end the plain body radius is enough: people stop
            # next to walls and a bot may start from there.
            if roomy[cell] and (1 < index < last or body[cell]):
                return False
        return True

    def lane(self, x1, y1, x2, y2):
        """Whether a projectile gets from one point to the other."""
        return self._untouched(self.flight, x1, y1, x2, y2)

    def walled(self, x1, y1, x2, y2):
        """Whether a wall is certainly in the way of a look.

        A cheap first question: ``True`` always agrees with
        ``arena.has_line_of_sight``, anything else has to be asked there.
        """
        return not self._untouched(self.dense, x1, y1, x2, y2)

    @staticmethod
    def _untouched(grid, x1, y1, x2, y2):
        dx, dy = x2 - x1, y2 - y1
        steps = int(max(abs(dx), abs(dy)) / 12) + 1
        step_x, step_y = dx / (steps * CELL), dy / (steps * CELL)
        grid_x, grid_y = x1 / CELL, y1 / CELL
        for _ in range(steps):
            grid_x += step_x
            grid_y += step_y
            if grid[int(grid_y) * GRID_W + int(grid_x)]:
                return False
        return True

    def fits(self, x, y):
        """Whether a pilot has comfortable room at a point."""
        return (0 <= x < COLS * TILE and 0 <= y < ROWS * TILE and
                not self.roomy[int(y // CELL) * GRID_W + int(x // CELL)])

    def _span(self, start, end):
        """Straight walk between two tile centres, remembered for the whole process."""
        index = start * NODES + end
        known = self._spans[index]
        if not known:
            known = self._spans[index] = 1 if self.clear(*self.spot[start], *self.spot[end]) else 2
        return known == 1

    def waypoint(self, x, y, goal_x, goal_y, gates=True):
        """Where to walk right now to end up at the goal, corners already cut.

        Returns ``None`` when there is no way there.
        """
        if abs(goal_x - x) + abs(goal_y - y) < 640 and self.clear(x, y, goal_x, goal_y):
            return goal_x, goal_y
        here, goal = self.anchor(x, y), self.anchor(goal_x, goal_y)
        if here == goal:
            return goal_x, goal_y
        cost, hop = self.route(goal, gates)
        if cost[here] >= FAR:
            return None
        doorstep = here in self.twin
        if doorstep and gates and \
                self._walks[self.twin[here]][goal] + GATE_COST <= cost[here] + 2 * STRAIGHT:
            return self.spot[here]          # next to a portal that is worth taking
        ahead, node = [], here
        for _ in range(6):
            node = hop[node]
            if node in self.twin and node != goal:
                if not ahead:
                    return self.spot[node]
                break
            if not doorstep and not self._span(here, node):
                break
            ahead.append(node)
            if node == goal:
                break
        for node in reversed(ahead):
            if self.clear(x, y, *self.spot[node]):
                return self.spot[node]
        if doorstep:
            return self._step_off(here, x, y, cost, gates)
        # Shoved against a corner, or the way is tight: get back onto the line
        # between the middles of the two tiles and follow it.
        (from_x, from_y), (to_x, to_y) = self.spot[here], self.spot[hop[here]]
        line_x, line_y = to_x - from_x, to_y - from_y
        share = ((x - from_x) * line_x + (y - from_y) * line_y) / (line_x ** 2 + line_y ** 2)
        near_x = from_x + line_x * max(0.0, share)
        near_y = from_y + line_y * max(0.0, share)
        if abs(near_x - x) + abs(near_y - y) > 20:
            return near_x, near_y
        return to_x, to_y

    def _step_off(self, gate, x, y, cost, gates):
        """Leave a portal tile, and do not walk across the portal while it is open."""
        middle_x, middle_y = self.spot[gate]

        def price(link):
            other, step = link
            across = (self.spot[other][0] - middle_x) * (x - middle_x) + \
                (self.spot[other][1] - middle_y) * (y - middle_y) < 0
            return cost[other] + step + (6 * STRAIGHT if across and gates else 0)

        return self.spot[min(self.links[gate], key=price)[0]]

    def touchable(self, x, y, reach):
        """Whether anybody can stand within ``reach`` of a point."""
        key = (x, y, reach)
        known = self._touchable.get(key)
        if known is None:
            span = int(reach // CELL) + 1
            col, row = int(x // CELL), int(y // CELL)
            known = self._touchable[key] = any(
                not self.body[r * GRID_W + c] and
                math.hypot((c + .5) * CELL - x, (r + .5) * CELL - y) <= reach
                for r in range(max(0, row - span), min(GRID_H, row + span + 1))
                for c in range(max(0, col - span), min(GRID_W, col + span + 1)))
            if len(self._touchable) > 512:
                self._touchable.clear()
        return known


_NAV: dict = {}


def nav_for(map_id):
    nav = _NAV.get(map_id)
    if nav is None:
        nav = _NAV[map_id] = NavMap(map_id)
    return nav


def prepare():
    """Work out the routes of every map ahead of time, so that no room waits for them."""
    for map_id in arena.MAPS:
        nav_for(map_id)


# --- shared state of a room ----------------------------------------------------
class Pack:
    """Infected closing in on one person: who takes which side, and whose turn it is.

    A survivor should face a ring that tightens, not a wall of fire. So every turn
    is one shot, and after a wave of them the whole pack only holds its ring for a
    moment: time to heal, reload or break out.
    """

    __slots__ = ("x", "y", "seen", "strikers", "strikes", "last_strike", "next_strike",
                 "next_form")

    def __init__(self):
        self.x = self.y = 0.0
        self.seen = -99.0
        self.strikers = {}          # bot id -> when its turn runs out
        self.strikes = 0
        self.last_strike = self.next_strike = 0.0
        self.next_form = 0.0

    def form(self, members, nav, now):
        """Spread the members over every direction around the prey that has room.

        Taking them in the order of their bearings means nobody has to cross the
        ring to reach its place, so the circle closes from wherever everybody
        already is. A complete ring also turns a little every time.
        """
        self.next_form = now + .7
        if not members:
            return
        ways = [angle for angle, dx, dy in RING_WAYS if
                nav.fits(self.x + dx * RING, self.y + dy * RING) or
                nav.fits(self.x + dx * RING * .7, self.y + dy * RING * .7)]
        if not ways:
            ways = [angle for angle, _, _ in RING_WAYS]
        count, share = len(ways), len(ways) / len(members)
        gaps = [(ways[index] - ways[index - 1]) % math.tau for index in range(count)]
        widest = max(range(count), key=gaps.__getitem__)
        start = 0.0
        if gaps[widest] > 1:
            # A wall, the river or the edge of the map closes one side. The places
            # form an arc and nobody is sent from one end of it to the other.
            ways = ways[widest:] + ways[:widest]
            start = ways[0] - gaps[widest] / 2
        order = sorted(((math.atan2(bot.y - self.y, bot.x - self.x) - start) % math.tau,
                        bot.id, bot.brain) for bot in members)
        shift = share / 2
        if not start:
            sin = cos = 0.0
            for index, (bearing, _, _) in enumerate(order):
                turn = (bisect_left(ways, bearing) - index * share) * math.tau / count
                sin += math.sin(turn)
                cos += math.cos(turn)
            shift = math.atan2(sin, cos) * count / math.tau + (1 if len(members) > 2 else .5)
        for index, (_, _, brain) in enumerate(order):
            brain.slot = ways[math.floor(shift + index * share) % count]

    def may_strike(self, brain, now, limit, grit=None):
        """Hand out turns: at most ``limit`` at once, and none during a pause.

        ``grit`` is for an infected that is being shot at up close. It strikes
        back as soon as that many seconds have passed since the last shot.
        """
        for key, until in tuple(self.strikers.items()):
            if until <= now:
                del self.strikers[key]
        if brain.bot_id in self.strikers:
            return True
        if now < brain.rest_until or now < self.last_strike + 1.6:
            return False
        if ((now < self.next_strike or len(self.strikers) >= limit) and
                (grit is None or now < self.last_strike + grit)):
            return False
        self.strikers[brain.bot_id] = now + 4.5
        self.last_strike = now
        return True

    def struck(self, brain, now, wave, calm):
        """A turn ends with its shot, and a full wave of shots ends in a pause."""
        self.strikers.pop(brain.bot_id, None)
        brain.rest_until = now + brain.rng.uniform(2.5, 4.5)
        self.last_strike = now
        self.strikes += 1
        if self.strikes >= wave:
            self.strikes = 0
            self.next_strike = now + calm * brain.rng.uniform(.8, 1.2)


class Director:
    """What all bots of a room share for one round."""

    def __init__(self, room):
        self.round = room.round_number
        self.nav = nav_for(room.map_id)
        self.rng = random.Random(random.random())
        self.now = -1.0
        self.budget = 0
        self.surveyed = False
        self.alive = self.prey = self.slow = ()
        self.focus = {}
        self.calls = {}         # team -> (x, y, time, caller) of the latest contact
        self.claims = {}        # pickup id -> id of the bot on its way there
        self.packs = {}         # person -> Pack

    def begin(self, now):
        """Open a tick. Thinking is rationed so that it spreads over the ticks:
        60 to 90 thoughts a second, whatever the tick rate of the room."""
        self.budget = 1 if now - self.now < .03 else 3
        self.now = now
        self.surveyed = False

    def survey(self, room, now):
        """Build the lists a thinking bot needs, at most once per tick."""
        self.surveyed = True
        self.alive = [p for p in room.players.values() if p.dead_until <= now]
        self.prey = [p for p in self.alive if not p.is_zombie]
        self.slow = [shot for shot in room.projectiles
                     if abs(shot["vx"]) + abs(shot["vy"]) < 700 and shot["kind"] != "flame"]
        focus = {}
        for player in self.alive:
            brain = player.brain
            if brain is not None and brain.foe is not None:
                focus[brain.foe.id] = focus.get(brain.foe.id, 0) + 1
        self.focus = focus

    def pack(self, prey_id):
        pack = self.packs.get(prey_id)
        if pack is None:
            pack = self.packs[prey_id] = Pack()
        return pack


# --- one bot ------------------------------------------------------------------
class Brain:
    """Everything one bot knows, wants and is in the middle of doing."""

    # What others may ask about before this bot had its first tick.
    mood = "roam"
    foe = quarry = errand = None

    def __init__(self, bot, traits=MAGPIE, skill=.5, rng=None):
        self.bot_id = bot.id
        self.traits = traits
        self.skill = skill
        self.rng = rng or random.Random(random.random())
        self.reaction = _lerp(.72, .30, skill)
        self.wobble = _lerp(.21, .05, skill)        # radians of aim error
        self.lead = _lerp(.2, .95, skill)           # share of the correct lead
        self.turn = _lerp(5.5, 11.0, skill)         # radians per second
        self.reflex = _lerp(.05, .50, skill)        # chance to dodge a shot in time
        self.hesitation = _lerp(.75, .06, skill)
        self.pace = _lerp(.20, .12, skill)          # seconds between two decisions
        self.plant = _lerp(.85, .30, skill)         # chance to stand still and shoot
        self.director = None
        self.life = -1

    def rebirth(self, director, bot, now):
        """Forget everything that belonged to the previous life or round."""
        if self.director is director:
            self._drop_errand()             # somebody else may fetch that now
        self.director = director
        self.nav = director.nav
        self.life = bot.deaths
        rng = self.rng
        self.mood = "roam"
        self.next_think = now + rng.uniform(0, .25)
        self.thought = self.acted = now
        # legs
        self.walking = self.last_leg = False
        self.way_x, self.way_y = bot.x, bot.y
        self.stride_x = self.stride_y = 0.0
        self.last_x, self.last_y = bot.x, bot.y
        self.stalled = 0
        self.side = rng.choice((-1, 1))
        self.side_until = self.plant_until = 0.0
        self.dodge_until = self.dodge_x = self.dodge_y = 0.0
        self.judged = set()
        # eyes
        self.foe = None
        self.foe_x = self.foe_y = self.foe_vx = self.foe_vy = 0.0
        self.foe_distance = 0.0
        self.seen_at = -99.0
        self.ready_at = 0.0
        self.lane_open = False
        self.ease = 1.0
        self.threat = None
        self.lost = None                # (enemy id, x, y, vx, vy, time) out of sight
        self.searches = 0
        self.hurt_id = bot.feedback_id
        self.hurt_at = -99.0
        # hands
        self.angle = math.atan2(bot.aim_y - bot.y, bot.aim_x - bot.x)
        self.look = self.angle
        self.error = self.error_goal = 0.0
        self.next_error = 0.0
        self.shot_seen = bot.last_shot
        self.trigger_at = 0.0
        self.burst = 0
        self.next_swap = 0.0
        # plans
        self.errand = None              # (kind, x, y, item or None)
        self.errand_until = 0.0
        self.post = None                # (x, y, x of the flag, until) while watching one
        self.captures = bot.captures
        self.raid_at = now + rng.uniform(18, 38)
        self.fleeing = False
        self.flee_until = self.steady_until = 0.0
        self.refuge = None
        # infected only
        self.quarry = None
        self.slot = rng.uniform(-math.pi, math.pi)
        self.place = None               # (x, y, radius of the ring) while surrounding
        self.rest_until = 0.0
        self.wave, self.calm = 3, 4.0
        self.next_lunge = now + rng.uniform(1, 4)

    # -- every tick -------------------------------------------------------------
    def act(self, bot, now):
        """Steer, turn and shoot along the lines of the last decision."""
        step = min(.12, max(0.0, now - self.acted))
        self.acted = now
        if now < self.dodge_until:
            want_x, want_y = self.dodge_x, self.dodge_y
        elif self.walking:
            want_x, want_y = self.way_x - bot.x, self.way_y - bot.y
            gap = math.hypot(want_x, want_y)
            if gap < ARRIVED:
                if self.last_leg:
                    self._halt()            # there: no dancing around the spot
                    want_x = want_y = 0.0
                else:                       # a corner: look for the next one soon
                    self.next_think = min(self.next_think, max(now, self.thought + .1))
            if gap > 1:
                want_x, want_y = want_x / gap, want_y / gap
        else:
            want_x, want_y = self.stride_x, self.stride_y
        if want_x or want_y:
            ease = min(1.0, step * 14)
            bot.move_x += (want_x - bot.move_x) * ease
            bot.move_y += (want_y - bot.move_y) * ease
        else:
            bot.move_x = bot.move_y = 0.0

        if now >= self.next_error:
            self.next_error = now + self.rng.uniform(.28, .55)
            self.error_goal = self.rng.gauss(0, self.wobble)
        self.error += (self.error_goal - self.error) * min(1.0, step * 9)
        foe = self.foe
        distance = 160.0
        if foe is None:
            wanted = self.look
        else:
            # Only the last look counts: position and speed as they were seen,
            # carried forward. A sudden turn is noticed with the next look.
            since = now - self.seen_at
            dx = self.foe_x + self.foe_vx * since - bot.x
            dy = self.foe_y + self.foe_vy * since - bot.y
            flight = math.hypot(dx, dy) / _shot_speed(bot.weapon)
            dx += self.foe_vx * flight * self.lead
            dy += self.foe_vy * flight * self.lead
            distance = math.hypot(dx, dy)
            fresh = 1 + 1.3 * math.exp((self.ready_at - now) / .7) if now > self.ready_at else 2.3
            error = self.error * fresh * self.ease
            wanted = math.atan2(dy, dx) + error
            distance *= 1 + error * .8
        delta = (wanted - self.angle + math.pi) % math.tau - math.pi
        limit = self.turn * step
        self.angle += max(-limit, min(limit, delta * min(1.0, step * 16)))
        bot.aim_x = bot.x + math.cos(self.angle) * distance
        bot.aim_y = bot.y + math.sin(self.angle) * distance

        if bot.last_shot != self.shot_seen:
            self.shot_seen = bot.last_shot
            self._recover(bot, now)
            if self.quarry is not None:
                self.director.pack(self.quarry).struck(self, now, self.wave, self.calm)
        if foe is None:
            bot.firing = False
            return
        tactic = TACTICS.get(bot.weapon)
        bot.firing = (tactic is not None and self.lane_open and now >= self.ready_at and
                      now >= self.trigger_at and abs(delta) < .2 and
                      tactic.safe <= distance <= tactic.limit)

    def _recover(self, bot, now):
        """People do not fire on the first possible frame, and they fire in bursts."""
        tactic = TACTICS.get(bot.weapon)
        rng = self.rng
        if tactic is not None and tactic.burst:
            self.burst -= 1
            if self.burst <= 0:
                self.burst = rng.randint(*tactic.burst)
                self.trigger_at = now + rng.uniform(.2, .5) + self.hesitation * rng.random()
        else:
            cooldown = arena.WEAPONS[bot.weapon]["cooldown"]
            self.trigger_at = now + cooldown + self.hesitation * rng.random()

    # -- a few times a second ----------------------------------------------------
    def think(self, room, bot, now):
        director = self.director
        if not director.surveyed:
            director.survey(room, now)
        self._notice(room, bot, now)
        self._check_progress(bot, now)
        if bot.is_zombie:
            self._prowl(room, bot, now)
        else:
            self._dodge(room, bot, now)
            self._upkeep(room, bot, now)
            self._decide(room, bot, now)
        self.last_x, self.last_y = bot.x, bot.y
        self.thought = now
        if bot.is_zombie:
            pace = self.pace if self.mood == "strike" else .32
        else:
            pace = self.pace if self.foe is not None else .24
        self.next_think = now + pace * self.rng.uniform(.85, 1.15)

    def _notice(self, room, bot, now):
        """Look around: one screen, no walls, no grass, no spawn protection."""
        director, map_id = self.director, room.map_id
        previous = self.foe
        previous_id = previous.id if previous is not None else None
        nearby = []
        for other in (director.prey if bot.is_zombie else director.alive):
            dx, dy = other.x - bot.x, other.y - bot.y
            if (dx > SIGHT_X or dx < -SIGHT_X or dy > SIGHT_Y or dy < -SIGHT_Y or
                    other is bot or not arena._can_damage(room, bot, other)):
                continue
            score = math.hypot(dx, dy)
            if other.id == previous_id:
                score -= 140
            if other.hp < 35:
                score -= 80
            if other.carried_flag is not None:
                score -= 350
            if not other.is_bot:
                # No dogpiles: a person already facing two bots is less inviting
                # than anybody else in view.
                crowd = director.focus.get(other.id, 0) - (other.id == previous_id)
                if crowd > 1 and not bot.is_zombie:
                    score += 260 * (crowd - 1)
            nearby.append((score, other.id, other))
        nearby.sort()
        best = self.threat = None
        for _, _, other in nearby:
            protected = other.invincible_until > now
            if protected and (bot.is_zombie or self.threat is not None):
                continue
            if (not arena._pair_visibility(bot, other, map_id, now) or
                    self.nav.walled(bot.x, bot.y, other.x, other.y) or
                    not arena.has_line_of_sight(map_id, bot.x, bot.y, other.x, other.y)):
                continue
            if not protected:
                best = other
                break
            self.threat = other             # cannot be hurt, but can still shoot
        if best is None:
            if previous is not None:
                self.lost = (previous_id, self.foe_x, self.foe_y, self.foe_vx, self.foe_vy, now)
                self.searches = 0
            self.foe = None
        else:
            elapsed = now - self.seen_at
            if best.id == previous_id and 0 < elapsed < .6:
                vx, vy = (best.x - self.foe_x) / elapsed, (best.y - self.foe_y) / elapsed
                speed = math.hypot(vx, vy)
                if speed > 260:             # a dash or a portal, not a walk
                    vx, vy = vx * 160 / speed, vy * 160 / speed
                self.foe_vx += (vx - self.foe_vx) * .65
                self.foe_vy += (vy - self.foe_vy) * .65
            elif best.id != previous_id:
                self.foe_vx = self.foe_vy = 0.0
                self.ease = _strain(best)
                known = self.lost and self.lost[0] == best.id and now - self.lost[5] < 1.5
                self.ready_at = now + (self.reaction * self.rng.uniform(.75, 1.35) * self.ease *
                                       (.45 if known else 1))
                self.lost = None
            self.foe = best
            self.foe_x, self.foe_y, self.seen_at = best.x, best.y, now
            self.foe_distance = math.hypot(best.x - bot.x, best.y - bot.y)
            self.lane_open = self.nav.lane(bot.x, bot.y, best.x, best.y)
            if arena.MODES[room.mode]["teams"] and not bot.is_zombie:
                director.calls[bot.team] = (best.x, best.y, now, bot.id)
        if bot.feedback_id != self.hurt_id:
            self.hurt_id, self.hurt_at = bot.feedback_id, now
            self.plant_until = min(self.plant_until, now + self.reaction * .6)
            self._feel_hit(bot, now)

    def _feel_hit(self, bot, now):
        """Turn toward a hit using the same coarse direction a person is shown."""
        if self.foe is not None or not bot.hit_feedback:
            return
        side = {"right": 0.0, "bottom": math.pi / 2, "left": math.pi, "top": -math.pi / 2}.get(
            bot.hit_feedback["direction"])
        if side is None:
            return
        self.look = side + self.rng.uniform(-.4, .4)
        if self.lost is None:
            x = bot.x + math.cos(self.look) * 320
            y = bot.y + math.sin(self.look) * 320
            self.lost = (None, min(COLS * TILE - 120, max(120, x)),
                         min(ROWS * TILE - 120, max(120, y)), 0.0, 0.0, now)
            self.searches = 0

    def _check_progress(self, bot, now):
        """Notice when walking leads nowhere and shake loose."""
        moved = abs(bot.x - self.last_x) + abs(bot.y - self.last_y)
        busy = self.walking and now >= self.dodge_until and bot.knockback_until <= now
        if not busy or moved > 60 * (now - self.thought):
            self.stalled = 0
            return
        self.stalled += 1
        if self.stalled >= 3:
            self.stalled = 0
            self._drop_errand()
            self.refuge = None
            dx, dy = self.rng.choice(EIGHT_WAYS)
            self.dodge_x, self.dodge_y, self.dodge_until = dx, dy, now + .35

    # -- legs ----------------------------------------------------------------------
    def _go(self, bot, x, y, now):
        """Walk to a point around whatever is in between; ``False`` if there is no way."""
        if math.hypot(x - bot.x, y - bot.y) < ARRIVED:
            self._halt()
            return True
        point = self.nav.waypoint(bot.x, bot.y, x, y, now >= bot.portal_cooldown_until)
        if point is None:
            self._halt()
            return False
        self.walking = True
        self.way_x, self.way_y = point
        self.last_leg = point == (x, y)
        if self.foe is None:
            ahead = math.atan2(point[1] - bot.y, point[0] - bot.x)
            if abs(point[0] - bot.x) + abs(point[1] - bot.y) > 30:
                self.look = ahead + math.sin(now * 1.3 + self.slot) * .35
        return True

    def _halt(self):
        self.walking = False
        self.stride_x = self.stride_y = 0.0

    def _footwork(self, bot, now, near, far, bold=1.0):
        """Fight on the move: hold the distance, circle, stay off walls and the shore."""
        self.walking = False
        rng = self.rng
        if now < self.plant_until:
            self.stride_x = self.stride_y = 0.0
            return
        distance = max(1.0, self.foe_distance)
        ux, uy = (self.foe_x - bot.x) / distance, (self.foe_y - bot.y) / distance
        if now >= self.side_until:
            self.side_until = now + rng.uniform(.6, _lerp(1.9, 1.2, self.skill))
            self.side = -self.side
            if near * .8 < distance < far * 1.2 and rng.random() < self.plant:
                self.plant_until = now + rng.uniform(.5, _lerp(1.5, .8, self.skill))
        pull = 0.0
        if distance < near:
            pull = -min(1.3, (near - distance) / 70)
        elif distance > far:
            pull = min(1.3, (distance - far) / 70) * bold
        x, y = bot.x / CELL, bot.y / CELL
        nav = self.nav
        for grid in (nav.roomy, nav.body):
            best, best_score = None, -9.0
            for dx, dy in EIGHT_WAYS:
                if grid[int(y + dy * 4.4) * GRID_W + int(x + dx * 4.4)]:
                    continue
                score = (pull * (dx * ux + dy * uy) + .75 * self.side * (dy * ux - dx * uy) +
                         .25 * (dx * self.stride_x + dy * self.stride_y))
                probe = int(y + dy * 9) * GRID_W + int(x + dx * 9)
                if grid[probe]:
                    score -= .5
                if nav.shore[probe]:
                    score -= .3
                if score > best_score:
                    best, best_score = (dx, dy), score
            if best is not None:
                break
        self.stride_x, self.stride_y = best or (0.0, 0.0)

    def _dash(self, room, bot, dx, dy, now):
        """Dash along a direction if the way is free. It also grants a short immunity."""
        if now < bot.next_dash or not self.nav.clear(bot.x, bot.y, bot.x + dx * 120, bot.y + dy * 120):
            return False
        bot.move_x, bot.move_y = dx, dy
        return arena._use_ability(room, bot, "dash", now)

    def _dodge(self, room, bot, now):
        """Step out of the way of shots slow enough to be dodged by a person."""
        director, rng = self.director, self.rng
        for shot in director.slow:
            dx, dy = bot.x - shot["x"], bot.y - shot["y"]
            if dx > 300 or dx < -300 or dy > 300 or dy < -300 or shot["id"] in self.judged:
                continue
            if shot["age"] < self.reaction * .4 or shot["owner"] == bot.id:
                continue
            source = room.players.get(shot["owner"])
            if source is None or not arena._can_damage(room, source, bot):
                continue
            vx, vy = shot["vx"], shot["vy"]
            speed = math.hypot(vx, vy) or 1.0
            if shot["kind"] == "arc":
                # The landing zone is painted on the ground for everybody.
                off_x, off_y = bot.x - shot["target_x"], bot.y - shot["target_y"]
                miss, contact = math.hypot(off_x, off_y), shot["life"]
                if miss > shot["blast"] + 24:
                    continue
                away_x, away_y = (off_x / miss, off_y / miss) if miss > 1 else (-vy / speed, vx / speed)
            else:
                contact = (dx * vx + dy * vy) / (speed * speed)
                if not 0 < contact < .85:
                    continue
                cross = (dy * vx - dx * vy) / speed
                if abs(cross) > 26 + shot["r"] + shot.get("blast", 0) * .5:
                    continue
                side = 1 if cross >= 0 else -1
                away_x, away_y = -vy / speed * side, vx / speed * side
            if len(self.judged) > 80:
                self.judged.clear()
            self.judged.add(shot["id"])
            if rng.random() > self.reflex:
                continue
            nav = self.nav
            if not nav.fits(bot.x + away_x * 55, bot.y + away_y * 55):
                away_x, away_y = -away_x, -away_y
                if not nav.fits(bot.x + away_x * 55, bot.y + away_y * 55):
                    self._shield(room, bot, now)
                    return
            self.dodge_x, self.dodge_y, self.dodge_until = away_x, away_y, now + .32
            self.plant_until = 0.0
            if contact < .45 and rng.random() < self.skill:
                self._dash(room, bot, away_x, away_y, now)
            return

    def _sidestep(self, room, bot, now):
        """Dash across the enemy's line of fire."""
        dx, dy = self.foe_x - bot.x, self.foe_y - bot.y
        length = math.hypot(dx, dy) or 1.0
        side = self.side / length
        return (self._dash(room, bot, -dy * side, dx * side, now) or
                self._dash(room, bot, dy * side, -dx * side, now))

    def _shield(self, room, bot, now):
        return bot.hp < 75 and arena._use_ability(room, bot, "shield", now)

    # -- hands --------------------------------------------------------------------
    def _upkeep(self, room, bot, now):
        """Use abilities, reload and pick the right weapon, under the rules people have."""
        rng, skill, costs = self.rng, self.skill, arena.ABILITY_ENERGY_COSTS
        under_fire = now - self.hurt_at < .5
        if under_fire and (self.fleeing or self.traits.wards) and rng.random() < .2 + skill * .6:
            self._shield(room, bot, now)
        if under_fire and self.foe is not None and rng.random() < skill * .35:
            self._sidestep(room, bot, now)
        # Characters that rely on their shield only repair with energy to spare.
        reserve = costs["shield"] if self.traits.wards and bot.hp >= 35 else 0
        if (arena.max_health(bot) - bot.hp >= 22 and bot.energy >= costs["repair"] + reserve and
                (self.foe is None or (bot.hp < 55 and skill > .45))):
            arena._use_ability(room, bot, "repair", now)
        if self.foe is not None:
            self._arm(bot, now, self.foe_distance)
        elif now - self.seen_at > 1.0:
            self._arm(bot, now, None)
            ammo = bot.ammo[bot.weapon]
            if 0 <= ammo["mag"] < arena.WEAPONS[bot.weapon]["clip"] * .5:
                arena._reload(bot, now)

    def _arm(self, bot, now, distance):
        """Switch weapons when another one fits clearly better."""
        if bot.switch_until > now or now < self.next_swap:
            return
        best, best_value = bot.weapon, 0.0
        for key, tactic in TACTICS.items():
            if key not in bot.owned_weapons:
                continue
            ammo = bot.ammo[key]
            if ammo["mag"] == 0 and ammo["reserve"] == 0:
                continue
            value = tactic.power * (1.3 if key in self.traits.loves else 1)
            if distance is not None:
                if distance > tactic.limit or distance < tactic.safe:
                    value *= .35
                elif not tactic.near * .8 <= distance <= tactic.far * 1.2:
                    value *= .75
                if ammo["reload_until"] > now + 1.4 and distance < 420:
                    value *= .55        # empty in somebody's face: grab the other gun
            if key == bot.weapon:
                value *= 1.3 if distance is not None else 1.05
            if value > best_value:
                best, best_value = key, value
        if best != bot.weapon:
            bot.weapon = best
            bot.alternate_fire = False
            bot.aim_started = 0
            bot.switch_until = now + arena.WEAPON_SWITCH_DELAY
            self.next_swap = now + self.rng.uniform(2.2, 3.5)
            self.burst = 0

    # -- decisions ------------------------------------------------------------------
    def _decide(self, room, bot, now):
        if bot.carried_flag is None and self._losing_nerve(bot, now):
            self.mood = "flee"
            self._flee(room, bot, now)
            return
        duty = self._flag_duty(room, bot, now) if room.flags else None
        if duty is not None:
            x, y, patience = duty
            if (self.foe is None or self.foe_distance > patience) and self._go(bot, x, y, now):
                self.mood = "flag"
                return
        if self.foe is not None:
            self.mood = "fight"
            self._fight(room, bot, now)
            return
        if self.threat is not None:
            # Somebody freshly spawned: harmless to them, so keep out of the way.
            self.mood = "wary"
            self.foe_x, self.foe_y = self.threat.x, self.threat.y
            self.foe_distance = math.hypot(self.foe_x - bot.x, self.foe_y - bot.y)
            self.look = math.atan2(self.foe_y - bot.y, self.foe_x - bot.x)
            if self.foe_distance < 330:
                self._footwork(bot, now, 420, 520)
                return
        if bot.hp > arena.max_health(bot) * .35 and self._hunt(bot, now):
            self.mood = "hunt"
            return
        self._run_errand(room, bot, now)

    def _losing_nerve(self, bot, now):
        share = bot.hp / arena.max_health(bot)
        if self.fleeing:
            if share >= self.traits.nerve + .22 or now > self.flee_until:
                self.fleeing = False
                self.refuge = None
                self.steady_until = now + self.rng.uniform(5, 9)
        elif (share < self.traits.nerve and now >= self.steady_until and
              (self.foe is not None or now - self.hurt_at < 2)):
            if self.rng.random() > .35 + self.skill * .6:
                self.steady_until = now + 8         # too caught up in the fight
            else:
                self.fleeing = True
                self.flee_until = now + self.rng.uniform(5, 8)
                self.refuge = None
                self._drop_errand()
        return self.fleeing

    def _flee(self, room, bot, now):
        """Break off: a medkit if one is up, otherwise grass or a far corner."""
        if self.foe is not None:
            enemy_x, enemy_y = self.foe_x, self.foe_y
        elif self.lost is not None:
            enemy_x, enemy_y = self.lost[1], self.lost[2]
        else:
            enemy_x = enemy_y = None
        if self.refuge is not None:
            x, y, item = self.refuge
            if item is not None and item["respawn_at"] > now + 1:
                self.refuge = None          # somebody else took it
            elif item is None and abs(x - bot.x) + abs(y - bot.y) < 40:
                if self.foe is None:
                    self._halt()            # out of sight: catch a breath
                    return
                self.refuge = None
        if self.refuge is None:
            self.refuge = self._find_refuge(room, bot, now, enemy_x, enemy_y)
        x, y, _ = self.refuge
        if not self._go(bot, x, y, now):
            self.refuge = None
            return
        if self.foe is not None and self.foe_distance < 320 and self.rng.random() < .35 + self.skill * .4:
            dx, dy = self.way_x - bot.x, self.way_y - bot.y
            length = math.hypot(dx, dy)
            if length > 90:
                self._dash(room, bot, dx / length, dy / length, now)

    def _find_refuge(self, room, bot, now, enemy_x, enemy_y):
        nav = self.nav
        here = nav.anchor(bot.x, bot.y)
        options = [(item["x"], item["y"], item, 700) for item in room.resources
                   if item["kind"] == "health" and item["respawn_at"] <= now + 2]
        options += [(x, y, None, 150) for x, y in nav.grass]
        options += [(*nav.spot[self.rng.choice(nav.floor)], None, 0) for _ in range(2)]
        best, best_cost = None, 1e9
        for x, y, item, bonus in options:
            walk = nav.route(nav.anchor(x, y))[0][here] * UNIT_PX
            cost = walk - bonus
            if enemy_x is not None:
                # Running past the enemy is no escape.
                gap = math.hypot(x - enemy_x, y - enemy_y)
                cost += max(0.0, 500 - gap) * 1.5
                if gap < walk * .8:
                    cost += 500
            if item is None and walk < 200:
                cost += 300
            if cost < best_cost:
                best, best_cost = (x, y, item), cost
        return best

    def _fight(self, room, bot, now):
        tactic = TACTICS.get(bot.weapon) or TACTICS["pulse"]
        reach = self.traits.reach
        far = min(tactic.far * reach, tactic.limit * .92)
        near = max(tactic.safe + 25, min(tactic.near * reach, far - 60))
        if self.foe.hp < 40:
            near, far = near * .8, far * .85        # the health bar is there for everybody
        elif bot.ammo[bot.weapon]["reload_until"] > now + .5:
            near, far = near + 80, far + 100
        errand = self.errand
        if errand is not None and errand[0] == "loot" and self._still_there(errand, now) and \
                math.hypot(errand[1] - bot.x, errand[2] - bot.y) < 230 and \
                self._go(bot, errand[1], errand[2], now):
            return                                  # contest the supply point
        if (self.foe_distance > far + 90 or not self.lane_open) and \
                self._go(bot, self.foe_x, self.foe_y, now):
            if reach < 1 and self.lane_open and self.rng.random() < .1 + self.skill * .3:
                self._dash(room, bot, (self.foe_x - bot.x) / self.foe_distance,
                           (self.foe_y - bot.y) / self.foe_distance, now)
            return
        self._footwork(bot, now, near, far)

    def _hunt(self, bot, now):
        """Go where the enemy was last seen, look around there, then let it go."""
        if self.lost is None:
            return False
        _, x, y, vx, vy, when = self.lost
        if now - when > self.traits.chase:
            self.lost = None
            return False
        if abs(x - bot.x) + abs(y - bot.y) < 60:
            self.searches += 1
            spots = [(gx, gy) for gx, gy in self.nav.grass
                     if math.hypot(gx - x, gy - y) < 300 and (gx, gy) != (x, y)]
            if self.searches > 2:
                self.lost = None
                return False
            if spots and self.rng.random() < .25 + self.traits.chase * .09:
                x, y = min(spots, key=lambda s: math.hypot(s[0] - x, s[1] - y))
            else:
                angle = math.atan2(vy, vx) if vx or vy else self.rng.uniform(-math.pi, math.pi)
                angle += self.rng.uniform(-.5, .5)
                x, y = self.nav.spot[self.nav.anchor(
                    min(COLS * TILE - 150, max(150, x + math.cos(angle) * 260)),
                    min(ROWS * TILE - 150, max(150, y + math.sin(angle) * 260)))]
            self.lost = (self.lost[0], x, y, 0.0, 0.0, when)
        return self._go(bot, x, y, now)

    # -- errands -------------------------------------------------------------------
    def _drop_errand(self):
        if self.errand is not None and self.errand[3] is not None:
            claims = self.director.claims
            if claims.get(self.errand[3]["id"]) == self.bot_id:
                del claims[self.errand[3]["id"]]
        self.errand = None

    def _still_there(self, errand, now):
        return errand[3] is None or errand[3]["respawn_at"] <= now + 1.5

    def _run_errand(self, room, bot, now):
        errand = self.errand
        if errand is not None:
            kind, x, y, item = errand
            gap = abs(x - bot.x) + abs(y - bot.y)
            travel = gap / WALK_SPEED
            if now > self.errand_until or (item is not None and item["respawn_at"] > now + travel + 1.5) or \
                    (item is None and gap < 50) or (kind == "loot" and not self._wants(bot, item)):
                self._drop_errand()
        if self.errand is None:
            self._pick_errand(room, bot, now)
        kind, x, y, item = self.errand
        self.mood = kind
        if not self._go(bot, x, y, now):
            self._drop_errand()

    def _wants(self, bot, item):
        """What a pickup is worth to this bot right now; zero means walk past it."""
        kind = item.get("kind")
        if kind == "health":
            missing = 1 - bot.hp / arena.max_health(bot)
            return 0 if missing < .15 else .6 + missing * 2.4
        if kind == "armor":
            return 0 if bot.armor >= 80 else .9 - bot.armor * .006
        key = item["weapon"]
        tactic = TACTICS.get(key)
        if tactic is None:
            return 0
        value = tactic.power * (1.35 if key in self.traits.loves else 1)
        ammo = bot.ammo[key]
        rounds = ammo["mag"] + ammo["reserve"]
        if key in bot.owned_weapons and rounds > 0:
            return value * .35 if rounds < arena.WEAPONS[key]["ammo_size"] * .4 else 0
        armed = sum(1 for other in TACTICS if other != "pulse" and other in bot.owned_weapons)
        return value * (1, .7, .4, .15)[min(armed, 3)]

    def _best_loot(self, room, bot, now, floor, allowed=None):
        """Weigh every supply point by worth and walking distance."""
        nav, director, rng = self.nav, self.director, self.rng
        here = nav.anchor(bot.x, bot.y)
        best, best_value = None, floor
        for item in (*room.pickups, *room.resources):
            worth = self._wants(bot, item)
            if not worth or (allowed is not None and not allowed(item)):
                continue
            place = nav.anchor(item["x"], item["y"])
            if place in nav.twin:
                continue                    # on a portal, which would act first
            steps = nav.route(place)[0][here]
            walk = steps * UNIT_PX
            if steps >= FAR or item["respawn_at"] > now + walk / WALK_SPEED + 1:
                continue
            value = worth * (500 + 500 * self.traits.greed) / (walk + 600) * rng.uniform(.8, 1.25)
            holder = director.claims.get(item["id"])
            if holder is not None and holder != bot.id and holder in room.players:
                value *= .4
            if value > best_value:
                best, best_value = item, value
        return best

    def _claim(self, item, bot, now):
        self.director.claims[item["id"]] = bot.id
        self.errand = ("loot", item["x"], item["y"], item)
        self.errand_until = now + 25

    def _pick_errand(self, room, bot, now):
        """Fetch something useful, follow a noise, or just patrol."""
        item = self._best_loot(room, bot, now, .42 * self.rng.uniform(.8, 1.3))
        if item is not None:
            self._claim(item, bot, now)
            return
        heard = self._listen(room, bot, now)
        if heard is not None:
            self.errand = ("noise", *heard, None)
            self.errand_until = now + 9
            return
        x, y = self._patrol_point(room, bot, now)
        self.errand = ("roam", x, y, None)
        self.errand_until = now + 16

    def _patrol_point(self, room, bot, now):
        """Busy places first: the middle, the bridges, the supply points, a team mate."""
        rng, nav = self.rng, self.nav
        if arena.MODES[room.mode]["teams"] and rng.random() < .55:
            call = self.director.calls.get(bot.team)
            if call and now - call[2] < 6 and call[3] != bot.id:
                return nav.spot[nav.anchor(call[0], call[1])]
            mates = [p for p in self.director.alive
                     if p is not bot and p.team == bot.team and not p.is_zombie]
            if mates:
                mate = min(mates, key=lambda p: (p.is_bot, abs(p.x - bot.x) + abs(p.y - bot.y)))
                return nav.spot[nav.anchor(mate.x, mate.y)]
        middle_x, middle_y = COLS * TILE / 2, ROWS * TILE / 2
        options = rng.sample(nav.sights, min(4, len(nav.sights)))
        return min(options, key=lambda p: (
            math.hypot(p[0] - middle_x, p[1] - middle_y) * .6 +
            abs(math.hypot(p[0] - bot.x, p[1] - bot.y) - 650) * .5))

    def _listen(self, room, bot, now):
        """Roughly where somebody out of sight just fired, if curiosity wins."""
        if self.rng.random() > .3 + self.traits.chase * .08:
            return None
        for other in self.director.alive:
            if other is bot or now - other.last_shot > 1.2 or \
                    not arena._can_damage(room, bot, other):
                continue
            if math.hypot(other.x - bot.x, other.y - bot.y) < HEARING:
                x = other.x + self.rng.uniform(-140, 140)
                y = other.y + self.rng.uniform(-140, 140)
                return self.nav.spot[self.nav.anchor(x, y)]
        return None

    # -- capture the flag ------------------------------------------------------------
    def _flag_duty(self, room, bot, now):
        """Where the flags want this bot, and how close an enemy must be to interrupt.

        Flag positions are on everybody's minimap, so reading them is fair.
        Returns ``None`` when there is nothing useful to do about the flags.
        """
        nav = self.nav
        own, enemy = room.flags.get(str(bot.team)), room.flags.get(str(1 - bot.team))
        if own is None or enemy is None:
            return None
        home_x, home_y = own["home_x"], own["home_y"]
        at_home = own["carrier"] is None and own["x"] == home_x and own["y"] == home_y
        if bot.carried_flag is not None:
            if at_home and nav.touchable(home_x, home_y, 23):
                return home_x, home_y, 0
            if own["carrier"] is None and not at_home:
                return own["x"], own["y"], 0        # clear the way: bring ours back
            return (*self._post_near(home_x, home_y, now, 420), 260)
        if own["carrier"] is not None:
            # After the thief, unless it is far away and still has to come past here
            # to deliver: then lie in wait around its own base.
            goal_x, goal_y = enemy["home_x"], enemy["home_y"]
            if (nav.distance(bot.x, bot.y, own["x"], own["y"]) > 800 and
                    nav.distance(bot.x, bot.y, goal_x, goal_y) <
                    nav.distance(own["x"], own["y"], goal_x, goal_y)):
                return (*self._post_near(goal_x, goal_y, now, 230), 330)
            return own["x"], own["y"], 330
        if (not at_home and math.hypot(own["x"] - bot.x, own["y"] - bot.y) < 1100 and
                nav.touchable(own["x"], own["y"], 19)):
            return own["x"], own["y"], 150          # touching it sends it home
        mates = [p for p in room.players.values()
                 if p.is_bot and p.team == bot.team and p.brain is not None]
        if self._is_guard(bot, mates):
            if self.foe is not None and math.hypot(self.foe_x - home_x, self.foe_y - home_y) < 750:
                return None                         # an intruder: fight it properly
            if self._loot_on_leash(room, bot, now, home_x, home_y):
                return None                         # restock without leaving the flag
            return (*self._post_near(home_x, home_y, now, 420), 420)
        if enemy["carrier"] is not None:
            carrier = room.players.get(enemy["carrier"])
            if carrier is not None and carrier.id != bot.id:
                return carrier.x, carrier.y, 420    # walk the runner home
            return None
        if not nav.touchable(enemy["x"], enemy["y"], 20):
            return None
        if bot.captures != self.captures:
            self.captures = bot.captures
            self.raid_at = now + self.rng.uniform(45, 75)
        gap = math.hypot(enemy["x"] - bot.x, enemy["y"] - bot.y)
        lying = enemy["x"] != enemy["home_x"] or enemy["y"] != enemy["home_y"]
        if not (lying and gap < 900) and (
                now < self.raid_at or
                (self.mood != "flag" and bot.hp < arena.max_health(bot) * .6)):
            return None                             # between two raids: rearm, heal, skirmish
        return enemy["x"], enemy["y"], 120 if gap < 260 else 330

    @staticmethod
    def _is_guard(bot, mates):
        """The most careful bot of a team stays home, unless it is the only one."""
        if len(mates) < 2:
            return False
        return max(mates, key=lambda p: (p.brain.traits.nerve, p.id)) is bot

    def _post_near(self, x, y, now, reach):
        """A changing post around a flag, so whoever watches it keeps moving."""
        if self.post is None or now > self.post[3] or self.post[2] != x:
            nav = self.nav
            spots = [nav.spot[node] for node in nav.floor
                     if 60 < math.dist(nav.spot[node], (x, y)) < reach]
            spot = self.rng.choice(spots) if spots else nav.spot[nav.anchor(x, y)]
            self.post = (*spot, x, now + self.rng.uniform(2.5, 4.5))
        return self.post[0], self.post[1]

    def _loot_on_leash(self, room, bot, now, x, y):
        """Keep or find a supply errand that stays close to the flag being guarded."""
        def close(errand):
            return errand is not None and errand[0] == "loot" and \
                math.hypot(errand[1] - x, errand[2] - y) < 700
        if close(self.errand):
            return True
        if self.post is not None and now <= self.post[3]:
            return False
        self._drop_errand()
        item = self._best_loot(room, bot, now, .1, lambda item: math.hypot(
            item["x"] - x, item["y"] - y) < 700)
        if item is None:
            return False
        self._claim(item, bot, now)
        return True

    # -- infected -------------------------------------------------------------------
    def _prowl(self, room, bot, now):
        """Hunt as a pack: share contacts, surround, and take turns to strike."""
        director = self.director
        foe = self.foe
        if foe is not None:
            pack = director.pack(foe.id)
            pack.x, pack.y, pack.seen = self.foe_x, self.foe_y, now
            self.quarry = foe.id
        elif self.quarry is not None:
            pack = director.pack(self.quarry)
            here = abs(pack.x - bot.x) + abs(pack.y - bot.y) < 90
            if now - pack.seen > (1.5 if here else self.traits.chase):
                self.quarry = None
        if self.quarry is None:
            self.quarry = self._join_pack(bot, now)
        if self.quarry is None:
            self.mood = "sweep"
            self._sweep(room, bot, now)
            return
        pack = director.pack(self.quarry)
        if now >= pack.next_form:
            members = [p for p in director.alive
                       if p.is_bot and p.brain is not None and p.brain.director is director and
                       p.brain.quarry == self.quarry]
            pack.form(members, self.nav, now)
        limit, self.wave, self.calm, grit = self._pressure(room, now)
        if self.foe_distance > POINT_BLANK or now - self.hurt_at > 1.5:
            grit = None
        if foe is not None and self.foe_distance < 440 and pack.may_strike(self, now, limit, grit):
            self.mood = "strike"
            self._strike(room, bot, now)
            return
        self.mood = "surround"
        self.lane_open = False              # not its turn: circle, do not shoot
        ring = RING if now >= pack.next_strike else RING + 60
        if room.mode == "zombie_coop":      # the circle tightens as the night goes on
            ring -= min(80, (now - room.started_at) / 3)
        # Out of everybody's sight: close in on the place where the prey was last.
        ring = max(60, ring - max(0.0, now - pack.seen - .5) * 70)
        if not self._go(bot, *self._ring_place(pack, ring), now):
            self._go(bot, pack.x, pack.y, now)
        if foe is not None:
            self.look = math.atan2(self.foe_y - bot.y, self.foe_x - bot.x)

    def _pressure(self, room, now):
        """How hard one person is pressed: infected striking at once, shots per wave,
        seconds of calm after a wave, and how soon a provoked one strikes back.

        The horde of the cooperative mode grows bolder as the night goes on.
        """
        ease = _strain(self.foe) if self.foe is not None else 1.0
        if room.mode != "zombie_coop":
            return 1, 2, 6 * ease, 5 * ease
        minutes = max(0.0, now - room.started_at) / 60
        return (min(4, 1 + int(minutes / 2)), min(7, 2 + int(minutes)),
                max(3.0, 7 - minutes * .5) * ease, max(3.0, 6 - minutes * .5) * ease)

    def _join_pack(self, bot, now):
        best, best_gap = None, 1500
        for prey_id, pack in self.director.packs.items():
            gap = math.hypot(pack.x - bot.x, pack.y - bot.y)
            if now - pack.seen < 4 and gap < best_gap:
                best, best_gap = prey_id, gap
        return best

    def _ring_place(self, pack, radius):
        """This bot's place on the ring, closer in where a wall takes the room.

        It stays put while that is still about right: a pack prowls in strides
        instead of copying every twitch of its prey.
        """
        if self.place is not None:
            x, y, chosen = self.place
            dx, dy = x - pack.x, y - pack.y
            if (abs(radius - chosen) < 40 and radius * .4 < math.hypot(dx, dy) < radius + 45 and
                    abs(_wrap(math.atan2(dy, dx) - self.slot)) < .35):
                return x, y
        dx, dy = math.cos(self.slot), math.sin(self.slot)
        for reach in (radius, radius * .8, RING * .7, radius * .45):
            x, y = pack.x + dx * reach, pack.y + dy * reach
            if self.nav.fits(x, y):
                break
        else:
            x, y = pack.x, pack.y
        self.place = (x, y, radius)
        return x, y

    def _strike(self, room, bot, now):
        tactic = TACTICS["bug"]
        distance = self.foe_distance
        if distance > tactic.limit + 40 or not self.lane_open:
            self._go(bot, self.foe_x, self.foe_y, now)
        else:
            self._footwork(bot, now, tactic.near, tactic.far, bold=1.4)
        if 230 < distance < 430 and now >= self.next_lunge and self.lane_open:
            self.next_lunge = now + self.rng.uniform(3, 6)
            self._dash(room, bot, (self.foe_x - bot.x) / distance, (self.foe_y - bot.y) / distance, now)

    def _sweep(self, room, bot, now):
        """Comb the map: walk to a post no other infected is heading for."""
        errand = self.errand
        if errand is None or now > self.errand_until or \
                abs(errand[1] - bot.x) + abs(errand[2] - bot.y) < 60:
            rng = self.rng
            taken = [p.brain.errand for p in self.director.alive
                     if p.is_zombie and p is not bot and p.brain is not None and
                     p.brain.director is self.director and p.brain.errand]
            heard = self._listen(room, bot, now)
            if heard is not None:
                spot = heard
            else:
                spot = max(rng.sample(self.nav.posts, min(5, len(self.nav.posts))), key=lambda post: (
                    min((abs(post[0] - other[1]) + abs(post[1] - other[2]) for other in taken),
                        default=900) - .35 * math.hypot(post[0] - bot.x, post[1] - bot.y)))
            self.errand = ("sweep", *spot, None)
            self.errand_until = now + 14
        if not self._go(bot, self.errand[1], self.errand[2], now):
            self.errand = None


def _strain(foe):
    """Ease off a person who keeps losing, try harder against one who dominates.

    Scales reaction time and aim error, and the pauses of a pack of infected.
    """
    if foe.is_bot:
        return 1.0
    return 1 + .1 * max(-4, min(4, foe.deaths - foe.kills))


_SPEEDS: dict = {}


def _shot_speed(weapon_key):
    speed = _SPEEDS.get(weapon_key)
    if speed is None:
        weapon = arena.WEAPONS.get(weapon_key, arena.WEAPONS["pulse"])
        speed = weapon["speed"] * arena.PROJECTILE_SPEED_SCALE
        if weapon["kind"] in arena.MISSILE_KINDS:
            speed *= arena.MISSILE_SPEED_SCALE
        _SPEEDS[weapon_key] = speed
    return speed


# --- entry points used by the arena -------------------------------------------
def recruit(room):
    """Give every bot of a new room a character. Strength and style are dealt apart."""
    crew = [player for player in room.players.values() if player.is_bot]
    rng = random.Random(random.random())
    styles = [PERSONALITIES[index % len(PERSONALITIES)] for index in range(len(crew))]
    skills = [SKILLS[index % len(SKILLS)] for index in range(len(crew))]
    if arena.MODES[room.mode]["teams"] and not arena.MODES[room.mode]["zombies"]:
        skills = [TEAM_SKILLS[index % len(TEAM_SKILLS)] for index in range(len(crew))]
        # One cautious and one bold bot per side, whichever side they land on.
        styles = [(RAIDER, MAGPIE, WARDEN, MARKSMAN)[index % 4] for index in range(len(crew))]
    else:
        rng.shuffle(skills)
        rng.shuffle(styles)
    for bot, traits, skill in zip(crew, styles, skills):
        bot.brain = Brain(bot, INFECTED if bot.is_zombie else traits, skill)
    nav_for(room.map_id)


def drive(room, bot, now):
    """Play one bot for one tick. The only thing the room loop has to call."""
    if room.winner:
        bot.firing = False
        return
    director = room.bot_director
    if director is None or director.round != room.round_number or director.nav.map_id != room.map_id:
        director = room.bot_director = Director(room)
    if director.now != now:
        director.begin(now)
    brain = bot.brain
    if brain is None or (brain.traits is INFECTED) != bot.is_zombie:
        brain = bot.brain = Brain(bot, INFECTED if bot.is_zombie else MAGPIE)
    if brain.director is not director or brain.life != bot.deaths:
        brain.rebirth(director, bot, now)
    # Two overdue bots per tick may exceed the budget, so nobody at the end of the
    # roster is starved in a room where everybody is busy.
    if now >= brain.next_think and (
            director.budget > 0 or (now - brain.next_think > .2 and director.budget > -2)):
        director.budget -= 1
        brain.think(room, bot, now)
    brain.act(bot, now)
