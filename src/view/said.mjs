/**
 * セッションの最後の発言。まとめ役（`src/director/`）に渡す材料。
 *
 * 一覧の行の `lastAssistantText` は使わない。頭から 240 字で切ってあり、
 * 質問や選択肢が来る末尾が落ちている（`parse/ask.mjs` と同じ理由）。
 */
import { readTail } from '../read/transcript.mjs';
import { isMainline, textOf } from '../parse/entries.mjs';

/**
 * @param {object[]} entries 会話ログの行
 * @returns {string|null} 最後の発言の全文。無ければ null
 */
export function lastSaid(entries) {
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    if (entries[i]?.type !== 'assistant' || !isMainline(entries[i])) continue;
    const text = textOf(entries[i]);
    if (text) return text;
  }
  return null;
}

/**
 * 行ごとの最後の発言を集める。一覧が読んだ末尾と同じものなので、たいてい控えから返る。
 *
 * @param {Array<object>} rows 一覧の行
 * @returns {Promise<Map<string, string|null>>} セッション id → 発言。読めなければ null
 */
export async function readSaid(rows) {
  return new Map(await Promise.all(rows.map(async (row) => {
    try {
      return [row.sessionId, row.logFile ? lastSaid((await readTail(row.logFile)).entries ?? []) : null];
    } catch {
      return [row.sessionId, null];
    }
  })));
}
