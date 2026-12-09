// 対戦ルールエンジン(DOM非依存。Node でもそのまま動く)
import { splitTimings } from './autofx.js';
export class GameOver extends Error {}

const shuffle = (a) => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
export const MAX_CHARS = 5;
// 自動処理できない効果は、プレイヤーが「種類 → 枚数・条件」の順に選んで処理する(選択肢は op: で始まる疑似カード)
const LIMITS = ['制限なし', ...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => `コスト${n}以下`), ...[2000, 3000, 4000, 5000, 6000].map((n) => `パワー${n}以下`)];
const limitOf = (label) => { const m = label.match(/(コスト|パワー)(\d+)以下/); return !m ? {} : m[1] === 'コスト' ? { maxCost: +m[2] } : { maxPower: +m[2] }; };
const COUNTS = (n) => Array.from({ length: n }, (_, i) => `${i + 1}枚`);
const TIMING_NAME = { onPlay: '登場時', activateMain: '起動メイン', whenAttacking: 'アタック時', counter: 'カウンター', trigger: 'トリガー', onKO: 'KO時', main: 'メイン' };

export class Game {
  /**
   * opts: { cardDb: Map<id,card>, decks: [{leader, cards:[id]}x2], controllers: [ctrl0, ctrl1], names, firstPlayer, onUpdate, maxTurns }
   * controller: { mainAction(game,pi), choose(game,pi,req), confirm(game,pi,req) }  いずれも Promise を返してよい
   */
  constructor(opts) {
    this.db = opts.cardDb;
    this.ctrl = opts.controllers;
    this.onUpdate = opts.onUpdate || (() => {});
    this.maxTurns = opts.maxTurns || 120;
    this.uidSeq = 1;
    this.logs = [];
    this.players = opts.decks.map((d, i) => this.makePlayer(d, i, opts.names?.[i] || `P${i + 1}`));
    this.active = opts.firstPlayer ?? (Math.random() < 0.5 ? 0 : 1);
    this.first = this.active;
    this.turn = 0;
    this.phase = 'setup';
    this.winner = null;
    this.battle = null;
    this.aborted = false;
  }

  card(id) { const c = this.db.get(id); if (!c) throw new Error('不明なカードID: ' + id); return c; }
  inst(card, owner) { return { uid: this.uidSeq++, card, owner, rested: false, don: 0, mods: [], playedTurn: -1, used: {} }; }
  makePlayer(d, i, name) {
    return {
      index: i, name,
      leader: this.inst(this.card(d.leader), i),
      deck: shuffle(d.cards.map((id) => this.inst(this.card(id), i))),
      hand: [], life: [], trash: [], chars: [], stage: null,
      donDeck: 10, donActive: 0, donRested: 0, turns: 0,
    };
  }

  // ---------- ユーティリティ ----------
  log(msg) { this.logs.push({ turn: this.turn, msg }); }
  update() { this.onUpdate(this); }
  opp(pi) { return 1 - pi; }
  power(x) {
    let p = (x.card.power || 0) + x.mods.reduce((s, m) => s + m.amount, 0);
    if (this.active === x.owner) p += x.don * 1000;
    return p;
  }
  onField(x) { const p = this.players[x.owner]; if (!p) return false; return p.leader === x || p.chars.includes(x) || p.stage === x; }
  findOnField(uid) {
    for (const p of this.players) { if (p.leader.uid === uid) return p.leader; const c = p.chars.find((c) => c.uid === uid); if (c) return c; if (p.stage?.uid === uid) return p.stage; }
    return null;
  }
  has(x, kw) { return (x.card.keywords || []).includes(kw); }
  isLeader(x) { return this.players[x.owner]?.leader === x; }
  totalDon(p) { return p.donActive + p.donRested + p.chars.reduce((s, c) => s + c.don, 0) + p.leader.don; }
  lose(pi, reason) { this.winner = this.opp(pi); this.log(`${this.players[pi].name} の敗北(${reason})`); throw new GameOver(); }
  checkAbort() { if (this.aborted || this.ended) throw new GameOver(); }
  // 投了・切断などで外から試合を終わらせる(保留中の入力は呼び出し側で解決すること)
  forceEnd(winner, reason) { if (this.phase === 'over' || this.ended) return; this.winner = winner; this.log(reason); this.ended = true; }

  draw(p, n = 1) {
    for (let i = 0; i < n; i++) {
      if (p.deck.length === 0) break;
      p.hand.push(p.deck.pop());
    }
    if (p.deck.length === 0) this.lose(p.index, 'デッキ切れ');
  }

  // ---------- 進行 ----------
  async run() {
    try {
      for (const p of this.players) this.draw(p, 5);
      this.log(`先攻は ${this.players[this.first].name}`);
      this.update();
      for (const pi of [this.first, this.opp(this.first)]) {
        const p = this.players[pi];
        const mull = await this.ctrl[pi].confirm(this, pi, { kind: 'mulligan', prompt: '手札を引き直しますか?(マリガン)' });
        this.checkAbort();
        if (mull) {
          p.deck.push(...p.hand); p.hand = []; shuffle(p.deck); this.draw(p, 5);
          this.log(`${p.name} はマリガンした`);
          this.update();
        }
      }
      for (const p of this.players) {
        for (let i = 0; i < p.leader.card.life && p.deck.length; i++) p.life.push(p.deck.pop());
      }
      this.update();
      while (true) {
        await this.playTurn();
        if (this.turn >= this.maxTurns) { this.winner = -1; this.log('ターン上限に達したため引き分け'); break; }
        this.active = this.opp(this.active);
      }
    } catch (e) {
      if (!(e instanceof GameOver)) throw e;
    }
    this.phase = 'over';
    this.battle = null;
    this.update();
    return this.winner;
  }

  async playTurn() {
    const pi = this.active, p = this.players[pi];
    this.turn++; p.turns++;
    this.log(`── ターン${this.turn}:${p.name} ──`);
    // リフレッシュフェイズ
    this.phase = 'refresh';
    for (const x of [p.leader, ...p.chars]) { p.donActive += x.don; x.don = 0; x.rested = false; x.used = {}; }
    if (p.stage) { p.stage.rested = false; p.stage.used = {}; }
    p.donActive += p.donRested; p.donRested = 0;
    // ドローフェイズ(先攻1ターン目はドローしない)
    this.phase = 'draw';
    if (this.turn !== 1) this.draw(p, 1);
    // ドン!!フェイズ
    this.phase = 'don';
    const n = Math.min(this.turn === 1 ? 1 : 2, p.donDeck);
    p.donDeck -= n; p.donActive += n;
    this.update();
    // メインフェイズ
    this.phase = 'main';
    while (true) {
      this.checkAbort();
      const act = await this.ctrl[pi].mainAction(this, pi);
      this.checkAbort();
      if (!act || act.type === 'end') break;
      if (!this.isLegal(pi, act)) { this.log('(不正なアクションを無視しました)'); continue; }
      await this.doAction(pi, act);
      this.update();
    }
    // エンドフェイズ
    this.phase = 'end';
    for (const q of this.players) for (const x of [q.leader, ...q.chars]) x.mods = x.mods.filter((m) => m.duration !== 'turn');
    this.update();
  }

  canAttack(pi, x) {
    const p = this.players[pi];
    if (p.turns <= 1) return false; // 自分の最初のターンはアタック不可
    if (x.rested) return false;
    if (x !== p.leader && x.playedTurn === this.turn && !this.has(x, 'rush')) return false;
    return true;
  }
  attackTargets(pi) {
    const o = this.players[this.opp(pi)];
    return [o.leader, ...o.chars.filter((c) => c.rested)];
  }
  canPayCost(p, eff) { return !eff.cost?.restDon || p.donActive >= eff.cost.restDon; }
  activatable(pi, x) {
    const p = this.players[pi];
    return (x.card.effects || []).map((e, i) => ({ e, i })).filter(({ e, i }) =>
      e.when === 'activateMain' && !(e.oncePerTurn && x.used[i]) && this.canPayCost(p, e) && this.condOk(x, e));
  }
  condOk(x, e) { return !e.cond?.don || x.don >= e.cond.don; }
  // テキストにはあるが自動処理の効果がないタイミング → 手動で処理する
  manualBody(card, when) {
    if (!card?.text || (card.effects || []).some((e) => e.when === when)) return null;
    const hit = splitTimings(card.text).find((t) => t.when === when);
    return hit ? hit.body.trim() : null;
  }
  needsManual(x, when) { return this.manualBody(x.card, when) != null; }

  legalActions(pi) {
    const p = this.players[pi];
    const acts = [];
    for (const h of p.hand) {
      if (h.card.cost > p.donActive) continue;
      if (h.card.type === 'character' || h.card.type === 'stage') acts.push({ type: 'play', uid: h.uid });
      if (h.card.type === 'event' && (h.card.effects.some((e) => e.when === 'main') || this.needsManual(h, 'main'))) acts.push({ type: 'play', uid: h.uid });
    }
    if (p.stage) for (const { i } of this.activatable(pi, p.stage)) acts.push({ type: 'activate', uid: p.stage.uid, effect: i });
    for (const x of [p.leader, ...p.chars]) {
      if (p.donActive > 0) acts.push({ type: 'attachDon', uid: x.uid, n: 1 });
      if (this.canAttack(pi, x)) for (const t of this.attackTargets(pi)) acts.push({ type: 'attack', uid: x.uid, target: t.uid });
      for (const { i } of this.activatable(pi, x)) acts.push({ type: 'activate', uid: x.uid, effect: i });
    }
    for (const x of [p.leader, ...p.chars, p.stage].filter(Boolean)) {
      const body = this.manualBody(x.card, 'activateMain');
      if (body != null && !(/ターン1回/.test(body) && x.used.manual)) acts.push({ type: 'activate', uid: x.uid, effect: 'manual' });
      acts.push({ type: 'manual', uid: x.uid });
    }
    acts.push({ type: 'end' });
    return acts;
  }
  isLegal(pi, act) {
    if (act.type === 'end') return true;
    return this.legalActions(pi).some((a) => a.type === act.type && a.uid === act.uid &&
      (a.target === undefined || a.target === act.target) && (a.effect === undefined || a.effect === act.effect));
  }

  async doAction(pi, act) {
    const p = this.players[pi];
    if (act.type === 'play') {
      const h = p.hand.find((c) => c.uid === act.uid);
      p.hand.splice(p.hand.indexOf(h), 1);
      p.donActive -= h.card.cost; p.donRested += h.card.cost;
      if (h.card.type === 'character') {
        this.log(`${p.name} は「${h.card.name}」を登場させた`);
        await this.putCharacter(pi, h);
        await this.fire(pi, h, 'onPlay');
        if (this.needsManual(h, 'onPlay')) await this.manual(pi, h, 'onPlay');
      } else if (h.card.type === 'stage') {
        // ステージは1枚まで。新しく出すときは今のステージをトラッシュに置く
        if (p.stage) { p.trash.push(p.stage); this.log(`${p.name} はステージ「${p.stage.card.name}」をトラッシュに置いた`); }
        h.rested = false; h.don = 0; h.mods = []; h.used = {}; h.playedTurn = this.turn;
        p.stage = h;
        this.log(`${p.name} はステージ「${h.card.name}」を出した`);
        await this.fire(pi, h, 'onPlay');
        if (this.needsManual(h, 'onPlay')) await this.manual(pi, h, 'onPlay');
      } else {
        this.log(`${p.name} はイベント「${h.card.name}」を発動`);
        await this.fire(pi, h, 'main');
        if (this.needsManual(h, 'main')) await this.manual(pi, h, 'main');
        p.trash.push(h);
      }
    } else if (act.type === 'attachDon') {
      const x = this.findOnField(act.uid);
      const n = Math.min(act.n || 1, p.donActive);
      p.donActive -= n; x.don += n;
      this.log(`${p.name} は「${x.card.name}」にドン!!を${n}枚付与`);
    } else if (act.type === 'attack') {
      await this.doAttack(pi, this.findOnField(act.uid), this.findOnField(act.target));
    } else if (act.type === 'activate' && act.effect === 'manual') {
      const x = this.findOnField(act.uid);
      x.used.manual = true;
      this.log(`${p.name} は「${x.card.name}」の起動メインを使用`);
      await this.manual(pi, x, 'activateMain');
    } else if (act.type === 'manual') {
      const x = this.findOnField(act.uid);
      await this.manual(pi, x, null);
    } else if (act.type === 'activate') {
      const x = this.findOnField(act.uid);
      const e = x.card.effects[act.effect];
      if (e.cost?.restDon) { p.donActive -= e.cost.restDon; p.donRested += e.cost.restDon; }
      x.used[act.effect] = true;
      this.log(`${p.name} は「${x.card.name}」の起動メインを使用`);
      await this.resolve(pi, x, e);
    }
  }

  async putCharacter(pi, h) {
    const p = this.players[pi];
    if (p.chars.length >= MAX_CHARS) {
      const t = await this.ask(pi, { kind: 'trashForSpace', prompt: 'キャラが5枚です。トラッシュに置くキャラを選んでください', options: [...p.chars], optional: false });
      this.removeFromField(t); p.trash.push(t);
      this.log(`${p.name} は「${t.card.name}」をトラッシュに置いた`);
    }
    h.rested = false; h.don = 0; h.mods = []; h.used = {}; h.playedTurn = this.turn;
    p.chars.push(h);
  }
  removeFromField(x) {
    const p = this.players[x.owner];
    p.chars.splice(p.chars.indexOf(x), 1);
    p.donRested += x.don; x.don = 0; x.mods = []; x.rested = false;
  }

  async ask(pi, req) {
    if (!req.options.length) return null;
    this.update();
    const r = await this.ctrl[pi].choose(this, pi, req);
    this.checkAbort();
    if (r == null && !req.optional) return req.options[0];
    if (r != null && !req.options.includes(r)) return req.optional ? null : req.options[0];
    return r;
  }

  async fire(pi, x, when) {
    for (const e of x.card.effects || []) {
      if (e.when === when && this.condOk(x, e)) await this.resolve(pi, x, e);
    }
  }
  async resolve(pi, src, eff) {
    for (const a of eff.actions) await this.act(pi, src, a);
    this.update();
  }

  async act(pi, src, a) {
    const p = this.players[pi], o = this.players[this.opp(pi)];
    const n = a.n || 1;
    const fits = (c) => (a.maxCost == null || c.card.cost <= a.maxCost) && (a.maxPower == null || this.power(c) <= a.maxPower);
    switch (a.do) {
      case 'draw': this.draw(p, n); this.log(`${p.name} はカードを${n}枚引いた`); break;
      case 'ko': for (let i = 0; i < n; i++) {
        const t = await this.ask(pi, { kind: 'koTarget', prompt: `KOする相手キャラを選択(${src.card.name})`, options: o.chars.filter(fits), optional: true });
        if (t) await this.ko(t);
      } break;
      case 'bounce': for (let i = 0; i < n; i++) {
        const t = await this.ask(pi, { kind: 'bounceTarget', prompt: `手札に戻す相手キャラを選択(${src.card.name})`, options: o.chars.filter(fits), optional: true });
        if (t) { this.removeFromField(t); o.hand.push(t); this.log(`「${t.card.name}」が手札に戻された`); }
      } break;
      case 'restOpp': for (let i = 0; i < n; i++) {
        const t = await this.ask(pi, { kind: 'restTarget', prompt: `レストにする相手キャラを選択(${src.card.name})`, options: o.chars.filter((c) => !c.rested && fits(c)), optional: true });
        if (t) { t.rested = true; this.log(`「${t.card.name}」がレストになった`); }
      } break;
      case 'power': {
        let t = null;
        const tg = a.target || 'leaderOrChar';
        if (tg === 'this') t = this.onField(src) ? src : null;
        else if (tg === 'leader') t = p.leader;
        else {
          const opts = tg === 'char' ? [...p.chars] : [p.leader, ...p.chars];
          t = await this.ask(pi, { kind: 'powerTarget', prompt: `パワー+${a.amount} する自分のカードを選択(${src.card.name})`, options: opts, optional: true, amount: a.amount, duration: a.duration });
        }
        if (t) { t.mods.push({ amount: a.amount, duration: a.duration || 'turn' }); this.log(`「${t.card.name}」パワー+${a.amount}`); }
      } break;
      case 'addDon': {
        const k = Math.min(n, p.donDeck); p.donDeck -= k;
        if (a.rested) p.donRested += k; else p.donActive += k;
        if (k) this.log(`${p.name} はドン!!を${k}枚追加`);
      } break;
      case 'discard': for (let i = 0; i < n && p.hand.length; i++) {
        const t = await this.ask(pi, { kind: 'discard', prompt: '捨てる手札を選択', options: [...p.hand], optional: false });
        p.hand.splice(p.hand.indexOf(t), 1); p.trash.push(t); this.log(`${p.name} は「${t.card.name}」を捨てた`);
      } break;
      case 'search': {
        const look = []; for (let i = 0; i < n && p.deck.length; i++) look.push(p.deck.pop());
        const t = await this.ask(pi, { kind: 'search', prompt: '手札に加えるカードを選択', options: look, optional: true });
        if (t) { look.splice(look.indexOf(t), 1); p.hand.push(t); this.log(`${p.name} は「${t.card.name}」を手札に加えた`); }
        p.deck.unshift(...look);
        if (p.deck.length === 0) this.lose(pi, 'デッキ切れ');
      } break;
      case 'playThis':
        if (src.card.type === 'character' && !this.onField(src)) {
          await this.putCharacter(pi, src); src.played = true;
          this.log(`「${src.card.name}」が登場した`);
          await this.fire(pi, src, 'onPlay');
        } break;
      default: this.log(`未対応の効果: ${a.do}`);
    }
  }

  // 選択肢(文字)を疑似カードにして選ばせる。戻り値は選んだ番号(やめたら -1)
  async pick(pi, prompt, labels, kind = 'manualParam') {
    const opts = labels.map((name) => ({ uid: this.uidSeq++, owner: -1, rested: false, don: 0, mods: [], used: {},
      card: { id: 'op:' + name, name, type: 'event', colors: ['黒'], cost: 0, power: 0, counter: 0, keywords: [], effects: [] } }));
    const r = await this.ask(pi, { kind, prompt, options: opts, optional: true });
    return r ? opts.indexOf(r) : -1;
  }
  // 手動処理。処理の内容(種類・枚数・条件)は director が決め、対象のカード選びはカードの持ち主(pi)が行う。
  // CPU のカードの効果は、人間のプレイヤーが内容を決め、CPU が対象を選ぶ
  async manual(pi, src, when) {
    const director = this.ctrl[pi].isCpu && this.ctrl[this.opp(pi)] && !this.ctrl[this.opp(pi)].isCpu ? this.opp(pi) : pi;
    const body = when ? this.manualBody(src.card, when) : null;
    const whose = director !== pi ? `${this.players[pi].name}の` : '';
    const head = `${whose}「${src.card.name}」の${when ? TIMING_NAME[when] + '効果' : '効果'}を手で処理します`;
    const text = body ? '\n' + body.slice(0, 240) : '';
    const CATS = ['カードを引く', 'デッキの上から見る', '手札を捨てる', '相手のキャラに', '自分のパワーアップ', 'ドン!!', '登場させる', '手札に加える', 'ライフ', 'アクティブ・レスト', '自分のキャラを除去'];
    for (let k = 0; k < 30; k++) {
      const c = await this.pick(director, `${head}。種類を選び、終わったら「処理を終える」を押してください。${director !== pi ? '(対象のカードは' + this.players[pi].name + 'が選びます)' : ''}${text}`, CATS, 'manualOp');
      if (c < 0) break;
      const ask = (q, labels) => this.pick(director, `${CATS[c]}:${q}${text}`, labels);
      await this.manualCat(pi, src, CATS[c], ask);
      this.update();
    }
  }
  async manualCat(pi, src, cat, ask) {
    const p = this.players[pi], o = this.players[this.opp(pi)];
    const choose = (kind, prompt, options) => this.ask(pi, { kind, prompt, options, optional: true });
    const fits = (lim) => (c) => (lim.maxCost == null || c.card.cost <= lim.maxCost) && (lim.maxPower == null || this.power(c) <= lim.maxPower);
    let i, j, n;
    switch (cat) {
      case 'カードを引く':
        if ((i = await ask('何枚引きますか', COUNTS(5))) >= 0) await this.act(pi, src, { do: 'draw', n: i + 1 });
        return;
      case '手札を捨てる':
        if ((i = await ask('何枚捨てますか', COUNTS(3))) >= 0) await this.act(pi, src, { do: 'discard', n: i + 1 });
        return;
      case 'デッキの上から見る': {
        if ((n = await ask('何枚見ますか', COUNTS(10))) < 0) return; n++;
        if ((i = await ask('何枚まで手札に加えますか', ['手札に加えない', ...COUNTS(3).map((x) => x + 'まで')])) < 0) return;
        if ((j = await ask('残りのカードはどこに置きますか', ['デッキの下', 'トラッシュ', 'デッキの上'])) < 0) return;
        const look = []; for (let k = 0; k < n && p.deck.length; k++) look.push(p.deck.pop());
        this.log(`${p.name} はデッキの上から${look.length}枚を見た`);
        for (let k = 0; k < i && look.length; k++) {
          const t = await choose('lookPick', `手札に加えるカードを選択(あと${i - k}枚まで・条件はカードのテキストどおりに)`, [...look]);
          if (!t) break;
          look.splice(look.indexOf(t), 1); p.hand.push(t); this.log(`${p.name} は「${t.card.name}」を手札に加えた`);
        }
        if (j === 0) p.deck.unshift(...look); else if (j === 1) p.trash.push(...look); else p.deck.push(...look);
        if (look.length) this.log(`残り${look.length}枚を${['デッキの下', 'トラッシュ', 'デッキの上'][j]}に置いた`);
        if (p.deck.length === 0) this.lose(pi, 'デッキ切れ');
        return;
      }
      case '相手のキャラに': {
        const W = ['KOする', '手札に戻す', 'レストにする', 'デッキの下に置く', 'パワー−1000', 'パワー−2000', 'パワー−3000', 'パワー−4000', 'パワー−5000'];
        if ((i = await ask('何をしますか', W)) < 0) return;
        if ((n = await ask('何枚までですか', COUNTS(3))) < 0) return;
        if ((j = await ask('対象の条件', LIMITS)) < 0) return;
        const lim = limitOf(LIMITS[j]);
        for (let k = 0; k <= n; k++) {
          const opts = o.chars.filter(fits(lim)).filter((c) => i !== 2 || !c.rested);
          const t = await choose(i === 0 ? 'koTarget' : i === 1 ? 'bounceTarget' : i === 2 ? 'restTarget' : 'oppTarget', `${W[i]}相手のキャラを選択(${LIMITS[j]})`, opts);
          if (!t) break;
          if (i === 0) await this.ko(t);
          else if (i === 1) { this.removeFromField(t); o.hand.push(t); this.log(`「${t.card.name}」が手札に戻された`); }
          else if (i === 2) { t.rested = true; this.log(`「${t.card.name}」がレストになった`); }
          else if (i === 3) { this.removeFromField(t); o.deck.unshift(t); this.log(`「${t.card.name}」がデッキの下に置かれた`); }
          else { const v = (i - 3) * 1000; t.mods.push({ amount: -v, duration: 'turn' }); this.log(`「${t.card.name}」パワー−${v}`); }
        }
        return;
      }
      case '自分のパワーアップ': {
        const A = [1000, 2000, 3000, 4000, 5000, 6000];
        if ((i = await ask('いくつ上げますか', A.map((x) => '+' + x))) < 0) return;
        if ((j = await ask('いつまでですか', ['このターン中', 'このバトル中'])) < 0) return;
        if ((n = await ask('どれを上げますか', ['リーダーかキャラ1枚を選ぶ', 'このカード', 'リーダー', 'キャラ1枚を選ぶ'])) < 0) return;
        await this.act(pi, src, { do: 'power', target: ['leaderOrChar', 'this', 'leader', 'char'][n], amount: A[i], duration: j ? 'battle' : 'turn' });
        return;
      }
      case 'ドン!!': {
        const W = ['ドン!!デッキから追加(アクティブ)', 'ドン!!デッキから追加(レスト)', 'アクティブのドン!!をレストに', 'ドン!!をドン!!デッキに戻す', 'レストのドン!!を付与', 'アクティブのドン!!を付与'];
        if ((i = await ask('何をしますか', W)) < 0) return;
        if ((n = await ask('何枚ですか', COUNTS(5))) < 0) return; n++;
        if (i <= 1) return this.act(pi, src, { do: 'addDon', n, rested: i === 1 });
        if (i === 2) { const k = Math.min(n, p.donActive); p.donActive -= k; p.donRested += k; this.log(`${p.name} はドン!!${k}枚をレストにした`); return; }
        if (i === 3) {
          let k = 0;
          for (; k < n; k++) {
            if (p.donRested > 0) p.donRested--; else if (p.donActive > 0) p.donActive--;
            else { const x = [p.leader, ...p.chars].find((c) => c.don > 0); if (!x) break; x.don--; }
            p.donDeck++;
          }
          this.log(`${p.name} はドン!!${k}枚をドン!!デッキに戻した`); return;
        }
        const t = await choose('attachTarget', `ドン!!を付与するリーダーかキャラを選択`, [p.leader, ...p.chars]);
        if (!t) return;
        const k = Math.min(n, i === 4 ? p.donRested : p.donActive);
        if (i === 4) p.donRested -= k; else p.donActive -= k;
        t.don += k; this.log(`「${t.card.name}」にドン!!を${k}枚付与`);
        return;
      }
      case '登場させる': {
        if ((i = await ask('どこから登場させますか', ['手札から', 'トラッシュから', 'デッキの上から1枚(キャラなら)'])) < 0) return;
        if ((j = await ask('登場させるキャラの条件', LIMITS)) < 0) return;
        const lim = limitOf(LIMITS[j]);
        let t;
        if (i === 2) { t = p.deck[p.deck.length - 1]; if (!t || t.card.type !== 'character' || !fits(lim)(t)) { this.log('デッキの上のカードは登場させられなかった'); return; } p.deck.pop(); }
        else {
          const from = i === 0 ? p.hand : p.trash;
          t = await choose('playTarget', `登場させるキャラを選択(${LIMITS[j]})`, from.filter((x) => x.card.type === 'character' && fits(lim)(x)));
          if (!t) return;
          from.splice(from.indexOf(t), 1);
        }
        await this.putCharacter(pi, t); this.log(`「${t.card.name}」が登場した`);
        await this.fire(pi, t, 'onPlay');
        if (this.needsManual(t, 'onPlay')) await this.manual(pi, t, 'onPlay');
        if (p.deck.length === 0) this.lose(pi, 'デッキ切れ');
        return;
      }
      case '手札に加える': {
        if ((i = await ask('どこから加えますか', ['トラッシュから', 'ライフの上から', 'デッキから好きなカード'])) < 0) return;
        if (i === 1) { if (p.life.length) { p.hand.push(p.life.pop()); this.log(`${p.name} はライフの上から1枚を手札に加えた`); } return; }
        if ((j = await ask('加えるカードの条件', LIMITS)) < 0) return;
        const from = i === 0 ? p.trash : p.deck;
        const t = await choose('trashPick', '手札に加えるカードを選択', from.filter(fits(limitOf(LIMITS[j]))));
        if (!t) return;
        from.splice(from.indexOf(t), 1); p.hand.push(t);
        this.log(`${p.name} は${i === 0 ? 'トラッシュ' : 'デッキ'}から「${t.card.name}」を手札に加えた`);
        if (i === 2) { shuffle(p.deck); if (p.deck.length === 0) this.lose(pi, 'デッキ切れ'); }
        return;
      }
      case 'ライフ': {
        if ((i = await ask('何をしますか', ['デッキの上から1枚をライフに', 'ライフの上から1枚をトラッシュに', '手札1枚をライフの上に'])) < 0) return;
        if (i === 0 && p.deck.length) { p.life.push(p.deck.pop()); this.log(`${p.name} はデッキの上から1枚をライフに加えた`); if (!p.deck.length) this.lose(pi, 'デッキ切れ'); }
        if (i === 1 && p.life.length) { p.trash.push(p.life.pop()); this.log(`${p.name} はライフの上から1枚をトラッシュに置いた`); }
        if (i === 2) { const t = await choose('discard', 'ライフに加える手札を選択', [...p.hand]); if (t) { p.hand.splice(p.hand.indexOf(t), 1); p.life.push(t); this.log(`${p.name} は手札1枚をライフに加えた`); } }
        return;
      }
      case 'アクティブ・レスト': {
        if ((i = await ask('何をしますか', ['自分のリーダーかキャラ1枚をアクティブに', 'このカードをレストに', '自分のキャラ1枚をレストに'])) < 0) return;
        if (i === 1) { if (this.onField(src)) { src.rested = true; this.log(`「${src.card.name}」をレストにした`); } return; }
        const t = await choose(i === 0 ? 'activeTarget' : 'ownRestTarget', i === 0 ? 'アクティブにするカードを選択' : 'レストにするキャラを選択',
          i === 0 ? [p.leader, ...p.chars].filter((x) => x.rested) : p.chars.filter((x) => !x.rested));
        if (t) { t.rested = i !== 0; this.log(`「${t.card.name}」が${i === 0 ? 'アクティブ' : 'レスト'}になった`); }
        return;
      }
      case '自分のキャラを除去': {
        if ((i = await ask('何をしますか', ['トラッシュに置く', 'KOする', '手札に戻す', 'このカードをトラッシュに'])) < 0) return;
        if (i === 3) { if (p.chars.includes(src)) { this.removeFromField(src); p.trash.push(src); this.log(`「${src.card.name}」をトラッシュに置いた`); } return; }
        const t = await choose('ownTarget', '対象の自分のキャラを選択', [...p.chars]);
        if (!t) return;
        if (i === 1) await this.ko(t);
        else { this.removeFromField(t); (i === 0 ? p.trash : p.hand).push(t); this.log(`「${t.card.name}」を${i === 0 ? 'トラッシュに置いた' : '手札に戻した'}`); }
        return;
      }
    }
  }

  async ko(t) {
    const q = this.players[t.owner];
    this.removeFromField(t); q.trash.push(t);
    this.log(`「${t.card.name}」がKOされた`);
    await this.fire(t.owner, t, 'onKO');
    if (this.needsManual(t, 'onKO')) await this.manual(t.owner, t, 'onKO');
  }

  // ---------- バトル ----------
  async doAttack(pi, atk, tgt) {
    const di = this.opp(pi), d = this.players[di], p = this.players[pi];
    atk.rested = true;
    this.battle = { atk, tgt, step: 'attack' };
    this.log(`${p.name} の「${atk.card.name}」(${this.power(atk)})が「${tgt.card.name}」(${this.power(tgt)})にアタック`);
    this.update();
    await this.fire(pi, atk, 'whenAttacking');
    if (this.onField(atk) && this.needsManual(atk, 'whenAttacking')) await this.manual(pi, atk, 'whenAttacking');
    if (!this.onField(atk) || !this.onField(tgt)) { this.endBattle(); return; }

    // ブロックステップ
    this.battle.step = 'block';
    if (!this.has(atk, 'unblockable')) {
      const blockers = d.chars.filter((c) => !c.rested && this.has(c, 'blocker') && c !== tgt);
      const b = await this.ask(di, { kind: 'blocker', prompt: `ブロッカーを使いますか?(${atk.card.name} パワー${this.power(atk)} → ${tgt.card.name})`, options: blockers, optional: true });
      if (b) { b.rested = true; tgt = b; this.battle.tgt = b; this.log(`${d.name} は「${b.card.name}」でブロック`); }
    }

    // カウンターステップ
    this.battle.step = 'counter';
    while (true) {
      const opts = d.hand.filter((h) => (h.card.type === 'character' && h.card.counter > 0) ||
        (h.card.type === 'event' && h.card.cost <= d.donActive && (h.card.effects.some((e) => e.when === 'counter') || this.needsManual(h, 'counter'))));
      const c = await this.ask(di, { kind: 'counter', prompt: `カウンターを使いますか?(アタック ${this.power(atk)} vs 「${tgt.card.name}」${this.power(tgt)})`, options: opts, optional: true });
      if (!c) break;
      d.hand.splice(d.hand.indexOf(c), 1);
      if (c.card.type === 'character') {
        d.trash.push(c);
        tgt.mods.push({ amount: c.card.counter, duration: 'battle' });
        this.log(`${d.name} はカウンター「${c.card.name}」+${c.card.counter}`);
      } else {
        d.donActive -= c.card.cost; d.donRested += c.card.cost;
        this.log(`${d.name} はカウンターイベント「${c.card.name}」を発動`);
        for (const e of c.card.effects) if (e.when === 'counter') await this.resolve(di, c, e);
        if (this.needsManual(c, 'counter')) await this.manual(di, c, 'counter');
        d.trash.push(c);
      }
      this.update();
    }

    // ダメージステップ
    this.battle.step = 'damage';
    if (this.onField(atk) && this.onField(tgt)) {
      const ap = this.power(atk), tp = this.power(tgt);
      if (ap >= tp) {
        if (this.isLeader(tgt)) {
          const dmg = this.has(atk, 'doubleAttack') ? 2 : 1;
          for (let i = 0; i < dmg; i++) await this.damage(di, atk);
        } else {
          await this.ko(tgt);
        }
      } else {
        this.log(`アタックは防がれた(${ap} < ${tp})`);
      }
    }
    this.endBattle();
  }
  endBattle() {
    for (const q of this.players) for (const x of [q.leader, ...q.chars]) x.mods = x.mods.filter((m) => m.duration !== 'battle');
    this.battle = null;
    this.update();
  }

  async damage(di, atk) {
    const d = this.players[di];
    if (d.life.length === 0) this.lose(di, 'ライフ0でダメージ');
    const c = d.life.pop();
    this.log(`${d.name} に1ダメージ(残りライフ ${d.life.length})`);
    if (this.has(atk, 'banish')) { d.trash.push(c); this.log(`バニッシュ:「${c.card.name}」はトラッシュへ`); return; }
    const trig = (c.card.effects || []).find((e) => e.when === 'trigger');
    const manualTrig = !trig && this.needsManual(c, 'trigger');
    if ((trig || manualTrig) && await this.ctrl[di].confirm(this, di, { kind: 'trigger', prompt: `トリガー「${c.card.name}」を発動しますか?`, card: c })) {
      this.checkAbort();
      this.log(`${d.name} はトリガー「${c.card.name}」を発動`);
      c.played = false;
      if (trig) await this.resolve(di, c, trig); else await this.manual(di, c, 'trigger');
      if (!this.onField(c) && !d.hand.includes(c) && !d.trash.includes(c)) d.trash.push(c);
    } else {
      d.hand.push(c);
    }
    this.update();
  }
}
