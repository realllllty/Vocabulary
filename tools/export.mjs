#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const EXIT_UNCHANGED = 10;

const DUE_SOON_WINDOW_MS = 48 * 3600 * 1000;

const CANONICAL_CATEGORIES = [
  'arrival',
  'housing',
  'banking',
  'campus',
  'healthcare',
  'driving',
  'daily',
  'slang',
];

const SCENARIO_TEMPLATES = {
  arrival: {
    title: 'Airport Arrival & Customs',
    setting: 'Navigating immigration, baggage claim, and getting into town after landing.',
  },
  housing: {
    title: 'Apartment Viewing & Lease Talk',
    setting: 'Asking a landlord about rent, utilities, deposits, and move-in repairs.',
  },
  banking: {
    title: 'Opening a Bank Account',
    setting: 'Talking with a teller about debit cards, direct deposit, transfers, and fees.',
  },
  campus: {
    title: 'Campus Check-in & Office Hours',
    setting: 'Confirming course registration, library access, or asking a professor for help.',
  },
  healthcare: {
    title: 'Clinic Visit & Pharmacy',
    setting: 'Describing symptoms, booking an appointment, or checking insurance coverage.',
  },
  driving: {
    title: 'DMV, Parking & Road Check',
    setting: 'Handling licensing, parking rules, refueling, or asking for directions on the road.',
  },
  daily: {
    title: 'Everyday Errands & Small Talk',
    setting: 'Chatting at a cafe, grocery store, or with neighbors about day-to-day plans.',
  },
  slang: {
    title: 'Casual Hangout & Idiomatic Chat',
    setting: 'Relaxed conversation with friends using natural everyday expressions.',
  },
};

const EXPECTED_OUTPUT_FILES = [
  path.join('data', 'learner.json'),
  path.join('data', 'words.jsonl'),
  path.join('data', 'review-log.jsonl'),
  'speaking-brief.md',
];

function compareStrings(a, b) {
  const sa = String(a ?? '');
  const sb = String(b ?? '');
  if (sa < sb) return -1;
  if (sa > sb) return 1;
  return 0;
}

function toFiniteNumber(value, fallback = 0) {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : fallback;
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : fallback;
  }
  return fallback;
}

function toNullableNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function toIsoOrNull(value) {
  if (value === null || value === undefined || value === '') return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }
  if (typeof value === 'number') {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    if (/^-?\d+(\.\d+)?$/.test(trimmed)) {
      const d = new Date(Number(trimmed));
      return Number.isNaN(d.getTime()) ? null : d.toISOString();
    }
    const d = new Date(trimmed);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  return null;
}

function normalizeCollocations(value) {
  if (Array.isArray(value)) {
    return value
      .map((item) => (typeof item === 'string' ? item.trim() : String(item ?? '').trim()))
      .filter((item) => item.length > 0);
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed ? [trimmed] : [];
  }
  return [];
}

function normalizeNullableString(value) {
  if (value === null || value === undefined) return null;
  const s = String(value).trim();
  return s === '' ? null : s;
}

function normalizeText(value, fallback = '') {
  if (value === null || value === undefined) return fallback;
  return String(value);
}

/**
 * Derive vocabulary mastery status from reps, level, and stability.
 * Returns one of: 'new' | 'learning' | 'familiar' | 'mastered'.
 */
export function deriveWordStatus(word) {
  const reps = toFiniteNumber(word?.reps, 0);
  const stability = toFiniteNumber(word?.stability, 0);
  const numericLevel = toNullableNumber(word?.level);

  if (reps <= 0) {
    return 'new';
  }
  if (
    (reps >= 4 && stability >= 21) ||
    (numericLevel !== null && numericLevel >= 4 && reps >= 3 && stability >= 14) ||
    (stability === 0 && numericLevel !== null && numericLevel >= 4 && reps >= 5)
  ) {
    return 'mastered';
  }
  if (
    (reps >= 2 && stability >= 5) ||
    (numericLevel !== null && numericLevel >= 2 && reps >= 2 && stability >= 3) ||
    (stability === 0 && numericLevel !== null && numericLevel >= 2 && reps >= 2)
  ) {
    return 'familiar';
  }
  return 'learning';
}

function parseFallbackStateJson(stateJson) {
  if (!stateJson) return null;
  if (typeof stateJson === 'string') {
    try {
      const parsed = JSON.parse(stateJson);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }
  if (typeof stateJson === 'object' && !Array.isArray(stateJson)) {
    return stateJson;
  }
  return null;
}

/**
 * Normalize raw getstate payload into canonical, deterministically ordered structures.
 */
export function normalizeState(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new TypeError('Input getstate payload must be a JSON object.');
  }

  const fallback = parseFallbackStateJson(raw.stateJson);

  const rawLearner =
    raw.learner && typeof raw.learner === 'object' && !Array.isArray(raw.learner)
      ? raw.learner
      : fallback?.learner && typeof fallback.learner === 'object' && !Array.isArray(fallback.learner)
        ? fallback.learner
        : {};

  const rawWords = Array.isArray(raw.words)
    ? raw.words
    : Array.isArray(fallback?.words)
      ? fallback.words
      : [];

  const rawActivity = Array.isArray(raw.activity)
    ? raw.activity
    : Array.isArray(fallback?.activity)
      ? fallback.activity
      : [];

  const normalizedWords = rawWords
    .filter((entry) => entry && typeof entry === 'object' && !Array.isArray(entry))
    .map((entry) => {
      const reps = toFiniteNumber(entry.reps, 0);
      const correct = toFiniteNumber(entry.correct, 0);
      const wrong = toFiniteNumber(entry.wrong, 0);
      const lapses = toFiniteNumber(entry.lapses, 0);
      const stability = toFiniteNumber(entry.stability, 0);
      const level = entry.level ?? null;
      const status = deriveWordStatus({ reps, level, stability });

      return {
        id: normalizeText(entry.id),
        word: normalizeText(entry.word),
        phonetic: normalizeNullableString(entry.phonetic),
        pos: normalizeNullableString(entry.pos),
        meaning: normalizeText(entry.meaning),
        example: normalizeNullableString(entry.example),
        exampleZh: normalizeNullableString(entry.exampleZh),
        collocations: normalizeCollocations(entry.collocations),
        mnemonic: normalizeNullableString(entry.mnemonic),
        usageNote: normalizeNullableString(entry.usageNote),
        category: normalizeText(entry.category, 'daily').trim() || 'daily',
        level,
        status,
        reps,
        correct,
        wrong,
        lapses,
        stability,
        dueAt: toIsoOrNull(entry.dueAt),
        lastReviewedAt: toIsoOrNull(entry.lastReviewedAt),
      };
    })
    .sort((a, b) => {
      const byId = compareStrings(a.id, b.id);
      if (byId !== 0) return byId;
      const byLower = compareStrings(a.word.toLowerCase(), b.word.toLowerCase());
      if (byLower !== 0) return byLower;
      return compareStrings(a.word, b.word);
    });

  const wordById = new Map();
  for (const w of normalizedWords) {
    if (w.id) {
      wordById.set(w.id, w.word);
    }
  }

  const normalizedActivity = rawActivity
    .filter((entry) => entry && typeof entry === 'object' && !Array.isArray(entry))
    .map((entry) => {
      const wordId = normalizeNullableString(entry.wordId);
      return {
        at: toIsoOrNull(entry.at),
        mode: normalizeText(entry.mode),
        result: normalizeText(entry.result),
        wordId,
        word: wordId ? (wordById.get(wordId) ?? null) : null,
      };
    })
    .sort((a, b) => {
      if (a.at !== b.at) {
        if (a.at === null) return 1;
        if (b.at === null) return -1;
        const byAt = compareStrings(a.at, b.at);
        if (byAt !== 0) return byAt;
      }
      const byWordId = compareStrings(a.wordId ?? '', b.wordId ?? '');
      if (byWordId !== 0) return byWordId;
      const byMode = compareStrings(a.mode, b.mode);
      if (byMode !== 0) return byMode;
      return compareStrings(a.result, b.result);
    });

  const statusCounts = {
    new: 0,
    learning: 0,
    familiar: 0,
    mastered: 0,
  };
  const rawCategoryCounts = {};

  for (const w of normalizedWords) {
    statusCounts[w.status] += 1;
    rawCategoryCounts[w.category] = (rawCategoryCounts[w.category] ?? 0) + 1;
  }

  const categoryCounts = {};
  for (const key of Object.keys(rawCategoryCounts).sort(compareStrings)) {
    categoryCounts[key] = rawCategoryCounts[key];
  }

  const band = rawLearner.band ?? null;
  const theta = toNullableNumber(rawLearner.theta);
  const reviews = toFiniteNumber(rawLearner.reviews, 0);

  const learner = {
    band,
    theta,
    reviews,
    wordCount: normalizedWords.length,
    statusCounts,
    categoryCounts,
  };

  return {
    learner,
    words: normalizedWords,
    activity: normalizedActivity,
  };
}

function serializeCanonical(state) {
  const learnerJson = `${JSON.stringify(state.learner, null, 2)}\n`;
  const wordsJsonl =
    state.words.length > 0 ? `${state.words.map((w) => JSON.stringify(w)).join('\n')}\n` : '';
  const reviewLogJsonl =
    state.activity.length > 0
      ? `${state.activity.map((a) => JSON.stringify(a)).join('\n')}\n`
      : '';
  return { learnerJson, wordsJsonl, reviewLogJsonl };
}

/**
 * Compute deterministic SHA-256 hex hash over canonical learner, words, and review-log content.
 * Excludes syncedAt / wall-clock timestamps so unchanged state always produces the same hash.
 */
export function computeStateHash(input) {
  const { learnerJson, wordsJsonl, reviewLogJsonl } =
    typeof input?.learnerJson === 'string'
      ? input
      : serializeCanonical(input);

  const hash = crypto.createHash('sha256');
  hash.update('LEARNER\0');
  hash.update(learnerJson);
  hash.update('\0WORDS\0');
  hash.update(wordsJsonl);
  hash.update('\0REVIEW_LOG\0');
  hash.update(reviewLogJsonl);
  return hash.digest('hex');
}

function orderedCategories(categories) {
  const canonicalSet = new Set(CANONICAL_CATEGORIES);
  const known = CANONICAL_CATEGORIES.filter((c) => categories.includes(c));
  const extra = categories.filter((c) => !canonicalSet.has(c)).sort(compareStrings);
  return [...known, ...extra];
}

function computeWeakScore(word) {
  const total = word.correct + word.wrong;
  const accuracy = total > 0 ? word.correct / total : 1;
  const lowStability = word.stability > 0 && word.stability < 3 ? 1 : 0;
  return word.lapses * 3 + word.wrong * 2 + (1 - accuracy) * 2 + lowStability;
}

function isWeakWord(word) {
  if (word.reps <= 0) return false;
  const total = word.correct + word.wrong;
  const accuracy = total > 0 ? word.correct / total : 1;
  if (word.lapses > 0) return true;
  if (word.wrong >= 2) return true;
  if (word.wrong > 0 && accuracy < 0.75) return true;
  if (word.reps >= 2 && word.stability > 0 && word.stability < 3) return true;
  return false;
}

function formatCategoryLabel(category) {
  return category.charAt(0).toUpperCase() + category.slice(1);
}

function parseNowDate(nowInput) {
  if (nowInput instanceof Date) {
    if (Number.isNaN(nowInput.getTime())) {
      throw new Error('Invalid --now timestamp.');
    }
    return nowInput;
  }
  if (nowInput === undefined || nowInput === null || nowInput === '') {
    return new Date();
  }
  const iso = toIsoOrNull(nowInput);
  if (!iso) {
    throw new Error(`Invalid --now timestamp: ${String(nowInput)}`);
  }
  return new Date(iso);
}

function describeBandDifficulty(band) {
  const numericBand = toNullableNumber(band);
  if (numericBand === null) {
    return band ? `Align phrasing and follow-ups with learner band ${band}.` : 'Keep phrasing clear, natural, and moderately paced.';
  }
  if (numericBand < 5.0) {
    return `Band ${numericBand} (Foundational): use short, clear turns, concrete questions, and everyday collocations.`;
  }
  if (numericBand < 6.0) {
    return `Band ${numericBand} (Developing): use natural connected speech, simple follow-up "why/how" questions, and common phrases.`;
  }
  if (numericBand < 7.0) {
    return `Band ${numericBand} (Competent): keep natural pace, encourage brief explanations, comparisons, and idiomatic collocations.`;
  }
  return `Band ${numericBand} (Advanced): use nuanced questions, register shifts, and subtle idiomatic phrasing.`;
}

/**
 * Build deterministic speaking-brief.md Markdown from normalized state.
 */
export function buildSpeakingBrief(state, options = {}) {
  const nowDate = parseNowDate(options.now);
  const nowMs = nowDate.getTime();
  const syncedAt = options.syncedAt ?? nowDate.toISOString();
  const { learner, words } = state;

  const lines = [];
  lines.push('# Speaking Brief');
  lines.push('');
  lines.push(`> Auto-generated from synced vocabulary state. Do not edit manually.  `);
  lines.push(`> Generated at: \`${syncedAt}\``);
  lines.push('');

  // 1. Learner Level & Overview
  lines.push('## Learner Level & Overview');
  lines.push('');
  lines.push(`- **Band:** ${learner.band ?? 'N/A'}`);
  lines.push(`- **Theta:** ${learner.theta !== null ? learner.theta : 'N/A'}`);
  lines.push(`- **Total Reviews:** ${learner.reviews}`);
  lines.push(`- **Total Words:** ${learner.wordCount}`);
  lines.push(
    `- **Status Breakdown:** mastered ${learner.statusCounts.mastered} | familiar ${learner.statusCounts.familiar} | learning ${learner.statusCounts.learning} | new ${learner.statusCounts.new}`
  );
  lines.push(`- **Target Difficulty:** ${describeBandDifficulty(learner.band)}`);
  lines.push('');

  // 2. Learned Words by Category
  lines.push('## Learned Words by Category');
  lines.push('');
  const learnedWords = words.filter((w) => w.status !== 'new');
  const learnedByCategory = new Map();
  for (const w of learnedWords) {
    if (!learnedByCategory.has(w.category)) {
      learnedByCategory.set(w.category, []);
    }
    learnedByCategory.get(w.category).push(w);
  }

  const activeCategories = orderedCategories(Array.from(learnedByCategory.keys()));
  if (activeCategories.length === 0) {
    lines.push('_No learned words yet. Start with basic introductions and daily routines._');
    lines.push('');
  } else {
    for (const category of activeCategories) {
      const catWords = learnedByCategory.get(category);
      lines.push(`### ${category} (${catWords.length})`);
      lines.push('');
      for (const w of catWords) {
        const extras = [];
        if (w.collocations.length > 0) {
          extras.push(`collocations: ${w.collocations.join(', ')}`);
        }
        if (w.usageNote) {
          extras.push(`note: ${w.usageNote}`);
        }
        const extraSuffix = extras.length > 0 ? ` — ${extras.join('; ')}` : '';
        lines.push(`- **${w.word}** \`[${w.status}]\` — ${w.meaning}${extraSuffix}`);
      }
      lines.push('');
    }
  }

  // 3. Weak Words
  const weakWords = words
    .filter(isWeakWord)
    .map((word) => ({ word, score: computeWeakScore(word) }))
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return compareStrings(a.word.id, b.word.id);
    });
  const weakIdSet = new Set(weakWords.map((item) => item.word.id));

  lines.push('## Weak Words');
  lines.push('');
  if (weakWords.length === 0) {
    lines.push('_No weak words flagged right now._');
    lines.push('');
  } else {
    for (const { word: w } of weakWords) {
      const details = [
        `category: ${w.category}`,
        `lapses: ${w.lapses}`,
        `wrong: ${w.wrong}`,
        `correct: ${w.correct}`,
        `stability: ${w.stability}`,
      ];
      const hints = [];
      if (w.usageNote) hints.push(`note: ${w.usageNote}`);
      if (w.mnemonic) hints.push(`mnemonic: ${w.mnemonic}`);
      const hintSuffix = hints.length > 0 ? ` — ${hints.join('; ')}` : '';
      lines.push(`- **${w.word}** (${details.join(', ')}) — ${w.meaning}${hintSuffix}`);
    }
    lines.push('');
  }

  // 4. Due Soon
  const dueSoonWords = words
    .filter((w) => w.dueAt !== null)
    .map((w) => ({ word: w, dueMs: Date.parse(w.dueAt) }))
    .filter((item) => Number.isFinite(item.dueMs) && item.dueMs <= nowMs + DUE_SOON_WINDOW_MS)
    .sort((a, b) => {
      if (a.dueMs !== b.dueMs) return a.dueMs - b.dueMs;
      return compareStrings(a.word.id, b.word.id);
    });
  const dueIdSet = new Set(dueSoonWords.map((item) => item.word.id));

  lines.push('## Due Soon');
  lines.push('');
  if (dueSoonWords.length === 0) {
    lines.push('_No words overdue or due within the next 48 hours._');
    lines.push('');
  } else {
    for (const { word: w, dueMs } of dueSoonWords) {
      const tag = dueMs <= nowMs ? '[OVERDUE]' : '[DUE SOON]';
      lines.push(`- ${tag} **${w.word}** (${w.category}) — due \`${w.dueAt}\` — ${w.meaning}`);
    }
    lines.push('');
  }

  // 5. Suggested Speaking Scenarios
  lines.push('## Suggested Speaking Scenarios');
  lines.push('');
  if (activeCategories.length === 0) {
    lines.push('- **Daily Warm-up:** Simple self-introduction and weekend plans (Band-appropriate).');
    lines.push('');
  } else {
    const scoredCategories = activeCategories
      .map((category) => {
        const catWords = learnedByCategory.get(category) ?? [];
        const weakCount = catWords.filter((w) => weakIdSet.has(w.id)).length;
        const dueCount = catWords.filter((w) => dueIdSet.has(w.id)).length;
        return {
          category,
          catWords,
          priority: weakCount * 3 + dueCount * 2 + catWords.length * 0.1,
          orderIndex: activeCategories.indexOf(category),
        };
      })
      .sort((a, b) => {
        if (b.priority !== a.priority) return b.priority - a.priority;
        return a.orderIndex - b.orderIndex;
      });

    for (const { category, catWords } of scoredCategories) {
      const template = SCENARIO_TEMPLATES[category] ?? {
        title: `${formatCategoryLabel(category)} Practice`,
        setting: `Practical conversation set around ${category} topics.`,
      };

      const prioritizedWords = [...catWords].sort((a, b) => {
        const aRank = (weakIdSet.has(a.id) ? 2 : 0) + (dueIdSet.has(a.id) ? 1 : 0);
        const bRank = (weakIdSet.has(b.id) ? 2 : 0) + (dueIdSet.has(b.id) ? 1 : 0);
        if (bRank !== aRank) return bRank - aRank;
        return compareStrings(a.id, b.id);
      });
      const targetWords = prioritizedWords.slice(0, 5).map((w) => {
        const tags = [];
        if (weakIdSet.has(w.id)) tags.push('weak');
        if (dueIdSet.has(w.id)) tags.push('due');
        return tags.length > 0 ? `${w.word} (${tags.join('/')})` : w.word;
      });

      lines.push(`### ${template.title} (\`${category}\`)`);
      lines.push(`- **Scenario:** ${template.setting}`);
      lines.push(`- **Target Difficulty:** Band ${learner.band ?? 'N/A'}`);
      lines.push(`- **Target Words:** ${targetWords.join(', ')}`);
      lines.push('');
    }
  }

  return `${lines.join('\n').trimEnd()}\n`;
}

function writeFileAtomic(targetPath, content) {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${targetPath}.tmp.${process.pid}.${crypto.randomBytes(6).toString('hex')}`;
  let fd;
  try {
    fd = fs.openSync(tmpPath, 'w', 0o644);
    const buffer = Buffer.from(content, 'utf8');
    let offset = 0;
    while (offset < buffer.length) {
      offset += fs.writeSync(fd, buffer, offset, buffer.length - offset);
    }
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(tmpPath, targetPath);
  } catch (err) {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore close error during cleanup.
      }
    }
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup error if temp file was never created.
    }
    throw err;
  }
}

function readExistingSyncMeta(outDir) {
  const metaPath = path.join(outDir, 'data', 'sync-meta.json');
  try {
    const raw = fs.readFileSync(metaPath, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function allExpectedFilesExist(outDir) {
  return EXPECTED_OUTPUT_FILES.every((relPath) => fs.existsSync(path.join(outDir, relPath)));
}

/**
 * Transform getstate JSON and atomically write output files into outDir.
 * Returns { skipped: true, exitCode: 10, hash } if unchanged, else { skipped: false, exitCode: 0, hash, meta }.
 */
export function exportVocabState(raw, options = {}) {
  const outDir = path.resolve(options.outDir ?? process.cwd());
  const nowDate = parseNowDate(options.now);
  const syncedAt = nowDate.toISOString();
  const force = Boolean(options.force);

  const state = normalizeState(raw);
  const serialized = serializeCanonical(state);
  const hash = computeStateHash(serialized);

  if (!force) {
    const existingMeta = readExistingSyncMeta(outDir);
    if (existingMeta && existingMeta.hash === hash && allExpectedFilesExist(outDir)) {
      return {
        skipped: true,
        exitCode: EXIT_UNCHANGED,
        hash,
      };
    }
  }

  const brief = buildSpeakingBrief(state, { now: nowDate, syncedAt });
  const meta = {
    syncedAt,
    hash,
    wordCount: state.learner.wordCount,
    reviews: state.learner.reviews,
    band: state.learner.band,
  };

  // Write data files and speaking brief first, then sync-meta.json last for crash consistency.
  writeFileAtomic(path.join(outDir, 'data', 'learner.json'), serialized.learnerJson);
  writeFileAtomic(path.join(outDir, 'data', 'words.jsonl'), serialized.wordsJsonl);
  writeFileAtomic(path.join(outDir, 'data', 'review-log.jsonl'), serialized.reviewLogJsonl);
  writeFileAtomic(path.join(outDir, 'speaking-brief.md'), brief);
  writeFileAtomic(
    path.join(outDir, 'data', 'sync-meta.json'),
    `${JSON.stringify(meta, null, 2)}\n`
  );

  return {
    skipped: false,
    exitCode: 0,
    hash,
    meta,
  };
}

function printUsage() {
  const usage = `Usage: node tools/export.mjs [file|-] [--input <path>] [--out <dir>] [--now <iso-or-epoch>] [--force]

Reads vocab space getstate JSON from a file argument or stdin, writes normalized
data files and speaking-brief.md atomically, and exits with code 10 if unchanged.

Options:
  --input <path>        Path to getstate JSON file (or "-" for stdin)
  --out <dir>           Output root directory (default: current directory)
  --now <iso-or-epoch>  Reference timestamp for syncedAt and due-soon window
  --force               Rewrite outputs even if state hash is unchanged
  -h, --help            Show this help message
`;
  process.stdout.write(usage);
}

function parseCliArgs(argv) {
  const opts = {
    input: null,
    outDir: process.cwd(),
    now: undefined,
    force: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      opts.help = true;
    } else if (arg === '--force') {
      opts.force = true;
    } else if (arg === '--input') {
      if (i + 1 >= argv.length) throw new Error('Missing value for --input');
      opts.input = argv[++i];
    } else if (arg === '--out') {
      if (i + 1 >= argv.length) throw new Error('Missing value for --out');
      opts.outDir = argv[++i];
    } else if (arg === '--now') {
      if (i + 1 >= argv.length) throw new Error('Missing value for --now');
      opts.now = argv[++i];
    } else if (arg === '-' || !arg.startsWith('-')) {
      if (opts.input !== null) {
        throw new Error(`Unexpected extra argument: ${arg}`);
      }
      opts.input = arg;
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }

  return opts;
}

function readInputText(inputPath) {
  if (!inputPath || inputPath === '-') {
    return fs.readFileSync(0, 'utf8');
  }
  return fs.readFileSync(path.resolve(inputPath), 'utf8');
}

function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.help) {
    printUsage();
    process.exit(0);
  }

  const rawText = readInputText(opts.input);
  if (!rawText.trim()) {
    throw new Error('Input JSON is empty.');
  }

  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch (err) {
    throw new Error(`Failed to parse input JSON: ${err.message}`);
  }

  const result = exportVocabState(parsed, {
    outDir: opts.outDir,
    now: opts.now,
    force: opts.force,
  });

  if (result.skipped) {
    process.stdout.write(`unchanged hash=${result.hash}\n`);
    process.exit(EXIT_UNCHANGED);
  }

  process.stdout.write(
    `exported hash=${result.hash} words=${result.meta.wordCount} reviews=${result.meta.reviews}\n`
  );
  process.exit(0);
}

const isMainModule =
  process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (isMainModule) {
  try {
    main();
  } catch (err) {
    process.stderr.write(`export error: ${err.message}\n`);
    process.exit(1);
  }
}
