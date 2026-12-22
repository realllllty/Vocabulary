# Vocabulary (`realllllty/Vocabulary`)

Private one-way vocabulary data mirror and Codex speaking-coach workspace for the vocab space.

## Purpose

- Store normalized, deterministically ordered snapshots of the learner's vocabulary state exported from the vocab space `getstate` action.
- Generate an up-to-date `speaking-brief.md` highlighting learner level, learned words by category, weak words, words due soon, and suggested speaking scenarios.
- Provide `SKILL.md` instructions so Codex can run natural, low-latency speaking coaching sessions grounded in the learner's actual progress.

## One-Way Sync (Every 5 Minutes)

Sync flows **strictly one way**: **vocab space → `realllllty/Vocabulary`**.

Every 5 minutes, the sync job:

1. Calls the vocab space `getstate` action.
2. Pipes or passes the JSON payload into `tools/export.mjs`.
3. Checks the exit code:
   - **`0`**: Content changed; files were atomically rewritten. Commit and push to `origin`.
   - **`10`**: Content hash is unchanged (`data/sync-meta.json` matches); skip commit/push.
   - Any other non-zero code: Sync error; log diagnostics and abort without committing.

### Exporter CLI

```bash
# Read from a file
node tools/export.mjs path/to/getstate.json

# Read from stdin (typical in the 5-minute sync job)
cat path/to/getstate.json | node tools/export.mjs --out .

# Optional flags
node tools/export.mjs path/to/getstate.json --out . --now 2026-12-22T10:00:00.000Z --force
```

### Tests

Uses Node.js built-in test runner with zero external dependencies:

```bash
node --test tools/export.test.mjs
```

## How Codex Uses This Repository

1. Codex reads `AGENTS.md`, which directs it to follow `SKILL.md`.
2. At **session start**, Codex checks the remote with `git ls-remote origin HEAD` vs local `git rev-parse HEAD` and pulls **only if different** (never re-cloning an existing repo).
3. During a session, Codex checks **at most every 15 minutes** and only at natural pauses or scenario switches (never per utterance, to protect voice mode latency).
4. On explicit user request, Codex checks immediately. When offline, Codex uses local data and reports `syncedAt` from `data/sync-meta.json`.
5. Codex reads `speaking-brief.md` and `data/` **read-only** to run speaking scenarios, gently recast mistakes, track target words, and produce an end-of-scenario summary.

## File Map

| Path | Source | Description |
| --- | --- | --- |
| `AGENTS.md` | Checked in | Short entry point directing Codex sessions in this repo to `SKILL.md` |
| `SKILL.md` | Checked in | Chinese Codex speaking-coach skill with freshness rules, coaching method, templates, and data guide |
| `README.md` | Checked in | Repository overview, 5-minute one-way sync flow, usage guide, and file map |
| `tools/export.mjs` | Checked in | Zero-dependency Node ESM transformer with atomic writes, deterministic ordering, hash skip (exit `10`), and brief generation |
| `tools/export.test.mjs` | Checked in | `node:test` test suite covering status derivation, stdin/file modes, hash skip, determinism, brief content, atomicity, and errors |
| `tools/fixtures/getstate.json` | Checked in | Realistic `getstate` fixture covering all 8 categories, weak/due words, and unsorted input |
| `data/learner.json` | Sync-generated | Learner `band`, `theta`, `reviews`, total `wordCount`, `statusCounts`, and `categoryCounts` |
| `data/words.jsonl` | Sync-generated | One normalized word JSON object per line, including derived `status` (`new` / `learning` / `familiar` / `mastered`) |
| `data/review-log.jsonl` | Sync-generated | Chronologically ordered review activity entries (`at`, `mode`, `result`, `wordId`, `word`) |
| `data/sync-meta.json` | Sync-generated | Sync metadata: `{ syncedAt, hash, wordCount, reviews, band }` |
| `speaking-brief.md` | Sync-generated | Auto-generated Markdown brief with learner level, learned words by category, weak words, due soon, and suggested scenarios |
