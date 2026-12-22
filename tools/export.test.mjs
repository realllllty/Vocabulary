import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { EXIT_UNCHANGED, deriveWordStatus } from './export.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const EXPORT_SCRIPT = path.join(__dirname, 'export.mjs');
const FIXTURE_PATH = path.join(__dirname, 'fixtures', 'getstate.json');

const BASE_NOW = '2026-12-22T10:00:00.000Z';
const LATER_NOW = '2026-12-22T10:05:00.000Z';

function makeTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vocab-export-test-'));
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

function readFixture() {
  return JSON.parse(fs.readFileSync(FIXTURE_PATH, 'utf8'));
}

function runCli(args, options = {}) {
  return spawnSync(process.execPath, [EXPORT_SCRIPT, ...args], {
    encoding: 'utf8',
    ...options,
  });
}

function findTmpFiles(dir) {
  const found = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      found.push(...findTmpFiles(full));
    } else if (entry.name.includes('.tmp.')) {
      found.push(full);
    }
  }
  return found;
}

function shuffleKeys(obj) {
  const keys = Object.keys(obj).reverse();
  const out = {};
  for (const key of keys) {
    out[key] = obj[key];
  }
  return out;
}

function readJsonl(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8').trim();
  if (!raw) return [];
  return raw.split('\n').map((line) => JSON.parse(line));
}

test('deriveWordStatus handles all statuses, numeric/string level, stability fallback, and lapse demotion', () => {
  // New words
  assert.equal(deriveWordStatus({ reps: 0, level: 0, stability: 0 }), 'new');
  assert.equal(deriveWordStatus({ reps: 0, level: 4, stability: 30 }), 'new');

  // Learning words
  assert.equal(deriveWordStatus({ reps: 1, level: 1, stability: 1.2 }), 'learning');
  assert.equal(deriveWordStatus({ reps: 2, level: 1, stability: 2.5 }), 'learning');
  // Lapse lowers stability so word drops back to learning even with high reps & level
  assert.equal(deriveWordStatus({ reps: 6, level: 4, stability: 1.5, lapses: 2 }), 'learning');

  // Familiar words
  assert.equal(deriveWordStatus({ reps: 2, level: 1, stability: 5 }), 'familiar');
  assert.equal(deriveWordStatus({ reps: 2, level: '2', stability: 3 }), 'familiar');
  assert.equal(deriveWordStatus({ reps: 2, level: 2, stability: 0 }), 'familiar');
  assert.equal(deriveWordStatus({ reps: 3, level: '3', stability: 0 }), 'familiar');

  // Mastered words
  assert.equal(deriveWordStatus({ reps: 4, level: 2, stability: 21 }), 'mastered');
  assert.equal(deriveWordStatus({ reps: 3, level: '4', stability: 14 }), 'mastered');
  assert.equal(deriveWordStatus({ reps: 5, level: 4, stability: 0 }), 'mastered');
  assert.equal(deriveWordStatus({ reps: 5, level: '5', stability: 0 }), 'mastered');

  // Non-numeric level falls back to reps/stability rules
  assert.equal(deriveWordStatus({ reps: 2, level: 'B2', stability: 0 }), 'learning');
  assert.equal(deriveWordStatus({ reps: 4, level: 'B2', stability: 25 }), 'mastered');
});

test('CLI exports from file argument with expected files, schema, and deterministic ordering', (t) => {
  const outDir = makeTempDir(t);
  const res = runCli([FIXTURE_PATH, '--out', outDir, '--now', BASE_NOW]);

  assert.equal(res.status, 0, res.stderr);

  const learner = JSON.parse(fs.readFileSync(path.join(outDir, 'data', 'learner.json'), 'utf8'));
  const words = readJsonl(path.join(outDir, 'data', 'words.jsonl'));
  const reviewLog = readJsonl(path.join(outDir, 'data', 'review-log.jsonl'));
  const meta = JSON.parse(fs.readFileSync(path.join(outDir, 'data', 'sync-meta.json'), 'utf8'));
  const brief = fs.readFileSync(path.join(outDir, 'speaking-brief.md'), 'utf8');

  assert.equal(learner.band, 6.5);
  assert.equal(learner.theta, 0.72);
  assert.equal(learner.reviews, 42);
  assert.equal(learner.wordCount, 12);
  assert.deepEqual(learner.statusCounts, {
    new: 2,
    learning: 4,
    familiar: 4,
    mastered: 2,
  });

  // Words sorted deterministically by id
  assert.deepEqual(
    words.map((w) => w.id),
    ['w-01', 'w-02', 'w-03', 'w-04', 'w-05', 'w-06', 'w-07', 'w-08', 'w-09', 'w-10', 'w-11', 'w-12']
  );

  // Spot-check derived statuses
  const statusById = Object.fromEntries(words.map((w) => [w.id, w.status]));
  assert.equal(statusById['w-01'], 'mastered');
  assert.equal(statusById['w-02'], 'mastered');
  assert.equal(statusById['w-03'], 'familiar');
  assert.equal(statusById['w-04'], 'familiar');
  assert.equal(statusById['w-05'], 'learning');
  assert.equal(statusById['w-06'], 'learning');
  assert.equal(statusById['w-11'], 'new');
  assert.equal(statusById['w-12'], 'new');

  // Review log sorted by timestamp asc with resolved word text
  assert.deepEqual(
    reviewLog.map((r) => r.at),
    [
      '2026-12-19T08:00:00.000Z',
      '2026-12-20T08:30:00.000Z',
      '2026-12-20T15:00:00.000Z',
      '2026-12-21T06:00:00.000Z',
      '2026-12-21T12:00:00.000Z',
    ]
  );
  assert.equal(reviewLog[0].word, 'customs declaration');
  assert.equal(reviewLog[3].word, 'co-pay');

  // sync-meta.json exact keys and values
  assert.deepEqual(Object.keys(meta), ['syncedAt', 'hash', 'wordCount', 'reviews', 'band']);
  assert.equal(meta.syncedAt, BASE_NOW);
  assert.match(meta.hash, /^[0-9a-f]{64}$/);
  assert.equal(meta.wordCount, 12);
  assert.equal(meta.reviews, 42);
  assert.equal(meta.band, 6.5);

  assert.ok(brief.length > 0);
  assert.deepEqual(findTmpFiles(outDir), []);
});

test('CLI exports from stdin identically to file argument', (t) => {
  const fileOut = makeTempDir(t);
  const stdinOut = makeTempDir(t);
  const rawFixture = fs.readFileSync(FIXTURE_PATH, 'utf8');

  const r1 = runCli([FIXTURE_PATH, '--out', fileOut, '--now', BASE_NOW]);
  const r2 = runCli(['--out', stdinOut, '--now', BASE_NOW], { input: rawFixture });

  assert.equal(r1.status, 0, r1.stderr);
  assert.equal(r2.status, 0, r2.stderr);

  for (const rel of [
    'data/learner.json',
    'data/words.jsonl',
    'data/review-log.jsonl',
    'data/sync-meta.json',
    'speaking-brief.md',
  ]) {
    assert.equal(
      fs.readFileSync(path.join(stdinOut, rel), 'utf8'),
      fs.readFileSync(path.join(fileOut, rel), 'utf8'),
      `Mismatch in ${rel}`
    );
  }
});

test('second run with unchanged data and later timestamp exits 10 without rewriting sync-meta.json', (t) => {
  const outDir = makeTempDir(t);
  const first = runCli([FIXTURE_PATH, '--out', outDir, '--now', BASE_NOW]);
  assert.equal(first.status, 0, first.stderr);

  const metaBefore = fs.readFileSync(path.join(outDir, 'data', 'sync-meta.json'), 'utf8');

  const second = runCli([FIXTURE_PATH, '--out', outDir, '--now', LATER_NOW]);
  assert.equal(second.status, EXIT_UNCHANGED, second.stderr);

  const metaAfter = fs.readFileSync(path.join(outDir, 'data', 'sync-meta.json'), 'utf8');
  assert.equal(metaAfter, metaBefore);
});

test('shuffled arrays and reordered object keys yield identical output and hash skip', (t) => {
  const dirA = makeTempDir(t);
  const dirB = makeTempDir(t);
  const fixture = readFixture();

  const shuffled = shuffleKeys({
    ...fixture,
    learner: shuffleKeys(fixture.learner),
    words: [...fixture.words].reverse().map(shuffleKeys),
    activity: [...fixture.activity].reverse().map(shuffleKeys),
  });

  const resA = runCli([FIXTURE_PATH, '--out', dirA, '--now', BASE_NOW]);
  assert.equal(resA.status, 0, resA.stderr);

  // Shuffled payload against existing dir should exit 10
  const skipRes = runCli(['--out', dirA, '--now', LATER_NOW], { input: JSON.stringify(shuffled) });
  assert.equal(skipRes.status, EXIT_UNCHANGED, skipRes.stderr);

  // Shuffled payload into fresh dir with same --now should be byte-for-byte identical
  const resB = runCli(['--out', dirB, '--now', BASE_NOW], { input: JSON.stringify(shuffled) });
  assert.equal(resB.status, 0, resB.stderr);

  for (const rel of [
    'data/learner.json',
    'data/words.jsonl',
    'data/review-log.jsonl',
    'data/sync-meta.json',
    'speaking-brief.md',
  ]) {
    assert.equal(
      fs.readFileSync(path.join(dirB, rel), 'utf8'),
      fs.readFileSync(path.join(dirA, rel), 'utf8'),
      `Non-deterministic output in ${rel}`
    );
  }
});

test('state mutation triggers exit 0, new hash, and updated derived status', (t) => {
  const outDir = makeTempDir(t);
  const first = runCli([FIXTURE_PATH, '--out', outDir, '--now', BASE_NOW]);
  assert.equal(first.status, 0, first.stderr);

  const metaBefore = JSON.parse(fs.readFileSync(path.join(outDir, 'data', 'sync-meta.json'), 'utf8'));

  const mutated = readFixture();
  const target = mutated.words.find((w) => w.id === 'w-07');
  target.reps = 4;
  target.stability = 25;
  target.level = 4;
  mutated.learner.reviews += 1;

  const second = runCli(['--out', outDir, '--now', LATER_NOW], { input: JSON.stringify(mutated) });
  assert.equal(second.status, 0, second.stderr);

  const metaAfter = JSON.parse(fs.readFileSync(path.join(outDir, 'data', 'sync-meta.json'), 'utf8'));
  assert.notEqual(metaAfter.hash, metaBefore.hash);
  assert.equal(metaAfter.reviews, 43);
  assert.equal(metaAfter.syncedAt, LATER_NOW);

  const wordsAfter = readJsonl(path.join(outDir, 'data', 'words.jsonl'));
  const updatedWord = wordsAfter.find((w) => w.id === 'w-07');
  assert.equal(updatedWord.status, 'mastered');
});

test('speaking-brief.md includes level, learned words only, weak words, due-soon tags, and scenarios', (t) => {
  const outDir = makeTempDir(t);
  const res = runCli([FIXTURE_PATH, '--out', outDir, '--now', BASE_NOW]);
  assert.equal(res.status, 0, res.stderr);

  const brief = fs.readFileSync(path.join(outDir, 'speaking-brief.md'), 'utf8');

  assert.match(brief, /## Learner Level & Overview/);
  assert.match(brief, /\*\*Band:\*\* 6\.5/);
  assert.match(brief, /## Learned Words by Category/);
  assert.match(brief, /customs declaration/);
  assert.match(brief, /security deposit/);
  assert.match(brief, /low-key/);

  // New words should not appear in learned words section
  const learnedSection = brief.split('## Learned Words by Category')[1].split('## Weak Words')[0];
  assert.doesNotMatch(learnedSection, /utility bill/);
  assert.doesNotMatch(learnedSection, /no-brainer/);

  // Weak words section
  const weakSection = brief.split('## Weak Words')[1].split('## Due Soon')[0];
  assert.match(weakSection, /co-pay/);
  assert.match(weakSection, /yield sign/);

  // Due soon section
  const dueSection = brief.split('## Due Soon')[1].split('## Suggested Speaking Scenarios')[0];
  assert.match(dueSection, /\[OVERDUE\].*co-pay/);
  assert.match(dueSection, /\[OVERDUE\].*yield sign/);
  assert.match(dueSection, /\[DUE SOON\].*overdraft fee/);
  assert.match(dueSection, /\[DUE SOON\].*direct deposit/);

  // Suggested scenarios reference active categories
  const scenarioSection = brief.split('## Suggested Speaking Scenarios')[1];
  assert.match(scenarioSection, /`healthcare`/);
  assert.match(scenarioSection, /`driving`/);
  assert.match(scenarioSection, /`banking`/);
});

test('missing output file forces regeneration instead of skipping, leaving zero temp files', (t) => {
  const outDir = makeTempDir(t);
  const first = runCli([FIXTURE_PATH, '--out', outDir, '--now', BASE_NOW]);
  assert.equal(first.status, 0, first.stderr);

  const briefPath = path.join(outDir, 'speaking-brief.md');
  fs.unlinkSync(briefPath);
  assert.equal(fs.existsSync(briefPath), false);

  const second = runCli([FIXTURE_PATH, '--out', outDir, '--now', LATER_NOW]);
  assert.equal(second.status, 0, second.stderr);
  assert.equal(fs.existsSync(briefPath), true);
  assert.deepEqual(findTmpFiles(outDir), []);
});

test('invalid JSON exits non-zero (not 0 or 10) with diagnostic stderr and no temp files', (t) => {
  const outDir = makeTempDir(t);
  const res = runCli(['--out', outDir], { input: '{ invalid json' });

  assert.notEqual(res.status, 0);
  assert.notEqual(res.status, EXIT_UNCHANGED);
  assert.match(res.stderr, /parse input JSON/i);
  assert.deepEqual(findTmpFiles(outDir), []);
});
