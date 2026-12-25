"""What the bots promise, checked on the production room loop with a fake clock.

Every match is seeded and nothing waits for real time, so a failure replays
exactly. ``Stage.play`` runs ``arena.run_room`` itself; ``Stage.stare`` runs only
the bots' heads, for tests about what they notice and when they shoot.
"""
import asyncio
import heapq
import itertools
import math
import random
from types import SimpleNamespace

import pytest

from backend import arena, bots

MAPS = tuple(arena.MAPS)
WALK = 161                      # px per second with a basic weapon in hand


class _Cut(Exception):
    """Leaves the endless room loop between two ticks."""


class Stage:
    """A room that plays as fast as the machine allows."""

    def __init__(self, patch, mode="normal", map_id="tidal", seed=1, supplies=False):
        random.seed(seed)
        self.now = 1_000.0
        self.patch = patch
        patch.setattr(arena, "time", SimpleNamespace(
            monotonic=lambda: self.now, perf_counter=lambda: 0.0, time=lambda: self.now))

        async def no_network(*_args, **_kwargs):
            return None

        patch.setattr(arena, "broadcast", no_network)
        self.room = arena.Room(code="STAGE", map_id=map_id, mode=mode, started_at=self.now)
        self.nav = bots.nav_for(map_id)
        arena._make_flags(self.room)
        if supplies:
            arena._make_pickups(self.room)
            arena._make_resources(self.room)

    def person(self, x, y, **fields):
        """Somebody human who does nothing unless the test says so."""
        name = f"person-{len(self.room.players)}"
        fields = {"invincible_until": 0, "last_input": math.inf, **fields}
        player = arena.Player(id=name, name=name, x=x, y=y, hue="#fff", **fields)
        self.room.players[name] = player
        return player

    def audience(self):
        """The loop only runs while a person is in the room. This one is out of the game."""
        return self.person(60, 60, dead_until=math.inf)

    def bot(self, x, y, traits=bots.MAGPIE, skill=.5, **fields):
        name = f"bot-{len(self.room.players)}"
        bot = arena.Player(id=name, name=name, x=x, y=y, hue="#fff", is_bot=True,
                           **{"invincible_until": 0, **fields})
        bot.brain = bots.Brain(bot, traits, skill)
        self.room.players[name] = bot
        bots.drive(self.room, bot, self.now)
        return bot

    def pin(self, person):
        """Keep somebody alive and in place, whatever hits them."""
        spot = (person.x, person.y)

        def hold():
            person.x, person.y = spot
            person.hp = 1_000_000
            person.knockback_until = 0
        return hold

    def crew(self):
        arena._populate_bots(self.room)
        return [player for player in self.room.players.values() if player.is_bot]

    def play(self, seconds, until=lambda: False):
        """Run the room loop. ``True`` as soon as ``until()`` holds between two ticks."""
        end = self.now + seconds

        async def sleep(delay):
            if until():
                raise _Cut(True)
            if self.now >= end:
                raise _Cut(False)
            self.now += max(delay, 1e-3)

        self.patch.setattr(arena, "asyncio", SimpleNamespace(sleep=sleep))
        self.patch.setitem(arena.rooms, self.room.code, self.room)
        try:
            asyncio.run(arena.run_room(self.room))
        except _Cut as cut:
            return cut.args[0]
        raise AssertionError("the room loop ended by itself")

    def stare(self, seconds, until=lambda: False):
        """Let the bots look, think and aim while nobody moves and no shot leaves."""
        end = self.now + seconds
        while self.now < end:
            self.now += .05
            for player in tuple(self.room.players.values()):
                if player.is_bot:
                    arena._choose_bot_input(self.room, player, self.now)
            if until():
                return True
        return False


@pytest.fixture
def stage(monkeypatch):
    return lambda **options: Stage(monkeypatch, **options)


def _gap(first, second):
    return math.hypot(first.x - second.x, first.y - second.y)


def _send(bot, x, y):
    """Give a bot one place to walk to and nothing else to do."""
    bot.brain.errand = ("roam", x, y, None)
    bot.brain.errand_until = math.inf
    bot.brain.next_think = 0


def _open_view(map_id, low=250, high=330):
    """Two tiles in the open that see each other and have room around them."""
    nav = bots.nav_for(map_id)
    for first, second in itertools.permutations(nav.floor, 2):
        (ax, ay), (bx, by) = nav.spot[first], nav.spot[second]
        if (low < math.dist((ax, ay), (bx, by)) < high and nav.clear(ax, ay, bx, by) and
                nav.lane(ax, ay, bx, by) and arena.has_line_of_sight(map_id, ax, ay, bx, by) and
                not arena.in_cover(map_id, ax, ay) and not arena.in_cover(map_id, bx, by) and
                len(nav.links[first]) == len(nav.links[second]) == 8):
            return (ax, ay), (bx, by)
    raise AssertionError("no open view on " + map_id)


class Walk:
    """Watches one trip: is the bot dry, does it hang, does it jitter?"""

    def __init__(self, show, bot, x, y):
        self.show, self.bot, self.x, self.y = show, bot, x, y
        self.limit = show.nav.distance(bot.x, bot.y, x, y) / WALK
        self.last = (bot.x, bot.y)
        self.heading = None
        self.ticks = self.hung = self.flips = 0
        self.hops = 0

    def step(self):
        bot, map_id = self.bot, self.show.room.map_id
        assert not arena.collides(map_id, bot.x, bot.y), (map_id, bot.x, bot.y)
        assert not arena.in_water(map_id, bot.x, bot.y, 15), (map_id, bot.x, bot.y)
        dx, dy = bot.x - self.last[0], bot.y - self.last[1]
        moved = math.hypot(dx, dy)
        self.last = (bot.x, bot.y)
        self.ticks += 1
        if moved > 160:
            self.hops += 1
            self.heading = None
        elif moved < 2:
            self.hung += 1
        else:
            heading = math.atan2(dy, dx)
            if self.heading is not None and math.cos(heading - self.heading) < -.17:
                self.flips += 1
            self.heading = heading
        return math.hypot(bot.x - self.x, bot.y - self.y) < 60

    def go(self, spare):
        _send(self.bot, self.x, self.y)
        arrived = self.show.play(self.limit * 1.15 + spare, self.step)
        where = (self.show.room.map_id, (self.x, self.y), (self.bot.x, self.bot.y))
        assert arrived, ("never arrived", where)
        return where


# --- finding the way -----------------------------------------------------------
@pytest.mark.parametrize("map_id", MAPS)
def test_bot_walks_across_the_whole_map(stage, map_id):
    show = stage(map_id=map_id)
    show.audience()
    spots = [show.nav.spot[node] for node in show.nav.floor]
    corners = [min(spots, key=lambda spot: math.dist(spot, corner)) for corner in
               ((0, 0), (arena.WIDTH, arena.HEIGHT), (arena.WIDTH, 0), (0, arena.HEIGHT), (0, 0))]
    bot = show.bot(*corners[0])
    for corner in corners[1:]:
        walk = Walk(show, bot, *corner)
        where = walk.go(spare=2)
        assert walk.hung <= walk.ticks * .03 + 2, ("hangs", walk.hung, walk.ticks, where)
        assert walk.flips <= 1, ("jitters", walk.flips, where)


@pytest.mark.parametrize("map_id", MAPS)
def test_bot_gets_away_from_walls_and_around_corners(stage, map_id):
    """Trips that start pressed against a wall with the goal behind that wall."""
    show = stage(map_id=map_id)
    show.audience()
    nav, rng = show.nav, random.Random(4)
    gates = arena.MAPS[map_id]["portals"]
    bot = show.bot(*nav.spot[nav.floor[0]])
    trips = 0
    while trips < 14:
        x, y = rng.uniform(40, arena.WIDTH - 40), rng.uniform(40, arena.HEIGHT - 40)
        goal = nav.spot[rng.choice(nav.floor)]
        hugging = nav.roomy[int(y // bots.CELL) * bots.GRID_W + int(x // bots.CELL)]
        if (not hugging or arena.collides(map_id, x, y) or not 200 < math.dist((x, y), goal) < 600 or
                any(math.dist((x, y), (gate["x"], gate["y"])) < 90 for gate in gates) or
                arena.has_line_of_sight(map_id, x, y, *goal)):
            continue
        trips += 1
        bot.x, bot.y = x, y
        walk = Walk(show, bot, *goal)
        where = walk.go(spare=2)
        assert walk.hung <= walk.ticks * .08 + 3, ("hangs", walk.hung, walk.ticks, (x, y), where)


@pytest.mark.parametrize("map_id", MAPS)
def test_bot_reaches_the_other_bank_dry(stage, map_id):
    """Straight ahead is the river: only a bridge or a portal leads across."""
    show = stage(map_id=map_id)
    show.audience()
    nav = show.nav

    def wet(first, second):
        return any(arena.in_water(map_id, first[0] + (second[0] - first[0]) * step / 20,
                                  first[1] + (second[1] - first[1]) * step / 20)
                   for step in range(1, 20))

    banks = [(nav.distance(*nav.spot[a], *nav.spot[b], gates=False), nav.spot[a], nav.spot[b])
             for a, b in itertools.combinations(nav.floor, 2)
             if math.dist(nav.spot[a], nav.spot[b]) < 420 and wet(nav.spot[a], nav.spot[b])]
    for _, start, goal in sorted(banks)[::-(len(banks) // 6)]:
        bot = show.bot(*start)
        Walk(show, bot, *goal).go(spare=2)      # asserts dry ground on every tick
        del show.room.players[bot.id]


@pytest.mark.parametrize("map_id", MAPS)
def test_portals_are_used_when_they_are_worth_it(stage, map_id):
    show = stage(map_id=map_id)
    show.audience()
    nav = show.nav
    saving, start, goal = max(
        (nav.distance(*nav.spot[a], *nav.spot[b], gates=False) - nav.distance(*nav.spot[a], *nav.spot[b]),
         nav.spot[a], nav.spot[b]) for a, b in itertools.product(nav.floor[::7], nav.floor[::5]))
    assert saving > 300
    walk = Walk(show, show.bot(*start), *goal)
    walk.go(spare=2)
    assert walk.hops == 1


@pytest.mark.parametrize("map_id", MAPS)
def test_routes_are_the_shortest_ones(map_id):
    """The bucket search against a textbook Dijkstra that walks forward instead."""
    nav, rng = bots.nav_for(map_id), random.Random(5)

    def shortest(start, goal, gates):
        cost, queue = {start: 0}, [(0, start)]
        while queue:
            paid, node = heapq.heappop(queue)
            if node == goal:
                return paid
            if paid > cost[node]:
                continue
            for other, step in nav.links[node]:
                if other in nav.twin and other != goal:
                    if not gates:
                        continue
                    other, step = nav.twin[other], step + bots.GATE_COST
                if paid + step < cost.get(other, 1e9):
                    cost[other] = paid + step
                    heapq.heappush(queue, (paid + step, other))
        return bots.FAR

    for _ in range(40):
        start, goal = rng.sample(nav.floor, 2)
        for gates in (True, False):
            cost, hop = nav.route(goal, gates)
            assert cost[start] == shortest(start, goal, gates), (start, goal, gates)
            assert cost[start] < bots.FAR, "every walkable tile can be reached"
            assert hop[goal] == -1


@pytest.mark.parametrize("map_id", MAPS)
def test_quick_wall_check_never_hides_a_visible_enemy(map_id):
    nav, rng = bots.nav_for(map_id), random.Random(6)
    blocked = caught = 0
    for _ in range(4000):
        x, y = rng.uniform(40, arena.WIDTH - 40), rng.uniform(40, arena.HEIGHT - 40)
        other_x = min(arena.WIDTH - 40, max(40, x + rng.uniform(-bots.SIGHT_X, bots.SIGHT_X)))
        other_y = min(arena.HEIGHT - 40, max(40, y + rng.uniform(-bots.SIGHT_Y, bots.SIGHT_Y)))
        sees = arena.has_line_of_sight(map_id, x, y, other_x, other_y)
        walled = nav.walled(x, y, other_x, other_y)
        assert not (sees and walled), (x, y, other_x, other_y)
        blocked += not sees
        caught += walled
    assert caught > blocked * .8        # otherwise it would not save any time


# --- noticing people --------------------------------------------------------------
def _grass_with_a_view(map_id):
    """A spot in the grass and an open one that would see it if grass did not hide."""
    nav = bots.nav_for(map_id)
    for x, y in nav.grass:
        for turn in range(16):
            out_x = x + math.cos(turn * math.pi / 8) * 260
            out_y = y + math.sin(turn * math.pi / 8) * 260
            if (nav.fits(out_x, out_y) and not arena.in_cover(map_id, out_x, out_y) and
                    not arena.collides(map_id, x, y) and nav.lane(out_x, out_y, x, y) and
                    arena.has_line_of_sight(map_id, out_x, out_y, x, y)):
                return (x, y), (out_x, out_y)
    raise AssertionError("no grass with a view on " + map_id)


@pytest.mark.parametrize("map_id", MAPS)
def test_bot_cannot_see_through_grass(stage, map_id):
    show = stage(map_id=map_id)
    grass, outside = _grass_with_a_view(map_id)
    person = show.person(*grass)
    bot = show.bot(*outside, traits=bots.RAIDER, skill=1.0)

    assert not show.stare(5, until=lambda: bot.brain.foe is not None or bot.firing)

    person.cover_exposed_until = show.now + 4       # a shot from the grass gives them away
    assert show.stare(1, until=lambda: bot.brain.foe is person)
    assert show.stare(2, until=lambda: bot.firing)

    person.cover_exposed_until = 0                  # hidden again: it may not keep shooting
    show.stare(.5)
    assert not show.stare(4, until=lambda: bot.brain.foe is not None or bot.firing)


@pytest.mark.parametrize("mode,map_id", [("normal", "tidal"), ("team_dm", "ember"),
                                         ("ctf", "glass"), ("zombie_coop", "tidal")])
def test_every_target_in_a_match_is_an_enemy_in_plain_sight(stage, monkeypatch, mode, map_id):
    show = stage(mode=mode, map_id=map_id, supplies=True, seed=2)
    show.person(*arena.safe_spawn(map_id), hp=100_000)
    crew = show.crew()
    looks = []
    think = bots.Brain.think

    def checked(brain, room, bot, now):
        think(brain, room, bot, now)
        foe = brain.foe
        if foe is None:
            return
        looks.append(foe.is_bot)
        assert foe.dead_until <= now and foe.invincible_until <= now
        assert abs(foe.x - bot.x) <= bots.SIGHT_X and abs(foe.y - bot.y) <= bots.SIGHT_Y
        assert arena._pair_visibility(bot, foe, map_id, now)
        assert arena.has_line_of_sight(map_id, bot.x, bot.y, foe.x, foe.y)
        if arena.MODES[mode]["teams"]:
            assert foe.team != bot.team

    monkeypatch.setattr(bots.Brain, "think", checked)
    show.play(45)

    assert len(looks) > 100
    # Bots fight each other as well, except for the infected: they hunt people.
    assert any(looks) == (mode != "zombie_coop")
    for bot in crew:
        assert (bot.level, bot.xp, bot.stat_points) == (1, 0, 0)
    assert show.room.projectiles or any(bot.last_shot > 0 for bot in crew)


def _first_shot(stage, skill, seed):
    """Seconds until a bot fires at somebody who just appeared, and how far off it aims."""
    show = stage(seed=seed)
    here, there = _open_view("tidal")
    bot = show.bot(*here, skill=skill)
    show.stare(1)
    person = show.person(*there)
    appeared = show.now
    assert show.stare(8, until=lambda: bot.firing)
    aim = math.atan2(bot.aim_y - bot.y, bot.aim_x - bot.x)
    wanted = math.atan2(person.y - bot.y, person.x - bot.x)
    return show.now - appeared, abs(math.remainder(aim - wanted, math.tau)), bot.brain.reaction


def test_bots_need_time_to_react_and_do_not_aim_perfectly(stage):
    weak = [_first_shot(stage, .1, seed) for seed in range(12)]
    strong = [_first_shot(stage, .65, seed) for seed in range(12)]
    for delay, _, reaction in weak + strong:
        assert delay > reaction * .7
    average = [[sum(row[column] for row in rows) / len(rows) for column in (0, 1)]
               for rows in (weak, strong)]
    (weak_delay, weak_error), (strong_delay, strong_error) = average
    assert weak_delay > .7 and strong_delay > .35
    assert weak_delay > strong_delay + .2
    assert weak_error > strong_error > .01


def test_better_bots_lead_a_running_target(stage):
    def lead(skill):
        """Mean aim offset toward where the target runs, in px at its distance."""
        show = stage(seed=3)
        here, there = _open_view("tidal")
        bot = show.bot(*here, skill=skill)
        person = show.person(*there)
        ahead = math.atan2(there[1] - here[1], there[0] - here[0]) + math.pi / 2
        offsets = []

        def run():
            # Back and forth across the line of fire, 90 px each way.
            way = 1 if show.now % 1.2 < .6 else -1
            person.x += math.cos(ahead) * way * WALK * .05
            person.y += math.sin(ahead) * way * WALK * .05
            if bot.brain.foe is person and show.now % .6 > .4:
                angle = math.atan2(bot.aim_y - bot.y, bot.aim_x - bot.x)
                truth = math.atan2(person.y - bot.y, person.x - bot.x)
                offsets.append(math.remainder(angle - truth, math.tau) * _gap(bot, person) * way)

        bot.brain.wobble = 0
        show.stare(12, until=run)
        return sum(offsets) / len(offsets)

    assert lead(1.0) > lead(0.0) + 20


def test_bot_leaves_people_alone_while_they_are_protected(stage):
    show = stage()
    here, there = _open_view("tidal")
    bot = show.bot(*here, traits=bots.RAIDER, skill=1.0)
    person = show.person(*there, invincible_until=show.now + 3)
    assert not show.stare(2.9, until=lambda: bot.firing or bot.brain.foe is not None)
    assert show.stare(3, until=lambda: bot.firing and bot.brain.foe is person)


# --- fighting ------------------------------------------------------------------
def test_bot_keeps_moving_and_holds_its_distance_in_a_fight(stage):
    show = stage(seed=4)
    here, there = _open_view("tidal")
    person = show.person(*here)
    hold = show.pin(person)
    bot = show.bot(*there, skill=.65)
    gaps, spots = [], set()

    def watch():
        if person.hp < 1_000_000:
            hits.append(show.now)
        hold()
        if bot.brain.mood == "fight":
            gaps.append(_gap(bot, person))
            spots.add((int(bot.x // 25), int(bot.y // 25)))

    hits = []
    show.play(20, watch)
    assert len(gaps) > 200
    tactic = bots.TACTICS["pulse"]
    near = sum(tactic.near * .6 < gap < tactic.far * 1.4 for gap in gaps)
    assert near > len(gaps) * .85
    assert len(spots) > 20                          # circles instead of standing still
    assert len(hits) > 5


def test_bot_steps_out_of_the_way_of_a_shot(stage):
    def dodges(reflex):
        show = stage()
        here, there = _open_view("tidal")
        person = show.person(*there, firing=True)
        bot = show.bot(*here)
        bot.brain.reflex = reflex
        person.aim_x, person.aim_y = bot.x, bot.y
        arena._spawn_projectile(show.room, person, show.now)
        shot, = show.room.projectiles
        shot["age"] = .3                            # in the air long enough to be noticed
        if not show.stare(.6, until=lambda: show.now < bot.brain.dodge_until):
            return False
        speed = math.hypot(shot["vx"], shot["vy"])
        forward = (bot.brain.dodge_x * shot["vx"] + bot.brain.dodge_y * shot["vy"]) / speed
        assert abs(forward) < .1                    # sideways, not along the shot
        return True

    assert dodges(1.0)
    assert not dodges(0.0)


def test_bot_uses_its_abilities_under_the_rules_people_have(stage):
    show = stage()
    here, there = _open_view("tidal")
    bot = show.bot(*here, skill=1.0, hp=60, energy=50)
    show.stare(.5)
    assert bot.hp == 82 and bot.energy == 30        # calm and hurt: repairs itself
    show.stare(3)
    assert bot.hp == 82                             # and waits for the cooldown

    show = stage()
    raider = show.bot(*here, traits=bots.RAIDER, skill=1.0, hp=70, energy=50)
    person = show.person(*there)
    show.stare(1.5)
    arena._hurt(show.room, person, raider, 10, show.now)
    assert show.stare(.6, until=lambda: raider.shield_until > show.now)
    assert raider.energy == pytest.approx(50 - arena.ABILITY_ENERGY_COSTS["shield"])

    show = stage()
    broke = show.bot(*here, skill=1.0, hp=40, energy=5)
    show.stare(3)
    assert broke.hp == 40                           # nothing is free


@pytest.mark.parametrize("seed", range(3))
def test_wounded_bot_breaks_off_and_fetches_a_medkit(stage, seed):
    show = stage(seed=seed, supplies=True)
    nav, room = show.nav, show.room
    medkit = next(item for item in room.resources if item["kind"] == "health")
    # The enemy stands on the far side, so that running for the medkit is an escape.
    for a, b in itertools.permutations(nav.floor, 2):
        here, there = nav.spot[a], nav.spot[b]
        if (400 < nav.distance(*here, medkit["x"], medkit["y"]) < 700 and
                200 < math.dist(here, there) < 300 and nav.lane(*here, *there) and
                arena.has_line_of_sight("tidal", *here, *there) and
                not arena.in_cover("tidal", *here) and not arena.in_cover("tidal", *there) and
                math.dist(there, (medkit["x"], medkit["y"])) >
                math.dist(here, (medkit["x"], medkit["y"])) + 200):
            break
    else:
        raise AssertionError("no such place")
    person = show.person(*there)
    bot = show.bot(*here, traits=bots.WARDEN, skill=1.0, hp=30, energy=0)
    bot.brain.steady_until = 0
    moods = set()
    assert show.play(15, until=lambda: moods.add(bot.brain.mood) or bot.hp > 60)
    assert "flee" in moods
    assert medkit["respawn_at"] > show.now
    assert _gap(bot, person) > 400

    show = stage(seed=seed, supplies=True)
    show.person(*there, hp=100_000)
    healthy = show.bot(*here, traits=bots.WARDEN, skill=1.0)
    moods = set()
    show.play(6, until=lambda: moods.add(healthy.brain.mood))
    assert "fight" in moods and "flee" not in moods


def test_bot_searches_where_it_lost_somebody_and_then_gives_up(stage):
    show = stage(seed=5)
    here, there = _open_view("tidal")
    show.audience()
    person = show.person(*there)
    bot = show.bot(*here, traits=bots.RAIDER, skill=.65)
    assert show.play(3, until=lambda: bot.brain.foe is person)
    last_seen = (person.x, person.y)
    person.dead_until = math.inf                    # gone, and nobody told the bot where
    assert show.play(5, until=lambda: bot.brain.mood == "hunt" and
                     math.dist((bot.x, bot.y), last_seen) < 90)
    assert show.play(bot.brain.traits.chase, until=lambda: bot.brain.lost is None)


# --- supplies ------------------------------------------------------------------
def test_bots_start_with_what_people_start_with():
    person = arena.Player(id="p", name="p", x=500, y=500, hue="#fff")
    bot = arena.Player(id="b", name="b", x=500, y=500, hue="#fff", is_bot=True)
    for _ in range(2):
        for field in ("weapon", "owned_weapons", "ammo", "hp", "armor", "energy"):
            assert getattr(bot, field) == getattr(person, field), field
        for player in (person, bot):                # and again after a death
            player.owned_weapons.add("rotary")
            player.weapon = "rotary"
            arena._reset_player_loadout(player)


@pytest.mark.parametrize("map_id", MAPS)
def test_bot_collects_weapons_and_uses_them(stage, map_id):
    show = stage(map_id=map_id, supplies=True)
    show.audience()
    start = show.nav.spot[show.nav.anchor(arena.WIDTH / 2, arena.HEIGHT / 2)]
    bot = show.bot(*start, traits=bots.MAGPIE)
    assert bot.owned_weapons == {"pulse"}
    assert show.play(45, until=lambda: len(bot.owned_weapons) >= 3)
    show.play(1.5)
    assert bot.weapon != "pulse"
    ammo = bot.ammo[bot.weapon]
    assert ammo["mag"] >= 0 and ammo["reserve"] >= 0        # -1 would be endless
    taken = [item for item in show.room.pickups if item["respawn_at"] > show.now]
    assert len(taken) >= 2                                  # gone for everybody else, too
    assert "healing_wave" not in bot.owned_weapons


@pytest.mark.parametrize("map_id", MAPS)
def test_a_route_goes_through_a_portal_once_at_most(map_id):
    """In and straight out again looks short on paper, but the portal has to recharge."""
    nav = bots.nav_for(map_id)
    jumps = 0
    for goal in nav.floor:
        cost, hop = nav.route(goal)
        walk = nav.route(goal, gates=False)[0]
        for node in nav.floor:
            assert cost[node] <= walk[node]
            if hop[node] in nav.twin:
                jumps += 1
                step = dict(nav.links[node])[hop[node]]
                assert cost[node] == step + bots.GATE_COST + walk[nav.twin[hop[node]]]
    assert jumps                                            # they are still worth using


@pytest.mark.parametrize("map_id", MAPS)
def test_every_supply_point_can_be_fetched(stage, map_id):
    show = stage(map_id=map_id, supplies=True)
    show.audience()
    nav = show.nav
    for item in (*show.room.pickups, *show.room.resources):
        place = item["x"], item["y"]
        if not bots.usable(item.get("weapon", "pulse")):
            continue
        start = max((spot for spot in map(nav.spot.__getitem__, nav.floor)
                     if math.dist(spot, place) < 420), key=lambda spot: nav.distance(*spot, *place))
        bot = show.bot(*start, hp=40, energy=0)
        bot.brain._claim(item, bot, show.now)
        bot.brain.next_think = 0
        limit = nav.distance(*start, *place) / WALK * 1.15 + 1.5
        assert show.play(limit, until=lambda: item["respawn_at"] > show.now), (map_id, item, start)
        del show.room.players[bot.id]


# --- capture the flag ------------------------------------------------------------
@pytest.mark.parametrize("map_id", MAPS)
def test_bot_captures_the_flag(stage, map_id):
    show = stage(mode="ctf", map_id=map_id)
    show.audience()
    flags = show.room.flags
    base = flags["1"]["home_x"], flags["1"]["home_y"]
    bot = show.bot(*show.nav.spot[show.nav.anchor(*base)], traits=bots.RAIDER, team=1)
    bot.brain.raid_at = show.now
    assert show.play(60, until=lambda: flags["0"]["carrier"] == bot.id)
    assert show.play(60, until=lambda: bot.captures == 1)
    assert show.room.team_scores == {"0": 0, "1": 1}


def test_bots_defend_their_flag(stage):
    show = stage(mode="ctf")
    own = show.room.flags["1"]
    base = own["home_x"], own["home_y"]
    home = show.nav.spot[show.nav.anchor(*base)]
    show.audience()
    guard = show.bot(*home, traits=bots.WARDEN, team=1)
    raider = show.bot(*home, traits=bots.RAIDER, team=1)
    raider.brain.raid_at = show.now
    guard_walk = Walk(show, guard, *base)
    farthest = []

    def watch():
        guard_walk.step()
        farthest.append(math.dist((guard.x, guard.y), base))
        return raider.captures

    assert show.play(90, until=watch)
    assert max(farthest) < 500                      # one stays home while the other raids
    assert guard_walk.flips < len(farthest) / 20    # and does not dance around its post

    # Lying in the field, our flag goes home as soon as a team mate touches it.
    spot = next(show.nav.spot[node] for node in show.nav.floor
                if 500 < math.dist(show.nav.spot[node], base) < 700)
    own.update(x=spot[0], y=spot[1], return_at=show.now + 1000)
    assert show.play(25, until=lambda: (own["x"], own["y"]) == base)

    # Carried away by somebody, it is chased.
    thief = show.person(*show.nav.spot[show.nav.anchor(1500, 1000)], hp=100_000, carried_flag=1)
    own["carrier"] = thief.id
    assert show.play(30, until=lambda: min(_gap(guard, thief), _gap(raider, thief)) < 330)


@pytest.mark.parametrize("map_id", MAPS)
def test_bots_keep_playing_capture_the_flag_on_every_map(stage, map_id):
    show = stage(mode="ctf", map_id=map_id, supplies=True, seed=7)
    show.audience()
    crew = show.crew()
    walked = dict.fromkeys((bot.id for bot in crew), 0.0)
    last = {}

    def watch():
        for bot in crew:
            if bot.id in last and bot.dead_until <= show.now:
                step = math.dist(last[bot.id], (bot.x, bot.y))
                walked[bot.id] += step if step < 160 else 0
            last[bot.id] = (bot.x, bot.y)

    show.play(40, watch)
    assert min(walked.values()) > 40 * WALK * .4, walked


# --- infected --------------------------------------------------------------------
def test_infected_surround_their_prey_and_take_turns(stage):
    show = stage(mode="zombie_coop", seed=3)
    middle = min((node for node in show.nav.floor if len(show.nav.links[node]) == 8),
                 key=lambda node: math.dist(show.nav.spot[node], (1500, 1000)))
    person = show.person(*show.nav.spot[middle])
    assert not arena.in_cover("tidal", person.x, person.y)
    hold = show.pin(person)
    crew = show.crew()
    assert len(crew) == 18
    show.play(20, hold)
    directions, gaps, shots = [], [], {}

    def watch():
        hold()
        directions.append(len({int((math.atan2(bot.y - person.y, bot.x - person.x) + math.pi) /
                                   math.tau * 6) % 6
                               for bot in crew if _gap(bot, person) < 450}))
        gaps.extend(_gap(bot, person) for bot in crew)
        for shot in show.room.projectiles:
            shots[shot["id"]] = shot["owner"]

    show.play(30, watch)
    assert sum(directions) / len(directions) > 4.5  # of six ways to run
    in_ring = sum(200 < gap < 420 for gap in gaps)
    assert in_ring > len(gaps) * .8                 # around the prey, not on top of it
    assert 4 <= len(shots) <= 16                    # pressure, but not a firing squad
    assert len(set(shots.values())) >= 3            # and not always the same one


@pytest.mark.parametrize("map_id", MAPS)
def test_nobody_is_sent_across_a_ring_that_is_already_closed(map_id):
    """Also next to walls and the edge of the map, where the ring is only an arc."""
    nav = bots.nav_for(map_id)
    for x, y in itertools.product(range(50, arena.WIDTH, 50), range(50, arena.HEIGHT, 50)):
        if not nav.fits(x, y):
            continue
        pack = bots.Pack()
        pack.x, pack.y = x, y
        crew = [SimpleNamespace(id=index, x=x + math.cos(index), y=y + math.sin(index),
                                brain=SimpleNamespace(slot=0.0)) for index in range(6)]
        pack.form(crew, nav, 0)
        before = [bot.brain.slot for bot in crew]
        assert len(set(before)) == len(crew), (x, y)
        for bot in crew:                            # everybody walks to its place
            bot.x = x + math.cos(bot.brain.slot) * bots.RING
            bot.y = y + math.sin(bot.brain.slot) * bots.RING
        pack.form(crew, nav, 0)
        for bot, slot in zip(crew, before):
            assert abs(math.remainder(bot.brain.slot - slot, math.tau)) < 1.1, (x, y)


@pytest.mark.parametrize("mode", ["zombie_dm", "zombie_coop"])
def test_infected_bots_stay_infected_after_a_new_round(stage, mode):
    show = stage(mode=mode, supplies=True)
    show.person(1500, 1000, hp=100_000)
    crew = show.crew()
    show.play(2)
    arena._reset_round(show.room, "glass", show.now)
    show.play(8)
    for bot in crew:
        assert bot.is_zombie and bot.brain.traits is bots.INFECTED
        assert bot.weapon == "bug" and bot.owned_weapons == {"bug"}
        assert bot.brain.nav is bots.nav_for("glass")


# --- the room --------------------------------------------------------------------
def test_bots_of_one_room_differ(stage):
    show = stage()
    show.audience()
    brains = [bot.brain for bot in show.crew()]
    assert len({brain.traits.name for brain in brains}) == 4
    assert len({brain.skill for brain in brains}) == 4

    show = stage(mode="team_dm")
    show.audience()
    crew = show.crew()
    for team in (0, 1):
        nerves = sorted(bot.brain.traits.nerve for bot in crew if bot.team == team)
        assert nerves[0] < .3 < nerves[-1]          # somebody bold, somebody careful


@pytest.mark.parametrize("people,most", [(1, 5), (8, 3)])
def test_thinking_is_spread_over_the_ticks(stage, monkeypatch, people, most):
    show = stage(mode="zombie_coop")
    for _ in range(people):
        show.person(*arena.safe_spawn("tidal", show.room.players.values()), hp=1_000_000)
    crew = show.crew()
    thoughts = {bot.id: [show.now] for bot in crew}
    think = bots.Brain.think

    def counted(brain, room, bot, now):
        thoughts[bot.id].append(now)
        think(brain, room, bot, now)

    monkeypatch.setattr(bots.Brain, "think", counted)
    show.play(10)
    moments = sorted(moment for times in thoughts.values() for moment in times[1:])
    assert max(len(tuple(group)) for _, group in itertools.groupby(moments)) <= most
    assert max(later - earlier for times in thoughts.values()
               for earlier, later in zip(times, times[1:])) < .7


def test_a_bot_without_a_character_still_plays(stage):
    """``broadcast`` drops a lone MITE-07 into a room that has no bots."""
    show = stage(supplies=True)
    show.audience()
    x, y = show.nav.spot[show.nav.floor[40]]
    bot = arena.Player(id="stray", name="MITE-07", x=x, y=y, hue="#fff", is_bot=True)
    show.room.players[bot.id] = bot
    show.play(5)
    assert bot.brain is not None
    assert math.dist((x, y), (bot.x, bot.y)) > 100
