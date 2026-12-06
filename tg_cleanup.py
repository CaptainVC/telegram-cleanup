import argparse
import asyncio
import json
import math
import os
import secrets
import time
import unicodedata
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path

from telethon import TelegramClient, utils
from telethon.errors import FloodWaitError, RPCError
from telethon.tl.functions.channels import LeaveChannelRequest
from telethon.tl.functions.messages import DeleteChatUserRequest
from telethon.tl.types import Channel, Chat, InputUserSelf

from jinja2 import Environment, FileSystemLoader

with Path(__file__).with_name('keywords.json').open(encoding='utf-8') as keyword_file:
    KEYWORDS = json.load(keyword_file)

DEFAULT_KEYWORDS_HIGH = KEYWORDS['high']
DEFAULT_KEYWORDS_MED = KEYWORDS['medium']
DEFAULT_NEGATIVE = KEYWORDS['negative']


@dataclass
class ChatCandidate:
    id: int
    peer_id: int
    title: str
    username: str
    kind: str
    score: int
    reasons: list


def load_env():
    path = Path('.env')
    if not path.exists():
        return
    with path.open(encoding='utf-8') as env_file:
        for line in env_file:
            key, sep, value = line.strip().partition('=')
            key = key.strip()
            if sep and key in {'TG_API_ID', 'TG_API_HASH', 'TG_BOT_TOKEN', 'TG_PHONE'}:
                os.environ.setdefault(key, value.strip())


def compute_score(title: str, username: str):
    text = f"{title} {username}".lower()
    score = 0
    reasons = []

    for kw in DEFAULT_KEYWORDS_HIGH:
        if kw in text:
            score += 25
            reasons.append(kw)

    for kw in DEFAULT_KEYWORDS_MED:
        if kw in text:
            score += 10
            reasons.append(kw)

    for kw in DEFAULT_NEGATIVE:
        if kw in text:
            score -= 20
            reasons.append(f"-{kw}")

    score = max(0, min(100, score))
    return score, sorted(set(reasons))


def private_output_dir(subdir=None):
    path = Path('out')
    for directory in (path, path / subdir) if subdir else (path,):
        if directory.is_symlink():
            raise SystemExit(f'Refusing to use a symlink for private output: {directory}')
        directory.mkdir(mode=0o700, exist_ok=True)
        if os.name == 'posix':
            directory.chmod(0o700)
    return path / subdir if subdir else path


def get_client():
    load_env()
    api_id = os.environ.get('TG_API_ID')
    api_hash = os.environ.get('TG_API_HASH')
    if not api_id or not api_hash:
        raise SystemExit('Missing TG_API_ID or TG_API_HASH in .env')

    session_file = private_output_dir('session') / 'telegram_cleanup.session'
    for suffix in ('', '-journal', '-wal', '-shm'):
        path = session_file.with_name(session_file.name + suffix)
        if path.is_symlink():
            raise SystemExit('Refusing to use a symlink for a Telegram session file.')
        if os.name == 'posix' and path.is_file():
            path.chmod(0o600)
    client = TelegramClient(str(session_file), int(api_id), api_hash)
    if os.name == 'posix' and session_file.is_file():
        session_file.chmod(0o600)
    return client


def display_title(title):
    clean = ''.join(
        ' ' if unicodedata.category(char) in {'Cc', 'Cf', 'Zl', 'Zp'} else char
        for char in title
    )
    return ' '.join(clean.split()) or 'Unknown'


def can_leave_chat(entity):
    if isinstance(entity, Chat):
        return not (entity.left or entity.creator or entity.deactivated or entity.migrated_to)
    return isinstance(entity, Channel) and not (entity.left or entity.creator)


async def leave_chat(client, entity):
    if isinstance(entity, Chat):
        await client(DeleteChatUserRequest(entity.id, InputUserSelf()))
    else:
        await client(LeaveChannelRequest(entity))


async def scan(limit=1000):
    output_dir = private_output_dir()
    tpl = Environment(loader=FileSystemLoader('templates'), autoescape=True).get_template('report.html.j2')
    candidates = []
    unavailable = []

    client = get_client()
    try:
        await client.start()
        account = await client.get_me()
        if account is None or account.bot:
            raise SystemExit('Sign in with a personal Telegram account for the cleanup report.')

        async for dialog in client.iter_dialogs(limit=limit, ignore_migrated=True):
            if not (dialog.is_channel or dialog.is_group):
                continue
            entity = dialog.entity
            title = display_title(dialog.title or 'Unknown')
            username = getattr(entity, 'username', '') or ''
            kind = 'channel' if dialog.is_channel else 'group'
            if not can_leave_chat(entity):
                unavailable.append({'title': title, 'kind': kind, 'error': 'Unavailable to leave'})
                continue
            score, reasons = compute_score(title, username)
            candidates.append(ChatCandidate(
                id=entity.id, peer_id=utils.get_peer_id(entity), title=title,
                username=username, kind=kind, score=score, reasons=reasons,
            ))
    finally:
        await client.disconnect()

    items = sorted(candidates, key=lambda item: item.score, reverse=True)
    report = {
        'generated_at': datetime.now(timezone.utc).isoformat().replace('+00:00', 'Z'),
        'account_id': account.id,
        'items': [item.__dict__ for item in items],
        'unavailable': unavailable,
    }
    with (output_dir / 'candidates.json').open('w', encoding='utf-8') as file:
        json.dump(report, file, indent=2)
    html = tpl.render(**report, script_nonce=secrets.token_urlsafe())
    (output_dir / 'report.html').write_text(html, encoding='utf-8')
    print('Wrote out/report.html and out/candidates.json')


def read_selection(selection_path):
    try:
        with open(selection_path, encoding='utf-8') as file:
            selection = json.load(file)
    except (OSError, ValueError) as error:
        raise SystemExit('Could not read the selection JSON.') from error
    if not isinstance(selection, dict) or selection.get('version') != 2:
        raise SystemExit('Export a new selection from the current scan. Older reports lack exact chat IDs and an account ID.')
    account_id = selection.get('account_id')
    ids = selection.get('ids')
    if type(account_id) is not int or account_id <= 0 or not isinstance(ids, list):
        raise SystemExit('Invalid account or chat list in the selected report.')

    peer_ids = {}
    for value in ids:
        if type(value) is not int and (
            not isinstance(value, str) or not value.startswith('-') or not value[1:].isascii()
            or not value[1:].isdecimal() or len(value) > 17
        ):
            raise SystemExit('Invalid chat ID in the selected report.')
        peer_id = int(value)
        if not -2**53 < peer_id < 0 or peer_id == -1_000_000_000_000:
            raise SystemExit('Invalid group or channel ID in the selected report.')
        peer_ids[peer_id] = None
    return account_id, peer_ids


async def apply(selection_path: str, dry_run=False, delay_s=3.0):
    if not math.isfinite(delay_s) or delay_s < 0:
        raise SystemExit('Delay must be a finite nonnegative number.')
    account_id, ids = read_selection(selection_path)
    if not ids:
        print('No chats selected.')
        return

    log_dir = private_output_dir('runs')
    runlog = {
        'ts': datetime.now(timezone.utc).isoformat().replace('+00:00', 'Z'),
        'dry_run': dry_run, 'left': [], 'failed': [],
    }
    client = get_client()
    try:
        await client.start()
        account = await client.get_me()
        if account is None or account.bot or account.id != account_id:
            raise SystemExit('This selection was exported for a different Telegram account. Scan again with this account.')

        targets = {}
        async for dialog in client.iter_dialogs(ignore_migrated=True):
            entity = dialog.entity
            if not can_leave_chat(entity):
                continue
            peer_id = utils.get_peer_id(entity)
            if peer_id in ids:
                targets[peer_id] = entity
                if len(targets) == len(ids):
                    break

        for index, peer_id in enumerate(ids, start=1):
            entity = targets.get(peer_id)
            if entity is None:
                runlog['failed'].append({'id': peer_id, 'error': 'Chat membership is unavailable'})
                continue
            title = display_title(entity.title)
            print(f'[{index}/{len(ids)}] {title} (id={peer_id})')
            if dry_run:
                runlog['left'].append({'id': peer_id, 'title': title, 'dry_run': True})
                continue
            try:
                await leave_chat(client, entity)
            except FloodWaitError as error:
                runlog['failed'].append({'id': peer_id, 'error': f'Telegram rate limit: wait {error.seconds} seconds'})
                break
            except RPCError as error:
                runlog['failed'].append({'id': peer_id, 'error': type(error).__name__})
            except OSError:
                runlog['failed'].append({'id': peer_id, 'error': 'Connection lost. Scan again before retrying.'})
                break
            else:
                runlog['left'].append({'id': peer_id, 'title': title})
                if index < len(ids):
                    await asyncio.sleep(delay_s)
    finally:
        await client.disconnect()

    out_path = log_dir / f'run_{time.time_ns()}.json'
    with out_path.open('w', encoding='utf-8') as file:
        json.dump(runlog, file, indent=2)
    print('Done. Log:', out_path)


def main():
    p = argparse.ArgumentParser()
    sub = p.add_subparsers(dest='cmd', required=True)

    s = sub.add_parser('scan')
    s.add_argument('--limit', type=int, default=2000)

    a = sub.add_parser('apply')
    a.add_argument('selection')
    a.add_argument('--dry-run', action='store_true')
    a.add_argument('--delay', type=float, default=3.0)

    args = p.parse_args()

    if args.cmd == 'scan':
        asyncio.run(scan(limit=args.limit))
    elif args.cmd == 'apply':
        asyncio.run(apply(args.selection, dry_run=args.dry_run, delay_s=args.delay))


if __name__ == '__main__':
    main()
