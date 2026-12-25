"""The HTTP fallback, for pilots whose network does not let WebSockets through."""
import asyncio
import json

import pytest

from backend import arena


JOIN = {"type": "join", "name": "Pilot", "map": "tidal", "mode": "duel"}


@pytest.fixture(autouse=True)
def _leave_nothing_behind():
    yield
    for shared in (arena.rooms, arena.reconnect_sessions, arena.TRANSPORT_SESSIONS,
                   arena.lobby_sockets, arena.lobby_messages):
        shared.clear()


class Page:
    """What a browser does on the fallback: open, upload, and read the stream."""

    def __init__(self, kind="arena"):
        self.kind, self.messages, self.told_it_ended = kind, [], False

    async def open(self):
        self.sid = (await arena.transport_connect({"kind": self.kind}))["sid"]
        self.reading = asyncio.create_task(self._read())
        return self

    async def _read(self):
        stream = await arena.transport_stream(self.sid)
        async for chunk in stream.body_iterator:
            for line in chunk.splitlines():
                if line.startswith("data: "):
                    self.messages.append(json.loads(line[6:]))
                elif line == ": closed":
                    self.told_it_ended = True

    async def send(self, *messages, **more):
        return await arena.transport_send({"sid": self.sid, "messages": list(messages), **more})

    async def hear(self, kind):
        async def wait():
            while True:
                for message in self.messages:
                    if message["type"] == kind:
                        return message
                await asyncio.sleep(.01)
        return await asyncio.wait_for(wait(), 5)

    async def end(self):
        await asyncio.wait_for(self.reading, 5)
        return self.told_it_ended


@pytest.mark.parametrize("last_words, may_return", [([{"type": "leave"}], False), ([], True)])
def test_a_pilot_who_says_goodbye_over_http_frees_the_place_at_once(last_words, may_return):
    async def play():
        first, rival = await Page().open(), await Page().open()
        await first.send(JOIN)
        welcome = await first.hear("welcome")
        await rival.send({**JOIN, "name": "Rival", "room": welcome["room"]})
        await rival.hear("welcome")

        await first.send(*last_words, close=True)
        assert await first.end()
        pilots = arena.rooms[welcome["room"]].players.values()
        assert [pilot.name for pilot in pilots] == ["Rival"]
        # Whoever only lost the page may come back, whoever left may not.
        assert (welcome["resume_token"] in arena.reconnect_sessions) is may_return
    asyncio.run(play())


def test_a_refused_pilot_hears_the_reason_before_the_connection_ends():
    async def play():
        page = await Page().open()
        await page.send({**JOIN, "room": "NOROOM"})
        assert await page.end()
        assert [message["code"] for message in page.messages] == ["room_missing"]
        # A page that cannot stream asks again and again, and may ask too late.
        answer = await arena.transport_tick({"sid": page.sid, "cursor": 0})
        assert answer["closed"]
        assert json.loads(answer["messages"][0])["code"] == "room_missing"
    asyncio.run(play())


def test_a_lobby_page_that_went_silent_is_told_that_its_connection_ended(monkeypatch):
    monkeypatch.setattr(arena, "HTTP_SILENCE_SECONDS", .2)

    async def play():
        page = await Page("lobby").open()
        assert await page.end()
        assert (await page.send({"type": "chat", "content": "anyone here?"}))["closed"]
        assert not arena.lobby_sockets
    asyncio.run(play())


def test_a_quiet_lobby_page_that_reports_in_can_still_chat(monkeypatch):
    monkeypatch.setattr(arena, "HTTP_SILENCE_SECONDS", 1)

    async def play():
        page = await Page("lobby").open()
        for _ in range(6):
            await asyncio.sleep(.25)
            assert (await page.send({"type": "ping"}))["ok"]
        await page.send({"type": "chat", "name": "Quiet", "content": "still here"})
        assert (await page.hear("chat"))["message"]["content"] == "still here"
        assert not page.told_it_ended
    asyncio.run(play())


def test_news_that_arrives_while_the_stream_is_written_still_reaches_the_page():
    async def play():
        session = arena.TRANSPORT_SESSIONS["slow"] = arena._HttpSession("slow")
        session.push('{"type": "chat", "message": 1}')
        heard = []
        async for chunk in (await arena.transport_stream("slow")).body_iterator:
            if chunk.startswith("data: "):
                heard.append(json.loads(chunk[6:])["message"])
                if heard == [1]:
                    session.push('{"type": "chat", "message": 2}')
                    session.shutdown()
        assert heard == [1, 2]
    asyncio.run(play())
