// CPU(ヒューリスティックAI)。level: 'easy' | 'normal' | 'hard'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class CpuController {
  constructor({ delay = 700, level = 'normal' } = {}) { this.delay = delay; this.isCpu = true; this.level = level; }
  async mainAction(g, pi) { if (this.delay) await sleep(this.delay); return decideMain(g, pi, this.level); }
  async choose(g, pi, req) { if (this.delay) await sleep(this.delay / 2); return chooseOption(g, pi, req, this.level); }
  async confirm(g, pi, req) {
    if (this.delay) await sleep(this.delay / 2);
    const p = g.players[pi];
    if (req.kind === 'mulligan') {
      const low = p.hand.filter((h) => h.card.cost <= 3 && h.card.type === 'character').length;
      return this.level === 'easy' ? false : low < 2;
    }
    return true;
  }
}

const humanDirects = (g, pi) => !!g.ctrl?.[1 - pi] && !g.ctrl[1 - pi].isCpu;
const value = (x) => x.card.cost * 1000 + (x.card.power || 0) / 10 + (x.card.effects?.length ? 300 : 0)
  + ((x.card.keywords || []).includes('blocker') ? 400 : 0) + ((x.card.keywords || []).includes('rush') ? 300 : 0);
const has = (x, k) => (x.card.keywords || []).includes(k);
const counterVal = (c) => c.card.type === 'character' ? (c.card.counter || 0) : counterEventPower(c);
export const FLAGS = { reservePlay: false, reserveCounterDon: true, koBlocker: true, eagerBlock: false, counterRule: true };
const rnd = (a) => a[Math.floor(Math.random() * a.length)];

// 相手リーダーに今いくつダメージを通せそうか(リーサル判定用)
function lethalInfo(g, pi) {
  const p = g.players[pi], o = g.players[1 - pi];
  const oppLP = g.power(o.leader);
  const ready = [p.leader, ...p.chars].filter((x) => g.canAttack(pi, x));
  let don = p.donActive, hits = 0;
  const needs = ready.map((x) => Math.max(0, Math.ceil((oppLP - g.power(x)) / 1000))).sort((a, b) => a - b);
  for (const n of needs) if (n <= don) { don -= n; hits++; }
  const dbl = ready.some((x) => has(x, 'doubleAttack') && g.power(x) >= oppLP) ? 1 : 0;
  const blockers = o.chars.filter((c) => !c.rested && has(c, 'blocker')).length;
  return { hits: hits + dbl, need: o.life.length + 1 + blockers, ready, oppLP };
}

function decideMain(g, pi, level = 'normal') {
  const p = g.players[pi], o = g.players[1 - pi];
  const acts = g.legalActions(pi);
  const byUid = (uid) => [...p.hand, p.leader, ...p.chars, p.stage].find((x) => x && x.uid === uid);
  const easy = level === 'easy', hard = level === 'hard';
  const lethal = !easy && lethalInfo(g, pi);
  const goingForLethal = lethal && lethal.hits >= lethal.need;

  // 1) カードを出す
  if (!goingForLethal) {
    let plays = acts.filter((a) => a.type === 'play').map((a) => ({ a, c: byUid(a.uid) })).filter(({ c }) => {
      if (c.card.type === 'event') {
        const e = c.card.effects.find((e) => e.when === 'main');
        if (!e) return humanDirects(g, pi);
        if (!easy && c.card.effects.some((e) => e.when === 'counter') && p.life.length <= 3) return false; // カウンターにも使えるイベントは守りに取っておく
        return e.actions.every((ac) => usefulAction(g, pi, ac, !easy));
      }
      if (c.card.type === 'stage') return !p.stage;
      if (p.chars.length >= 5) { const min = Math.min(...p.chars.map((x) => value(x))); return value(c) >= min + 2000; }
      return true;
    });
    if (easy) { if (plays.length) return rnd(plays).a; }
    else if (plays.length) {
      // 手札の枚数が少ないときは、カウンター値の高いキャラ(+2000)は守り用に残す
      const keepCounters = p.hand.length <= 3 && o.chars.length + 1 >= 2;
      const score = ({ c }) => value(c) + (c.card.type === 'event' ? 1500 : 0) - (keepCounters && counterVal(c) >= 2000 ? 2500 : 0)
        + (has(c, 'rush') && g.players[pi].turns > 1 ? 800 : 0) + (has(c, 'blocker') && p.life.length <= 2 ? 1200 : 0);
      // ドン!!を使い切る組み合わせを優先(同じ枚数なら高い評価の方)
      plays.sort((x, y) => score(y) - score(x));
      const best = plays[0];
      // つよい: リーダーアタックに必要なドン!!を残せるなら、残す方を優先
      if (hard && FLAGS.reservePlay && g.canAttack(pi, p.leader)) {
        const need = Math.max(0, Math.ceil((g.power(o.leader) - g.power(p.leader)) / 1000));
        const fit = plays.find(({ c }) => p.donActive - c.card.cost >= need);
        if (fit && (score(fit) >= score(best) - 1500)) return fit.a;
      }
      if (!keepCounters || score(best) > 0) return best.a;
    }

    // 2) 起動メイン
    const acts2 = acts.filter((a) => a.type === 'activate').filter((a) => {
      if (a.effect === 'manual') return humanDirects(g, pi) && !byUid(a.uid).used.manual;
      const x = byUid(a.uid); const e = x.card.effects[a.effect];
      return e.actions.every((ac) => usefulAction(g, pi, ac, !easy));
    });
    if (acts2.length) return acts2[0];
  }

  // 3) ドン!!付与
  if (p.donActive > 0) {
    const plan = easy ? planEasy(g, pi) : planDon(g, pi, hard);
    if (plan) return plan;
  }

  // 4) アタック
  return chooseAttack(g, pi, level, goingForLethal);
}

function planEasy(g, pi) {
  const p = g.players[pi];
  return g.canAttack(pi, p.leader) ? { type: 'attachDon', uid: p.leader.uid, n: p.donActive } : null;
}

// アタックできるカードに、相手リーダーのパワーに届く分 → 余りはカウンターを多く要求できるよう均等に配る
function planDon(g, pi, hard) {
  const p = g.players[pi], o = g.players[1 - pi];
  const oppLP = g.power(o.leader);
  const ready = [p.leader, ...p.chars].filter((x) => g.canAttack(pi, x));
  if (!ready.length) return null;
  let don = p.donActive;
  // つよい: カウンターイベントのためにドン!!を残す(ライフが少ないとき)
  if (hard && FLAGS.reserveCounterDon && p.life.length <= 3) {
    const ce = p.hand.filter((h) => h.card.type === 'event' && h.card.effects.some((e) => e.when === 'counter')).map((h) => h.card.cost);
    if (ce.length) don -= Math.min(don, Math.min(...ce));
  }
  if (don <= 0) return null;
  // 起動条件のあるアタック時効果([ドン!!×N])を満たす
  for (const c of ready) {
    const e = (c.card.effects || []).find((e) => e.when === 'whenAttacking' && e.cond?.don > c.don);
    if (e && e.cond.don - c.don <= don) return { type: 'attachDon', uid: c.uid, n: e.cond.don - c.don };
  }
  const needOf = (x) => Math.max(0, Math.ceil((oppLP - g.power(x)) / 1000));
  const reachable = ready.filter((x) => needOf(x) > 0 && needOf(x) <= don).sort((a, b) => needOf(a) - needOf(b) || (b === p.leader) - (a === p.leader));
  if (reachable.length) return { type: 'attachDon', uid: reachable[0].uid, n: needOf(reachable[0]) };
  // 全員届いている(または届かない)なら、届いているカードに +1000 ずつ、余裕の少ない順に配る
  const hitting = ready.filter((x) => needOf(x) === 0);
  if (!hitting.length) return null;
  hitting.sort((a, b) => (g.power(a) - oppLP) - (g.power(b) - oppLP) || (b === p.leader) - (a === p.leader));
  const t = hitting[0];
  // 余裕が +3000 以上ついたら残りはリーダーへ
  if (g.power(t) - oppLP >= 3000) return { type: 'attachDon', uid: (hitting.includes(p.leader) ? p.leader : t).uid, n: don };
  return { type: 'attachDon', uid: t.uid, n: 1 };
}

function chooseAttack(g, pi, level, goingForLethal) {
  const p = g.players[pi], o = g.players[1 - pi];
  const easy = level === 'easy', hard = level === 'hard';
  let attackers = [...p.chars, p.leader].filter((x) => g.canAttack(pi, x));
  if (easy) {
    const a = attackers.find((x) => g.power(x) >= g.power(o.leader));
    return a ? { type: 'attack', uid: a.uid, target: o.leader.uid } : { type: 'end' };
  }
  // 守り: ライフが少ないときはブロッカーを残す(リーサルのときを除く)
  if (!goingForLethal && p.life.length <= 2) attackers = attackers.filter((x) => !has(x, 'blocker') || attackers.length === 1 && x === p.leader);
  // ブロッカーを先に使わせるため、パワーの低い順(リーダーは最後)にアタック
  attackers.sort((a, b) => (a === p.leader) - (b === p.leader) || g.power(a) - g.power(b));
  const oppLP = g.power(o.leader);
  for (const a of attackers) {
    const ap = g.power(a);
    const canHitLeader = ap >= oppLP;
    const ko = o.chars.filter((c) => c.rested && g.power(c) <= ap).sort((x, y) => value(y) - value(x));
    if (goingForLethal && canHitLeader) return { type: 'attack', uid: a.uid, target: o.leader.uid };
    // 価値の高いレストキャラ(コスト4以上・ブロッカーなど)は倒す。相手ライフが少ないときは顔を優先
    const threat = ko.find((c) => value(c) >= 4000 || (hard && FLAGS.koBlocker && has(c, 'blocker')));
    if (threat && (o.life.length >= 2 || !canHitLeader)) return { type: 'attack', uid: a.uid, target: threat.uid };
    if (canHitLeader) return { type: 'attack', uid: a.uid, target: o.leader.uid };
    if (ko.length) return { type: 'attack', uid: a.uid, target: ko[0].uid };
  }
  return { type: 'end' };
}

function usefulAction(g, pi, ac, picky) {
  const o = g.players[1 - pi], p = g.players[pi];
  const fits = (c) => (ac.maxCost == null || c.card.cost <= ac.maxCost) && (ac.maxPower == null || g.power(c) <= ac.maxPower);
  switch (ac.do) {
    case 'ko': case 'bounce': return o.chars.some((c) => fits(c) && (!picky || value(c) >= 2000));
    case 'restOpp': return o.chars.some((c) => !c.rested && fits(c));
    case 'addDon': return p.donDeck > 0;
    case 'draw': return p.deck.length > ac.n + 2;
    case 'power': return ac.target === 'char' ? p.chars.some((c) => g.canAttack(pi, c)) : true;
    default: return true;
  }
}

function chooseOption(g, pi, req, level = 'normal') {
  const p = g.players[pi];
  const opts = req.options;
  const b = g.battle;
  const easy = level === 'easy', hard = level === 'hard';
  switch (req.kind) {
    case 'manualOp': case 'manualParam': return null; // 処理内容は人間のプレイヤーが決める
    case 'oppTarget': case 'playTarget': case 'trashPick': return [...opts].sort((x, y) => value(y) - value(x))[0];
    case 'ownTarget': case 'ownRestTarget': return [...opts].sort((x, y) => value(x) - value(y))[0];
    case 'lookPick': case 'search': {
      const total = g.totalDon(p);
      const good = opts.filter((c) => c.card.cost <= total + 2).sort((x, y) => value(y) - value(x));
      return good[0] || opts[0];
    }
    case 'attachTarget': return opts.find((x) => g.canAttack(pi, x) && x !== p.leader) || p.leader;
    case 'activeTarget': return [...opts].sort((x, y) => g.power(y) - g.power(x))[0];
    case 'koTarget': case 'bounceTarget': case 'restTarget': case 'debuffTarget':
      // アクティブで次にアタックしてくるもの・ブロッカー・高コストを優先
      return [...opts].sort((x, y) => (value(y) + (!y.rested ? 500 : 0) + (has(y, 'blocker') ? 800 : 0)) - (value(x) + (!x.rested ? 500 : 0) + (has(x, 'blocker') ? 800 : 0)))[0];
    case 'trashForSpace': case 'discard':
      // 捨てるのはカウンター値もコストも低いもの
      return [...opts].sort((x, y) => (value(x) + counterVal(x)) - (value(y) + counterVal(y)))[0];
    case 'powerTarget':
      if (b && opts.includes(b.tgt)) return b.tgt;
      if (b && opts.includes(b.atk)) return b.atk;
      return opts.find((x) => g.canAttack(pi, x)) || opts[0];
    case 'blocker': {
      if (!b || !opts.length) return null;
      const tgt = b.tgt, ap = g.power(b.atk);
      if (ap < g.power(tgt)) return null; // 通らないアタックはブロック不要
      if (easy) return Math.random() < 0.3 ? opts[0] : null;
      const dmg = has(b.atk, 'doubleAttack') ? 2 : 1;
      const survivors = opts.filter((c) => g.power(c) > ap);
      const cheap = [...opts].sort((x, y) => value(x) - value(y));
      if (g.isLeader(tgt)) {
        const life = p.life.length;
        if (life < dmg || life === 0) return survivors[0] || cheap[0]; // 負けを防ぐ
        if (survivors.length) return survivors.sort((x, y) => value(x) - value(y))[0]; // 倒されずに止められる
        if (life <= 1 + dmg || (hard && FLAGS.eagerBlock && life <= 2 + dmg && value(cheap[0]) <= 3000)) return cheap[0];
        if (has(b.atk, 'banish') && life <= 3) return cheap[0];
        return null;
      }
      // キャラを守る: 守るキャラの方が価値が高いときだけ
      if (survivors.length) return survivors[0];
      return value(tgt) > value(cheap[0]) + 2000 ? cheap[0] : null;
    }
    case 'counter': {
      if (!b) return null;
      const need = g.power(b.atk) - g.power(b.tgt) + 1000;
      if (need <= 0) return null;
      const valid = opts.filter((c) => counterVal(c) > 0);
      if (!valid.length) return null;
      const total = valid.reduce((s, c) => s + counterVal(c), 0);
      if (total < need) return null;
      const life = p.life.length, hand = p.hand.length;
      const dmg = has(b.atk, 'doubleAttack') ? 2 : 1;
      let worth;
      if (easy) worth = g.isLeader(b.tgt) && life < dmg + 0;
      else if (g.isLeader(b.tgt)) {
        if (life < dmg) worth = true; // ここで負ける
        else if (life <= dmg) worth = true;
        else if (life <= 2) worth = need <= 3000 || hand >= 4;
        else if (life <= 3) worth = need <= 2000 && hand >= (hard && FLAGS.counterRule ? 3 : 4);
        else worth = hard && FLAGS.counterRule ? false : need <= 1000 && hand >= 6; // ライフが多いうちは受けて手札を増やす
      } else worth = value(b.tgt) >= 5000 && need <= 2000 && hand >= 3;
      if (!worth) return null;
      // 必要量ちょうどに近い組み合わせ:単体で足りる最小のもの、無ければ最大を出す(次のループで追加)
      const sorted = [...valid].sort((x, y) => (x.card.type === 'event') - (y.card.type === 'event') || counterVal(x) - counterVal(y));
      return sorted.find((c) => counterVal(c) >= need) || [...valid].sort((x, y) => counterVal(y) - counterVal(x))[0];
    }
    default: return opts[0];
  }
}
function counterEventPower(c) {
  const e = (c.card.effects || []).find((e) => e.when === 'counter');
  return e ? e.actions.filter((a) => a.do === 'power').reduce((s, a) => s + a.amount, 0) : 0;
}
