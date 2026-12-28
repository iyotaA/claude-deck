/**
 * 画面の節点の索引。層1。
 *
 * `index.html` に置いた id を、起動時に1回だけ引いて固定する
 * （数は書かない。前は「102 個」と書いてあり、節点を足すたびに腐っていた）。
 * **ここが「画面の節点の全一覧」。** 探すのに `querySelector` を書き散らさずに済む。
 *
 * もとは `store.js` に同居していた（あちらの 24% がこの塊だった）。
 * 分けたのは、持っているものの性質が違うから ―― こちらは**起動時に決まって二度と変わらない**
 * 参照の表で、あちらは**動くたびに書き換わる**状態。
 *
 * ## 外からキーを足さない
 *
 * かつて `drawer.js` が自分で組んだボタンを `dom.railList` と後から差していた。
 * 1つあるだけで、この表を読んでも画面の節点が分からなくなる
 * （実際、`dom.*` の参照を全部集めて突き合わせたとき `railList` だけが定義に無かった）。
 * JS が組む節点は、組んだファイルのモジュール変数に閉じる。
 *
 * ## 引いていない id がある
 *
 * `split-list` / `split-insp` は `resize.js` が名前を組み立てて動的に引く（`split-${name}`）。
 * `*-title`（`runform-title` / `settings-title` / `about-title` / `memo-title` / `today-title`）は
 * `aria-labelledby` の宛先で、JS からは触らない。`navrail` は左のレールの器で、
 * JS が触るのは中の札だけ（器ごと掴む用が無い）。**どれも「引き忘れ」ではない。**
 * 数は書かない（前は「4つ」と書いてあり、足すたびに腐っていた）。
 */

export const dom = {
  app: document.getElementById('app'),
  list: document.getElementById('list'),
  // 一覧の頭の1行。終了済みを上限で切ったときだけ「書庫へ」を出す（list.js の renderList）
  listCount: document.getElementById('list-count'),
  // 一覧の上の1行「離れてる間（35分）に：止まった 1・終わった 2」と「確認した」。
  // 中身は list.js の paintAway だけが書く（出すかどうかと言い方は away.js の bannerOf）
  awayLine: document.getElementById('away-line'),
  // 左のレール（#navrail）の頭の印（飾り）。絵は main.js が1回だけ差す。
  // レールそのものは JS から触らない（札は下の modeWork などで1つずつ引く）
  navrailLogo: document.getElementById('navrail-logo'),
  // 作業台の札の、止まっているものの数。list.js の renderRailBadge() だけが書く
  railBadge: document.getElementById('rail-badge'),
  // 枠の使用率（レールの輪）。list.js の renderRate() だけが書く
  rate: document.getElementById('rate'),
  detail: document.getElementById('detail'),
  // 詳細ペインそのもの。zoom.js が節点ごとモーダルへ運ぶので、器の側にも取っ手が要る。
  // **中身は組み直さない**（理由は zoom.js の冒頭）
  detailPane: document.getElementById('detail-pane'),
  // メモを書く窓。marks.js だけが使う
  memo: document.getElementById('memo'),
  memoFor: document.getElementById('memo-for'),
  memoInput: document.getElementById('memo-input'),
  memoMsg: document.getElementById('memo-msg'),
  memoSave: document.getElementById('memo-save'),
  memoClear: document.getElementById('memo-clear'),
  memoClose: document.getElementById('memo-close'),
  // 今日のまとめの窓と、その入口2つ（左のレール・書庫の頭）。today.js だけが使う
  today: document.getElementById('today'),
  todayOpen: document.getElementById('today-open'),
  archiveToday: document.getElementById('archive-today'),
  todayAgo: document.getElementById('today-ago'),
  todayDay: document.getElementById('today-day'),
  todayPrev: document.getElementById('today-prev'),
  todayNext: document.getElementById('today-next'),
  todayCopy: document.getElementById('today-copy'),
  todayClose: document.getElementById('today-close'),
  todayCloseFoot: document.getElementById('today-close-foot'),
  todayBody: document.getElementById('today-body'),
  todayMsg: document.getElementById('today-msg'),
  // 詳細の頭（題名・状態・場所・ボタン）。入力欄より前。detail.js が組む
  detailHead: document.getElementById('detail-head'),
  // 中央下の入力欄の器。詳細ペインの外に置いてあるので replaceChildren() で消えない
  composer: document.getElementById('composer'),
  live: document.getElementById('live'),
  // 上のバーの題（いまのモードの名前）。mode.js だけが書く
  pageTitle: document.getElementById('page-title'),
  // 上のバーの探す欄。押すとパレットが開く（配線は main.js）
  paletteOpen: document.getElementById('palette-open'),
  reload: document.getElementById('reload'),
  // 一覧の頭の右端の「すべて｜稼働中」。状態は store.onlyLive の1つで、配線は main.js
  showAll: document.getElementById('show-all'),
  showLive: document.getElementById('show-live'),
  // モードの札（左のレール。mode.js）。骨格の組み替えは .app のクラスが受け持つ
  modeWork: document.getElementById('mode-work'),
  modeArchive: document.getElementById('mode-archive'),
  modeUsage: document.getElementById('mode-usage'),
  modeGoals: document.getElementById('mode-goals'),
  modeDirector: document.getElementById('mode-director'),
  listPane: document.getElementById('list-pane'),
  // 一覧の開閉。作業台（.deck）の左上に固定してあり、#list-pane の外に居る（drawer.js）
  listToggle: document.getElementById('list-toggle'),
  listClose: document.getElementById('list-close'),
  scrim: document.getElementById('scrim'),
  // 右の紙。detail.js だけが使う。器は index.html に置いたまま作り直さず、
  // 中身（inspBody）だけを差し替える。開く口は詳細の頭の「数値」の絵（右のレールはやめた）。
  // 切り替え（inspTabs）の札は detail.js の initInspector が1回だけ組む
  insp: document.getElementById('insp'),
  inspTabs: document.getElementById('insp-tabs'),
  inspTitle: document.getElementById('insp-title'),
  inspClose: document.getElementById('insp-close'),
  inspBody: document.getElementById('insp-body'),
  liveHead: document.getElementById('live-head'),
  archiveHead: document.getElementById('archive-head'),
  archive: document.getElementById('archive'),
  archiveQ: document.getElementById('archive-q'),
  archiveDeep: document.getElementById('archive-deep'),
  archiveSort: document.getElementById('archive-sort'),
  archiveProject: document.getElementById('archive-project'),
  archiveSkill: document.getElementById('archive-skill'),
  archiveSkillField: document.getElementById('archive-skill-field'),
  archiveDays: document.getElementById('archive-days'),
  archiveClear: document.getElementById('archive-clear'),
  archiveCount: document.getElementById('archive-count'),
  // 拡大モーダルの「作業台で開く」。書庫から開いたときだけ出す
  zoomWork: document.getElementById('zoom-work'),
  // まとめ役。画面は director-tab.js、一覧の上の入口（directorOpen）は director.js
  directorHead: document.getElementById('director-head'),
  directorMsg: document.getElementById('director-msg'),
  directorTime: document.getElementById('director-time'),
  directorBusy: document.getElementById('director-busy'),
  directorNote: document.getElementById('director-note'),
  directorAsk: document.getElementById('director-ask'),
  director: document.getElementById('director'),
  directorOpen: document.getElementById('director-open'),
  // ゴール。画面は goals-tab.js、窓2つは goals.js
  goalsHead: document.getElementById('goals-head'),
  goalsOpen: document.getElementById('goals-open'),
  goalsClosed: document.getElementById('goals-closed'),
  goalsMsg: document.getElementById('goals-msg'),
  goalsNew: document.getElementById('goals-new'),
  goals: document.getElementById('goals'),
  goalForm: document.getElementById('goal-form'),
  goalFormTitle: document.getElementById('goal-form-title'),
  goalFormX: document.getElementById('goal-form-close'),
  goalTitle: document.getElementById('goal-title'),
  goalPurpose: document.getElementById('goal-purpose'),
  goalOut: document.getElementById('goal-out'),
  goalCriteria: document.getElementById('goal-criteria'),
  goalAdd: document.getElementById('goal-add'),
  goalJoin: document.getElementById('goal-join'),
  goalFormMsg: document.getElementById('goal-form-msg'),
  goalCancel: document.getElementById('goal-cancel'),
  goalSave: document.getElementById('goal-save'),
  goalPick: document.getElementById('goal-pick'),
  goalPickX: document.getElementById('goal-pick-close'),
  goalPickFor: document.getElementById('goal-pick-for'),
  goalPickList: document.getElementById('goal-pick-list'),
  goalPickMsg: document.getElementById('goal-pick-msg'),
  goalPickOff: document.getElementById('goal-pick-off'),
  goalPickNew: document.getElementById('goal-pick-new'),
  // 次のセッションへ引き継ぐ窓。handoff.js だけが使う
  handoff: document.getElementById('handoff'),
  handoffX: document.getElementById('handoff-close'),
  handoffFor: document.getElementById('handoff-for'),
  handoffRoles: document.getElementById('handoff-roles'),
  handoffText: document.getElementById('handoff-text'),
  handoffNotes: document.getElementById('handoff-notes'),
  handoffMsg: document.getElementById('handoff-msg'),
  handoffShow: document.getElementById('handoff-show'),
  handoffStart: document.getElementById('handoff-start'),
  handoffCopy: document.getElementById('handoff-copy'),
  // 横断の数値。usage-tab.js だけが使う
  usageHead: document.getElementById('usage-head'),
  usageNav: document.getElementById('usage-nav'),
  usage: document.getElementById('usage'),
  usageDays: document.getElementById('usage-days'),
  usageLimit: document.getElementById('usage-limit'),
  usageModel: document.getElementById('usage-model'),
  usageClear: document.getElementById('usage-clear'),
  usageCount: document.getElementById('usage-count'),
  // このアプリの説明。about.js だけが使う
  about: document.getElementById('about'),
  aboutOpen: document.getElementById('about-open'),
  aboutClose: document.getElementById('about-close'),
  aboutNav: document.getElementById('about-nav'),
  aboutStates: document.getElementById('about-states'),
  aboutKinds: document.getElementById('about-kinds'),
  aboutTags: document.getElementById('about-tags'),
  aboutMeters: document.getElementById('about-meters'),
  aboutRisks: document.getElementById('about-risks'),
  aboutVersion: document.getElementById('about-version'),
  // 通知の設定モーダル。settings.js だけが使う
  settings: document.getElementById('settings'),
  settingsOpen: document.getElementById('settings-open'),
  settingsClose: document.getElementById('settings-close'),
  settingsNav: document.getElementById('settings-nav'),
  settingsState: document.getElementById('settings-state'),
  // 「いまの様子」の節。足の1行は通知の節でしか出ないので、
  // 鳴らない理由はこちらにも置く（他の節を見ているあいだ辿り着けなくなる）
  settingsHealth: document.getElementById('settings-health'),
  settingsPath: document.getElementById('settings-path'),
  settingsMsg: document.getElementById('settings-msg'),
  settingsSave: document.getElementById('settings-save'),
  settingsTest: document.getElementById('settings-test'),
  setUrl: document.getElementById('set-url'),
  setUrlClear: document.getElementById('set-url-clear'),
  setUrlHint: document.getElementById('set-url-hint'),
  setSettle: document.getElementById('set-settle'),
  setIdle: document.getElementById('set-idle'),
  setRemind: document.getElementById('set-remind'),
  setDetail: document.getElementById('set-detail'),
  setStates: document.getElementById('set-states'),
  // Windows の通知の入り切りと、その添え書き（出せない理由もここ）
  setToast: document.getElementById('set-toast'),
  setToastNote: document.getElementById('set-toast-note'),
  // 起こしてよいフォルダ（settings.js）。**足した時点で保存する**ので、
  // 下の「保存」ボタン（通知のぶん）とは経路が別
  runDirs: document.getElementById('run-dirs'),
  runDirsN: document.getElementById('run-dirs-n'),
  runDirAdd: document.getElementById('run-dir-add'),
  runDirAddBtn: document.getElementById('run-dir-add-btn'),
  runDirsHint: document.getElementById('run-dirs-hint'),
  // 起こすときの既定（settings.js）。**こちらも触った時点で保存する**（作業フォルダと同じ）。
  // 欄の顔ぶれは起こすフォームと同じで、選択肢も同じ /api/runs/options から引く
  runDefMode: document.getElementById('rundef-mode'),
  runDefModelPick: document.getElementById('rundef-model-pick'),
  runDefModel: document.getElementById('rundef-model'),
  runDefEffort: document.getElementById('rundef-effort'),
  runDefBudget: document.getElementById('rundef-budget'),
  runDefHint: document.getElementById('rundef-hint'),
  runDefModelHint: document.getElementById('rundef-model-hint'),
  startupState: document.getElementById('startup-state'),
  startupLegacy: document.getElementById('startup-legacy'),
  startupError: document.getElementById('startup-error'),
  startupHow: document.getElementById('startup-how'),
  // セッションを起こすフォーム。run-form.js だけが使う。
  // **URL には持たせない**（syncQuery の一覧に入れていない）。
  // 書きかけの指示文がアドレス欄に出るし、共有した URL でフォームが開く意味も無い
  runformOpen: document.getElementById('runform-open'),
  runform: document.getElementById('runform'),
  runformClose: document.getElementById('runform-close'),
  runformMsg: document.getElementById('runform-msg'),
  runformStart: document.getElementById('runform-start'),
  runformShow: document.getElementById('runform-detail'),
  runCwd: document.getElementById('run-cwd'),
  runPrompt: document.getElementById('run-prompt'),
  runModelHint: document.getElementById('run-model-hint'),
  runMode: document.getElementById('run-mode'),
  runModelPick: document.getElementById('run-model-pick'),
  runModel: document.getElementById('run-model'),
  runEffort: document.getElementById('run-effort'),
  runBudget: document.getElementById('run-budget'),
  runNote: document.getElementById('run-note'),
  // めったに触らない3つの畳み。札にはいまの中身を書く
  // （「詳細設定」のような空の名前にすると、開かないと分からなくなる）
  runFold: document.getElementById('run-fold'),
  runFoldNote: document.getElementById('run-fold-note'),
  // 詳細ペインの拡大。zoom.js だけが使う。開いているかは dialog 自身に聞くので、
  // ここにも store にも旗を持たない
  zoom: document.getElementById('zoom'),
  zoomBody: document.getElementById('zoom-body'),
  zoomClose: document.getElementById('zoom-close'),
  // 拡大モーダルの「← 前／次の待ち →」と「止まっている i / N」
  zoomWaits: document.getElementById('zoom-waits'),
  zoomWaitsLabel: document.getElementById('zoom-waits-label'),
  zoomPrev: document.getElementById('zoom-prev'),
  zoomNext: document.getElementById('zoom-next'),
  // 画面の中のコマンド入力（Ctrl+K）。palette.js だけが使う。
  // 開いているかどうかも URL には持たせない（開いた状態を人に渡す意味が無い）
  palette: document.getElementById('palette'),
  palQ: document.getElementById('pal-q'),
  palList: document.getElementById('pal-list'),
  palMsg: document.getElementById('pal-msg'),
  // 更新のお知らせ。update.js だけが使う
  update: document.getElementById('update'),
  updateText: document.getElementById('update-text'),
  updateNote: document.getElementById('update-note'),
  updateAct: document.getElementById('update-act'),
  updateClose: document.getElementById('update-close'),
  updateTime: document.getElementById('update-time'),
  updateSteps: document.getElementById('update-steps'),
  // 更新の道中を覆うカード。これも update.js だけが使う
  updov: document.getElementById('updov'),
  updovRing: document.getElementById('updov-ring'),
  updovTitle: document.getElementById('updov-title'),
  updovNote: document.getElementById('updov-note'),
  updovSteps: document.getElementById('updov-steps'),
  updovTime: document.getElementById('updov-time'),
  updovBack: document.getElementById('updov-back'),
  updovAct: document.getElementById('updov-act'),
};
