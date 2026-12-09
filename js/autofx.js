// 効果テキストから、よくある形の効果だけを自動処理用の効果(when/actions)に変換する。
// 読み切れない文が1つでもある効果は変換しない(その効果は対戦中に「手動で処理」で使う)。
const TIMING = { '登場時': 'onPlay', '起動メイン': 'activateMain', 'アタック時': 'whenAttacking', 'カウンター': 'counter', 'トリガー': 'trigger', 'KO時': 'onKO', 'メイン': 'main' };
export const TIMING_LABEL = Object.fromEntries(Object.entries(TIMING).map(([k, v]) => [v, k]));

const z2h = (s) => s.replace(/[０-９＋－]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(/！/g, '!').replace(/：/g, ':');
const CIRCLED = '①②③④⑤⑥⑦⑧⑨⑩';

// テキストを「【タイミング】…」ごとに分ける
export function splitTimings(text) {
  const t = z2h(String(text || '')).replace(/\r/g, '');
  const out = [];
  const re = /((?:【ドン!!×\d+】|【ターン1回】)*)【(登場時|起動メイン|アタック時|カウンター|トリガー|KO時|メイン)】/g;
  const marks = [...t.matchAll(re)];
  marks.forEach((m, i) => {
    let body = t.slice(m.index + m[0].length, i + 1 < marks.length ? marks[i + 1].index : t.length);
    // 直後に続くタイミング(例:【メイン】【カウンター】)は同じ本文を共有する
    out.push({ when: TIMING[m[2]], body: m[1] + body.replace(/\n+$/, '') });
  });
  // 本文が空のもの(連続したタイミング)は次の本文を使う
  for (let i = out.length - 2; i >= 0; i--) if (!out[i].body.trim()) out[i].body = out[i + 1].body;
  return out;
}
export const textTimings = (text) => new Set(splitTimings(text).map((x) => x.when));

const NUM = '(\\d+)';
const RULES = [
  [new RegExp(`^カード${NUM}枚を引(?:く|き)`), (m) => ({ do: 'draw', n: +m[1] })],
  [new RegExp(`^(?:自分の)?手札${NUM}枚を捨てる`), (m) => ({ do: 'discard', n: +m[1] })],
  [new RegExp(`^相手の(?:元々の)?(?:コスト${NUM}以下の)?(?:パワー${NUM}以下の)?キャラ${NUM}枚までを、?(KOする|持ち主の手札に戻す|レストにする)`),
    (m) => ({ do: { 'KOする': 'ko', '持ち主の手札に戻す': 'bounce', 'レストにする': 'restOpp' }[m[4]], n: +m[3], ...(m[1] ? { maxCost: +m[1] } : {}), ...(m[2] ? { maxPower: +m[2] } : {}) })],
  [new RegExp(`^このキャラ(?:クター)?は、?このターン中、?パワー\\+${NUM}`), (m) => ({ do: 'power', target: 'this', amount: +m[1], duration: 'turn' })],
  [new RegExp(`^自分のリーダーは、?このターン中、?パワー\\+${NUM}`), (m) => ({ do: 'power', target: 'leader', amount: +m[1], duration: 'turn' })],
  [new RegExp(`^自分のリーダーかキャラ1枚までを、?このターン中、?パワー\\+${NUM}`), (m) => ({ do: 'power', target: 'leaderOrChar', amount: +m[1], duration: 'turn' })],
  [new RegExp(`^自分のキャラ1枚までを、?このターン中、?パワー\\+${NUM}`), (m) => ({ do: 'power', target: 'char', amount: +m[1], duration: 'turn' })],
  [new RegExp(`^自分のリーダーかキャラ1枚までを、?このバトル中、?パワー\\+${NUM}`), (m) => ({ do: 'power', target: 'leaderOrChar', amount: +m[1], duration: 'battle' })],
  [new RegExp(`^ドン!!デッキから、?ドン!!カード${NUM}枚までを、?(アクティブ|レスト)で追加(?:する)?`), (m) => ({ do: 'addDon', n: +m[1], ...(m[2] === 'レスト' ? { rested: true } : {}) })],
  [/^このカードを登場させる/, () => ({ do: 'playThis' })],
];

function parseSentence(s) {
  s = s.trim().replace(/^その後、?/, '');
  if (!s) return [];
  // 「カード1枚を引き、手札1枚を捨てる」のように読点でつながる場合
  const acts = [];
  let rest = s;
  while (rest) {
    let hit = false;
    for (const [re, f] of RULES) {
      const m = rest.match(re);
      if (m) { acts.push(f(m)); rest = rest.slice(m[0].length).replace(/^[、。]?\s*/, ''); hit = true; break; }
    }
    if (!hit) return null;
  }
  return acts;
}

export function textToEffects(text) {
  const effects = [];
  for (const { when, body } of splitTimings(text)) {
    let b = body.replace(/\n/g, '').trim();
    const eff = { when, actions: [] };
    // 条件・コスト
    for (;;) {
      let m;
      if ((m = b.match(/^【ドン!!×(\d+)】/))) { eff.cond = { don: +m[1] }; b = b.slice(m[0].length); continue; }
      if ((m = b.match(/^【ターン1回】/))) { eff.oncePerTurn = true; b = b.slice(m[0].length); continue; }
      if ((m = b.match(new RegExp(`^([${CIRCLED}])(?:\\s*[(（][^)）]*[)）])?\\s*:`)))) {
        eff.cost = { restDon: CIRCLED.indexOf(m[1]) + 1 }; b = b.slice(m[0].length); continue;
      }
      break;
    }
    b = b.trim();
    if (!b || /《|「|場合|以外|すべて|全て|相手は|できない|代わり/.test(b)) continue;
    const sentences = b.split('。').map((x) => x.trim()).filter(Boolean);
    let okAll = true;
    for (const s of sentences) { const a = parseSentence(s); if (!a) { okAll = false; break; } eff.actions.push(...a); }
    if (okAll && eff.actions.length) effects.push(eff);
  }
  return effects;
}
