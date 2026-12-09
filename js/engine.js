// 対戦ルールエンジン(DOM非依存。Node でもそのまま動く)
export class GameOver extends Error {}

const shuffle = (a) => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
export const MAX_CHARS = 5;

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
  onField(x) { const p = this.players[x.owner]; return p.leader === x || p.chars.includes(x) || p.stage === x; }
  findOnField(uid) {
    for (const p of this.players) { if (p.leader.uid === uid) return p.leader; const c = p.chars.find((c) => c.uid === uid); if (c) return c; if (p.stage?.uid === uid) return p.stage; }
    return null;
  }
  has(x, kw) { return (x.card.keywords || []).includes(kw); }
  isLeader(x) { return this.players[x.owner].leader === x; }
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

  legalActions(pi) {
    const p = this.players[pi];
    const acts = [];
    for (const h of p.hand) {
      if (h.card.cost > p.donActive) continue;
      if (h.card.type === 'character' || h.card.type === 'stage') acts.push({ type: 'play', uid: h.uid });
      if (h.card.type === 'event' && h.card.effects.some((e) => e.when === 'main')) acts.push({ type: 'play', uid: h.uid });
    }
    if (p.stage) for (const { i } of this.activatable(pi, p.stage)) acts.push({ type: 'activate', uid: p.stage.uid, effect: i });
    for (const x of [p.leader, ...p.chars]) {
      if (p.donActive > 0) acts.push({ type: 'attachDon', uid: x.uid, n: 1 });
      if (this.canAttack(pi, x)) for (const t of this.attackTargets(pi)) acts.push({ type: 'attack', uid: x.uid, target: t.uid });
      for (const { i } of this.activatable(pi, x)) acts.push({ type: 'activate', uid: x.uid, effect: i });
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
      } else if (h.card.type === 'stage') {
        // ステージは1枚まで。新しく出すときは今のステージをトラッシュに置く
        if (p.stage) { p.trash.push(p.stage); this.log(`${p.name} はステージ「${p.stage.card.name}」をトラッシュに置いた`); }
        h.rested = false; h.don = 0; h.mods = []; h.used = {}; h.playedTurn = this.turn;
        p.stage = h;
        this.log(`${p.name} はステージ「${h.card.name}」を出した`);
        await this.fire(pi, h, 'onPlay');
      } else {
        this.log(`${p.name} はイベント「${h.card.name}」を発動`);
        await this.fire(pi, h, 'main');
        p.trash.push(h);
      }
    } else if (act.type === 'attachDon') {
      const x = this.findOnField(act.uid);
      const n = Math.min(act.n || 1, p.donActive);
      p.donActive -= n; x.don += n;
      this.log(`${p.name} は「${x.card.name}」にドン!!を${n}枚付与`);
    } else if (act.type === 'attack') {
      await this.doAttack(pi, this.findOnField(act.uid), this.findOnField(act.target));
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

  async ko(t) {
    const q = this.players[t.owner];
    this.removeFromField(t); q.trash.push(t);
    this.log(`「${t.card.name}」がKOされた`);
    await this.fire(t.owner, t, 'onKO');
  }

  // ---------- バトル ----------
  async doAttack(pi, atk, tgt) {
    const di = this.opp(pi), d = this.players[di], p = this.players[pi];
    atk.rested = true;
    this.battle = { atk, tgt, step: 'attack' };
    this.log(`${p.name} の「${atk.card.name}」(${this.power(atk)})が「${tgt.card.name}」(${this.power(tgt)})にアタック`);
    this.update();
    await this.fire(pi, atk, 'whenAttacking');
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
        (h.card.type === 'event' && h.card.cost <= d.donActive && h.card.effects.some((e) => e.when === 'counter')));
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
    if (trig && await this.ctrl[di].confirm(this, di, { kind: 'trigger', prompt: `トリガー「${c.card.name}」を発動しますか?`, card: c })) {
      this.checkAbort();
      this.log(`${d.name} はトリガー「${c.card.name}」を発動`);
      c.played = false;
      await this.resolve(di, c, trig);
      if (!this.onField(c)) d.trash.push(c);
    } else {
      d.hand.push(c);
    }
    this.update();
  }
}
