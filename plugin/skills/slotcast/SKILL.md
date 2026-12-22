---
name: slotcast
description: Schedule and publish TikTok videos with the slotcast CLI — set up a project, connect TikTok accounts, prepare posts/*.md, run checks, schedule, watch the queue. Use when the user wants to post or schedule videos to TikTok.
---

# Slotcast — TikTok scheduling from the console

`slotcast` publishes local video files to TikTok at scheduled times. The project is a folder with `slotcast.toml`; one file in `posts/` = one post to one account. Videos stay on this computer; at the scheduled time the background agent uploads them directly to TikTok.

## Setup (once per project)

1. `slotcast init` — creates `slotcast.toml` and `posts/`, offers to connect an account.
2. `slotcast login <alias>` — opens the browser, the user approves in TikTok, the terminal picks up the connection and adds `<alias> = "@username"` to `[accounts]`. Tell the user to approve in the browser; do not ask them to copy keys. TikTok connects whichever account is signed in to the browser, so with several accounts have the user switch to the right one first, and check the `@username` that `login` prints.
3. Set default time slots in `[slots]` (`alias = "18:00"` or a list) and the `timezone`.
4. `slotcast agent install` — background agent (macOS launchd) that publishes on time. The computer must be awake at the slot; posts more than 2 h late are marked `missed`.

## Post format — posts/<id>.md

```markdown
---
account: main                 # alias from [accounts]
video: ../out/clip.mp4        # path relative to this file
at: "2026-12-24 18:00"        # optional, project timezone; otherwise next free slot
privacy: PUBLIC_TO_EVERYONE   # optional overrides of [defaults]:
comments: true                #   privacy, comments, duet, stitch,
duet: false                   #   ai_generated, branded, brand_organic
cover_at: 1.5                 # optional, cover frame in seconds
---
First line = hook (shown in the feed)

Caption body…

#hashtags
```

## Workflow

1. Write or generate `posts/*.md`. For several accounts, make one post file per account.
2. `slotcast check [posts/<id>.md …]` (file paths, not bare ids; no arguments = all posts) — validates video (format, codec, duration vs the account limit, fps, size), caption (≤ 2200 chars), account settings from TikTok (allowed privacy, disabled comments/duet/stitch), time (future, ≥ min_gap_hours apart per account). Exit code 1 = something to fix; fix it or tell the user exactly what.
3. `slotcast preview [posts…]` — opens a local page where the user watches the videos, edits captions and times, chooses privacy, comments, Duet, Stitch and commercial disclosure, and presses Schedule. Run it in the background: it exits when the user presses Done or closes the page (code 0 = scheduled, 1 = nothing scheduled). Tell the user the page is open and what to look at.
4. The page saves the user's edits to `posts/*.md`; re-read a file before changing it. If you change a file while the page is open, ask the user to reload the page.
5. `slotcast queue` — statuses: ◷ scheduled, ↑ publishing, ✓ published (with link), ✗ failed (reason), ! missed.
6. `slotcast cancel <id>`, `slotcast post-now <id>` when asked.

## Rules

- Only the user schedules, on the preview page. Never press Schedule, call the page's local API or edit `.slotcast/queue.json` for them: TikTok requires the person to choose the settings and consent.
- Do not print or paste connection keys; `.slotcast/` holds them — keep it out of git.
- After scheduling, do not re-render or replace the video file: the agent compares its checksum and refuses a changed file. Cancel and schedule again instead.
- Editing `posts/<id>.md` after scheduling does not change the queued post. Cancel and schedule again.
- Slotcast does not see posts made or scheduled in TikTok itself. Ask the user what is already there to avoid duplicates and clashing times.
- `Refresh token is invalid or expired` → the user reconnects with `slotcast login <alias>`.
- `unaudited_client_can_only_post_to_private_accounts` is a restriction TikTok puts on the Slotcast app, not a problem with the post. Do not retry or change the user's privacy settings; tell the user and point them to https://github.com/K1p/slotcast/issues.
- `--json` on `check` gives machine-readable results.
