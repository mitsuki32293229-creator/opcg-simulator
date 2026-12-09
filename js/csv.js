// CSV ⇔ カードデータ変換
import { KEYWORD_LABEL, normColors } from './cards.js';

export const CSV_COLUMNS = ['id', 'name', 'type', 'colors', 'cost', 'power', 'counter', 'life', 'keywords', 'traits', 'effects', 'text'];

const TYPE_ALIAS = { leader: 'leader', 'リーダー': 'leader', character: 'character', 'キャラ': 'character', 'キャラクター': 'character', event: 'event', 'イベント': 'event', stage: 'stage', 'ステージ': 'stage' };
const TYPE_OUT = { leader: 'リーダー', character: 'キャラ', event: 'イベント', stage: 'ステージ' };
const KW_ALIAS = Object.fromEntries([
  ...Object.entries(KEYWORD_LABEL).map(([k, v]) => [v, k]), ...Object.keys(KEYWORD_LABEL).map((k) => [k, k]),
  ['キャラクター速攻', 'rush'], ['ブロック不可', 'unblockable'],
]);
export const WHEN_ALIAS = {
  onPlay: 'onPlay', '登場時': 'onPlay', whenAttacking: 'whenAttacking', 'アタック時': 'whenAttacking',
  activateMain: 'activateMain', '起動メイン': 'activateMain', main: 'main', 'メイン': 'main',
  counter: 'counter', 'カウンター': 'counter', trigger: 'trigger', 'トリガー': 'trigger', onKO: 'onKO', 'KO時': 'onKO',
};
const WHEN_OUT = { onPlay: '登場時', whenAttacking: 'アタック時', activateMain: '起動メイン', main: 'メイン', counter: 'カウンター', trigger: 'トリガー', onKO: 'KO時' };
export const ACTIONS = ['draw', 'ko', 'bounce', 'restOpp', 'power', 'addDon', 'discard', 'search', 'playThis'];

// ---- CSV 基本処理 ----
export function parseCSV(text) {
  text = text.replace(/^﻿/, '');
  const sep = !text.split('\n')[0].includes(',') && text.includes('\t') ? '\t' : ',';
  const rows = []; let row = [], f = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; }
      else f += c;
    } else if (c === '"') q = true;
    else if (c === sep) { row.push(f); f = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(f); rows.push(row); row = []; f = ''; }
    else f += c;
  }
  if (f !== '' || row.length) { row.push(f); rows.push(row); }
  return rows.filter((r) => r.some((x) => x.trim() !== ''));
}
const cell = (v) => { const s = v == null ? '' : String(v); return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
export const toCSV = (rows) => rows.map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';

// ---- 効果の短い書式 ----
// 例: 登場時:ko(maxPower=2000)
//     アタック時[don=1]:power(target=this,amount=2000,duration=turn)
//     起動メイン[once,restDon=1]:draw(n=1)+discard(n=1)
// 複数の効果は " | " で区切る。先頭が "[" ならJSONとして読む。
export function parseEffects(src) {
  src = (src || '').trim();
  if (!src) return [];
  if (src.startsWith('[')) return JSON.parse(src);
  return src.split('|').map((part) => part.trim()).filter(Boolean).map((part) => {
    const m = part.match(/^([^\[:]+)(?:\[([^\]]*)\])?\s*:\s*(.+)$/);
    if (!m) throw new Error(`効果の書式が正しくありません: ${part}`);
    const when = WHEN_ALIAS[m[1].trim()];
    if (!when) throw new Error(`不明なタイミング: ${m[1]}`);
    const eff = { when, actions: [] };
    for (const o of (m[2] || '').split(',').map((x) => x.trim()).filter(Boolean)) {
      const [k, v] = o.split('=').map((x) => x.trim());
      if (k === 'once' || k === 'ターン1回') eff.oncePerTurn = true;
      else if (k === 'don') eff.cond = { don: +v };
      else if (k === 'restDon') eff.cost = { restDon: +v };
      else throw new Error(`不明な条件: ${k}`);
    }
    for (const a of m[3].split('+').map((x) => x.trim()).filter(Boolean)) {
      const am = a.match(/^(\w+)\s*(?:\(([^)]*)\))?$/);
      if (!am || !ACTIONS.includes(am[1])) throw new Error(`不明な処理: ${a}(使えるのは ${ACTIONS.join(', ')})`);
      const act = { do: am[1] };
      for (const kv of (am[2] || '').split(',').map((x) => x.trim()).filter(Boolean)) {
        const [k, v] = kv.split('=').map((x) => x.trim());
        act[k] = v === 'true' ? true : v === 'false' ? false : (v !== '' && !isNaN(+v) ? +v : v);
      }
      eff.actions.push(act);
    }
    return eff;
  });
}
export function effectsToString(effects) {
  return (effects || []).map((e) => {
    const opts = [];
    if (e.oncePerTurn) opts.push('once');
    if (e.cond?.don) opts.push('don=' + e.cond.don);
    if (e.cost?.restDon) opts.push('restDon=' + e.cost.restDon);
    const acts = e.actions.map((a) => {
      const args = Object.entries(a).filter(([k]) => k !== 'do').map(([k, v]) => `${k}=${v}`).join(',');
      return `${a.do}(${args})`;
    }).join('+');
    return `${WHEN_OUT[e.when] || e.when}${opts.length ? '[' + opts.join(',') + ']' : ''}:${acts}`;
  }).join(' | ');
}

// ---- カード ⇔ 行 ----
const list = (s) => (s || '').split(/[\/／・、;]/).map((x) => x.trim()).filter(Boolean);
const num = (s, def = 0) => { const t = String(s ?? '').replace(/[,+]/g, '').trim(); return t === '' || t === '-' ? def : +t; };

export function rowToCard(r) {
  const type = TYPE_ALIAS[(r.type || '').trim()];
  if (!r.id?.trim()) throw new Error('id が空です');
  if (!r.name?.trim()) throw new Error('name が空です');
  if (!type) throw new Error(`type が不明です: "${r.type}"(リーダー/キャラ/イベント/ステージ)`);
  const colors = normColors(list(r.colors).length ? list(r.colors) : [r.colors]);
  if (!colors.length) throw new Error('colors が空です');
  const keywords = list(r.keywords).map((k) => { const v = KW_ALIAS[k]; if (!v) throw new Error(`不明なキーワード: ${k}`); return v; });
  const card = {
    id: r.id.trim(), name: r.name.trim(), type, colors,
    cost: num(r.cost), power: num(r.power), counter: num(r.counter), keywords,
    effects: parseEffects(r.effects),
  };
  if (type === 'leader') { card.life = num(r.life); if (!card.life) throw new Error('リーダーには life が必要です'); }
  if (Number.isNaN(card.cost) || Number.isNaN(card.power) || Number.isNaN(card.counter)) throw new Error('cost / power / counter は数字で入力してください');
  const traits = list(r.traits); if (traits.length) card.traits = traits;
  if (r.text?.trim()) card.text = r.text.trim();
  return card;
}

export function cardsFromCSV(text) {
  const rows = parseCSV(text);
  if (!rows.length) throw new Error('CSVが空です');
  const head = rows[0].map((h) => h.trim());
  const missing = ['id', 'name', 'type', 'colors'].filter((c) => !head.includes(c));
  if (missing.length) throw new Error(`1行目(見出し)に必要な列がありません: ${missing.join(', ')}`);
  const cards = [], errors = [];
  rows.slice(1).forEach((r, i) => {
    const o = Object.fromEntries(head.map((h, j) => [h, r[j] ?? '']));
    try { cards.push(rowToCard(o)); } catch (e) { errors.push(`${i + 2}行目: ${e.message}`); }
  });
  return { cards, errors };
}

export function cardToRow(c) {
  return [c.id, c.name, TYPE_OUT[c.type] || c.type, (c.colors || []).join('/'), c.type === 'leader' ? '' : c.cost, c.type === 'event' ? '' : c.power,
    c.counter || '', c.life || '', (c.keywords || []).map((k) => KEYWORD_LABEL[k] || k).join('/'), (c.traits || []).join('/'),
    effectsToString(c.effects), c.text || ''];
}
export const cardsToCSV = (cards) => toCSV([CSV_COLUMNS, ...cards.map(cardToRow)]);
