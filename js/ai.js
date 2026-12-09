// CPU(ヒューリスティックAI)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class CpuController {
  constructor({ delay = 700 } = {}) { this.delay = delay; this.isCpu = true; }
  async mainAction(g, pi) { if (this.delay) await sleep(this.delay); return decideMain(g, pi); }
  async choose(g, pi, req) { if (this.delay) await sleep(this.delay / 2); return chooseOption(g, pi, req); }
  async confirm(g, pi, req) {
    if (this.delay) await sleep(this.delay / 2);
    const p = g.players[pi];
    if (req.kind === 'mulligan') return p.hand.filter((h) => h.card.cost <= 3).length < 2;
    if (req.kind === 'trigger') return true;
    return true;
  }
}

const humanDirects = (g, pi) => !!g.ctrl?.[1 - pi] && !g.ctrl[1 - pi].isCpu;
const value = (x) => x.card.cost * 1000 + x.card.power / 10;

function decideMain(g, pi) {
  const p = g.players[pi], o = g.players[1 - pi];
  const acts = g.legalActions(pi);
  const byUid = (uid) => [...p.hand, p.leader, ...p.chars, p.stage].find((x) => x && x.uid === uid);

  // 1) カードを出す(コストの高いものから)
  const plays = acts.filter((a) => a.type === 'play').map((a) => ({ a, c: byUid(a.uid) })).filter(({ c }) => {
    if (c.card.type === 'event') {
      const e = c.card.effects.find((e) => e.when === 'main');
      if (!e) return humanDirects(g, pi); // 手動処理の効果は、相手が人間なら内容を決めてもらって使う
      return e.actions.every((ac) => usefulAction(g, pi, ac));
    }
    if (c.card.type === 'stage') return !p.stage;
    if (p.chars.length >= 5) { const min = Math.min(...p.chars.map((x) => x.card.cost)); return c.card.cost >= min + 2; }
    return true;
  }).sort((x, y) => y.c.card.cost - x.c.card.cost || x.c.card.counter - y.c.card.counter);
  if (plays.length) return plays[0].a;

  // 2) 起動メイン
  const acts2 = acts.filter((a) => a.type === 'activate').filter((a) => {
    if (a.effect === 'manual') return humanDirects(g, pi) && !byUid(a.uid).used.manual;
    const x = byUid(a.uid); const e = x.card.effects[a.effect];
    return e.actions.every((ac) => usefulAction(g, pi, ac));
  });
  if (acts2.length) return acts2[0];

  // 3) ドン!!付与
  if (p.donActive > 0) {
    const oppLP = g.power(o.leader);
    const ready = [p.leader, ...p.chars].filter((x) => g.canAttack(pi, x));
    if (ready.length) {
      const chars = ready.filter((x) => x !== p.leader).sort((a, b) => g.power(b) - g.power(a));
      for (const c of chars) {
        const need = Math.ceil((oppLP - g.power(c)) / 1000);
        if (need > 0 && need <= p.donActive) return { type: 'attachDon', uid: c.uid, n: need };
        const e = (c.card.effects || []).find((e) => e.when === 'whenAttacking' && e.cond?.don > c.don);
        if (e && e.cond.don - c.don <= p.donActive) return { type: 'attachDon', uid: c.uid, n: e.cond.don - c.don };
      }
      const tgt = g.canAttack(pi, p.leader) ? p.leader : chars[0];
      return { type: 'attachDon', uid: tgt.uid, n: p.donActive };
    }
  }

  // 4) アタック(キャラから、リーダーは最後)
  const attackers = [...p.chars, p.leader].filter((x) => g.canAttack(pi, x));
  for (const a of attackers) {
    const ap = g.power(a);
    const ko = o.chars.filter((c) => c.rested && g.power(c) <= ap).sort((x, y) => value(y) - value(x));
    const canHitLeader = ap >= g.power(o.leader);
    if (ko.length && ko[0].card.cost >= 4 && (o.life.length >= 3 || !canHitLeader)) return { type: 'attack', uid: a.uid, target: ko[0].uid };
    if (canHitLeader) return { type: 'attack', uid: a.uid, target: o.leader.uid };
    if (ko.length) return { type: 'attack', uid: a.uid, target: ko[0].uid };
  }
  return { type: 'end' };
}

function usefulAction(g, pi, ac) {
  const o = g.players[1 - pi], p = g.players[pi];
  const fits = (c) => (ac.maxCost == null || c.card.cost <= ac.maxCost) && (ac.maxPower == null || g.power(c) <= ac.maxPower);
  switch (ac.do) {
    case 'ko': case 'bounce': return o.chars.some(fits);
    case 'restOpp': return o.chars.some((c) => !c.rested && fits(c));
    case 'addDon': return p.donDeck > 0;
    case 'power': return ac.target === 'char' ? p.chars.some((c) => g.canAttack(pi, c)) : true;
    default: return true;
  }
}

function chooseOption(g, pi, req) {
  const p = g.players[pi];
  const opts = req.options;
  const b = g.battle;
  switch (req.kind) {
    case 'manualOp': case 'manualParam': return null; // 処理内容は人間のプレイヤーが決める
    case 'oppTarget': case 'playTarget': case 'trashPick': return [...opts].sort((x, y) => value(y) - value(x))[0];
    case 'ownTarget': case 'ownRestTarget': return [...opts].sort((x, y) => value(x) - value(y))[0];
    case 'lookPick': { const total = g.totalDon(p); return [...opts].sort((x, y) => (y.card.cost <= total + 2) - (x.card.cost <= total + 2) || value(y) - value(x))[0]; }
    case 'attachTarget': return opts.find((x) => g.canAttack(pi, x) && x !== p.leader) || p.leader;
    case 'activeTarget': return opts[0];
    case 'koTarget': case 'bounceTarget': case 'restTarget':
      return [...opts].sort((x, y) => value(y) - value(x))[0];
    case 'trashForSpace': case 'discard':
      return [...opts].sort((x, y) => value(x) - value(y))[0];
    case 'search': {
      const total = g.totalDon(p);
      const good = opts.filter((c) => c.card.cost <= total + 2).sort((x, y) => value(y) - value(x));
      return good[0] || opts[0];
    }
    case 'powerTarget':
      if (b && opts.includes(b.tgt)) return b.tgt;
      if (b && opts.includes(b.atk)) return b.atk;
      return opts.find((x) => g.canAttack(pi, x)) || opts[0];
    case 'blocker': {
      if (!b) return null;
      const tgt = b.tgt, ap = g.power(b.atk);
      const danger = g.isLeader(tgt) ? (p.life.length <= 1 || (p.life.length <= 2 && ap >= g.power(tgt))) : tgt.card.cost >= 5;
      if (!danger || ap < g.power(tgt)) return null;
      return [...opts].sort((x, y) => value(x) - value(y))[0];
    }
    case 'counter': {
      if (!b) return null;
      const need = g.power(b.atk) - g.power(b.tgt) + 1000;
      if (need <= 0) return null;
      const worth = g.isLeader(b.tgt) ? (p.life.length <= 2 || (p.life.length <= 4 && need <= 2000 && p.hand.length >= 4)) : (b.tgt.card.cost >= 4 && need <= 2000);
      if (!worth) return null;
      const valOf = (c) => c.card.type === 'character' ? c.card.counter : counterEventPower(c);
      const total = opts.reduce((s, c) => s + valOf(c), 0);
      if (total < need) return null;
      const sorted = [...opts].sort((x, y) => (x.card.type === 'event') - (y.card.type === 'event') || valOf(x) - valOf(y));
      return sorted.find((c) => valOf(c) >= need) || sorted.sort((x, y) => valOf(y) - valOf(x))[0];
    }
    default: return opts[0];
  }
}
function counterEventPower(c) {
  const e = c.card.effects.find((e) => e.when === 'counter');
  return e ? e.actions.filter((a) => a.do === 'power').reduce((s, a) => s + a.amount, 0) : 0;
}
