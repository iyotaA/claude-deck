/**
 * 稼働中のセッションの工程を、ログの増えたぶんだけ読んで追いかける。
 *
 * **一覧を待たせない。** `get()` は手元の値をその場で返し、続きは裏で読む。
 * 初めて見るセッションは全文を読むので、札は次の更新（2秒後のポーリング）で出る。
 *
 * 読むのは1本ずつ。立ち上げ直後に何本も同時に全文を読むと、ディスクもメモリも山になる。
 */
import os from 'node:os';
import { configDir } from '../read/paths.mjs';
import { readAppended } from '../read/follow.mjs';
import { createStage, feedStage, mayMatter } from '../parse/stage.mjs';
import { createLru } from '../shared/lru.mjs';

/** 覚えておく本数。1本ぶんは数百バイトなので、同時に動かす数より十分多く取る。 */
const MAX_TRACKED = 200;

/**
 * @param {{ignoreDirs?: string[]}} [opts] 編集に数えない置き場所
 * @returns {{get: (transcript: {file: string, size: number}) => (string|null), idle: () => Promise<void>}}
 */
export function createStageTracker({ ignoreDirs = [configDir, os.tmpdir()] } = {}) {
  const tracked = createLru(MAX_TRACKED);
  let queue = Promise.resolve();

  /** 続きを読む。途中で転んだら、その1本は初めから読み直す（半端に進んだ状態を残さない）。 */
  async function advance(file, rec) {
    try {
      rec.offset = await readAppended(file, rec.offset, (line) => {
        if (!mayMatter(rec.state, line)) return;
        let entry;
        try {
          entry = JSON.parse(line);
        } catch {
          return;
        }
        feedStage(rec.state, entry);
      });
      rec.shown = rec.state.stage;
    } catch {
      rec.state = createStage({ ignoreDirs });
      rec.offset = 0;
    } finally {
      rec.busy = false;
    }
  }

  return {
    get({ file, size }) {
      let rec = tracked.get(file);
      // 縮んだら別物に差し替わっている。追記の前提が崩れたので初めから
      if (!rec || size < rec.seen) {
        rec = { state: createStage({ ignoreDirs }), offset: 0, seen: -1, shown: null, busy: false };
        tracked.set(file, rec);
      }
      if (!rec.busy && size !== rec.seen) {
        rec.busy = true;
        rec.seen = size;
        const target = rec;
        queue = queue.then(() => advance(file, target));
      }
      return rec.shown;
    },

    /** 積んである読み取りが終わるまで待つ（テスト用）。 */
    idle: () => queue,
  };
}
