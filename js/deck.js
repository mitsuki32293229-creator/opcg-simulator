// デッキ構築ルールと保存
export const DECK_SIZE = 50;
export const MAX_COPIES = 4;
// テキストに「何枚でも」とあるカード(またはキーワード「枚数制限なし」)は4枚制限の対象外
export const unlimited = (c) => !!c && ((c.keywords || []).includes('unlimited') || /何枚でも/.test(c.text || ''));

export function validateDeck(deck, db) {
  const errs = [];
  const leader = db.get(deck.leader);
  if (!leader || leader.type !== 'leader') errs.push('リーダーを選んでください');
  if (deck.cards.length !== DECK_SIZE) errs.push(`デッキは${DECK_SIZE}枚ちょうどにしてください(現在${deck.cards.length}枚)`);
  const counts = {};
  // 枚数制限は「同じカード番号」で数える。取り込み時に付けた ID_2 などの別IDも同じ番号として扱う
  const base = (id) => String(id).replace(/_\d+$/, '');
  const per = {};
  for (const id of deck.cards) { counts[id] = (counts[id] || 0) + 1; per[base(id)] = (per[base(id)] || 0) + 1; }
  for (const [b, n] of Object.entries(per)) if (n > MAX_COPIES && !counts[b] && !unlimited(db.get(deck.cards.find((x) => base(x) === b)))) errs.push(`同じカード番号は${MAX_COPIES}枚まで: ${b}(${n}枚)`);
  for (const [id, n] of Object.entries(counts)) {
    const c = db.get(id);
    if (!c) { errs.push(`不明なカード: ${id}`); continue; }
    if (c.type === 'leader') errs.push(`リーダーカードはデッキに入れられません: ${c.name}`);
    if (id === base(id) && per[id] > MAX_COPIES && !unlimited(c)) errs.push(`同じカード番号は${MAX_COPIES}枚まで: ${c.name}(${per[id]}枚${per[id] !== n ? '、絵違いを含む' : ''})`);
    if (leader && !c.colors.some((col) => leader.colors.includes(col))) errs.push(`リーダーと色が合いません: ${c.name}`);
  }
  return errs;
}

// リーダーの色のカードを4枚ずつ、50枚になるまで詰めた構築済みデッキ
export function prebuiltDecks(cards) {
  const leaders = cards.filter((c) => c.type === 'leader');
  return leaders.map((l) => {
    const pool = cards.filter((c) => c.type !== 'leader' && c.colors.some((col) => l.colors.includes(col)))
      .sort((a, b) => a.cost - b.cost);
    const list = [];
    for (let round = 0; round < MAX_COPIES && list.length < DECK_SIZE; round++)
      for (const c of pool) if (list.length < DECK_SIZE) list.push(c.id);
    list.sort();
    return { name: `[構築済み] ${l.name}`, leader: l.id, cards: list, prebuilt: true };
  }).filter((d) => d.cards.length === DECK_SIZE);
}

const KEY = 'opcg_sim_decks';
export function loadDecks() { try { return JSON.parse(localStorage.getItem(KEY)) || []; } catch { return []; } }
export function saveDecks(decks) { try { localStorage.setItem(KEY, JSON.stringify(decks)); } catch {} }
