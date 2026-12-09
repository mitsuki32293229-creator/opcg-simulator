import { effectText, KEYWORD_LABEL, COLORS, normColors } from './cards.js';
import { Game } from './engine.js';
import { CpuController } from './ai.js';
import { OldCpu } from './ai_classic.js';
import { cardsFromCSV, cardsToCSV, rowToCard, effectsToString, parseEffects } from './csv.js';
import { getRoom, Link, randCode } from './net.js';
import { getSampler, claudeSampler, getApiKey, setApiKey, readCardImage, checkRow, rowsToCSV } from './ocr.js';
import { initImages, getImage, setImage, deleteImage, renameImage, toCardImage, allImages, setTempImage, clearTempImages, imageCount, isImageData, persistent as imgPersistent } from './images.js';
import { textToEffects } from './autofx.js';
import { validateDeck, prebuiltDecks, loadDecks, saveDecks, DECK_SIZE, MAX_COPIES, unlimited } from './deck.js';

const app = document.getElementById('app');
const tip = document.getElementById('tooltip');
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ---------------- カードデータ ----------------
const CARD_KEY = 'opcg_sim_cards';
// 以前同梱していた架空のサンプルカード(ID が SMP- で始まる)は取り除く
const isOldSample = (id) => /^SMP-/.test(id || '');
await Promise.race([initImages(), new Promise((r) => setTimeout(r, 2500))]);
let CARDS = loadCards();
for (const id of Object.keys(allImages())) if (isOldSample(id)) deleteImage(id);
let DB = new Map(CARDS.map((c) => [c.id, c]));
function loadCards() {
  try {
    const c = JSON.parse(localStorage.getItem(CARD_KEY));
    if (Array.isArray(c)) {
      const kept = c.filter((x) => !isOldSample(x.id));
      if (kept.length !== c.length) localStorage.setItem(CARD_KEY, JSON.stringify(kept));
      return kept.map(normalize);
    }
  } catch {}
  return [];
}
function normalize(c) { const x = { keywords: [], effects: [], counter: 0, cost: 0, power: 0, colors: [], ...c }; x.colors = normColors(x.colors);
  // 効果の書き方(effects)が空でテキストがあるときは、テキストからよくある効果を自動で読み取る
  if (!x.effects.length && x.text) { try { const e = textToEffects(x.text); if (e.length) { x.effects = e; x.autoFx = true; } } catch {} }
  return x; }
function setCards(list) { CARDS = list.map(normalize); DB = new Map(CARDS.map((c) => [c.id, c])); }
const NO_CARDS = () => `<div class="panel notice"><b>カードがまだ登録されていません。</b><br>「カードデータ」画面で、カード画像の読み取り・CSVの読み込み・入力フォームからカードを追加してください。対戦するには、リーダー1枚と同じ色のカード50枚(同名4枚まで)が必要です。<br><button class="primary" data-go2="carddata">カードデータ画面へ</button></div>`;
const bindGo2 = () => app.querySelectorAll('[data-go2]').forEach((b) => b.addEventListener('click', () => go(b.dataset.go2)));
const allDecks = () => [...prebuiltDecks(CARDS), ...loadDecks()];
const TYPE_LABEL = { leader: 'リーダー', character: 'キャラ', event: 'イベント', stage: 'ステージ' };

// ---------------- カード描画 ----------------
function cardHtml(card, { inst, g, cls = '', small = false, hidden = false } = {}) {
  if (hidden) return `<div class="card back ${small ? 'small' : ''} ${cls}"></div>`;
  const col = card.colors[0] || '黒';
  const base = card.power || 0;
  const pow = inst && g ? g.power(inst) : base;
  const kws = (card.keywords || []).map((k) => KEYWORD_LABEL[k] || k).join('/');
  const hasEff = (card.effects || []).length ? '★' : '';
  const img = card.id && getImage(card.id);
  if (img) {
    return `<div class="card img ${card.type === 'leader' ? 'leader' : ''} ${inst?.rested ? 'rested' : ''} ${small ? 'small' : ''} ${cls}"
      data-uid="${inst ? inst.uid : ''}" data-id="${esc(card.id)}" style="background-image:url('${img}')" title="">
      ${inst && card.type !== 'event' && card.type !== 'stage' ? `<div class="pow ${pow > base ? 'up' : ''}">${pow}</div>` : ''}
      ${inst?.don ? `<div class="don">ドン×${inst.don}</div>` : ''}
    </div>`;
  }
  return `<div class="card c-${esc(col)} ${card.type === 'leader' ? 'leader' : ''} ${inst?.rested ? 'rested' : ''} ${small ? 'small' : ''} ${cls}"
    data-uid="${inst ? inst.uid : ''}" data-id="${esc(card.id)}">
    ${card.type !== 'leader' ? `<div class="cost">${card.cost}</div>` : ''}
    ${card.type === 'leader' ? `<div class="lifeN">ライフ${card.life}</div>` : `<div class="type">${TYPE_LABEL[card.type] || ''}</div>`}
    <div class="name">${esc(card.name)}${hasEff}</div>
    ${card.type !== 'event' && card.type !== 'stage' ? `<div class="pow ${pow > base ? 'up' : ''}">${pow}</div>` : ''}
    ${card.counter ? `<div class="ctr">+${card.counter}</div>` : ''}
    ${kws ? `<div class="kw">${esc(kws)}</div>` : ''}
    ${inst?.don ? `<div class="don">ドン×${inst.don}</div>` : ''}
  </div>`;
}
function cardDetail(card, inst, g) {
  if (!card) return '<span class="muted">カードにカーソルを合わせると詳細が表示されます</span>';
  const t = effectText(card);
  const img = getImage(card.id);
  return (img ? `<img class="bigimg" src="${img}" alt="">` : '') + `<h3>${esc(card.name)}</h3><div class="muted">${esc(card.id)} / ${TYPE_LABEL[card.type]} / ${esc(card.colors.join('・'))}${card.type !== 'leader' ? ' / コスト' + card.cost : ' / ライフ' + card.life}</div>`
    + (card.type !== 'event' ? `<div>パワー ${inst && g ? g.power(inst) : card.power}${card.counter ? ` / カウンター +${card.counter}` : ''}</div>` : '')
    + (inst?.don ? `<div>付与ドン!!:${inst.don}</div>` : '')
    + `<div style="margin-top:6px">${esc(t || '(効果なし)')}</div>`;
}
// スマホ(ホバーできない端末)では、タップで詳細を出さない。長押しで画面中央に出し、どこかをタップすると閉じる
const TOUCH = matchMedia('(hover: none)').matches;
let suppressClick = 0;
function hideTip() { tip.hidden = true; tip.classList.remove('sheet'); }
if (TOUCH) {
  document.addEventListener('pointerdown', (e) => { if (!tip.hidden && !e.target.closest('.card')) hideTip(); }, true);
  document.addEventListener('click', (e) => { if (Date.now() < suppressClick) { e.stopPropagation(); e.preventDefault(); } }, true);
  tip.addEventListener('click', hideTip);
}
function bindTooltip(root, lookup, db = DB) {
  root.querySelectorAll('.card[data-id]').forEach((el) => {
    const fill = () => {
      const r = lookup ? lookup(el) : {};
      const card = r.inst?.card || db.get(el.dataset.id); if (!card) return false;
      tip.innerHTML = cardDetail(card, r.inst, r.g); tip.hidden = false; return true;
    };
    if (TOUCH) {
      let timer = null, sx = 0, sy = 0;
      el.addEventListener('pointerdown', (e) => {
        hideTip(); sx = e.clientX; sy = e.clientY; clearTimeout(timer);
        timer = setTimeout(() => { if (fill()) { tip.classList.add('sheet'); tip.style.left = tip.style.top = ''; suppressClick = Date.now() + 700; } }, 450);
      });
      el.addEventListener('pointermove', (e) => { if (Math.abs(e.clientX - sx) + Math.abs(e.clientY - sy) > 12) clearTimeout(timer); });
      ['pointerup', 'pointercancel', 'pointerleave'].forEach((ev) => el.addEventListener(ev, () => clearTimeout(timer)));
      el.addEventListener('contextmenu', (e) => e.preventDefault());
      return;
    }
    el.addEventListener('mouseenter', () => {
      if (!fill()) return;
      const b = el.getBoundingClientRect();
      tip.style.left = Math.min(b.right + 8, innerWidth - 310) + 'px'; tip.style.top = Math.max(8, Math.min(b.top, innerHeight - 200)) + 'px';
    });
    el.addEventListener('mouseleave', () => { tip.hidden = true; });
  });
}

// ---------------- 画面切替 ----------------
let current = null;
const screens = { menu: renderMenu, setup: renderSetup, online: () => renderOnline(), builder: renderBuilder, carddata: renderCardData };
function go(name, arg) {
  hideTip(); document.body.classList.remove('in-battle');
  if (current?.cleanup) current.cleanup();
  current = null;
  (screens[name] || renderMenu)(arg);
}
document.querySelectorAll('nav button').forEach((b) => b.addEventListener('click', () => go(b.dataset.go)));

function renderMenu() {
  app.innerHTML = `<div class="menu panel">
    <h2>海賊カードバトル シミュレーター</h2>
    <p class="muted">ワンピースカードゲームのルールで遊べる対戦シミュレーターです。登録カード ${CARDS.length} 枚。</p>
    ${CARDS.length ? '' : NO_CARDS()}
    <button class="big primary" data-go2="setup">CPUと対戦する</button>
    <button class="big primary" data-go2="online">プレイヤーと対戦する(オンライン)</button>
    <button class="big" data-go2="builder">デッキ構築</button>
    <button class="big" data-go2="carddata">カードデータの管理</button>
    <p class="muted">ルール:デッキ50枚+リーダー1枚、同名4枚まで、リーダーと同じ色のみ。ドン!!デッキ10枚。<br>リーダーのライフが0の時にダメージを受けるか、デッキが0枚になると敗北。</p>
  </div>`;
  bindGo2();
}

// ---------------- 対戦準備 ----------------
function renderSetup() {
  const decks = allDecks().filter((d) => validateDeck(d, DB).length === 0);
  const opts = decks.map((d, i) => `<option value="${i}">${esc(d.name)}(${esc(DB.get(d.leader).colors.join('・'))})</option>`).join('');
  app.innerHTML = `<div class="menu panel" style="text-align:left">
    <h2>対戦の準備</h2>
    <p>あなたのデッキ<br><select id="myDeck" style="width:100%">${opts}</select></p>
    <p>CPUのデッキ<br><select id="cpuDeck" style="width:100%"><option value="-1">ランダム</option>${opts}</select></p>
    <p>先攻・後攻<br><select id="first"><option value="r">ランダム</option><option value="0">先攻</option><option value="1">後攻</option></select></p>
    <p>CPUの強さ<br><select id="level"><option value="easy">よわい</option><option value="classic">ふつう</option><option value="hard" selected>つよい</option></select></p>
    <p>CPUの速さ<br><select id="speed"><option value="1200">ゆっくり</option><option value="700" selected>ふつう</option><option value="250">はやい</option></select></p>
    <button class="big primary" id="start" ${decks.length ? '' : 'disabled'}>対戦開始</button>
    ${decks.length ? '' : (CARDS.length ? '<p class="err">使えるデッキがありません。デッキ構築で50枚のデッキを作成してください。</p><button data-go2="builder">デッキ構築へ</button>' : NO_CARDS())}
  </div>`;
  bindGo2();
  app.querySelector('#start').onclick = () => {
    const my = decks[+app.querySelector('#myDeck').value];
    let ci = +app.querySelector('#cpuDeck').value; if (ci < 0) ci = Math.floor(Math.random() * decks.length);
    const f = app.querySelector('#first').value;
    startBattle({ my, cpu: decks[ci], first: f === 'r' ? undefined : +f, delay: +app.querySelector('#speed').value, level: app.querySelector('#level').value });
  };
}

// ---------------- 対戦画面 ----------------
const PHASE = { setup: '準備', refresh: 'リフレッシュ', draw: 'ドロー', don: 'ドン!!', main: 'メイン', end: 'エンド', over: '終了' };
const STEP = { attack: 'アタック', block: 'ブロック', counter: 'カウンター', damage: 'ダメージ' };

function startBattle(cfg) {
  const ui = newBattleUi({ oppLabel: 'CPU', onAgain: () => startBattle(cfg) });
  const g = new Game({
    cardDb: DB, decks: [cfg.my, cfg.cpu], controllers: [humanController(ui), (cfg.level === 'classic' ? new OldCpu({ delay: cfg.delay }) : new CpuController({ delay: cfg.delay, level: cfg.level || 'hard' }))],
    names: ['あなた', 'CPU'], firstPlayer: cfg.first, onUpdate: () => ui.render(),
  });
  ui.g = g;
  current = { cleanup: () => { g.aborted = true; ui.cancelPending(); } };
  ui.render();
  g.run().catch((e) => { console.error(e); app.insertAdjacentHTML('afterbegin', `<p class="err">エラーが発生しました: ${esc(e.message)}</p>`); });
}

function humanController(ui) {
  return {
    mainAction: () => new Promise((res) => { ui.pendingMain = res; ui.render(); }),
    choose: (g, pi, req) => new Promise((res) => { ui.pendingChoice = { req, res }; ui.render(); }),
    confirm: (g, pi, req) => new Promise((res) => { ui.pendingConfirm = { req, res }; ui.render(); }),
  };
}

// 対戦画面。ui.g は本物の Game か、オンライン対戦のゲスト側では同じ形の「見える情報だけのゲーム」
function newBattleUi(opts) {
  const ui = { selected: null, pendingMain: null, pendingChoice: null, pendingConfirm: null, g: null, oppLabel: 'CPU', banner: '', onResign: null, onAgain: null, overNote: '', dead: false, ...opts };
  ui.cancelPending = () => { ui.pendingMain?.({ type: 'end' }); ui.pendingChoice?.res(null); ui.pendingConfirm?.res(false); ui.pendingMain = ui.pendingChoice = ui.pendingConfirm = null; };
  const resolveMain = (act) => { const r = ui.pendingMain; ui.pendingMain = null; ui.selected = null; r(act); ui.render(); };
  const resolveChoice = (x) => { const p = ui.pendingChoice; ui.pendingChoice = null; p.res(x); ui.render(); };
  const resolveConfirm = (v) => { const p = ui.pendingConfirm; ui.pendingConfirm = null; p.res(v); ui.render(); };
  ui.render = render;
  return ui;

  function render() {
    const g = ui.g;
    if (!g || g.aborted || ui.dead) return;
    hideTip();
    const me = g.players[0], op = g.players[1];
    const legal = ui.pendingMain ? g.legalActions(0) : [];
    const choiceUids = new Set(ui.pendingChoice ? ui.pendingChoice.req.options.map((o) => o.uid) : []);
    const sel = ui.selected;
    const attackTargets = new Set(legal.filter((a) => a.type === 'attack' && a.uid === sel).map((a) => a.target));
    const playable = new Set(legal.filter((a) => a.type === 'play').map((a) => a.uid));
    const fieldCard = (x, hiddenHand) => {
      let cls = '';
      if (x.uid === sel) cls += ' selected';
      if (attackTargets.has(x.uid)) cls += ' target';
      if (choiceUids.has(x.uid)) cls += ' option';
      if (playable.has(x.uid)) cls += ' playable';
      if (g.battle && (g.battle.atk === x || g.battle.tgt === x)) cls += ' target';
      return cardHtml(x.card, { inst: x, g, cls, hidden: hiddenHand });
    };
    const dons = (p) => `<span class="don-area" title="ドン!! アクティブ${p.donActive} / レスト${p.donRested} / ドン!!デッキ残り${p.donDeck}">${'<i class="don-chip"></i>'.repeat(p.donActive)}${'<i class="don-chip r"></i>'.repeat(p.donRested)}<small>${p.donActive}/${p.donActive + p.donRested}</small></span>`;
    const bar = (p, who) => `<div class="bar"><b class="who">${esc(p.name)}</b>${dons(p)}<span class="stat">手札<b>${p.hand.length}</b></span></div>`;
    const lifeStack = (p) => `<div class="pile life" title="ライフ ${p.life.length}"><div class="stack">${'<i></i>'.repeat(Math.min(p.life.length, 5))}</div><span>ライフ</span><b>${p.life.length}</b></div>`;
    const piles = (p) => `<div class="piles"><div class="pile deck"><div class="stack one"><i></i></div><span>デッキ</span><b>${p.deck.length}</b></div><div class="pile trash"><span>トラッシュ</span><b>${p.trash.length}</b></div></div>`;
    const mat = (p) => `<div class="mat">${lifeStack(p)}<div class="field">${fieldCard(p.leader)}<div class="chars">${p.chars.map((c) => fieldCard(c)).join('') || '<span class="empty">キャラなし</span>'}</div>${p.stage ? `<div class="stage-slot"><span>ステージ</span>${fieldCard(p.stage)}</div>` : ''}</div>${piles(p)}</div>`;

    let center = (ui.banner ? `<div class="banner ${ui.banner.includes('class="ok"') ? 'ok' : ''}">${ui.banner}</div>` : '') + `<div class="phase"><span class="turn-no">T${g.turn}</span><span class="${g.active === 0 ? 'mine' : 'theirs'}">${g.active === 0 ? 'あなた' : esc(ui.oppLabel)}のターン</span><span>${PHASE[g.phase] || g.phase}${g.battle ? ' › ' + STEP[g.battle.step] : ''}</span></div>`;
    if (g.battle) center += `<div class="clash"><b>${esc(g.battle.atk.card.name)}</b> <span class="pw">${g.power(g.battle.atk)}</span> ⚔ <b>${esc(g.battle.tgt.card.name)}</b> <span class="pw">${g.power(g.battle.tgt)}</span></div>`;
    if (ui.pendingMain) center += `<div class="hint">${sel ? '下のボタンで操作するか、赤枠の相手をタップしてアタック' : '光っている手札は使えます。キャラ・リーダーを選ぶとアタックやドン!!付与'}</div><button class="primary end" id="endTurn">ターン終了</button>`;
    else if (!ui.pendingChoice && !ui.pendingConfirm && g.phase !== 'over') center += `<div class="muted">${g.active === 0 ? '処理中…' : esc(ui.oppLabel) + 'が考え中…'}</div>`;
    if (ui.onResign && g.phase !== 'over') center += `<div style="text-align:right"><button id="resign">投了する</button></div>`;
    if (ui.pendingChoice) {
      const { req } = ui.pendingChoice;
      const isOp = (o) => String(o.card.id).startsWith('op:');
      const ops = req.options.filter(isOp);
      const offField = req.options.filter((o) => !g.onField(o) && !isOp(o));
      center += `<div class="prompt"><div>${esc(req.prompt)}</div>
        ${ops.length ? `<div class="opbtns">${ops.map((o) => `<button data-op="${o.uid}">${esc(o.card.name)}</button>`).join('')}</div>`
          : offField.length ? `<div class="opts">${offField.map((o) => cardHtml(o.card, { inst: o, g, cls: 'option', small: true })).join('')}</div>` : '<div class="muted">青枠のカードをクリックして選択</div>'}
        ${req.optional ? `<button id="skip" ${ops.length ? 'class="primary"' : ''}>${req.kind === 'manualOp' ? '処理を終える' : req.kind === 'manualParam' ? '戻る' : '選ばない / 使わない'}</button>` : ''}</div>`;
    }
    if (ui.pendingConfirm) {
      const { req } = ui.pendingConfirm;
      center += `<div class="prompt"><div>${esc(req.prompt)}</div>
        ${req.card ? `<div class="opts">${cardHtml(req.card.card, { small: true })}</div><div class="muted">${esc(effectText(req.card.card))}</div>` : ''}
        ${req.kind === 'mulligan' ? `<div class="opts">${me.hand.map((h) => cardHtml(h.card, { small: true })).join('')}</div>` : ''}
        <button class="primary" id="yes">はい</button><button id="no">いいえ</button></div>`;
    }

    // 選択中カードのアクション
    let actions = '';
    const selInst = sel && [...me.hand, me.leader, ...me.chars, me.stage].find((x) => x && x.uid === sel);
    if (selInst && ui.pendingMain) {
      const mine = legal.filter((a) => a.uid === sel);
      actions = mine.map((a, i) => {
        let label = '';
        if (a.type === 'play') label = `${selInst.card.type === 'event' ? '発動' : selInst.card.type === 'stage' ? 'ステージを出す' : '登場'}(コスト${selInst.card.cost})`;
        if (a.type === 'attachDon') label = 'ドン!!を1枚付与';
        if (a.type === 'attack') { const t = g.findOnField(a.target); label = `アタック → ${t === op.leader ? '相手リーダー' : '「' + t.card.name + '」'}(${g.power(t)})`; }
        if (a.type === 'activate') label = a.effect === 'manual' ? '起動メインを使う(手で処理)' : '起動メインを使う';
        if (a.type === 'manual') label = 'その他の効果を手で処理する';
        return `<button data-act="${i}">${esc(label)}</button>`;
      }).join('');
      if (mine.some((a) => a.type === 'attachDon') && me.donActive > 1) actions += `<button data-act="allDon">ドン!!を全部(${me.donActive}枚)付与</button>`;
      ui._mine = mine;
    }

    if (actions) center += `<div class="panel actions"><div class="sel-name">${esc(selInst.card.name)}</div>${actions}<button id="unsel">選択解除</button></div>`;
    app.innerHTML = `<div class="battle">
      <div class="board">
        <div class="side opp">
          ${bar(op)}
          <div class="hand opp-hand">${op.hand.map(() => '<i class="mini-back"></i>').join('')}</div>
          ${mat(op)}
        </div>
        <div class="center">${center}</div>
        <div class="side me">
          ${mat(me)}
          ${bar(me)}
          <div class="hand">${me.hand.map((h) => fieldCard(h)).join('')}</div>
        </div>
      </div>
      <div class="side-panel">
        <div class="panel detail">${selInst ? cardDetail(selInst.card, selInst, g) : `<span class="muted">${TOUCH ? 'カードを長押しで詳細' : 'カードにカーソルを合わせると詳細'}</span>`}</div>
        <details class="logbox" ${ui.logOpen ?? !matchMedia('(max-width: 900px)').matches ? 'open' : ''}><summary>ログ</summary><div class="log" id="log">${g.logs.slice(-200).map((l) => `<div class="${l.msg.startsWith('──') ? 'turn' : ''}">${esc(l.msg)}</div>`).join('')}</div></details>
      </div>
    </div>
    ${g.phase === 'over' ? `<div class="overlay"><div class="panel"><h2>${g.winner === 0 ? '勝利!' : g.winner === 1 ? '敗北…' : '引き分け'}</h2>
      <p>${esc(ui.overNote || g.logs[g.logs.length - 1]?.msg || '')}</p>${ui.onAgain ? '<button class="primary" id="again">もう一度</button>' : ''}<button id="toMenu">メニューへ</button></div></div>` : ''}`;

    const log = app.querySelector('#log'); log.scrollTop = log.scrollHeight;
    app.querySelector('.logbox').addEventListener('toggle', (e) => { ui.logOpen = e.target.open; if (e.target.open) log.scrollTop = log.scrollHeight; });
    app.querySelector('#unsel')?.addEventListener('click', () => { ui.selected = null; render(); });
    document.body.classList.add('in-battle');
    bindTooltip(app, (el) => ({ inst: el.dataset.uid ? findAny(+el.dataset.uid) : null, g }));
    app.querySelector('#endTurn')?.addEventListener('click', () => resolveMain({ type: 'end' }));
    app.querySelector('#skip')?.addEventListener('click', () => resolveChoice(null));
    app.querySelectorAll('[data-op]').forEach((b) => b.addEventListener('click', () => onCardClick(+b.dataset.op)));
    app.querySelector('#yes')?.addEventListener('click', () => resolveConfirm(true));
    app.querySelector('#no')?.addEventListener('click', () => resolveConfirm(false));
    app.querySelector('#again')?.addEventListener('click', () => ui.onAgain());
    app.querySelector('#resign')?.addEventListener('click', (e) => { if (e.target.textContent !== '本当に投了') { e.target.textContent = '本当に投了'; return; } ui.onResign(); });
    app.querySelector('#toMenu')?.addEventListener('click', () => go('menu'));
    app.querySelectorAll('[data-act]').forEach((b) => b.addEventListener('click', () => {
      const v = b.dataset.act;
      if (v === 'allDon') resolveMain({ type: 'attachDon', uid: sel, n: me.donActive });
      else resolveMain(ui._mine[+v]);
    }));
    app.querySelectorAll('.card[data-uid]').forEach((el) => el.addEventListener('click', () => onCardClick(+el.dataset.uid)));
  }

  function findAny(uid) {
    const g = ui.g;
    for (const p of g.players) for (const x of [p.leader, ...p.chars, p.stage, ...p.hand, ...p.trash]) if (x && x.uid === uid) return x;
    if (ui.pendingChoice) return ui.pendingChoice.req.options.find((o) => o.uid === uid);
    if (ui.pendingConfirm?.req.card?.uid === uid) return ui.pendingConfirm.req.card;
    return null;
  }

  function onCardClick(uid) {
    if (ui.pendingChoice) {
      const o = ui.pendingChoice.req.options.find((x) => x.uid === uid);
      if (o) resolveChoice(o);
      return;
    }
    if (!ui.pendingMain) return;
    // 攻撃対象のクリック
    const g = ui.g;
    if (ui.selected) {
      const atk = g.legalActions(0).find((a) => a.type === 'attack' && a.uid === ui.selected && a.target === uid);
      if (atk) { resolveMain(atk); return; }
    }
    const me = g.players[0];
    const mine = [...me.hand, me.leader, ...me.chars, me.stage].some((x) => x && x.uid === uid);
    ui.selected = mine ? (ui.selected === uid ? null : uid) : null;
    render();
  }
}

// ---------------- オンライン対戦 ----------------
// ホスト(部屋を作った人)のページがルール処理をすべて行い、ゲストには「ゲストが見てよい情報」だけを送る。
const NICK_KEY = 'opcg_sim_nick';
const loadNick = () => { try { return localStorage.getItem(NICK_KEY) || ''; } catch { return ''; } };
const saveNick = (n) => { try { localStorage.setItem(NICK_KEY, n); } catch {} };
const KW_OK = new Set(Object.keys(KEYWORD_LABEL));
const clampN = (v, lo, hi, def = 0) => { const n = Math.floor(Number(v)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : def; };

// 相手から届いたカード定義を安全な形にする
function sanitizeDef(d, newId) {
  if (!d || typeof d !== 'object' || typeof d.id !== 'string' || typeof d.name !== 'string') throw new Error('カード定義が不正です');
  if (!['leader', 'character', 'event', 'stage'].includes(d.type)) throw new Error('カードの種類が不正です');
  let effects = [];
  try { effects = parseEffects(effectsToString(d.effects || [])); } catch { effects = []; }
  for (const e of effects) for (const a of e.actions) {
    for (const k of ['n', 'amount', 'maxCost', 'maxPower']) if (a[k] != null) a[k] = clampN(a[k], k === 'amount' ? -20000 : 0, k === 'n' ? 10 : 99999, 1);
    if (e.cond?.don != null) e.cond.don = clampN(e.cond.don, 0, 10);
    if (e.cost?.restDon != null) e.cost.restDon = clampN(e.cost.restDon, 0, 10);
  }
  const c = {
    id: newId ?? d.id.slice(0, 40), origId: typeof d.origId === 'string' ? d.origId.slice(0, 40) : d.id.slice(0, 40),
    name: d.name.slice(0, 60), type: d.type,
    colors: (Array.isArray(d.colors) ? d.colors : []).filter((x) => typeof x === 'string').map((x) => x.slice(0, 4)).slice(0, 3),
    cost: clampN(d.cost, 0, 20), power: clampN(d.power, 0, 30000), counter: clampN(d.counter, 0, 5000),
    keywords: (Array.isArray(d.keywords) ? d.keywords : []).filter((k) => KW_OK.has(k)), effects,
  };
  if (!c.colors.length) c.colors = ['黒'];
  if (c.type === 'leader') c.life = clampN(d.life, 1, 10, 5);
  if (typeof d.text === 'string') c.text = d.text.slice(0, 800);
  if (Array.isArray(d.traits)) c.traits = d.traits.filter((x) => typeof x === 'string').map((x) => x.slice(0, 30)).slice(0, 6);
  return c;
}

class RemoteController {
  constructor(onPending) { this.seq = 0; this.wait = null; this.onPending = onPending; }
  ask(p) { return new Promise((res) => { p.n = ++this.seq; this.wait = { p, res }; this.onPending(); }); }
  answer(n, v) { if (!this.wait || this.wait.p.n !== n) return; const w = this.wait; this.wait = null; w.res(v); }
  cancel() { if (!this.wait) return; const w = this.wait; this.wait = null; w.res(w.p.type === 'main' ? { type: 'end' } : w.p.type === 'confirm' ? false : null); }
  mainAction(g, pi) { return this.ask({ type: 'main', legal: g.legalActions(pi) }); }
  choose(g, pi, req) { return this.ask({ type: 'choose', req }).then((u) => req.options.find((o) => o.uid === u) || null); }
  confirm(g, pi, req) { return this.ask({ type: 'confirm', req }).then((v) => v === true); }
}

// ホスト → ゲストに送る「見てよい情報」
function buildView(g, pi, pending, sent) {
  const defs = {};
  const need = (card) => { if (!sent.has(card.id)) { sent.add(card.id); defs[card.id] = card; } return card.id; };
  const I = (x) => ({ u: x.uid, c: need(x.card), r: x.rested ? 1 : 0, d: x.don, p: g.power(x) });
  const side = (p, mine) => ({ n: p.name, L: I(p.leader), C: p.chars.map(I), S: p.stage ? I(p.stage) : null, H: mine ? p.hand.map(I) : p.hand.length, lf: p.life.length, dk: p.deck.length, tr: p.trash.length, da: p.donActive, dr: p.donRested, dd: p.donDeck });
  let pd = null;
  if (pending) {
    const { p } = pending;
    if (p.type === 'main') pd = { type: 'main', n: p.n, legal: p.legal };
    if (p.type === 'choose') pd = { type: 'choose', n: p.n, kind: p.req.kind, prompt: p.req.prompt, optional: !!p.req.optional, options: p.req.options.map(I) };
    if (p.type === 'confirm') pd = { type: 'confirm', n: p.n, kind: p.req.kind, prompt: p.req.prompt, card: p.req.card ? I(p.req.card) : null };
  }
  const w = g.winner == null ? null : g.winner === -1 ? -1 : g.winner === pi ? 0 : 1;
  const v = { t: g.turn, a: g.active === pi ? 0 : 1, ph: g.phase, w, b: g.battle ? { a: g.battle.atk.uid, t: g.battle.tgt.uid, s: g.battle.step } : null,
    lg: g.logs.slice(-40).map((l) => l.msg), me: side(g.players[pi], true), op: side(g.players[1 - pi], false), pd };
  return { v, defs };
}

// ゲスト側:受け取った情報から、対戦画面が使う形のゲームを組み立てる
function viewGame(v, defs) {
  const card = (id) => defs.get(id) || { id: String(id), name: '(不明なカード)', type: 'character', colors: ['黒'], cost: 0, power: 0, counter: 0, keywords: [], effects: [] };
  const mk = (o, owner) => ({ uid: Number(o.u), card: card(o.c), rested: !!o.r, don: clampN(o.d, 0, 10), pw: clampN(o.p, -99999, 99999), owner, mods: [] });
  const P = (s, idx, mine) => ({
    name: String(s.n || ''), leader: mk(s.L, idx), chars: (s.C || []).map((c) => mk(c, idx)), stage: s.S && typeof s.S === 'object' ? mk(s.S, idx) : null,
    hand: mine ? (s.H || []).map((h) => mk(h, idx)) : Array.from({ length: clampN(s.H, 0, 99) }),
    life: Array.from({ length: clampN(s.lf, 0, 20) }), deck: Array.from({ length: clampN(s.dk, 0, 99) }), trash: Array.from({ length: clampN(s.tr, 0, 99) }),
    donActive: clampN(s.da, 0, 20), donRested: clampN(s.dr, 0, 20), donDeck: clampN(s.dd, 0, 20),
  });
  const players = [P(v.me, 0, true), P(v.op, 1, false)];
  const find = (uid) => { for (const p of players) for (const x of [p.leader, ...p.chars, p.stage]) if (x && x.uid === uid) return x; return null; };
  const legal = v.pd?.type === 'main' && Array.isArray(v.pd.legal) ? v.pd.legal : [];
  const atk = v.b && find(v.b.a), tgt = v.b && find(v.b.t);
  return {
    players, turn: clampN(v.t, 0, 999), active: v.a === 0 ? 0 : 1, phase: String(v.ph || ''), winner: v.w, aborted: false,
    logs: (Array.isArray(v.lg) ? v.lg : []).map((m) => ({ msg: String(m) })),
    power: (x) => x.pw ?? x.card.power ?? 0, onField: (x) => !!find(x.uid), findOnField: find, isLeader: (x) => players.some((p) => p.leader === x),
    legalActions: () => legal, battle: atk && tgt ? { atk, tgt, step: v.b.s } : null, mk,
  };
}

function renderOnline(msg = '') {
  const decks = allDecks().filter((d) => validateDeck(d, DB).length === 0);
  app.innerHTML = `<div class="menu panel" style="text-align:left;max-width:720px">
    <h2>オンライン対戦(プレイヤー同士)</h2>
    <p class="muted">部屋を作ると部屋コードが表示されます。相手にコードを伝え、相手が同じ画面で「部屋に入る」とデッキを選んで対戦が始まります。<br>
    <span id="howto"></span></p>
    <div id="omsg">${msg}</div>
    <p>ニックネーム<br><input id="nick" maxlength="16" value="${esc(loadNick())}" placeholder="例: ミツキ"></p>
    <p>使うデッキ<br><select id="odeck" style="width:100%">${decks.map((d, i) => `<option value="${i}">${esc(d.name)}</option>`).join('')}${decks.length ? '' : '<option value="">(使えるデッキがありません)</option>'}</select>
      <span class="muted">デッキがなくても、部屋に入る側はホストのデッキを借りられます。</span></p>
    <div class="panel"><b>部屋を作る</b><br><button class="primary" id="host" ${decks.length ? '' : 'disabled'}>部屋を作る</button></div>
    <div class="panel" style="margin-top:8px"><b>部屋に入る</b><br><input id="code" maxlength="8" placeholder="部屋コード" style="width:140px;text-transform:lowercase"> <button class="primary" id="join">部屋に入る</button></div>
  </div>`;
  const nick = () => { const n = app.querySelector('#nick').value.trim().slice(0, 16) || 'プレイヤー'; saveNick(n); return n; };
  getRoom().then((r) => {
    const h = app.querySelector('#howto'); if (!h) return;
    h.textContent = r.kind === 'claude'
      ? '相手もこのページを開ける必要があります。ページの共有メニューから相手を招待し、権限は「操作できる(Contributor)」以上にしてください。'
      : '相手にはこのページのURLと部屋コードを伝えてください。通信は相手のブラウザと直接つながります(接続の仲介に無料の公開サーバーを使います)。';
  });
  app.querySelector('#host').onclick = () => hostOnline(nick(), decks[+app.querySelector('#odeck').value]);
  app.querySelector('#join').onclick = () => {
    const code = app.querySelector('#code').value.trim().toLowerCase();
    if (!/^[a-z0-9]{4,8}$/.test(code)) { app.querySelector('#omsg').innerHTML = '<p class="err">部屋コードを入力してください</p>'; return; }
    guestOnline(nick(), code, decks);
  };
}

async function hostOnline(nick, deck) {
  const room = await getRoom();
  if (!room) return renderOnline('<p class="err">オンライン対戦を使えません。</p>');
  const code = randCode();
  let named;
  try { named = await room.join('opcg-' + code, 'host'); } catch (e) { return renderOnline(`<p class="err">部屋を作れませんでした(${esc(e?.message || e?.code || '')})。</p>`); }
  const link = new Link(named, room.kind === 'p2p');
  const lendable = allDecks().filter((d) => validateDeck(d, DB).length === 0).slice(0, 20);
  named.presence({ role: 'host', nick, decks: lendable.map((d) => d.name.slice(0, 40)) }).catch(() => {});
  let guest = null, token = null, g = null, ui = null, remote = null, sent = new Set(), dcTimer = null, viewTimer = null, viewSeq = 0, guestNick = '';
  let closed = false;
  const close = () => { if (closed) return; closed = true; clearInterval(dcTimer); clearTimeout(viewTimer); try { link.send('*', { t: 'bye' }); } catch {} setTimeout(() => link.close(), 600); clearTempImages(); };
  current = { cleanup: () => { if (g && g.phase !== 'over') { g.forceEnd(1, `${nick} が退出`); remote?.cancel(); ui?.cancelPending(); pushView(true); } if (g) g.aborted = true; close(); } };

  const lobby = (extra = '') => {
    app.innerHTML = `<div class="menu panel"><h2>部屋を作りました</h2><p>部屋コード</p><div class="code">${esc(code)}</div>
      <p class="muted">相手にこのコードを伝えてください。相手が入ると対戦が始まります。</p>${extra}<button id="cancel">やめる</button></div>`;
    app.querySelector('#cancel').onclick = () => go('online');
  };
  lobby();

  function pushView(now = false) {
    if (!guest || !g) return;
    clearTimeout(viewTimer);
    const send = () => {
      const { v, defs } = buildView(g, 1, remote.wait, sent);
      link.send(guest, { t: 'view', seq: ++viewSeq, v, defs });
      for (const c of Object.values(defs)) { const img = getImage(c.id); if (img && !c.id.startsWith('g:')) link.send(guest, { t: 'img', id: c.id, d: img }, true); }
    };
    if (now) send(); else viewTimer = setTimeout(send, 120);
  }

  function startGame(gdeck, mdb) {
    remote = new RemoteController(() => pushView());
    ui = newBattleUi({ oppLabel: guestNick, onResign: () => { g.forceEnd(1, `${nick} が投了`); remote.cancel(); ui.cancelPending(); } });
    g = new Game({ cardDb: mdb, decks: [deck, gdeck], controllers: [humanController(ui), remote], names: [nick, guestNick], onUpdate: () => { ui.render(); pushView(); } });
    ui.g = g;
    ui.banner = `<span class="ok">オンライン対戦中(部屋 ${esc(code)})</span>`;
    ui.render();
    g.run().then(() => pushView(true)).catch((e) => { console.error(e); app.insertAdjacentHTML('afterbegin', `<p class="err">エラー: ${esc(e.message)}</p>`); });
  }

  link.on((m, from) => {
    if (m.t === 'pool?') {
      if (g || (guest && guest !== from)) return;
      link.send(from, { t: 'pool', cards: CARDS });
      for (const c of CARDS) { const img = getImage(c.id); if (img) link.send(from, { t: 'img', id: c.id, d: img }, true); }
      return;
    }
    if (m.t === 'join') {
      if (g) {
        if (typeof m.token === 'string' && m.token === token) {
          guest = from; sent = new Set(); clearInterval(dcTimer); dcTimer = null;
          ui.banner = `<span class="ok">${esc(guestNick)} が再接続しました</span>`; ui.render();
          link.send(guest, { t: 'start', host: nick }); pushView(true);
        } else link.send(from, { t: 'full' });
        return;
      }
      if (guest && guest !== from) { link.send(from, { t: 'full' }); return; }
      guest = from; token = typeof m.token === 'string' ? m.token.slice(0, 40) : null; guestNick = String(m.nick || 'ゲスト').slice(0, 16);
      const mdb = new Map(DB);
      let gdeck;
      try {
        if (m.pooldeck && typeof m.pooldeck === 'object') {
          gdeck = { leader: String(m.pooldeck.leader || ''), cards: (Array.isArray(m.pooldeck.cards) ? m.pooldeck.cards : []).slice(0, 60).map(String) };
          const errs = validateDeck(gdeck, DB);
          if (errs.length) throw new Error(errs[0]);
        } else if (typeof m.borrow === 'number') {
          const d = lendable[m.borrow]; if (!d) throw new Error('借りるデッキが見つかりません');
          gdeck = { leader: d.leader, cards: [...d.cards] };
        } else {
          const map = new Map();
          for (const def of (Array.isArray(m.defs) ? m.defs : []).slice(0, 80)) { const c = sanitizeDef(def, 'g:' + String(def.id).slice(0, 40)); map.set(def.id, c.id); mdb.set(c.id, c); }
          const cards = (Array.isArray(m.deck?.cards) ? m.deck.cards : []).slice(0, 60).map((id) => map.get(id) || '?');
          gdeck = { leader: map.get(m.deck?.leader) || '?', cards };
          const errs = validateDeck(gdeck, mdb);
          if (errs.length) throw new Error(errs[0]);
        }
      } catch (e) { link.send(from, { t: 'reject', why: e.message }); guest = null; return; }
      link.send(guest, { t: 'start', host: nick });
      startGame(gdeck, mdb);
    } else if (from !== guest || !g) {
      if (m.t === 'img' && from === guest && typeof m.id === 'string') setTempImage('g:' + m.id.slice(0, 40), m.d);
      return;
    } else if (m.t === 'img' && typeof m.id === 'string') setTempImage('g:' + m.id.slice(0, 40), m.d);
    else if (m.t === 'ans' && remote.wait) {
      const p = remote.wait.p;
      let v = m.v;
      if (p.type === 'main') v = v && typeof v === 'object' ? { type: String(v.type), uid: Number(v.uid), target: v.target == null ? undefined : Number(v.target), effect: v.effect == null ? undefined : Number(v.effect), n: clampN(v.n, 1, 10, 1) } : { type: 'end' };
      else if (p.type === 'choose') v = v == null ? null : Number(v);
      else v = v === true;
      remote.answer(Number(m.n), v);
    } else if (m.t === 'resign') { g.forceEnd(0, `${guestNick} が投了`); remote.cancel(); ui.cancelPending(); }
    else if (m.t === 'bye') guestLeft(true);
  });
  function guestLeft(byeMsg) {
    if (!g || g.phase === 'over' || dcTimer) return;
    let left = byeMsg ? 0 : 120;
    const tick = () => {
      if (left <= 0) { clearInterval(dcTimer); dcTimer = null; g.forceEnd(0, `${guestNick} の切断により勝利`); remote.cancel(); ui.cancelPending(); return; }
      ui.banner = `${esc(guestNick)} との接続が切れました。再接続を待っています(あと${left}秒)`; ui.render(); left--;
    };
    tick(); dcTimer = setInterval(tick, 1000);
  }
  named.onPeers((ch) => { if (guest && ch.left.some((p) => p.peer === guest)) guestLeft(false); });
}

async function guestOnline(nick, code, myDecks) {
  const room = await getRoom();
  if (!room) return renderOnline('<p class="err">オンライン対戦を使えません。</p>');
  let named;
  try { named = await room.join('opcg-' + code, 'guest'); } catch (e) { return renderOnline(`<p class="err">部屋に入れませんでした(${esc(e?.message || e?.code || '')})。</p>`); }
  const link = new Link(named, room.kind === 'p2p');
  named.presence({ role: 'guest', nick }).catch(() => {});
  let tokenKey = 'opcg_tok_' + code, token;
  try { token = sessionStorage.getItem(tokenKey); } catch {}
  if (!token) { token = randCode() + randCode(); try { sessionStorage.setItem(tokenKey, token); } catch {} }
  let host = null, ui = null, defs = new Map(), lastSeq = 0, answered = 0, hostTimer = null, closed = false, over = false;
  const close = () => { if (closed) return; closed = true; clearInterval(hostTimer); try { link.send('*', { t: 'bye' }); } catch {} setTimeout(() => link.close(), 600); clearTempImages(); };
  current = { cleanup: close };
  app.innerHTML = `<div class="menu panel"><h2>部屋 ${esc(code)}</h2><p id="gstat">ホストを探しています…</p></div>`;

  const findHost = () => named.peers().find((p) => !p.sameTab && p.presence?.role === 'host');
  let tries = 0;
  await new Promise((res) => { const t = setInterval(() => { if (findHost() || ++tries > 40) { clearInterval(t); res(); } }, 250); });
  const hp = findHost();
  if (!hp) { close(); return renderOnline('<p class="err">部屋が見つかりませんでした。コードを確認してください。</p>'); }
  host = hp.peer;
  const hostNick = String(hp.presence.nick || 'ホスト').slice(0, 16);
  const hostDecks = (Array.isArray(hp.presence.decks) ? hp.presence.decks : []).map((x) => String(x).slice(0, 40)).slice(0, 20);
  let pool = null, poolDb = null, poolDeck = null, poolImgs = 0;
  link.send(host, { t: 'pool?' });
  const lobby = (msg = '') => {
    app.innerHTML = `<div class="menu panel" style="text-align:left"><h2>部屋 ${esc(code)}(ホスト:${esc(hostNick)})</h2>
    <p>使うデッキ<br><select id="gdeck" style="width:100%">
      ${myDecks.map((d, i) => `<option value="m${i}">自分のデッキ:${esc(d.name)}</option>`).join('')}
      <option value="pool" ${pool ? '' : 'disabled'}>ホストのカードでデッキを組む${pool ? `(${pool.length}枚から選ぶ)` : '(カード一覧を受信中…)'}</option>
      ${hostDecks.map((n, i) => `<option value="h${i}">ホストのデッキを借りる:${esc(n)}</option>`).join('')}</select></p>
    <button class="primary" id="go">次へ</button><button id="back">やめる</button><p id="gstat">${msg}</p></div>`;
    app.querySelector('#back').onclick = () => go('online');
    app.querySelector('#go').onclick = () => {
      const v = app.querySelector('#gdeck').value; if (!v) return;
      if (v === 'pool') return poolBuilder();
      let msg;
      if (v[0] === 'h') msg = { t: 'join', nick, token, borrow: +v.slice(1) };
      else {
        const d = myDecks[+v.slice(1)];
        const ids = [...new Set([d.leader, ...d.cards])];
        msg = { t: 'join', nick, token, deck: { leader: d.leader, cards: d.cards }, defs: ids.map((id) => DB.get(id)) };
        for (const id of ids) { const img = getImage(id); if (img) { setTempImage('g:' + id, img); link.send(host, { t: 'img', id, d: img }, true); } }
      }
      sendJoin(msg);
    };
  };
  const sendJoin = (msg) => {
    link.send(host, msg);
    const st = app.querySelector('#gstat'); if (st) st.textContent = 'ホストの応答を待っています…';
    const b = app.querySelector('#go') || app.querySelector('#use'); if (b) b.disabled = true;
  };
  const poolBuilder = () => renderBuilder({
    cards: pool, db: poolDb, deck: poolDeck || { name: 'ホストのカードのデッキ', leader: null, cards: [] },
    note: `ホスト(${hostNick})が登録しているカードで組んでいます。このデッキはこの対戦だけで使い、あなたのブラウザには保存されません。画像は届いたものから表示されます(${poolImgs}枚受信済み)。`,
    onBack: () => lobby(),
    onUse: (deck) => { poolDeck = deck; sendJoin({ t: 'join', nick, token, pooldeck: { leader: deck.leader, cards: deck.cards } }); },
  });
  current = { cleanup: close };
  lobby();

  link.on((m, from) => {
    if (from !== host) return;
    if (m.t === 'full') { close(); renderOnline('<p class="err">この部屋は満員です。</p>'); }
    else if (m.t === 'reject') lobby(`<span class="err">参加できませんでした:${esc(String(m.why || ''))}</span>`);
    else if (m.t === 'pool' && Array.isArray(m.cards) && !ui) {
      pool = []; poolDb = new Map();
      for (const def of m.cards.slice(0, 2000)) { try { const c = sanitizeDef(def, String(def.id).slice(0, 40)); if (!poolDb.has(c.id)) { pool.push(c); poolDb.set(c.id, c); } } catch {} }
      const sel = app.querySelector('#gdeck option[value="pool"]');
      if (sel) { sel.disabled = false; sel.textContent = `ホストのカードでデッキを組む(${pool.length}枚から選ぶ)`; }
    }
    else if (m.t === 'start') {
      if (!ui) ui = newBattleUi({ oppLabel: hostNick, onResign: () => link.send(host, { t: 'resign' }) });
      ui.banner = `<span class="ok">オンライン対戦中(部屋 ${esc(code)})</span>`;
    } else if (m.t === 'img' && typeof m.id === 'string') { setTempImage(m.id.slice(0, 44), m.d); poolImgs++; ui?.render(); }
    else if (m.t === 'view' && ui && Number(m.seq) > lastSeq) {
      lastSeq = Number(m.seq);
      for (const [id, def] of Object.entries(m.defs || {})) { try { defs.set(id, sanitizeDef(def, id)); } catch {} }
      const g = viewGame(m.v, defs);
      ui.g = g;
      ui.pendingMain = ui.pendingChoice = ui.pendingConfirm = null;
      const pd = m.v.pd;
      if (pd && Number(pd.n) > answered) {
        const n = Number(pd.n);
        const ans = (v) => { answered = n; link.send(host, { t: 'ans', n, v }); };
        if (pd.type === 'main') ui.pendingMain = (act) => ans(act);
        if (pd.type === 'choose') ui.pendingChoice = { req: { kind: String(pd.kind), prompt: String(pd.prompt || ''), optional: !!pd.optional, options: (pd.options || []).map((o) => g.findOnField(Number(o.u)) || g.mk(o, 0)) }, res: (x) => ans(x ? x.uid : null) };
        if (pd.type === 'confirm') ui.pendingConfirm = { req: { kind: String(pd.kind), prompt: String(pd.prompt || ''), card: pd.card ? g.mk(pd.card, 0) : null }, res: (v) => ans(v === true) };
      }
      if (g.phase === 'over') { over = true; g.phase = 'over'; }
      ui.render();
    } else if (m.t === 'bye') hostGone();
  });
  function hostGone() {
    if (over || hostTimer) return;
    let left = 30;
    hostTimer = setInterval(() => {
      if (!ui) { clearInterval(hostTimer); close(); renderOnline('<p class="err">ホストが部屋を閉じました。</p>'); return; }
      if (left-- <= 0) { clearInterval(hostTimer); ui.overNote = 'ホストとの接続が切れたため対戦を終了しました'; ui.g.phase = 'over'; ui.g.winner = -1; ui.render(); close(); return; }
      ui.banner = `ホスト(${esc(hostNick)})との接続が切れました(あと${left}秒待ちます)`; ui.render();
    }, 1000);
  }
  named.onPeers((ch) => {
    if (ch.left.some((p) => p.peer === host)) hostGone();
    if (hostTimer && ch.joined.some((p) => p.presence?.role === 'host')) { /* ホストが戻ってもページ再読み込みで状態は失われている */ }
  });
}

// ---------------- デッキ構築 ----------------
// opts.cards/opts.db を渡すと、そのカードで組む(オンライン対戦でホストのカードを使うとき)。opts.onUse があれば保存の代わりに「このデッキで参加」
function renderBuilder(opts = {}) {
  const PCARDS = opts.cards || CARDS, PDB = opts.db || DB, guestMode = !!opts.onUse;
  const st = { deck: { name: '新しいデッキ', leader: null, cards: [] }, color: '', type: '', cost: '', q: '', msg: '' };
  const saved = guestMode ? [] : loadDecks();
  if (opts.deck) st.deck = structuredClone(opts.deck); else if (saved.length) st.deck = structuredClone(saved[0]);

  function draw() {
    const d = st.deck;
    const leader = d.leader && PDB.get(d.leader);
    const counts = {}; d.cards.forEach((id) => { counts[id] = (counts[id] || 0) + 1; });
    const leaders = PCARDS.filter((c) => c.type === 'leader');
    const pool = PCARDS.filter((c) => c.type !== 'leader'
      && (!leader || st.allColors || !leader.colors.length || c.colors.some((col) => leader.colors.includes(col)))
      && (!st.color || c.colors.includes(st.color)) && (!st.type || c.type === st.type)
      && (st.cost === '' || (st.cost === '7' ? c.cost >= 7 : c.cost === +st.cost))
      && (!st.q || c.name.includes(st.q) || effectText(c).includes(st.q)))
      .sort((a, b) => a.cost - b.cost || a.id.localeCompare(b.id));
    const errs = validateDeck(d, PDB);
    const curve = Array.from({ length: 8 }, (_, i) => d.cards.filter((id) => { const c = PDB.get(id); return c && (i === 7 ? c.cost >= 7 : c.cost === i); }).length);
    const maxC = Math.max(1, ...curve);
    const list = Object.entries(counts).map(([id, n]) => ({ c: PDB.get(id) || { id, name: '不明:' + id, cost: 99 }, n })).sort((a, b) => a.c.cost - b.c.cost || a.c.id.localeCompare(b.c.id));
    const savedDecks = guestMode ? [] : loadDecks();
    const pre = prebuiltDecks(PCARDS);

    app.innerHTML = `<div class="builder">
      <div>
        <div class="panel" style="margin-bottom:10px"><b>リーダーを選ぶ</b>
          <div class="pool" style="margin-top:6px">${leaders.map((l) => `<div class="wrap">${cardHtml(l, { cls: l.id === d.leader ? 'selected' : '', small: true })}</div>`).join('')}</div></div>
        <div class="panel">
          <div class="filters">
            <b>カード</b>
            <select id="fColor"><option value="">全色</option>${COLORS.map((c) => `<option ${st.color === c ? 'selected' : ''}>${c}</option>`).join('')}</select>
            <select id="fType"><option value="">全種類</option><option value="character" ${st.type === 'character' ? 'selected' : ''}>キャラ</option><option value="event" ${st.type === 'event' ? 'selected' : ''}>イベント</option></select>
            <select id="fCost"><option value="">全コスト</option>${[0, 1, 2, 3, 4, 5, 6].map((i) => `<option value="${i}" ${st.cost === String(i) ? 'selected' : ''}>${i}</option>`).join('')}<option value="7" ${st.cost === '7' ? 'selected' : ''}>7以上</option></select>
            <input id="fQ" placeholder="名前・効果で検索" value="${esc(st.q)}">
            <span class="muted">${TOUCH ? 'タップで追加 / 長押しで詳細 / 減らすのは右のリストの −' : 'クリックで追加 / 右クリックで1枚減らす'}</span>
          </div>
          ${!PCARDS.length ? NO_CARDS() : leaders.length ? (leader ? `<p class="muted">リーダーの色(${esc(leader.colors.join('・') || 'なし')})のカードを表示中 <label class="chk"><input type="checkbox" id="allc" ${st.allColors ? 'checked' : ''}>色に関係なく全部表示</label></p>${!pool.length && !st.allColors ? `<p class="err">この色のカードがありません。登録したカードの「色」がリーダーと合っているか確認するか、「色に関係なく全部表示」を使ってください(色が違うカードはデッキに入れても対戦には使えません)。</p>` : ''}` : '<p class="muted">リーダーを選ぶと、同じ色のカードだけが表示されます。</p>') : '<p class="err">リーダーカードが登録されていません。カードデータ画面で種類「リーダー」のカードを追加してください。</p>'}
          <div class="pool">${pool.map((c) => `<div class="wrap">${cardHtml(c)}${counts[c.id] ? `<span class="cnt">${counts[c.id]}</span>` : ''}</div>`).join('')}</div>
        </div>
      </div>
      <div class="panel decklist">
        <div><select id="load" style="width:100%"><option value="">― デッキを読み込む ―</option>
          ${savedDecks.map((x, i) => `<option value="s${i}">${esc(x.name)}</option>`).join('')}
          ${pre.map((x, i) => `<option value="p${i}">${esc(x.name)}(コピーして編集)</option>`).join('')}</select></div>
        <p>デッキ名 <input id="dname" value="${esc(d.name)}" style="width:70%"></p>
        <div>リーダー:<b>${leader ? esc(leader.name) + '(' + esc(leader.colors.join('・')) + ')' : '未選択'}</b></div>
        <div style="font-size:16px;margin:6px 0">枚数 <b style="color:${d.cards.length === DECK_SIZE ? '#9be89b' : '#ffd54f'}">${d.cards.length}</b> / ${DECK_SIZE}</div>
        <div class="curve">${curve.map((n, i) => `<div style="height:${(n / maxC) * 100}%" title="コスト${i}">${n || ''}<span>${i === 7 ? '7+' : i}</span></div>`).join('')}</div>
        <div style="margin-top:18px">${list.map(({ c, n }) => `<div class="row"><span class="muted">${c.cost}</span><span class="nm">${esc(c.name)}</span><b>×${n}</b>
          <button data-add="${esc(c.id)}">+</button><button data-rm="${esc(c.id)}">−</button></div>`).join('') || '<p class="muted">カードがありません</p>'}</div>
        ${errs.length ? errs.map((e) => `<div class="err">・${esc(e)}</div>`).join('') : '<div class="ok">✓ 対戦に使えるデッキです</div>'}
        ${guestMode ? `<div style="margin-top:10px"><button class="primary" id="use" ${errs.length ? 'disabled' : ''}>このデッキで参加する</button><button id="back">やめる</button><button id="auto">自動で50枚に</button><button id="clear">クリア</button></div>
          <p class="muted">${esc(opts.note || '')}</p>` : `<div style="margin-top:10px">
          <button class="primary" id="save">保存</button><button id="new">新規</button><button id="auto">自動で50枚に</button><button id="clear">クリア</button><button id="del">削除</button>
        </div>
        <div style="margin-top:6px"><button id="exp">エクスポート</button><button id="imp">インポート</button></div>
        <div class="${st.msgErr ? 'err' : 'ok'}">${esc(st.msg)}</div>
        <textarea id="io" style="width:100%;height:90px;margin-top:6px" placeholder="デッキのJSONをここに貼り付けてインポート"></textarea>`}
      </div>
    </div>`;

    bindTooltip(app, null, PDB); bindGo2();
    app.querySelectorAll('.pool .card').forEach((el) => {
      const c = PDB.get(el.dataset.id);
      el.addEventListener('click', () => {
        if (c.type === 'leader') { d.leader = c.id; d.cards = d.cards.filter((id) => PDB.get(id)?.colors.some((col) => c.colors.includes(col))); }
        else add(c.id);
        draw();
      });
      el.addEventListener('contextmenu', (e) => { e.preventDefault(); if (!TOUCH && c.type !== 'leader') { rm(c.id); draw(); } });
    });
    const on = (id, ev, fn) => app.querySelector(id)?.addEventListener(ev, fn);
    on('#use', 'click', () => opts.onUse({ leader: d.leader, cards: [...d.cards], name: d.name }));
    on('#back', 'click', () => opts.onBack?.());
    on('#allc', 'change', (e) => { st.allColors = e.target.checked; draw(); });
    on('#fColor', 'change', (e) => { st.color = e.target.value; draw(); });
    on('#fType', 'change', (e) => { st.type = e.target.value; draw(); });
    on('#fCost', 'change', (e) => { st.cost = e.target.value; draw(); });
    on('#fQ', 'change', (e) => { st.q = e.target.value; draw(); });
    on('#dname', 'change', (e) => { d.name = e.target.value; });
    app.querySelectorAll('[data-add]').forEach((b) => b.addEventListener('click', () => { add(b.dataset.add); draw(); }));
    app.querySelectorAll('[data-rm]').forEach((b) => b.addEventListener('click', () => { rm(b.dataset.rm); draw(); }));
    on('#load', 'change', (e) => {
      const v = e.target.value; if (!v) return;
      const src = v[0] === 's' ? savedDecks[+v.slice(1)] : { ...pre[+v.slice(1)], name: pre[+v.slice(1)].name.replace('[構築済み] ', '') + 'のコピー', prebuilt: false };
      st.deck = structuredClone(src); delete st.deck.prebuilt; st.msg = '読み込みました'; st.msgErr = false; draw();
    });
    on('#save', 'click', () => {
      d.name = app.querySelector('#dname').value.trim() || '名前なしデッキ';
      const all = loadDecks(); const i = all.findIndex((x) => x.name === d.name);
      if (i >= 0) all[i] = structuredClone(d); else all.push(structuredClone(d));
      saveDecks(all); st.msg = `「${d.name}」を保存しました` + (errs.length ? '(未完成のため対戦には使えません)' : ''); st.msgErr = false; draw();
    });
    on('#new', 'click', () => { st.deck = { name: '新しいデッキ', leader: null, cards: [] }; st.msg = ''; draw(); });
    on('#clear', 'click', () => { d.cards = []; draw(); });
    on('#auto', 'click', () => {
      if (!leader) { st.msg = '先にリーダーを選んでください'; st.msgErr = true; draw(); return; }
      const cand = PCARDS.filter((c) => c.type !== 'leader' && c.colors.some((col) => leader.colors.includes(col)));
      let guard = 0;
      while (d.cards.length < DECK_SIZE && guard++ < 1000) { const c = cand[Math.floor(Math.random() * cand.length)]; if (!c) break; add(c.id); }
      draw();
    });
    on('#del', 'click', () => {
      saveDecks(loadDecks().filter((x) => x.name !== d.name)); st.msg = `「${d.name}」を削除しました`; st.msgErr = false; draw();
    });
    on('#exp', 'click', () => { app.querySelector('#io').value = JSON.stringify(d); });
    on('#imp', 'click', () => {
      try {
        const x = JSON.parse(app.querySelector('#io').value);
        if (!x.leader || !Array.isArray(x.cards)) throw new Error('leader と cards が必要です');
        st.deck = { name: x.name || 'インポートしたデッキ', leader: x.leader, cards: x.cards }; st.msg = 'インポートしました'; st.msgErr = false;
      } catch (e) { st.msg = 'インポート失敗: ' + e.message; st.msgErr = true; }
      draw();
    });
  }
  function add(id) {
    const d = st.deck;
    if (d.cards.length >= DECK_SIZE) return;
    const base = (x) => String(x).replace(/_\d+$/, '');
    if (!unlimited(PDB.get(id)) && d.cards.filter((x) => base(x) === base(id)).length >= MAX_COPIES) return; // 絵違い(ID_2 など)も同じカード番号として数える
    d.cards.push(id);
  }
  function rm(id) { const i = st.deck.cards.indexOf(id); if (i >= 0) st.deck.cards.splice(i, 1); }
  draw();
}

// ---------------- カードデータ ----------------
function commitCards(list) { try { localStorage.setItem(CARD_KEY, JSON.stringify(list)); } catch {} setCards(list); }
const EFFECT_HELP = `書き方: タイミング[条件]:処理(引数)+処理(引数)  /  複数は | で区切る
タイミング: 登場時 / アタック時 / 起動メイン / メイン / カウンター / トリガー / KO時
条件: don=1(ドン!!×1) once(ターン1回) restDon=1(ドン!!1枚レストがコスト)
処理: draw(n) ko(maxCost,maxPower,n) bounce(maxCost,maxPower,n) restOpp(maxCost,maxPower,n)
      power(target=this|leader|char|leaderOrChar, amount, duration=turn|battle)
      addDon(n, rested=true|false) discard(n) search(n) playThis()
例: 登場時:ko(maxPower=3000)
    アタック時[don=1]:power(target=this,amount=2000,duration=turn)
    カウンター:power(amount=2000,duration=battle) | トリガー:playThis()
※自動処理できない効果は「効果テキスト」欄に書けば、表示だけされます。`;

function renderCardData(tab = 'list', editId = null) {
  const tabs = [['list', 'カード一覧・入力フォーム'], ['image', '画像から読み取り'], ['csv', 'CSV 読み込み・書き出し'], ['json', 'JSON']];
  app.innerHTML = `<div class="panel">
    <h2>カードデータの管理 <span class="muted">(現在 ${CARDS.length} 枚 / このブラウザに保存)</span></h2>
    <div style="margin-bottom:10px">${tabs.map(([k, l]) => `<button data-tab="${k}" class="${tab === k ? 'primary' : ''}">${l}</button>`).join('')}
</div>
    <details class="guide" ${CARDS.length < 51 ? 'open' : ''}><summary><b>カードの追加のしかた(はじめての方へ)</b></summary>
      <ol>
        <li><b>まずは「画像から読み取り」がおすすめ</b>:カードの写真やスクショを選んで「読み取る」を押すだけで、名前・コスト・パワーなどが表に入ります。<button data-tab="image">画像から読み取りへ</button></li>
        <li><b>表を確認して直す</b>:黄色の欄は自信がない項目です。数字や名前を確認し、「チェックした行をカードデータに追加」を押します。<b>効果の欄は空のままで大丈夫</b>です(効果の文章は「効果テキスト」に入り、カードの説明として表示されます)。</li>
        <li><b>デッキを組む</b>:リーダー1枚+同じ色のカード50枚(同じカードは4枚まで)をデッキ構築画面で組めば対戦できます。<button data-go2="builder">デッキ構築へ</button></li>
      </ol>
      <p class="muted">ほかの方法:スプレッドシートでまとめて作るなら「CSV 読み込み・書き出し」、1枚ずつ手で入力・修正するなら「カード一覧・入力フォーム」。<br>
      「自動処理する効果」は上級者向けの任意項目です。ここに書いた効果だけが対戦中に自動で実行されます(書かなくても、ブロッカーや速攻などのキーワードは「キーワード」欄で自動処理されます)。</p>
    </details>
    <div id="tabBody"></div></div>`;
  app.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => renderCardData(b.dataset.tab)));
  bindGo2();
  const body = app.querySelector('#tabBody');
  if (tab === 'csv') csvTab(body);
  else if (tab === 'json') jsonTab(body);
  else if (tab === 'image') imageTab(body);
  else listTab(body, editId);
}

function listTab(body, editId) {
  const st = { q: '', card: structuredClone(CARDS.find((c) => c.id === editId) || { id: '', name: '', type: 'character', colors: ['赤'], cost: 1, power: 1000, counter: 1000, keywords: [], effects: [] }) };
  const isEdit = !!editId;
  const c = st.card;
  body.innerHTML = `<div class="builder">
    <div>
      <input id="q" placeholder="名前・IDで絞り込み" style="width:260px">
      <div style="max-height:620px;overflow:auto;margin-top:8px"><table class="ctable"><thead><tr><th>画像</th><th>ID</th><th>名前</th><th>種類</th><th>色</th><th>コスト</th><th>パワー</th><th>自動</th><th></th></tr></thead><tbody id="rows"></tbody></table></div>
    </div>
    <div class="panel form">
      <h3>${isEdit ? 'カードを編集' : '新しいカードを追加'}</h3>
      <label>ID<input id="f_id" value="${esc(c.id)}" placeholder="例: MY-001"></label>
      <label>名前<input id="f_name" value="${esc(c.name)}"></label>
      <label>種類<select id="f_type">${Object.entries(TYPE_LABEL).map(([k, v]) => `<option value="${k}" ${c.type === k ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
      <div>色 ${COLORS.map((col) => `<label class="chk"><input type="checkbox" name="f_col" value="${col}" ${c.colors.includes(col) ? 'checked' : ''}>${col}</label>`).join('')}</div>
      <div class="grid3">
        <label>コスト<input id="f_cost" type="number" min="0" max="10" value="${c.cost || 0}"></label>
        <label>パワー<input id="f_power" type="number" step="1000" min="0" value="${c.power || 0}"></label>
        <label>カウンター<select id="f_counter">${[0, 1000, 2000].map((v) => `<option ${+c.counter === v ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
      </div>
      <label>ライフ(リーダーのみ)<input id="f_life" type="number" min="0" max="10" value="${c.life || ''}"></label>
      <div>キーワード ${Object.entries(KEYWORD_LABEL).map(([k, v]) => `<label class="chk"><input type="checkbox" name="f_kw" value="${k}" ${c.keywords.includes(k) ? 'checked' : ''}>${v}</label>`).join('')}</div>
      <label>特徴(/区切り)<input id="f_traits" value="${esc((c.traits || []).join('/'))}"></label>
      <label>自動処理する効果<textarea id="f_eff" rows="3" style="width:100%">${esc(effectsToString(c.effects))}</textarea></label>
      <details><summary class="muted">効果の書き方</summary><pre class="help">${esc(EFFECT_HELP)}</pre></details>
      <label>効果テキスト(表示用・任意)<textarea id="f_text" rows="3" style="width:100%">${esc(c.text || '')}</textarea></label>
      <div>画像 <input type="file" id="f_img" accept="image/*"> <button id="f_imgdel" type="button">画像を外す</button></div>
      <div class="preview"><div id="pv"></div><div id="pvText" class="muted" style="white-space:pre-wrap;flex:1"></div></div>
      <div id="fmsg"></div>
      <button class="primary" id="fsave">${isEdit ? '上書き保存' : '追加'}</button><button id="fnew">新規入力</button>
    </div></div>`;
  const $ = (id) => body.querySelector(id);
  let formImg = editId ? getImage(editId) : null;
  function readForm() {
    const row = {
      id: $('#f_id').value, name: $('#f_name').value, type: $('#f_type').value,
      colors: [...body.querySelectorAll('[name=f_col]:checked')].map((x) => x.value).join('/'),
      cost: $('#f_cost').value, power: $('#f_power').value, counter: $('#f_counter').value, life: $('#f_life').value,
      keywords: [...body.querySelectorAll('[name=f_kw]:checked')].map((x) => KEYWORD_LABEL[x.value]).join('/'),
      traits: $('#f_traits').value, effects: $('#f_eff').value, text: $('#f_text').value,
    };
    return rowToCard(row);
  }
  function preview() {
    if (!$('#f_id').value.trim() && !$('#f_name').value.trim()) { $('#pv').innerHTML = ''; $('#pvText').textContent = 'IDと名前を入力するとプレビューが表示されます'; $('#fmsg').innerHTML = ''; return null; }
    try {
      const card = readForm();
      $('#pv').innerHTML = formImg ? `<img class="bigimg" src="${formImg}" alt="" style="width:120px">` : cardHtml(card); $('#pvText').textContent = effectText(card) || '(効果なし)'; $('#fmsg').innerHTML = '';
      return card;
    } catch (e) { $('#fmsg').innerHTML = `<div class="err">${esc(e.message)}</div>`; return null; }
  }
  function rows() {
    const q = st.q;
    $('#rows').innerHTML = CARDS.filter((x) => !q || x.name.includes(q) || x.id.includes(q)).map((x) => `<tr>
      <td>${getImage(x.id) ? `<img class="thumb" src="${getImage(x.id)}" alt="">` : ''}</td><td>${esc(x.id)}</td><td>${esc(x.name)}</td><td>${TYPE_LABEL[x.type] || ''}</td><td>${esc(x.colors.join('/'))}</td>
      <td>${x.type === 'leader' ? '-' : x.cost}</td><td>${x.type === 'event' ? '-' : x.power}</td>
      <td>${(x.effects || []).length || (x.keywords || []).length ? '○' : ''}${x.text ? '<span class="muted">文</span>' : ''}</td>
      <td><button data-edit="${esc(x.id)}">編集</button><button data-del="${esc(x.id)}">削除</button></td></tr>`).join('');
    body.querySelectorAll('[data-edit]').forEach((b) => b.addEventListener('click', () => renderCardData('list', b.dataset.edit)));
    body.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', () => {
      if (b.textContent !== '本当に削除') { b.textContent = '本当に削除'; return; }
      commitCards(CARDS.filter((x) => x.id !== b.dataset.del)); deleteImage(b.dataset.del); rows();
    }));
  }
  body.querySelectorAll('input,select,textarea').forEach((el) => el.addEventListener('input', preview));
  $('#q').addEventListener('input', (e) => { st.q = e.target.value; rows(); });
  $('#f_img').addEventListener('change', async (e) => { const f = e.target.files[0]; if (!f) return; try { formImg = await toCardImage(f); } catch { $('#fmsg').innerHTML = '<div class="err">画像を読み込めませんでした</div>'; } preview(); });
  $('#f_imgdel').onclick = () => { formImg = null; $('#f_img').value = ''; preview(); };
  $('#fsave').onclick = async () => {
    const card = preview(); if (!card) { if (!$('#fmsg').innerHTML) $('#fmsg').innerHTML = '<div class="err">IDと名前を入力してください</div>'; return; }
    if (!isEdit && CARDS.some((x) => x.id === card.id)) { $('#fmsg').innerHTML = `<div class="err">ID「${esc(card.id)}」は既にあります。編集する場合は一覧の「編集」から。</div>`; return; }
    const list = CARDS.filter((x) => x.id !== (editId || card.id) && x.id !== card.id);
    const idx = CARDS.findIndex((x) => x.id === editId);
    if (idx >= 0) list.splice(Math.min(idx, list.length), 0, card); else list.push(card);
    commitCards(list);
    if (editId && editId !== card.id) await deleteImage(editId);
    if (formImg) await setImage(card.id, formImg); else await deleteImage(card.id);
    renderCardData('list', card.id);
    app.querySelector('#fmsg').innerHTML = `<div class="ok">「${esc(card.name)}」を保存しました</div>`;
  };
  $('#fnew').onclick = () => renderCardData('list');
  rows(); preview();
}

// 同じIDのカードがあっても上書きしない。中身まで同じなら取り込まず、違えば「ID_2」のような別IDで追加する
const canon = (v) => Array.isArray(v) ? v.map(canon) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().filter((k) => v[k] !== undefined && v[k] !== '' && !(Array.isArray(v[k]) && !v[k].length)).map((k) => [k, canon(v[k])])) : v;
const sameCard = (a, b) => JSON.stringify(canon(a)) === JSON.stringify(canon(b));
function freeId(id, taken) { if (!taken.has(id)) return id; let n = 2; while (taken.has(`${id}_${n}`)) n++; return `${id}_${n}`; }
function mergeNoOverwrite(base, incoming, { skipSame = true } = {}) {
  const taken = new Set(base.map((c) => c.id)), byId = new Map(base.map((c) => [c.id, c]));
  const out = [...base], idMap = {}, newIds = new Map(); let added = 0, renamed = 0, same = 0;
  for (const c of incoming) {
    if (skipSame && byId.has(c.id) && sameCard(byId.get(c.id), c)) { same++; idMap[c.id] ??= c.id; continue; }
    const id = freeId(c.id, taken); taken.add(id);
    const card = id === c.id ? c : { ...c, id };
    if (id !== c.id) renamed++;
    idMap[c.id] ??= id; out.push(card); byId.set(id, card); added++;
    newIds.set(c, id);
  }
  return { list: out, added, renamed, same, idMap, newIds };
}
const mergeNote = (r) => `${r.added}枚を追加しました${r.renamed ? `。同じIDが既にあった${r.renamed}枚は上書きせず、IDの後ろに _2 などを付けて別のカードとして追加しました` : ''}${r.same ? `。まったく同じ内容のカード${r.same}枚は登録済みのため取り込んでいません` : ''}`;

function csvTab(body) {
  body.innerHTML = `<p class="muted">1行目に見出し(列名)、2行目から1行1枚のカードを書きます。Excel・Googleスプレッドシートで作って「CSV形式で保存」したファイルや、表をそのままコピーした内容(タブ区切り)も読み込めます。</p>
    <table class="ctable"><thead><tr><th>列名</th><th>内容</th><th>例</th></tr></thead><tbody>
      <tr><td>id</td><td>カードID(重複不可・必須)</td><td>MY-001</td></tr>
      <tr><td>name</td><td>カード名(必須)</td><td>見習い剣士</td></tr>
      <tr><td>type</td><td>リーダー / キャラ / イベント(必須)</td><td>キャラ</td></tr>
      <tr><td>colors</td><td>色。複数は / 区切り(必須)</td><td>赤/緑</td></tr>
      <tr><td>cost</td><td>コスト</td><td>3</td></tr>
      <tr><td>power</td><td>パワー</td><td>4000</td></tr>
      <tr><td>counter</td><td>カウンター値(無ければ空欄)</td><td>1000</td></tr>
      <tr><td>life</td><td>ライフ(リーダーのみ)</td><td>5</td></tr>
      <tr><td>keywords</td><td>ブロッカー / 速攻 / ダブルアタック / バニッシュ / ブロック不可</td><td>ブロッカー/速攻</td></tr>
      <tr><td>traits</td><td>特徴(表示用)</td><td>海賊/剣士</td></tr>
      <tr><td>effects</td><td>自動処理する効果(書き方は下)</td><td>登場時:ko(maxPower=2000)</td></tr>
      <tr><td>text</td><td>効果テキスト(表示だけ。自動処理しない効果はここへ)</td><td>【登場時】カード1枚を引く。</td></tr>
    </tbody></table>
    <div class="panel" style="margin:10px 0"><b>画像付きバックアップ</b> <span class="muted">CSVには画像が入らないので、画像も含めて残したいときはこちらを使います(カード・画像・保存したデッキをまとめて1つのファイルに保存)。画像は ${imageCount()} 枚保存されています${imgPersistent ? '' : '(このブラウザでは画像を永続保存できないため、閉じると消えます)'}。読み込んでも、今あるカードや画像は上書きされません(同じIDのカードは別IDで追加)。</span><br>
      <button class="primary" id="bk">バックアップを保存</button> 読み込み <input type="file" id="bkin" accept=".json,application/json"> <span id="bkmsg"></span>
      <textarea id="bkout" class="json" style="height:100px;display:none"></textarea></div>
    <details style="margin:8px 0"><summary>effects 列の書き方</summary><pre class="help">${esc(EFFECT_HELP)}</pre></details>
    <div class="panel" style="margin-top:10px">
      <b>読み込み</b> <input type="file" id="file" accept=".csv,.tsv,.txt,text/csv">
      <label class="chk"><input type="radio" name="mode" value="merge" checked>今のカードに追加(同じIDがあっても上書きしません)</label>
      <label class="chk"><input type="radio" name="mode" value="replace">全部置き換え</label>
      <textarea class="json" id="csv" style="height:260px" placeholder="ここにCSVを貼り付けるか、上でファイルを選んでください"></textarea>
      <div><button class="primary" id="imp">読み込む</button><button id="exp">今のカードをCSVで表示</button><button id="copy">コピー</button><span id="cmsg"></span></div>
      <div id="cerr"></div>
    </div>`;
  const $ = (id) => body.querySelector(id);
  $('#bk').onclick = async () => {
    const data = JSON.stringify({ format: 'opcg-sim-backup', version: 1, savedAt: new Date().toString(), cards: CARDS, images: allImages(), decks: loadDecks() });
    const d = new Date(); const name = `opcg-backup-${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}.json`;
    const dl = window.claude?.use ? await window.claude.use('downloads').catch(() => null) : null;
    if (dl) {
      try { await dl.save({ filename: name, data: new Blob([data], { type: 'application/json' }) }); $('#bkmsg').innerHTML = ' <span class="ok">保存しました</span>'; return; }
      catch (e) { $('#bkmsg').innerHTML = ` <span class="err">保存されませんでした(${esc(e?.message || e?.code || '')})</span>`; return; }
    }
    try { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([data], { type: 'application/json' })); a.download = name; a.click(); $('#bkmsg').innerHTML = ' <span class="ok">ダウンロードしました</span>'; }
    catch { const t = $('#bkout'); t.style.display = ''; t.value = data; t.select(); $('#bkmsg').innerHTML = ' <span class="err">ファイル保存できないため、下の内容をコピーして保存してください</span>'; }
  };
  $('#bkin').addEventListener('change', async (e) => {
    const f = e.target.files[0]; if (!f) return;
    try {
      const x = JSON.parse(await f.text());
      if (x.format !== 'opcg-sim-backup' || !Array.isArray(x.cards)) throw new Error('バックアップファイルではありません');
      for (const c of x.cards) if (!c.id || !c.name || !c.type || !Array.isArray(c.colors)) throw new Error('カードデータが壊れています');
      const cards = x.cards;
      const r = mergeNoOverwrite(CARDS, cards);
      commitCards(r.list);
      let n = 0;
      const imgs = x.images || {};
      for (const c of cards) {
        const v = imgs[c.id]; if (!isImageData(v)) continue;
        const nid = r.newIds.get(c);
        if (nid) { await setImage(nid, v); n++; }
        else if (!getImage(c.id)) { await setImage(c.id, v); n++; } // 同じ内容で画像だけ無い場合は補う
        else if (!getImage(c.id)) { await setImage(c.id, v); n++; } // 同じ内容で画像だけ無い場合は補う
      }
      const decks = loadDecks(); const names = new Set(decks.map((d) => d.name));
      const add = (x.decks || []).filter((d) => d && d.name && !names.has(d.name) && Array.isArray(d.cards))
        .map((d) => ({ ...d, leader: r.idMap[d.leader] || d.leader, cards: d.cards.map((id) => r.idMap[id] || id) }));
      saveDecks([...decks, ...add]);
      $('#bkmsg').innerHTML = ` <span class="ok">${mergeNote(r)}。画像${n}枚・デッキ${add.length}個も読み込みました</span>`;
      app.querySelector('h2 .muted').textContent = `(現在 ${CARDS.length} 枚 / このブラウザに保存)`;
    } catch (err) { $('#bkmsg').innerHTML = ` <span class="err">読み込み失敗: ${esc(err.message)}</span>`; }
  });
  $('#file').addEventListener('change', async (e) => {
    const f = e.target.files[0]; if (!f) return;
    const buf = await f.arrayBuffer();
    let text = new TextDecoder('utf-8').decode(buf);
    if (text.includes('�')) { try { text = new TextDecoder('shift_jis').decode(buf); } catch {} }
    $('#csv').value = text;
    $('#cmsg').innerHTML = ` <span class="ok">「${esc(f.name)}」を開きました。内容を確認して「読み込む」を押してください</span>`;
  });
  $('#imp').onclick = () => {
    try {
      const { cards, errors } = cardsFromCSV($('#csv').value);
      $('#cerr').innerHTML = errors.map((e) => `<div class="err">・${esc(e)}</div>`).join('');
      if (!cards.length) { $('#cmsg').innerHTML = ' <span class="err">読み込めるカードがありませんでした</span>'; return; }
      const replace = body.querySelector('[name=mode]:checked').value === 'replace';
      const r = mergeNoOverwrite(replace ? [] : CARDS, cards);
      commitCards(r.list);
      $('#cmsg').innerHTML = ` <span class="ok">${mergeNote(r)}(合計${CARDS.length}枚)${errors.length ? `。${errors.length}行はエラーのため読み込んでいません` : ''}</span>`;
      app.querySelector('h2 .muted').textContent = `(現在 ${CARDS.length} 枚 / このブラウザに保存)`;
    } catch (e) { $('#cmsg').innerHTML = ` <span class="err">エラー: ${esc(e.message)}</span>`; }
  };
  $('#exp').onclick = () => { $('#csv').value = cardsToCSV(CARDS); $('#cmsg').innerHTML = ' <span class="ok">表示しました。「コピー」してスプレッドシートに貼り付けられます</span>'; };
  $('#copy').onclick = async () => {
    try { await navigator.clipboard.writeText($('#csv').value); $('#cmsg').innerHTML = ' <span class="ok">コピーしました</span>'; }
    catch { $('#csv').select(); $('#cmsg').innerHTML = ' <span class="err">自動コピーできませんでした。選択した状態なので Ctrl+C(⌘+C)でコピーしてください</span>'; }
  };
}

const ocrState = { rows: [] };
function imageTab(body) {
  const COLS = [['id', 'ID', 7], ['name', '名前', 12], ['type', '種類', 5], ['colors', '色', 5], ['cost', 'コスト', 3], ['power', 'パワー', 5], ['counter', 'カウンター', 5], ['life', 'ライフ', 3], ['keywords', 'キーワード', 8], ['traits', '特徴', 8], ['effects', '自動処理する効果', 18], ['text', '効果テキスト', 22]];
  body.innerHTML = `<p class="muted">手持ちのカードの写真やスクリーンショットを選ぶと、Claudeが内容を読み取ってカードデータの行を作ります。1枚の画像に複数のカードが写っていても大丈夫です。
    読み取り結果は下の表で確認・修正してから追加してください(黄色の欄は読み取りに自信がない項目、赤い行は入力エラー)。</p>
    <div class="panel" id="keybox" style="display:none;margin-bottom:8px"><b>Anthropic APIキー</b> <span id="keystat" class="muted"></span><br>
      <span class="muted">claude.ai の外で開いているため、読み取りにはご自身の Anthropic APIキーが必要です(利用料はキーの持ち主に請求されます)。キーはこのブラウザの中だけに保存され、Anthropic 以外には送られません。キーを使わない場合は、claude.ai 版で読み取ってから「画像付きバックアップ」で移してください。</span><br>
      <input id="apikey" type="password" placeholder="sk-ant-..." style="width:280px" autocomplete="off"> <button id="keysave">保存</button> <button id="keydel">削除</button></div>
    <div class="panel">
      <input type="file" id="imgs" accept="image/*" multiple> <button class="primary" id="run" disabled>読み取る</button> <span id="omsg" class="muted"></span>
      <div id="thumbs" class="thumbs"></div>
    </div>
    <div class="panel" style="margin-top:10px">
      <div style="overflow-x:auto"><table class="ctable otable"><thead><tr><th>✓</th><th>画像</th>${COLS.map(([, l]) => `<th>${l}</th>`).join('')}<th></th></tr></thead><tbody id="orows"></tbody></table></div>
      <div id="oempty" class="muted">まだ読み取り結果はありません</div>
      <div style="margin-top:8px"><button class="primary" id="oadd">チェックした行をカードデータに追加</button><button id="ocsv">CSVとして表示</button><button id="oclear">表を空にする</button><span id="oaddmsg"></span></div>
      <textarea id="ocsvout" class="json" style="height:140px;display:none"></textarea>
    </div>`;
  const $ = (id) => body.querySelector(id);
  let files = [];
  claudeSampler().then((cs) => {
    if (cs) return;
    const box = $('#keybox'); box.style.display = '';
    const k = getApiKey();
    $('#keystat').textContent = k ? `APIキー設定済み(…${k.slice(-4)})` : 'APIキーが未設定です';
  });
  $('#keysave').onclick = () => { const v = $('#apikey').value.trim(); if (!v) return; setApiKey(v); $('#apikey').value = ''; $('#keystat').textContent = `APIキー設定済み(…${v.slice(-4)})`; };
  $('#keydel').onclick = () => { setApiKey(''); $('#keystat').textContent = 'APIキーを削除しました'; };
  $('#imgs').addEventListener('change', (e) => {
    files = [...e.target.files];
    $('#thumbs').innerHTML = files.map((f, i) => `<figure><img id="th${i}"><figcaption>${esc(f.name)}</figcaption></figure>`).join('');
    files.forEach((f, i) => { $('#th' + i).src = URL.createObjectURL(f); });
    $('#run').disabled = !files.length;
  });
  $('#run').onclick = async () => {
    const sample = await getSampler();
    if (!sample) { $('#omsg').innerHTML = '<span class="err">読み取りにはAPIキーの設定が必要です。</span>'; return; }
    $('#run').disabled = true;
    let ok = 0;
    for (let i = 0; i < files.length; i++) {
      $('#omsg').textContent = `読み取り中… ${i + 1} / ${files.length}枚目(${files[i].name})`;
      try {
        const rows = await readCardImage(sample, files[i]);
        rows.forEach((r) => { r._on = true; r._src = files[i].name; });
        ocrState.rows.push(...rows); ok += rows.length; drawRows();
      } catch (e) {
        if (e?.status === 401) { $('#omsg').innerHTML = '<span class="err">APIキーが正しくありません。</span>'; $('#run').disabled = false; return; }
        if (e?.code === 'not_granted') { $('#omsg').innerHTML = '<span class="err">Claudeへの読み取り依頼が許可されませんでした。</span>'; $('#run').disabled = false; return; }
        if (e?.code === 'rate_limited') { $('#omsg').innerHTML = '<span class="err">利用が混み合っています。少し待ってからもう一度「読み取る」を押してください。</span>'; $('#run').disabled = false; return; }
        $('#omsg').innerHTML = `<span class="err">${esc(files[i].name)}:${esc(e?.message || '読み取りに失敗しました')}</span>`;
        await new Promise((r) => setTimeout(r, 1500));
      }
    }
    $('#omsg').textContent = `完了:${ok}枚分のカードを読み取りました。内容を確認してください。`;
    $('#run').disabled = false;
  };
  function drawRows() {
    const rows = ocrState.rows;
    $('#oempty').style.display = rows.length ? 'none' : '';
    $('#orows').innerHTML = rows.map((r, i) => {
      const err = checkRow(r);
      const unc = new Set((r.uncertain || '').split('/').map((x) => x.trim()));
      return `<tr class="${err ? 'bad' : ''}" title="${esc(err)}"><td><input type="checkbox" data-on="${i}" ${r._on ? 'checked' : ''}></td>
        <td>${r._img ? `<img class="thumb" src="${r._img}" alt=""><br><label class="chk" style="font-size:10px"><input type="checkbox" data-noimg="${i}" ${r._noImg ? '' : 'checked'}>保存</label>` : '<span class="muted">なし</span>'}</td>
        ${COLS.map(([k, , w]) => k === 'text' || k === 'effects'
          ? `<td><textarea data-r="${i}" data-k="${k}" rows="2" style="width:${w}em" class="${unc.has(k) ? 'unc' : ''}">${esc(r[k])}</textarea></td>`
          : `<td><input data-r="${i}" data-k="${k}" value="${esc(r[k])}" style="width:${w}em" class="${unc.has(k) ? 'unc' : ''}"></td>`).join('')}
        <td><button data-x="${i}">×</button>${err ? `<div class="err">${esc(err)}</div>` : ''}</td></tr>`;
    }).join('');
    body.querySelectorAll('[data-r]').forEach((el) => el.addEventListener('change', () => { rows[+el.dataset.r][el.dataset.k] = el.value; drawRows(); }));
    body.querySelectorAll('[data-on]').forEach((el) => el.addEventListener('change', () => { rows[+el.dataset.on]._on = el.checked; }));
    body.querySelectorAll('[data-noimg]').forEach((el) => el.addEventListener('change', () => { rows[+el.dataset.noimg]._noImg = !el.checked; }));
    body.querySelectorAll('[data-x]').forEach((el) => el.addEventListener('click', () => { rows.splice(+el.dataset.x, 1); drawRows(); }));
  }
  $('#oadd').onclick = async () => {
    const pick = ocrState.rows.filter((r) => r._on);
    const good = [], bad = [];
    const imgOf = new Map();
    for (const r of pick) { try { const c = rowToCard(r); good.push(c); if (r._img && !r._noImg) imgOf.set(c, r._img); } catch (e) { bad.push(r); } }
    if (!good.length) { $('#oaddmsg').innerHTML = ' <span class="err">追加できる行がありません(赤い行はエラーを直してください)</span>'; return; }
    const m = mergeNoOverwrite(CARDS, good, { skipSame: false }); // 画像から読んだカードは絵違いの可能性があるので必ず別カードとして追加
    for (const c of good) { const img = imgOf.get(c); if (img) await setImage(m.newIds.get(c), img); }
    commitCards(m.list);
    ocrState.rows = ocrState.rows.filter((r) => !r._on || bad.includes(r));
    drawRows();
    $('#oaddmsg').innerHTML = ` <span class="ok">${mergeNote(m)}。合計${CARDS.length}枚${bad.length ? `。エラーの${bad.length}行は表に残しています` : ''}</span>`;
    app.querySelector('h2 .muted').textContent = `(現在 ${CARDS.length} 枚 / このブラウザに保存)`;
  };
  $('#ocsv').onclick = () => { const t = $('#ocsvout'); t.style.display = ''; t.value = rowsToCSV(ocrState.rows); t.select(); };
  $('#oclear').onclick = () => { ocrState.rows = []; drawRows(); };
  drawRows();
}

function jsonTab(body) {
  body.innerHTML = `<p class="muted">上級者向け:カードデータをJSON配列で直接編集できます。形式は README.md を参照してください。</p>
    <textarea class="json" id="json">${esc(JSON.stringify(CARDS, null, 1))}</textarea>
    <div><button class="primary" id="apply">適用</button><span id="msg"></span></div>`;
  const msg = (t, ok) => { const m = body.querySelector('#msg'); m.className = ok ? 'ok' : 'err'; m.textContent = ' ' + t; };
  body.querySelector('#apply').onclick = () => {
    try {
      const list = JSON.parse(body.querySelector('#json').value);
      if (!Array.isArray(list)) throw new Error('配列ではありません');
      const ids = new Set();
      for (const c of list) {
        if (!c.id || !c.name || !c.type || !Array.isArray(c.colors)) throw new Error('id / name / type / colors は必須です: ' + JSON.stringify(c).slice(0, 80));
        if (ids.has(c.id)) throw new Error('IDが重複しています: ' + c.id);
        if (c.type === 'leader' && !c.life) throw new Error('リーダーには life が必要です: ' + c.id);
        ids.add(c.id);
      }
      commitCards(list);
      msg(`${list.length}枚のカードを適用しました`, true);
    } catch (e) { msg('エラー: ' + e.message, false); }
  };
}

go('menu');
