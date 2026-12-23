/**
 * まとめ役を1回呼ぶ。**薄い殻。** 何を渡してどう読むかは `brief.mjs`。
 *
 * ## 押したときだけ動く
 *
 * このアプリには「開くだけで枠が減る」ものが無い。ここもボタンを押したときの1回だけで、
 * 自動では呼ばない・続けて考えさせない・結果をファイルに残さない
 * （見返せるように、最後の答えだけを `server.mjs` がメモリに持つ）。
 *
 * ## 実測（claude 2.1.357・2026-12-23・作り物の5セッション）
 *
 * - 何も切り離さずに `-p --tools ""` で呼ぶと、利用者の CLAUDE.md とフックとスキルが混ざって
 *   **77,030 トークン**になり、CLAUDE.md の口調まで答えに移った。`--safe-mode` と自前の
 *   `--system-prompt` で 2,353 トークン。`--safe-mode` は認証とモデルの設定を残す（help の記載）ので、
 *   設定ファイルごと外す `--setting-sources ""` より壊れにくい。`--bare` は OAuth を読まないので使わない
 * - haiku で、5本なら 20〜28 秒・約 0.003 ドル、上限の20本なら 41〜55 秒・約 0.005 ドル（API の定価換算）。
 *   書く量がセッションの数に比例する
 * - 会話ログは残らない（`--no-session-persistence`）が、**走っているあいだ `sessions/<PID>.json` は出る。**
 *   放っておくと一覧に謎の行が現れて「返信待ち」の通知まで鳴るので、起こす場所を専用のフォルダにして
 *   `view/sessions.mjs` が cwd で外す。PID で外さないのは、同じ `~/.claude` を見るサーバーが
 *   2つ立つことがあり、相手の PID は分からないため
 */
import fs from 'node:fs';
import { spawnClaude, stopClaude, resolveClaudeBin } from '../os/claude.mjs';
import { directorDir } from '../shared/appdata.mjs';
import { oneLine } from '../shared/text.mjs';
import { SYSTEM_PROMPT, answerSchema, readAnswer } from './brief.mjs';

/** 使うモデル。軽い仕事なので haiku で足りる（実測で sonnet と同じものを1番に挙げた） */
export const DIRECTOR_MODEL = 'haiku';
/** 諦めるまで。上限の20本で 55 秒だったので、その2倍あまり */
export const DIRECTOR_TIMEOUT_MS = 120000;
/** 受け取る量の上限。頼んだ形なら数十KB */
const OUT_MAX = 2 * 1024 * 1024;

/**
 * @param {number} count 渡すセッションの数
 * @returns {string[]} argv。**材料は載せない**（標準入力で渡す。argv はほかのプロセスから見える）
 */
export function directorArgs(count) {
  return [
    '-p', '--model', DIRECTOR_MODEL,
    '--safe-mode', '--tools', '', '--no-session-persistence',
    '--output-format', 'json',
    '--system-prompt', SYSTEM_PROMPT,
    '--json-schema', JSON.stringify(answerSchema(count)),
  ];
}

/** 答えが読めないまま終わったときの理由 */
function failReason(code, err) {
  if (/unknown option/i.test(err)) return 'この claude は版が古く、まとめ役を呼べません。claude を更新してください';
  const why = oneLine(err, 300);
  return `まとめ役が途中で終わりました（code ${code ?? '不明'}）${why ? `: ${why}` : ''}`;
}

/**
 * まとめ役の口を作る。
 *
 * @param {object} [deps] テストから差し替える
 * @returns {{ask: Function, livePids: Function, shutdown: Function}}
 */
export function createDirector({
  resolve = resolveClaudeBin, spawnClaudeFn = spawnClaude, stop = stopClaude,
  dir = directorDir(), timeoutMs = DIRECTOR_TIMEOUT_MS,
} = {}) {
  let child = null;

  /**
   * 1回聞く。**投げない。**
   *
   * @param {string} material `buildMaterial` の文
   * @param {Array<object>} rows 渡した行
   * @returns {Promise<object>} `readAnswer` の戻り
   */
  async function ask(material, rows) {
    const bin = resolve();
    if (!bin.path) return { ok: false, reason: bin.reason ?? 'claude が見つかりません' };
    try {
      fs.mkdirSync(dir, { recursive: true });
    } catch (err) {
      return { ok: false, reason: `まとめ役の作業フォルダを作れませんでした（${err.code ?? err.message}）` };
    }
    const started = spawnClaudeFn({ bin: bin.path, args: directorArgs(rows.length), cwd: dir });
    if (!started.ok) return { ok: false, reason: `まとめ役を呼べませんでした: ${started.reason}` };

    const mine = started.child;
    child = mine;
    return new Promise((done) => {
      let out = '';
      let err = '';
      let gaveUp = null;
      const giveUp = (reason) => {
        if (gaveUp) return;
        gaveUp = reason;
        stop(mine).catch(() => {});
        finish({ ok: false, reason });
      };
      const timer = setTimeout(() => giveUp(`${Math.round(timeoutMs / 1000)}秒待っても答えが返りませんでした`), timeoutMs);
      function finish(result) {
        clearTimeout(timer);
        done(result);
      }
      mine.stdout.on('data', (s) => {
        out += s;
        if (out.length > OUT_MAX) giveUp('まとめ役の答えが長すぎました');
      });
      mine.stderr.on('data', (s) => { if (err.length < 4000) err += s; });
      mine.once('error', (e) => finish({ ok: false, reason: `まとめ役を呼べませんでした: ${e.message}` }));
      mine.once('close', (code) => {
        if (child === mine) child = null;
        // 失敗でも本文に理由（未ログインなど）が入っていることがあるので、読めるならそちらを出す
        finish(code === 0 || /^\s*[[{]/.test(out) ? readAnswer(out, rows) : { ok: false, reason: failReason(code, err) });
      });
      mine.stdin.end(material);
    });
  }

  return {
    ask,
    /** まだ動いている子。サーバーが落ちるときに木ごと落とすため */
    livePids: () => (child?.pid ? [child.pid] : []),
    /** 畳みにいく。待たなくてよい */
    shutdown: () => (child ? stop(child) : Promise.resolve()),
  };
}
