/**
 * 返信待ちのうち「質問している」ものを見分ける。純関数で、I/O を持たない。
 *
 * 返信待ち（`awaiting-reply`）は「Claude が話し終えて止まっている」だけで、
 * 報告で終わったのか、あなたに聞いているのかは区別がつかない。
 * 最後の発言の最後の段落に、文の区切りとしての「？」があれば、聞かれている可能性が高い。
 *
 * 印になる「？」は次の3つ（`lastMark`）。
 * - 全角の「？」で、すぐあとが閉じのかぎ括弧・引用符でないもの。`「push していい？」と聞くようにした` の引用は拾わない
 * - 半角の「?」で、すぐあとが空白（全角空白も）か段落の終わりのもの。`http://x/?a=1` は拾わない
 * - 末尾の飾り（`**` `）` `」` など）を外すと「？」「?」で終わるもの。`「進めていい？」` で閉じる形
 *
 * インラインコードの中は、**同じ長さの空白に置き換えてから**探す（`?session=` や `a ? b : c` を拾わない）。
 * 長さを変えないのは、見つけた位置でそのまま元の段落を切るため。
 *
 * **実測（2026-12-18。直近21日のログで、ターン末の最後の発言 1178 件）。**
 * 前のルール（最後の段落が「？」で終わる）で質問になるのは 264 件。
 * 末尾の飾りに「〜」「！」「。」「w」や絵文字を足しても **0 件**しか増えない（飾りの問題ではなかった）。
 * 段落のどこかの区切りの「？」に広げると 403 件（+139）。増えた 139 件を全部目で見て、
 * 報告を質問と取り違えたものは 0 件。どれも「push していい？ コミットメッセージは〜にするつもり。」
 * 「立てる？頼まれたらやるわ。」のように、問いのあとに補足を付けた形だった。
 * **「問いの段落＋空行＋選択肢の箇条書き」で終わる形は拾わない。** 拾っても +1 件で、
 * 最後の段落だけを見る決まり（`lastParagraph`）を崩す値打ちが無い。
 *
 * **断定ではなく手がかり。** 疑問符の無い依頼文（「教えて〜」）は拾わない。外れたら null
 * （＝今までどおりの返信待ち）に倒れるだけ。逆に修辞疑問（「原因は？ 〜だった。」）は拾いうるが、
 * 返信待ちの行が「質問されている」の束へ移るだけで、止まっている扱い（`blocking`）にも通知にもならない。
 *
 * **`meta.lastAssistantText` を使わない。** 240 字で切ってあり、文末の「？」が落ちる。
 * 毎秒の経路で渡される tail の行（もう読んである）から全文を取る。
 */
import { isMainline, isUserPrompt, textOf } from './entries.mjs';
import { oneLine } from '../shared/text.mjs';

/** 疑問符のあとに付いていてよい飾り（1字ずつ見る）。これを外してから末尾を見る。 */
const DECOR_CHAR = /[\s*_~`)）」』】\]"'”’]/;

/** 閉じのかぎ括弧・引用符。すぐ前の「？」「。」「！」は引用の中の文末で、地の文の区切りではない。 */
const CLOSING_QUOTE = /[」』"”’']/;

/** インラインコード。改行はまたがない（またぐものはコードではなく、閉じ忘れの ` の可能性が高い）。 */
const INLINE_CODE = /`[^`\n]*`/g;

/** 問いの文の終わりに続けて付きうる記号（「いい？？」「ほんと！？」）。区切りを探す前に飛ばす。 */
const STOP_RUN = /[！？!?]/;

/**
 * 末尾の飾りを外す。
 *
 * **`/[…]+$/` の置き換えで外さない。** 飾りの字が長く続いたあとに別の字が来ると、続きの各位置から
 * 末尾まで試し直すので二乗の時間になる。インラインコードを空白に潰すため、長いコード片が1つあるだけで
 * 長い空白の連続ができる（実測 2026-12-18：空白 2 万字で 373ms、4 万字で 811ms）。ここは一覧の毎秒の経路で走る。
 *
 * @param {string} text 段落
 * @returns {string} 末尾の飾りを除いたもの
 */
function trimDecor(text) {
  let end = text.length;
  while (end > 0 && DECOR_CHAR.test(text[end - 1])) end -= 1;
  return text.slice(0, end);
}

/**
 * 頭から n 字（UTF-16 の単位）。切れ目が絵文字などの対の途中なら、その半端な1字を落とす（「�」を出さない）。
 *
 * @param {string} text 文字列
 * @param {number} n 字数
 * @returns {string}
 */
function headOf(text, n) {
  const t = text.slice(0, n);
  return /[\uD800-\uDBFF]$/.test(t) ? t.slice(0, -1) : t;
}

/**
 * 末尾の n 字（UTF-16 の単位）。切れ目が対の途中なら、その半端な1字を落とす。
 *
 * @param {string} text 文字列
 * @param {number} n 字数
 * @returns {string}
 */
function tailOf(text, n) {
  const t = text.slice(-n);
  return /^[\uDC00-\uDFFF]/.test(t) ? t.slice(1) : t;
}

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
 * インラインコードを同じ長さの空白に置き換える。
 *
 * 位置をずらさないので、ここで見つけた添字をそのまま元の段落に当てて切れる。
 *
 * @param {string} para 段落
 * @returns {string} para と同じ長さの文字列
 */
function maskInlineCode(para) {
  return para.replace(INLINE_CODE, (code) => ' '.repeat(code.length));
}

/**
 * i の位置の字が文の区切りか。
 *
 * - 改行はいつでも区切り
 * - 全角の「。」「！」「？」は、すぐあとが閉じのかぎ括弧・引用符なら区切りにしない（引用の中の文末）
 * - 半角の「!」「?」は、すぐあとが空白（全角空白も）か段落の終わりのときだけ区切り
 *   （`http://x/?a=1` や `a!=b` で文を割らない）
 *
 * 印になる「？」もこの決まりで見ている。だから**印にならなかった「？」は区切りにもならない。**
 * 引用の「？」や URL の「?」で文を割ると、問いの文の頭が途中から始まってしまう。
 *
 * @param {string} text インラインコードを潰した段落
 * @param {number} i 見る位置
 * @returns {boolean}
 */
function isStop(text, i) {
  const c = text[i];
  if (c === '\n') return true;
  if (c === '。' || c === '！' || c === '？') return !CLOSING_QUOTE.test(text[i + 1] ?? '');
  if (c === '!' || c === '?') return i === text.length - 1 || /\s/.test(text[i + 1]);
  return false;
}

/**
 * 段落の中の最後の質問の印の位置を返す。
 *
 * 末尾の飾りを外して「？」「?」で終わる形を先に見る。そのあとには飾りしか無いので、
 * 当たればそれが最後の印になる。
 *
 * @param {string} masked インラインコードを潰した段落
 * @returns {number} 位置。印が無ければ -1
 */
function lastMark(masked) {
  const bare = trimDecor(masked);
  if (/[？?]$/.test(bare)) return bare.length - 1;
  for (let i = masked.length - 1; i >= 0; i -= 1) {
    if ((masked[i] === '？' || masked[i] === '?') && isStop(masked, i)) return i;
  }
  return -1;
}

/**
 * 問いの文の頭の位置を返す。
 *
 * 決め方は「q より前で、最後の区切り（`isStop`）の直後」。区切りが無ければ 0（段落の頭）。
 *
 * - **q 自体は区切りとして見ない。** q は問いの文の終わりで、探したいのはその文の頭
 * - **q の直前に続く「！？!?」も飛ばす。** 「いい？？」の1つ目で割ると、問いの文が「？」1字になる
 * - 印にならなかった「？」（引用の中・URL）と、インラインコードの中は区切りにしない（`isStop` の決まり）
 *
 * @param {string} masked インラインコードを潰した段落
 * @param {number} q 最後の印の位置
 * @returns {number}
 */
function sentenceStart(masked, q) {
  let e = q;
  while (e > 0 && STOP_RUN.test(masked[e - 1])) e -= 1;
  for (let i = e - 1; i >= 0; i -= 1) {
    if (isStop(masked, i)) return i + 1;
  }
  return 0;
}

/**
 * 最後の発言が質問なら、その段落を1行にして返す。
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
  const masked = maskInlineCode(para);
  const q = lastMark(masked);
  if (q < 0) return null;
  const flat = oneLine(para, Number.MAX_SAFE_INTEGER);
  if (flat.length <= QUESTION_MAX) return flat;
  return clipAround(para, masked, q);
}

/**
 * 長い段落を、問いの文が見える形に切る。
 *
 * 頭から切ると、長い前置きのあとに来る「？」の文が見えなくなる。
 * だから問いの文の頭（`sentenceStart`）から見せる。
 *
 * 1. 問いの文の頭から段落の終わりまでが 200 字以内 → それ
 * 2. 問いの文が 199 字以内 → 問いの文の頭から 199 字＋「…」（問いのあとの補足を切る）
 * 3. 問いの文そのものが長い → 「…」＋問いの文の末尾 199 字（聞かれている「？」側を残す）
 *
 * @param {string} para 最後の段落（元の字のまま）
 * @param {string} masked インラインコードを潰した段落（para と同じ長さ）
 * @param {number} q 最後の印の位置
 * @returns {string}
 */
function clipAround(para, masked, q) {
  const s = sentenceStart(masked, q);
  const rest = oneLine(para.slice(s), Number.MAX_SAFE_INTEGER);
  if (rest.length <= QUESTION_MAX) return rest;
  const sentence = oneLine(para.slice(s, q + 1), Number.MAX_SAFE_INTEGER);
  if (sentence.length <= QUESTION_MAX - 1) return `${headOf(rest, QUESTION_MAX - 1)}…`;
  return `…${tailOf(sentence, QUESTION_MAX - 1)}`;
}
