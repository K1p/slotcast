---
description: Set up scheduled TikTok posting in this project (install CLI, connect account, background agent)
argument-hint: [account-alias]
---

Set up Slotcast in the current project so the user can schedule TikTok posts. Account alias: "$ARGUMENTS" (if empty, use `main`). Do the steps in order and report briefly after each.

1. **Prerequisites.** Check `node -v` (needs 20+) and `ffprobe -version`. If something is missing, tell the user the install command for their OS (macOS: `brew install node ffmpeg`) and stop.
2. **CLI.** If `command -v slotcast` finds nothing, run `npm install -g github:K1p/slotcast`. Then `slotcast help` to confirm.
3. **Project and TikTok login.** In the project root run `slotcast init <alias>` with a Bash timeout of 300000 ms. It creates `slotcast.toml` and `posts/`, adds `.slotcast/` to `.gitignore`, and opens the browser. First ask the user to sign in to the right TikTok account in the browser. Then tell them: "Approve Slotcast in the TikTok tab that just opened." Wait for the command to finish; it prints `✓ <alias>: … connected`. If it times out, run `slotcast login <alias>` the same way.
   If `slotcast.toml` already exists, `init` keeps it and only connects the account.
4. **Schedule settings.** Ask the user, in one question: their timezone (suggest the one `init` detected) and default posting times for this account (e.g. 18:00, or several). Write them into `slotcast.toml`: `timezone = "…"` and under `[slots]` `<alias> = "18:00"` or a list. Mention `min_gap_hours` (default 20 = at most one post per day per account) and ask if that suits them.
5. **Background agent.** On macOS run `slotcast agent install`. On Linux/Windows explain that `slotcast run` must run every minute (cron / Task Scheduler) and offer the exact line.
6. **Verify.** Run `slotcast accounts` and show the result (account, allowed privacy levels, max duration).
7. **Finish** with a short how-to: one `posts/<id>.md` per video (front matter `account`, `video`, optional `at`, then the caption); then "check → preview page → you review, choose settings and press Schedule". Offer to create posts for videos they already have.

Never print or paste connection keys. If TikTok returns `unaudited_client_can_only_post_to_private_accounts`, explain that this is a restriction TikTok puts on the Slotcast app, not a problem with their account, and point them to https://github.com/K1p/slotcast/issues.
