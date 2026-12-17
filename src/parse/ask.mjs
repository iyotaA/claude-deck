/**
 * 返信待ちのうち「質問している」ものを見分ける。純関数で、I/O を持たない。
 *
 * 返信待ち（`awaiting-reply`）は「Claude が話し終えて止まっている」だけで、
 * 報告で終わったのか、あなたに聞いているのかは区別がつかない。
 * 最後の発言の最後の段落が疑問文で終わっていれば、聞かれている可能性が高い。
 *
 * **断定ではなく手がかり。** 外れる形（修辞疑問・引用・疑問符で終わらない依頼文）は拾わない。
 * 外れたら null（＝今までどおりの返信待ち）に倒れるだけで、誤って急かすことは無い。
 *
 * **`meta.lastAssistantText` を使わない。** 240 字で切ってあり、文末の「？」が落ちる。
 * 毎秒の経路で渡される tail の行（もう読んである）から全文を取る。
 */
import { isMainline, isUserPrompt, textOf } from './entries.mjs';
import { oneLine } from '../shared/text.mjs';

/** 疑問符のあとに付いていてよい飾り。これを外してから末尾を見る。 */
const TRAILING_DECOR = /[\s*_~`)）」』】\]"'”’]+$/;

/** 返す質問の長さの上限。 */
export const QUESTION_MAX = 200;

/**
 * 本文の最後の段落を取る。コードフェンスの中・フェンスで終わる本文は null。
 *
 * @param {string} text assistant の発言の全文
 * @returns {string|null}
 */
function lastParagraph(text) {
  const lines = text.split(/\r?\n/);
  let inFence = false;
  // 各行が「フェンスの印の行か、フェンスの中」かを前から1回で決める
  const fenced = lines.map((line) => {
    if (/^\s*(```|~~~)/.test(line)) {
      inFence = !inFence;
      return true;
    }
    return inFence;
  });

  let end = lines.length - 1;
  while (end >= 0 && !lines[end].trim()) end -= 1;
  if (end < 0 || fenced[end]) return null;

  let start = end;
  while (start > 0 && lines[start - 1].trim() && !fenced[start - 1]) start -= 1;
  return lines.slice(start, end + 1).join('\n');
}

/**
 * 最後の発言が質問なら、その段落を返す。
 *
 * @param {object[]} entries 会話ログの行（tail.entries）
 * @returns {string|null} 質問の1行（200字まで）。質問でなければ null
 */
export function lastQuestionOf(entries) {
  if (!Array.isArray(entries)) return null;
  const main = entries.filter(isMainline);

  let lastIdx = -1;
  for (let i = main.length - 1; i >= 0; i -= 1) {
    if (main[i]?.type === 'assistant' && textOf(main[i])) {
      lastIdx = i;
      break;
    }
  }
  if (lastIdx < 0) return null;
  // その発言のあとにあなたが打っていれば、その質問にはもう答えている
  for (let i = lastIdx + 1; i < main.length; i += 1) {
    if (isUserPrompt(main[i])) return null;
  }

  const para = lastParagraph(textOf(main[lastIdx]));
  if (!para) return null;
  const bare = para.replace(TRAILING_DECOR, '');
  if (!/[？?]$/.test(bare)) return null;
  const flat = oneLine(para, Number.MAX_SAFE_INTEGER);
  if (flat.length <= QUESTION_MAX) return flat;
  return tailSentence(para, bare);
}

/**
 * 長い段落から、最後の文（疑問符で終わる文）を取る。
 *
 * 頭を残して切ると、聞かれている「？」の文が見えなくなる（長い前置きのあとに質問が来る形が多い）。
 * 区切りは「。！？!?」と改行。それでも長ければ**末尾側**を残し、頭に「…」を付ける。
 *
 * @param {string} para 最後の段落（飾りを含む）
 * @param {string} bare para から末尾の飾りを除いたもの（末尾は疑問符）
 * @returns {string}
 */
function tailSentence(para, bare) {
  const body = bare.slice(0, -1);
  let start = 0;
  for (let i = body.length - 1; i >= 0; i -= 1) {
    if (/[。！？!?\n]/.test(body[i])) {
      start = i + 1;
      break;
    }
  }
  const sentence = oneLine(para.slice(start), Number.MAX_SAFE_INTEGER);
  if (sentence.length <= QUESTION_MAX) return sentence;
  return `…${sentence.slice(-(QUESTION_MAX - 1))}`;
}
