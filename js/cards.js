// カードの効果テキスト生成など。カードデータは「カードデータ」画面で登録し、ブラウザに保存されます。

// ---- 効果テキストの自動生成 ----
const WHEN = { onPlay: '【登場時】', whenAttacking: '【アタック時】', activateMain: '【起動メイン】', main: '【メイン】', counter: '【カウンター】', trigger: '【トリガー】', onKO: '【KO時】' };
export const KEYWORD_LABEL = { blocker: 'ブロッカー', rush: '速攻', doubleAttack: 'ダブルアタック', banish: 'バニッシュ', unblockable: 'ブロック不可', unlimited: '枚数制限なし' };
const KEYWORD_DESC = {
  blocker: '相手のアタック時、このキャラをレストにしてアタック対象を変更できる',
  rush: '登場したターンにアタックできる',
  doubleAttack: 'リーダーに与えるダメージが2になる',
  banish: 'ダメージを与えたライフはトリガーを発動できずトラッシュへ',
  unblockable: '相手はブロッカーを発動できない',
  unlimited: 'デッキに何枚でも入れられる(4枚制限の対象外)',
};

function filt(a) {
  const p = [];
  if (a.maxCost != null && a.maxCost < 99) p.push(`コスト${a.maxCost}以下の`);
  if (a.maxPower != null) p.push(`パワー${a.maxPower}以下の`);
  return p.join('');
}
function actionText(a) {
  const n = a.n || 1;
  switch (a.do) {
    case 'draw': return `カード${n}枚を引く`;
    case 'ko': return `相手の${filt(a)}キャラ${n}枚までを、KOする`;
    case 'bounce': return `相手の${filt(a)}キャラ${n}枚までを、持ち主の手札に戻す`;
    case 'restOpp': return `相手の${filt(a)}キャラ${n}枚までを、レストにする`;
    case 'power': {
      const t = { this: 'このカード', leader: '自分のリーダー', char: '自分のキャラ1枚までを', leaderOrChar: '自分のリーダーかキャラ1枚までを' }[a.target || 'leaderOrChar'];
      const d = a.duration === 'battle' ? 'このバトル中' : 'このターン中';
      return `${t}、${d}、パワー+${a.amount}`;
    }
    case 'addDon': return `ドン!!デッキからドン!!カード${n}枚までを${a.rested ? 'レスト' : 'アクティブ'}で追加する`;
    case 'discard': return `自分の手札${n}枚を捨てる`;
    case 'search': return `自分のデッキの上から${n}枚を見て、カード1枚までを手札に加え、残りをデッキの下に置く`;
    case 'playThis': return 'このカードを登場させる';
    default: return a.do;
  }
}
export function effectText(card) {
  const lines = [];
  for (const k of card.keywords || []) lines.push(`【${KEYWORD_LABEL[k] || k}】${KEYWORD_DESC[k] ? '(' + KEYWORD_DESC[k] + ')' : ''}`);
  for (const e of card.effects || []) {
    let head = WHEN[e.when] || `【${e.when}】`;
    if (e.cond?.don) head += `【ドン!!×${e.cond.don}】`;
    if (e.oncePerTurn) head += '【ターン1回】';
    if (e.cost?.restDon) head += `ドン!!${e.cost.restDon}枚をレストにできる:`;
    lines.push(head + e.actions.map(actionText).join('。その後、') + '。');
  }
  const auto = lines.join('\n');
  if (card.text) return card.text + (auto ? '\n― 自動処理される効果 ―\n' + auto : '');
  return auto;
}

export const COLORS = ['赤', '緑', '青', '紫', '黒', '黄'];
// 「紫色」「赤緑」「purple」「パープル」などの書き方の揺れを、赤/緑/青/紫/黒/黄 にそろえる
const COLOR_ALIAS = [['赤', /赤|red|レッド/i], ['緑', /緑|green|グリーン/i], ['青', /青|blue|ブルー/i], ['紫', /紫|purple|パープル/i], ['黒', /黒|black|ブラック/i], ['黄', /黄|yellow|イエロー/i]];
export function normColors(v) {
  const parts = (Array.isArray(v) ? v : [v]).map((x) => String(x ?? ''));
  const out = [];
  for (const p of parts) {
    const hits = COLOR_ALIAS.map(([c, re]) => [c, p.search(re)]).filter(([, i]) => i >= 0).sort((a, b) => a[1] - b[1]);
    if (hits.length) hits.forEach(([c]) => out.includes(c) || out.push(c));
    else if (p.trim() && !out.includes(p.trim())) out.push(p.trim());
  }
  return out;
}
