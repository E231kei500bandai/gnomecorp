#!/usr/bin/env node
// Scans text files for banned typography (the estate style rule: no em/en
// dashes, curly quotes, ellipsis or approx characters in anything we emit).
// Flags both the raw glyphs AND their HTML-entity encodings, because JSX and
// Markdown render entities to the same glyphs but a raw-character scan misses
// them (a curly apostrophe still ships in entity form). Entity coverage:
//   - named:   every HTML5 alias for the codepoint (semicolon required)
//   - numeric: decimal and hex, either case, leading zeros and an optional
//              trailing semicolon (all of which browsers decode identically)
// Middot is deliberately allowed: tab-title separators use it.
//
// Modes:
//   node scripts/check-copy.mjs <path> [...]   check specific files
//   node scripts/check-copy.mjs --staged       check git staged files
//   node scripts/check-copy.mjs                check modified + staged files
//   node scripts/check-copy.mjs --hook         editor/CI hook: reads a JSON
//                                              tool payload on stdin, exits 2
//                                              with a report on violation
import { readFileSync, existsSync, statSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Built from char codes / string parts so this file passes its own check.
const cc = (n) => String.fromCharCode(n);
const AMP = cc(38); // '&', assembled so no literal banned entity appears below

// [codepoint, label, [htmlEntityAliases...]] (all aliases decode to the glyph)
const BANNED = [
  [0x2014, 'em dash', ['mdash']],
  [0x2013, 'en dash', ['ndash']],
  [0x2018, 'curly single quote', ['lsquo', 'OpenCurlyQuote']],
  [0x2019, 'curly apostrophe', ['rsquo', 'rsquor', 'CloseCurlyQuote']],
  [0x201c, 'curly double quote', ['ldquo', 'OpenCurlyDoubleQuote']],
  [0x201d, 'curly double quote', ['rdquo', 'rdquor', 'CloseCurlyDoubleQuote']],
  [0x2026, 'ellipsis character', ['hellip', 'mldr']],
  [0x2248, 'approx sign', ['asymp', 'approx', 'ap', 'thickapprox', 'TildeTilde']],
];

// Two matcher kinds. STR needles (raw glyph + exact-case named entities) use
// includes(); RE needles (numeric refs) use a regex per codepoint so leading
// zeros, optional semicolon and hex case are all caught. Named entities are
// case-sensitive and need the semicolon (bare/miscased forms stay literal).
const STR_NEEDLES = [];
const RE_NEEDLES = [];
const seen = new Set();
function addStr(needle, label, entity) {
  if (seen.has(needle)) return;
  seen.add(needle);
  STR_NEEDLES.push({ needle, label, entity });
}
for (const [code, label, names] of BANNED) {
  addStr(cc(code), label, false);
  for (const name of names) addStr(AMP + name + ';', label, true);
  const dec = String(code);
  const hex = code.toString(16);
  RE_NEEDLES.push({ re: new RegExp(AMP + '#0*' + dec + '(?![0-9])'), label });
  RE_NEEDLES.push({ re: new RegExp(AMP + '#[xX]0*' + hex + '(?![0-9a-f])', 'i'), label });
}

const CHECK_EXT = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.md', '.mdx', '.json', '.css', '.html', '.sql', '.yml', '.yaml', '.ps1', '.txt']);
const SKIP_DIRS = /(^|[\\/])(node_modules|\.next|\.git|generated|db-backups|vendor)([\\/]|$)/;
const SKIP_FILES = /(package-lock\.json|\.dump|\.min\.)/;

function violations(file) {
  let text;
  try {
    if (statSync(file).size > 2_000_000) return [];
    text = readFileSync(file, 'utf8');
  } catch {
    return [];
  }
  const found = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    for (const { needle, label, entity } of STR_NEEDLES) {
      if (line.includes(needle)) found.push(`${file}:${i + 1}: ${label}${entity ? ' (HTML entity)' : ''}`);
    }
    for (const { re, label } of RE_NEEDLES) {
      if (re.test(line)) found.push(`${file}:${i + 1}: ${label} (HTML entity)`);
    }
  }
  return found;
}

function checkable(file) {
  const rel = path.resolve(file);
  if (SKIP_DIRS.test(rel) || SKIP_FILES.test(rel)) return false;
  // legal/redmont-legislation is quoted third-party statute text (scraped
  // Acts of Congress); the style rule covers what we write, not what
  // Redmont's Congress wrote. Likewise evidence/ dirs under legal/ and
  // congress/ hold verbatim captures of other parties' pages; altering them
  // falsifies evidence. Anchored to the repo root so app routes or
  // components named "legal" stay covered.
  const repoRel = path.relative(REPO, rel).replace(/\\/g, '/');
  if (repoRel.startsWith('legal/redmont-legislation/')) return false;
  if (/^(legal|congress)\//.test(repoRel) && repoRel.includes('/evidence/')) return false;
  if (!CHECK_EXT.has(path.extname(rel).toLowerCase())) return false;
  return existsSync(rel);
}

function gitFiles(args) {
  const out = execSync(`git ${args}`, { cwd: REPO, encoding: 'utf8' });
  return out.split('\n').filter(Boolean).map((f) => path.join(REPO, f));
}

const argv = process.argv.slice(2);

if (argv[0] === '--hook') {
  let payload = '';
  try {
    payload = readFileSync(0, 'utf8');
  } catch {}
  let file;
  try {
    file = JSON.parse(payload)?.tool_input?.file_path;
  } catch {}
  if (!file || !checkable(file)) process.exit(0);
  const v = violations(file);
  if (v.length) {
    process.stderr.write(
      `Banned typography written (estate style rule). Fix before continuing:\n${v.slice(0, 20).join('\n')}\n` +
      `Replace em/en dashes with a hyphen or reword; curly quotes with straight quotes; drop ellipsis characters. This covers their HTML-entity forms (named or numeric) too.\n`
    );
    process.exit(2);
  }
  process.exit(0);
}

let files;
if (argv[0] === '--staged') {
  files = gitFiles('diff --cached --name-only --diff-filter=d');
} else if (argv.length) {
  files = argv.map((f) => path.resolve(f));
} else {
  files = [...new Set([...gitFiles('diff --name-only --diff-filter=d'), ...gitFiles('diff --cached --name-only --diff-filter=d')])];
}

const all = files.filter(checkable).flatMap(violations);
if (all.length) {
  console.error(all.join('\n'));
  console.error(`\n${all.length} violation(s).`);
  process.exit(1);
}
console.log('copy check clean');
