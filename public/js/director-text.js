/* まとめ役の文の割り方。層0。**import ゼロの純関数**なので Node から import してテストできる
 * （test/director-text.test.mjs）。描くのは director-tab.js。
 */

/** これより短い言葉のあとでは行を変えない（行の長さがちぐはぐになって読みにくい） */
const SHORT = 10;

/**
 * 文を「。」で割る。1つずつ行を変えて出すため。
 *
 * かっこ（「」『』（））の中では割らない。閉じかっこの直前の「。」もこれで外れる。
 *
 * @param {string} text
 * @returns {string[]} つなげると元に戻る
 */
export function sentences(text) {
  const out = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if ('「『（('.includes(c)) depth += 1;
    else if ('」』）)'.includes(c)) depth = Math.max(0, depth - 1);
    else if (c === '。' && depth === 0 && i + 1 - from >= SHORT && i + 1 < text.length) {
      out.push(text.slice(from, i + 1));
      from = i + 1;
    }
  }
  if (from < text.length) out.push(text.slice(from));
  return out;
}
