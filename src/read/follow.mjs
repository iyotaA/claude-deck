/**
 * 会話ログの「前に読んだところから先」だけを読む。
 *
 * 会話ログは追記しか起きないので、読み終えた位置を覚えておけば続きだけで済む。
 * 全文は1本で 35MB になることがある（実測）ので、まとめて抱えず塊ごとに読む。
 */
import fs from 'node:fs/promises';

const CHUNK_BYTES = 1024 * 1024;
const NEWLINE = 0x0a;

/**
 * `from` から後ろの、**改行まで書き終わっている行**を順に渡す。
 *
 * 書きかけの最後の行は渡さず、位置も進めない（次に読んだときに丸ごと渡る）。
 * 切るのはバイトの改行なので、マルチバイト文字の途中では切れない。
 * 途中で読めなくなったら throw する。呼ぶ側は位置を進めずに済ませること。
 *
 * @param {string} file 会話ログ
 * @param {number} from 前に読み終えた位置（バイト）
 * @param {(line: string) => void} onLine 1行ごとに呼ぶ（空行は渡さない）
 * @returns {Promise<number>} 読み終えた位置。次はここから
 */
export async function readAppended(file, from, onLine) {
  const handle = await fs.open(file, 'r');
  try {
    let done = from;
    let pos = from;
    // 改行がまだ来ていない切れ端。1行が塊より大きいときに溜まる
    let rest = [];
    while (true) {
      const buf = Buffer.allocUnsafe(CHUNK_BYTES);
      const { bytesRead } = await handle.read(buf, 0, CHUNK_BYTES, pos);
      if (bytesRead === 0) return done;

      const chunk = buf.subarray(0, bytesRead);
      let start = 0;
      for (let nl = chunk.indexOf(NEWLINE); nl !== -1; nl = chunk.indexOf(NEWLINE, start)) {
        rest.push(chunk.subarray(start, nl));
        const line = (rest.length === 1 ? rest[0] : Buffer.concat(rest)).toString('utf8').trim();
        rest = [];
        start = nl + 1;
        done = pos + start;
        if (line) onLine(line);
      }
      if (start < bytesRead) rest.push(chunk.subarray(start));
      pos += bytesRead;
    }
  } finally {
    await handle.close();
  }
}
