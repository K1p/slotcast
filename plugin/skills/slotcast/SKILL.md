---
name: slotcast
description: Schedule and publish TikTok videos with the slotcast CLI — set up a project, connect TikTok accounts, prepare posts/*.md, run checks, schedule, watch the queue. Use when the user wants to post or schedule videos to TikTok.
---

# Slotcast — TikTok scheduling from the console

`slotcast` publishes local video files to TikTok at scheduled times. The project is a folder with `slotcast.toml`; one file in `posts/` = one post to one account. Videos stay on this computer; at the scheduled time the background agent uploads them directly to TikTok.

## Setup (once per project)

1. `slotcast init` — creates `slotcast.toml` and `posts/`, offers to connect an account.
2. `slotcast login <alias>` — opens the browser, the user approves in TikTok, the terminal picks up the connection and adds `<alias> = "@username"` to `[accounts]`. Tell the user to approve in the browser; do not ask them to copy keys.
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

1. Write or generate `posts/*.md`.
2. `slotcast check [posts…]` — validates video (format, codec, duration vs the account limit, fps, size), caption (≤ 2200 chars), account settings from TikTok (allowed privacy, disabled comments/duet/stitch), time (future, ≥ min_gap_hours apart per account). Exit code 1 = something to fix; fix it or tell the user exactly what.
3. Show the user the check table (account, time, privacy, flags, caption) and get an explicit "yes". This consent is required by TikTok — never skip it.
4. `slotcast schedule [posts…] --yes` — only after the user said yes.
5. `slotcast queue` — statuses: ◷ scheduled, ↑ publishing, ✓ published (with link), ✗ failed (reason), ! missed.
6. `slotcast cancel <id>`, `slotcast post-now <id>` when asked.

## Rules

- Never schedule without showing the check output and getting the user's confirmation.
- Do not print or paste connection keys; `.slotcast/` holds them — keep it out of git.
- Before the Slotcast app is approved by TikTok, it can only post to private accounts (error `unaudited_client_can_only_post_to_private_accounts`).
- `--json` on `check` gives machine-readable results.
