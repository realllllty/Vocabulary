# AGENTS.md

Codex sessions operating in this repository must read and follow [`SKILL.md`](./SKILL.md).

## Key Rules

- **One-way sync / read-only data:** `data/` and `speaking-brief.md` are generated automatically from the vocab space every 5 minutes. Do **not** edit, commit, or overwrite them during speaking sessions.
- **Data freshness (follow `SKILL.md` strictly):**
  - Check remote at **session start** by comparing `git ls-remote origin HEAD` with `git rev-parse HEAD`; pull (`git pull --ff-only`) only if different. **Never re-clone** if the repo already exists.
  - During a session, check **at most every 15 minutes** and only at natural pauses or scenario switches (hash-compare first, pull only if changed).
  - Check **immediately** when the user asks to sync or refresh.
  - If **offline**, continue using local data and report `syncedAt` from `data/sync-meta.json`.
  - **Never** check remote on every utterance (preserves voice mode latency).
