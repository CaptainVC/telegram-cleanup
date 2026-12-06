"""Run the cleanup review from a private Telegram bot chat."""

import asyncio
import logging
import os
import secrets
import time
import unicodedata
from dataclasses import dataclass

from telethon import TelegramClient, events
from telethon.errors import FloodWaitError, RPCError
from telethon.sessions import MemorySession
from telethon.tl.functions.channels import LeaveChannelRequest
from telethon.tl.functions.messages import DeleteChatUserRequest
from telethon.tl.types import Channel, Chat, InputUserSelf

from tg_cleanup import compute_score, get_client, load_env

PAGE_SIZE = 10
SCAN_LIMIT = 2000
REVIEW_SECONDS = 15 * 60
HELP = (
    "/scan — find and rank trading-related chats\n"
    "/review PAGE — see another page of matches\n"
    "/leave CODE NUMBER [NUMBER …] — confirm leaving the listed chats\n"
    "/cancel — discard the current review\n\n"
    "Matches are based on keywords in titles and usernames."
)


@dataclass
class Candidate:
    entity: Channel | Chat
    title: str
    score: int
    reasons: list[str]


@dataclass
class Review:
    code: str
    expires_at: float
    candidates: list[Candidate]

    def page(self, number):
        start = (number - 1) * PAGE_SIZE
        pages = (len(self.candidates) + PAGE_SIZE - 1) // PAGE_SIZE
        if not 1 <= number <= pages:
            return f"Choose a page from 1 to {pages}."

        lines = [f"Trading keyword matches · page {number}/{pages}"]
        for index, item in enumerate(self.candidates[start:start + PAGE_SIZE], start + 1):
            lines.append(f"{index}. {item.title} [{item.score}] · {', '.join(item.reasons)[:100]}")
        if number < pages:
            lines.append(f"\nNext page: /review {number + 1}")
        lines.append(f"\nTo confirm leaving your chosen chat numbers: /leave {self.code} NUMBER [NUMBER …]")
        return "\n".join(lines)


class CleanupBot:
    def __init__(self, user, owner_id):
        self.user = user
        self.owner_id = owner_id
        self.review: Review | None = None
        self.lock = asyncio.Lock()

    async def handle(self, event):
        if not event.is_private or event.sender_id != self.owner_id:
            return
        parts = event.raw_text.split()
        if not parts or not parts[0].startswith("/"):
            return
        command, *args = parts
        if self.lock.locked():
            await event.respond("A cleanup command is running. Try again when it finishes.", parse_mode=None)
            return

        async with self.lock:
            try:
                reply = await self.command(command, args)
            except FloodWaitError as error:
                reply = f"Telegram asked you to wait {error.seconds} seconds before retrying."
            except (RPCError, OSError) as error:
                reply = f"Telegram request failed ({type(error).__name__}). Try /scan again."
            await event.respond(reply, parse_mode=None, link_preview=False)

    async def command(self, command, args):
        if command in ("/start", "/help"):
            return HELP
        if command == "/cancel":
            self.review = None
            return "Review cleared."
        if command == "/scan":
            return await self.scan()
        if command not in ("/review", "/leave"):
            return HELP

        review = self.review
        if review is None or time.monotonic() >= review.expires_at:
            self.review = None
            return "Run /scan to start a fresh review."
        if command == "/review":
            if len(args) != 1 or not is_number(args[0]):
                return "Usage: /review PAGE"
            return review.page(int(args[0]))
        if len(args) < 2 or args[0] != review.code or not all(map(is_number, args[1:])):
            return f"Confirm using /leave {review.code} NUMBER [NUMBER …]"
        numbers = list(dict.fromkeys(int(value) for value in args[1:]))
        if len(numbers) > PAGE_SIZE or any(not 1 <= n <= len(review.candidates) for n in numbers):
            return f"Choose up to {PAGE_SIZE} valid chat numbers from the review."
        self.review = None
        return await self.leave([review.candidates[n - 1] for n in numbers])

    async def scan(self):
        self.review = None
        candidates = []
        async for dialog in self.user.iter_dialogs(limit=SCAN_LIMIT, ignore_migrated=True):
            entity = dialog.entity
            if not isinstance(entity, (Channel, Chat)) or entity.left or entity.creator:
                continue
            if isinstance(entity, Chat) and entity.deactivated:
                continue
            title = dialog.title or "Unknown"
            username = getattr(entity, "username", None) or ""
            score, reasons = compute_score(title, username)
            if score > 0:
                label = " ".join(title.split())
                label = "".join(char for char in label if unicodedata.category(char) != "Cf")[:100]
                label = label or "Unknown"
                if username:
                    label += f" (@{username[:40]})"
                candidates.append(Candidate(entity, label, score, reasons))
        if not candidates:
            return f"No keyword matches in up to {SCAN_LIMIT} dialogs."
        candidates.sort(key=lambda item: item.score, reverse=True)
        self.review = Review(secrets.token_hex(4), time.monotonic() + REVIEW_SECONDS, candidates)
        return self.review.page(1)

    async def leave(self, candidates):
        lines = []
        for index, candidate in enumerate(candidates):
            if index:
                await asyncio.sleep(3)
            entity = candidate.entity
            try:
                if isinstance(entity, Chat):
                    await self.user(DeleteChatUserRequest(entity.id, InputUserSelf()))
                else:
                    await self.user(LeaveChannelRequest(entity))
            except FloodWaitError as error:
                lines.append(f"Stopped at {candidate.title}. Telegram asked you to wait {error.seconds} seconds.")
                lines.append(f"Unconfirmed chats: {len(candidates) - index}.")
                break
            except RPCError as error:
                lines.append(f"Failed to leave {candidate.title} ({type(error).__name__}).")
            except OSError:
                lines.append(f"Connection lost while leaving {candidate.title}.")
                lines.append(f"Unconfirmed chats: {len(candidates) - index}.")
                break
            else:
                lines.append(f"Left {candidate.title}.")
        lines.append("Run /scan to review your current memberships.")
        return "\n".join(lines)


def is_number(value):
    return len(value) <= 4 and value.isascii() and value.isdecimal()


async def main():
    load_env()
    token = os.environ.get("TG_BOT_TOKEN")
    if not token:
        raise SystemExit("Set TG_BOT_TOKEN in .env with the token from BotFather.")

    user = get_client()
    bot = TelegramClient(MemorySession(), user.api_id, user.api_hash)
    try:
        await user.connect()
        owner = await user.get_me()
        if owner is None or owner.bot:
            raise SystemExit("Authorize your personal Telegram session with python tg_cleanup.py scan first.")
        cleanup = CleanupBot(user, owner.id)
        bot.add_event_handler(cleanup.handle, events.NewMessage(incoming=True))
        await bot.start(bot_token=token)
        print("Cleanup bot is running. Send /start in its private Telegram chat.")
        await bot.run_until_disconnected()
    finally:
        try:
            await bot.disconnect()
        finally:
            await user.disconnect()


if __name__ == "__main__":
    logging.basicConfig(level=logging.WARNING)
    asyncio.run(main())
