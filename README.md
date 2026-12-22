# Slotcast

Schedule TikTok posts from your computer — from a terminal or an AI assistant (Claude Code, Codex, …).
Prepare videos and captions as files, run one check, and Slotcast publishes each video at its time through TikTok's official Content Posting API.

- **Files first.** A project is a folder with `slotcast.toml` and one `posts/<id>.md` per video.
- **You approve every post.** `slotcast preview` opens a local page with the whole week: watch each video, edit captions and times, choose the settings, fix what is highlighted, then schedule. Your edits are saved back to the files.
- **Your videos stay on your computer.** At the scheduled time a local agent uploads the file directly to TikTok.
- **The server stores nothing.** It only performs the TikTok OAuth exchange (the client secret must live server-side) and turns your encrypted connection key into short-lived access tokens.

> **Status:** the Slotcast app has passed TikTok's app review, but not yet the separate Content Posting API audit. Until it does, TikTok only allows posting to **private** accounts with `privacy: SELF_ONLY`.

## Install

### In Claude Code (recommended)

```
/plugin install slotcast --marketplace K1p/slotcast
/slotcast:setup
```

`/slotcast:setup` installs the CLI, creates `slotcast.toml` in your project, connects your TikTok account (approve in the browser), asks for your timezone and posting times, and installs the background agent. After that just ask Claude, e.g. *"schedule the videos in renders/ to TikTok, one per day"*.

### Terminal, Codex or any other agent

Requires Node.js 20+ and `ffprobe` (part of ffmpeg).

```sh
npm install -g github:K1p/slotcast
slotcast skill install      # optional: skill for Claude Code (~/.claude/skills) and Codex (~/.codex/skills)
```

## Quick start

```sh
cd my-videos
slotcast init main          # creates slotcast.toml and posts/, opens the browser to connect TikTok
```

Approve in TikTok — the terminal picks up the connection and adds `main = "@yourname"` to `[accounts]`.

Write a post, `posts/hello.md`:

```markdown
---
account: main
video: ../out/hello.mp4          # relative to this file
at: "2026-12-24 18:00"           # optional; otherwise the next free slot from [slots]
privacy: PUBLIC_TO_EVERYONE      # optional overrides of [defaults]
---
Why the next lane is always faster

#math #traffic
```

Then:

```sh
slotcast check              # validate; exit code 1 = something to fix
slotcast preview            # opens a local page: review, edit, schedule
slotcast agent install      # background agent (macOS launchd), publishes on time
slotcast queue              # ◷ scheduled · ↑ publishing · ✓ published · ✗ failed · ! missed
```

## Commands

| Command | What it does |
|---|---|
| `init [alias]` | create `slotcast.toml` and `posts/`, connect an account |
| `login <alias>` | connect a TikTok account in the browser |
| `connect <alias> <key>` | connect with a key manually (browser on another machine) |
| `accounts` | connected accounts and their TikTok settings (`creator_info`) |
| `check [posts…]` | validate posts |
| `preview [posts…] [--no-open]` | review, edit and schedule posts on a local page (default: posts not queued yet) |
| `queue`, `cancel <id>`, `post-now <id>` | manage the queue |
| `run` | one agent pass (what `agent install` runs every minute) |
| `agent install\|status\|uninstall` | background agent (macOS) |
| `skill install` | install the skill for Claude Code and Codex |

## What `check` validates

- **Video:** exists; mp4/mov/webm; H.264/H.265/VP8/VP9; 3 s up to the account's limit; 23–60 fps; ≤ 4 GB; short side ≥ 360 px (warnings below 720p and for non-9:16).
- **Caption:** non-empty, ≤ 2200 characters (warnings for a long first line or > 5 hashtags).
- **Account:** connected; privacy level allowed; comments/duet/stitch not enabled where the account disabled them; branded content not private.
- **Time:** in the future; at least `min_gap_hours` between posts of one account; free slot if `at` is omitted.
- **Duplicates:** the same file twice in one check, or already posted to that account.

## The preview page

The page runs on `127.0.0.1` only and closes with the command. Caption, time, cover and the AI label are filled in from the post file. Who can see the post, comments, Duet, Stitch and commercial disclosure always start empty and are chosen by you on the page, even if the file has values: [TikTok requires this](https://developers.tiktok.com/doc/content-sharing-guidelines). "Set for all posts" fills them for the whole list at once.

Nothing is queued until you press **Schedule**. The page then shows the publishing status of each post.

## Configuration — `slotcast.toml`

```toml
timezone = "Europe/Berlin"
min_gap_hours = 20       # min hours between posts of one account
lead_minutes = 5         # earliest post time after `schedule`

[accounts]               # filled in by `slotcast login <alias>`
main = "@yourname"

[slots]                  # default times when a post has no `at`
main = ["12:00", "18:00"]

[defaults]               # used by `check`; on the preview page you choose these yourself
privacy = "PUBLIC_TO_EVERYONE"   # or MUTUAL_FOLLOW_FRIENDS, FOLLOWER_OF_CREATOR, SELF_ONLY
comments = true
duet = false
stitch = false
ai_generated = false
branded = false
```

Local state (connection keys, queue, history, logs) lives in `.slotcast/` — keep it out of git (`init` adds it to `.gitignore`).

## How it works

```
slotcast login ──► slotcast-kappa.vercel.app ──► TikTok authorize ──► /api/auth/callback
                                                                         │ seals the refresh token
127.0.0.1:<port>/cb ◄──────────── form POST with the connection key ◄────┘
        │
        ▼
.slotcast/credentials.json ──► /api/token (key → short-lived access token)
        │
agent (every minute) ──► creator_info ──► /v2/post/publish/video/init (FILE_UPLOAD) ──► status
```

The server (`api/`, Vercel) keeps no database. Connection keys are AES-256-GCM-sealed with a server secret; the key is returned only to a loopback address with a one-time nonce.

### Self-hosting

Create your own app at developers.tiktok.com (Login Kit + Content Posting API with Direct Post, scopes `user.info.basic`, `video.publish`), deploy this repo to Vercel with `TIKTOK_CLIENT_KEY`, `TIKTOK_CLIENT_SECRET`, `SLOTCAST_SECRET` (32 random bytes, base64), update `REDIRECT` in `lib/tiktok.js`, and point the CLI at it with `SLOTCAST_SERVER=https://your-app.vercel.app`.

## License

MIT. Built by the authors of the science channels [@mathproofs-m3e](https://www.youtube.com/@mathproofs-m3e) and [@mathproofaminute](https://www.youtube.com/@mathproofaminute). Not affiliated with TikTok.
