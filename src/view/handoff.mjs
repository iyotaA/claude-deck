/**
 * 次のセッションへ引き継ぐ下書きの材料（前の作業の題・場所・変えたファイル・最後の指示と報告）。
 *
 * **文は組まない。** 役割ごとの頼み方と並べ方は画面側（`public/js/handoff-text.js`）が持つ。
 * ログから機械的に取り出すだけで、AI は呼ばない（枠は減らない）。
 *
 * 出したものはそのまま別のセッションの指示になるので、鍵らしい値は原文の窓口と同じ手で伏せる。
 */
import os from 'node:os';
import path from 'node:path';
import { configDir } from '../read/paths.mjs';
import { indexTranscripts, readAll } from '../read/transcript.mjs';
import { isMainline, isUserPrompt, textOf } from '../parse/entries.mjs';
import { extractMeta } from '../parse/meta.mjs';
import { buildDigest } from '../parse/digest.mjs';
import { sanitizeEntry } from './entry.mjs';
import { lastSaid } from './said.mjs';

/** 最後の指示と報告の長さの上限 */
export const PROMPT_LIMIT = 2000;
export const REPORT_LIMIT = 6000;
/** 並べるファイルの数。超えたぶんは数だけ返す */
export const FILES_LIMIT = 30;

/**
 * 真ん中を抜いて縮める。結論は頭に、決めてほしいことは末尾に来るので両端を残す。
 *
 * @param {string|null} text
 * @param {number} max 残す長さ（断り書きは含まない）
 * @returns {string|null}
 */
export function cutMiddle(text, max) {
  if (!text || text.length <= max) return text || null;
  const head = Math.ceil(max * 0.7);
  // 絵文字の片割れを残さない
  const front = text.slice(0, head).replace(/[\uD800-\uDBFF]$/, '');
  const tail = text.slice(-(max - head)).replace(/^[\uDC00-\uDFFF]/, '');
  return `${front}\n…（途中を ${text.length - front.length - tail.length} 字省略）…\n${tail}`;
}

/** 貼り付けた文に CLI が付ける囲み。中身だけ残す */
const PASTE_TAG_RE = /<\/?pasted_content\b[^>]*>\n?/g;

/** 最後に打った指示の全文。無ければ null */
function lastPrompt(entries) {
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    if (!isMainline(entries[i]) || !isUserPrompt(entries[i])) continue;
    return textOf(entries[i]).replace(PASTE_TAG_RE, '').trim() || null;
  }
  return null;
}

/** root の下なら相対パス、外なら null */
function under(root, file) {
  const rel = path.relative(root, file);
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel : null;
}

/**
 * 変えたファイルを、作業フォルダから見た形で並べる（回数の多い順のまま）。
 * メモ置き場（`~/.claude` と一時フォルダ）は成果ではないので外す（工程の札と同じ扱い）。
 *
 * @param {Array<{path: string}>} files `buildDigest` の `files`
 * @param {string|null} cwd
 * @param {string[]} ignoreDirs
 * @returns {{files: string[], omitted: number}}
 */
export function pickFiles(files, cwd, ignoreDirs) {
  const kept = files
    .filter((f) => !ignoreDirs.some((dir) => under(dir, f.path)))
    .map((f) => (cwd && under(cwd, f.path)) || f.path);
  return { files: kept.slice(0, FILES_LIMIT), omitted: Math.max(0, kept.length - FILES_LIMIT) };
}

/**
 * ログの行から材料を組む。I/O を持たない。
 *
 * @param {object[]} entries
 * @param {{ignoreDirs?: string[]}} [opts]
 * @returns {{title: string|null, cwd: string|null, gitBranch: string|null, files: string[],
 *   filesOmitted: number, prompt: string|null, report: string|null, masked: boolean}}
 */
export function buildHandoff(entries, { ignoreDirs = [] } = {}) {
  const meta = extractMeta(entries);
  const { files, omitted } = pickFiles(buildDigest({ entries }).files, meta.cwd, ignoreDirs);
  // 伏せてから切る。先に切ると、切れ目に当たった鍵が形を失って素通りする
  const { value, masked } = sanitizeEntry({ prompt: lastPrompt(entries), report: lastSaid(entries) });
  return {
    title: meta.title,
    cwd: meta.cwd,
    gitBranch: meta.gitBranch,
    files,
    filesOmitted: omitted,
    prompt: cutMiddle(value.prompt, PROMPT_LIMIT),
    report: cutMiddle(value.report, REPORT_LIMIT),
    masked,
  };
}

/**
 * @param {string} sessionId
 * @returns {Promise<object|null>} セッションかログが無ければ null
 */
export async function getHandoff(sessionId) {
  const transcript = (await indexTranscripts()).get(sessionId);
  if (!transcript) return null;
  const log = await readAll(transcript.file);
  return { ok: true, sessionId, ...buildHandoff(log.entries, { ignoreDirs: [configDir, os.tmpdir()] }) };
}
