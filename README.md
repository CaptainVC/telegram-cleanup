# telegram-cleanup

Local utility to detect “trading-related” Telegram channels/groups and help you leave them.

- Runs locally on Windows (manual weekly run)
- Uses Telethon (Telegram user API)
- Generates a local HTML review report
- Leaves only what you explicitly select

## Quick start (Windows 11)

### Option A: Docker (recommended for reproducibility)

1) Install Docker Desktop (WSL2 backend).
2) In PowerShell:

```powershell
cd D:\Files\TelegramCleanup
New-Item -ItemType Directory -Force out
docker compose build
docker compose run --rm telegram-cleanup python tg_cleanup.py scan
```

Then open `out\report.html`.

To apply a selection:

```powershell
docker compose run --rm telegram-cleanup python tg_cleanup.py apply out/selection.json
```

### Option B: Local Python



### 1) Install Python
Install Python 3.11+ from https://www.python.org/downloads/

### 2) Clone and install deps
```powershell
git clone https://github.com/CaptainVC/telegram-cleanup
cd telegram-cleanup
python -m pip install -r requirements.txt
```

### 3) Create `.env`
Copy `.env.example` → `.env` and fill:
- `TG_API_ID`
- `TG_API_HASH`

Get them from: https://my.telegram.org/apps

### 4) Run scan
```powershell
python tg_cleanup.py scan
```
First run will ask for OTP (and 2FA password if enabled). It stores a local session file so you won’t OTP every time.

Outputs:
- `out/report.html`
- `out/candidates.json`

### 5) Review + apply
Open `out/report.html`, select chats to leave, and export `out/selection.json`.
Run `python tg_cleanup.py apply out/selection.json --dry-run` to check the
selection first. The export is valid for the Telegram account that scanned the
chats. If you have a selection from an older report, rescan and export it again.

To apply the reviewed selection:
```powershell
python tg_cleanup.py apply out/selection.json
```

## Notes
- No secrets are committed.
- Git ignores session files and scan outputs. On systems with POSIX permissions,
  the tool restricts access to its output directories and session files.

## License
MIT

## Understanding credentials (important)
There are **two different things** involved:

1) **Telegram API app credentials** (in `.env`)
- `TG_API_ID` and `TG_API_HASH` come from https://my.telegram.org/apps
- They identify your *developer app* so Telethon can connect.

2) **Your account login** (entered interactively on first run)
- Phone number + OTP code (and 2FA password if enabled) are used to sign into your **Telegram user account**.
- After the first successful login, Telethon stores a local session file under:
  - `out/session/telegram_cleanup.session`
- Docker mounts the local `out/` directory, so the session stays on your machine for future runs.

> `.env` does **not** replace OTP/2FA. It only provides the API app credentials.

## Stopping Docker + running later
You can safely stop/remove containers in Docker Desktop.

Your Telegram login persists because Telethon stores a **session file** on your machine:
- `out/session/telegram_cleanup.session`

As long as that file remains, you generally **won’t need OTP again** even if you run the tool next month.

It will ask for OTP again if you delete the session file, revoke Telegram sessions (Settings → Devices), or Telegram invalidates the session.

### Useful Docker commands
List running containers:
```powershell
docker ps
```

Stop a running container:
```powershell
docker stop <container_id>
```

Remove a stopped container:
```powershell
docker rm <container_id>
```

## Use cleanup from Telegram

The bot accepts commands in a private chat from the same Telegram account that
authorized the local Telethon session. The user session reads your memberships
and leaves the chats you choose.

1. Create a bot by sending `/newbot` to [@BotFather](https://t.me/BotFather).
   Put its token in your local `.env` as `TG_BOT_TOKEN`. Keep the token and
   `out/session/` private.
2. If you haven't signed in on this machine, run the normal CLI scan once to
   authorize the personal Telegram session.
3. From the project directory, run either:

   ```sh
   python tg_cleanup_bot.py
   # Or, with Docker:
   docker compose run --rm telegram-cleanup python tg_cleanup_bot.py
   ```

4. Open the bot's private chat from your authorized account and send `/scan`.
   It checks up to 2,000 dialogs for trading-related title and username matches.
   The keywords are a review aid and can't determine whether a chat is a scam.
5. Review the numbered matches. Use `/review 2` for page two, for example. To
   confirm leaving chats 2 and 4, send `/leave CODE 2 4` with the code from the
   bot. A review expires after 15 minutes or one confirmed batch of up to ten
   chats. Send `/cancel` to discard it.

Keep the process running on your machine while you want the bot available. Run
one instance at a time and stop it before using the CLI with the same session.

## Telegram Mini App

The Mini App runs in Telegram’s in-app browser. It connects directly to Telegram
to scan your regular and archived chats. It uses shared spam and trading
keywords and flags returned by Telegram. Review the matches, select as many as
you want or use **Select all**, then confirm. Keep the app open while it leaves
the selected chats one at a time. If Telegram pauses the batch, the remaining
chats stay selected for review.

The **Inactive** view lists chats whose latest message or Telegram service event
was at least one year ago, including archived chats. It shows the last activity
date. **Select all** applies to the current view. Direct chats and groups or
channels that are unavailable to leave appear in a separate list. The
inactivity check requires a timestamp from Telegram.

Select entries in that list and tap **Review deletion**. Once you confirm,
Telegram can delete direct chats and basic groups from your own chat list or
clear your copy of a channel or supergroup’s history through its last scanned
message. Clearing history can leave the chat in your list. Other participants
keep their copies. Telegram may reject the request for inaccessible chats.

The app also lists banned, inaccessible, removed, and migrated chats when
Telegram still returns those entries in your chat list. You can review their
status alongside the matches. Entries Telegram has already removed from your
chat list are unavailable to the scanner.

The public site serves the app files. By default, the session lives in memory.
After signing in, you can choose **Save sign-in on this phone**. The app encrypts
the Telegram session and API credentials with a separate unlock password and
stores the encrypted copy in the browser. Generate a random password of at
least 20 characters in Bitwarden, save it as a login for the exact Pages URL,
and use it for **Unlock** on later visits. Use iOS AutoFill if offered, or paste
the unlock password from Bitwarden. Use a separate password from your Bitwarden
master password and Telegram two-step verification password.

**Lock** clears the active session from memory. The app also locks after a
minute in the background when your browser reports that it was hidden. This
doesn’t interrupt the initial Telegram login-code prompt. **Sign out** removes
the encrypted copy and requests revocation from Telegram. If you forget the
unlock password, remove the saved sign-in and revoke the old session under
**Telegram → Settings → Devices**. Clearing site data or changing sites can
also require a fresh sign-in. Use only a deployment whose code and updates
you control. The Mini App requires a top-level view, such as the iPhone Telegram
app or Safari.

### One-time setup

1. In the repository’s **Settings → Pages**, choose **GitHub Actions** as the
   deployment source. Run the **Deploy Telegram Mini App** workflow from the
   Actions tab after the workflow is on the default branch. Copy the Pages URL
   from **Settings → Pages** after deployment.
2. On your iPhone, open [@BotFather](https://t.me/BotFather) in Telegram and send
   `/newbot`. Give it a display name, such as **Telegram Cleanup**, and an
   available username ending in `bot`. BotFather sends a bot token during setup.
   Keep it private. The Mini App uses the bot only as a launcher.
3. Send BotFather `/setmenubutton`, select the new bot, paste the Pages URL, and
   name the button **Clean up chats**. Open your bot’s chat and tap the menu
   button. Tap **Start** first if Telegram offers it.
4. Use your API ID and hash from [my.telegram.org/apps](https://my.telegram.org/apps).
   If you have never created app credentials, open **API development tools** in
   Safari and create an app. Then enter the API ID, API hash, and phone number
   in the Mini App. The country code defaults to India (+91) and can be edited.
   If the login code arrives in the Telegram service chat,
   minimize the Mini App to read it and return to the minimized app. Enter the
   code and any two-step verification password in the Mini App form.

GitHub Actions builds and publishes static files. Setup requires no GitHub
secrets, bot token in the repository, paid server, or background process.
The scan runs while the app is open.

For local development, use Node.js 24 and run `npm ci --ignore-scripts` and
`npm run build` in `mini-app/`. The resulting static site is in `mini-app/dist/`.
