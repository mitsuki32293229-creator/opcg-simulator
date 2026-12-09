// 画像からカード行を読み取る(アーティファクトの「Claudeに頼む」機能を使用)
import { CSV_COLUMNS, toCSV, rowToCard } from './csv.js';
import { toCardImage } from './images.js';

let claudeSample = null;
// claude.ai 上ではページの「Claudeに頼む」機能、それ以外では利用者自身の Anthropic API キーで読み取る
export const API_KEY_KEY = 'opcg_sim_api_key';
export const getApiKey = () => { try { return localStorage.getItem(API_KEY_KEY) || ''; } catch { return ''; } };
export const setApiKey = (k) => { try { if (k) localStorage.setItem(API_KEY_KEY, k); else localStorage.removeItem(API_KEY_KEY); } catch {} };
export function claudeSampler() {
  if (!claudeSample) claudeSample = (window.claude?.use ? window.claude.use('sample') : Promise.resolve(null)).catch(() => null);
  return claudeSample;
}
let sdkPromise = null;
async function apiKeySampler(key) {
  if (!sdkPromise) sdkPromise = import('https://cdn.jsdelivr.net/npm/@anthropic-ai/sdk/+esm');
  const { default: Anthropic } = await sdkPromise;
  const client = new Anthropic({ apiKey: key, dangerouslyAllowBrowser: true });
  return async (prompt, { images = [] } = {}) => {
    const content = [];
    for (const img of images) {
      const buf = new Uint8Array(await img.arrayBuffer());
      let bin = ''; for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
      content.push({ type: 'image', source: { type: 'base64', media_type: img.type || 'image/jpeg', data: btoa(bin) } });
    }
    content.push({ type: 'text', text: prompt });
    const res = await client.beta.messages.create({
      model: 'claude-opus-5-5', max_tokens: 16000,
      betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default',
      messages: [{ role: 'user', content }],
    });
    if (res.stop_reason === 'refusal') throw new Error('読み取りを断られました');
    return { text: res.content.filter((b) => b.type === 'text').map((b) => b.text).join('') };
  };
}
export async function getSampler() {
  const s = await claudeSampler();
  if (s) return s;
  const key = getApiKey();
  return key ? apiKeySampler(key) : null;
}

const PROMPT = `あなたはトレーディングカードの画像からデータを書き起こすアシスタントです。
添付画像に写っているカード(1枚または複数枚)をすべて読み取り、JSON配列だけを出力してください。説明文やコードブロック記号は不要です。
各要素は次のキーを持つオブジェクトです(box 以外の値はすべて文字列):
- id: カード右下などに書かれたカード番号。読めなければ空文字
- name: カード名
- type: "リーダー" / "キャラ" / "イベント" / "ステージ" のいずれか
- colors: 色。複数なら "/" 区切り(赤/緑/青/紫/黒/黄)
- cost: コスト(リーダーは空)
- power: パワー(イベントは空)
- counter: カウンター値(無ければ空)
- life: ライフ(リーダーのみ)
- keywords: 効果欄にある次のキーワードを "/" 区切りで: ブロッカー, 速攻, ダブルアタック, バニッシュ, ブロック不可, 枚数制限なし(「デッキに何枚でも入れられる」という意味の文があるとき)
- traits: 特徴を "/" 区切りで
- text: 効果テキストを画像のとおり全文(改行は \\n)
- effects: 下の書式で正確に表せる効果だけを書く。表せない効果が少しでもあればその効果は書かない(text に残るので問題ない)
- box: そのカードが画像内で占める範囲を [左, 上, 幅, 高さ] の0〜1の割合で表した数値の配列(画像全体が1枚のカードなら [0,0,1,1])
- uncertain: 読み取りに自信がない項目名を "/" 区切りで(なければ空)

effects の書式: タイミング[条件]:処理(引数)+処理(引数)、複数の効果は " | " で区切る
タイミング: 登場時 / アタック時 / 起動メイン / メイン / カウンター / トリガー / KO時
条件: don=数(ドン!!×数) once(ターン1回) restDon=数(ドン!!を数枚レストにするコスト)
処理: draw(n=数) / ko(maxCost=数,maxPower=数,n=数) / bounce(maxCost=数,maxPower=数,n=数) / restOpp(maxCost=数,maxPower=数,n=数)
  / power(target=this|leader|char|leaderOrChar,amount=数,duration=turn|battle) / addDon(n=数,rested=true|false) / discard(n=数) / search(n=数) / playThis()
例: "登場時:ko(maxPower=3000)"、"アタック時[don=1]:power(target=this,amount=2000,duration=turn)"、"カウンター:power(target=leaderOrChar,amount=2000,duration=battle) | トリガー:playThis()"
読み取りのヒント: 左上の数字がコスト、右上の数字がパワー(横の記号は属性なので無視)。カウンター値はカード左端に縦に書かれた「+1000」などで、無いカードもある。
色はカード左下の六角形アイコンや枠の色で判断する。カード番号は右下(例: OP01-001)。名前はカード下部中央、その下の小さな文字が特徴(「/」区切り)。
画像に重なった「SAMPLE」などの透かし文字は無視する。ルビ(ふりがな)は除いて本文だけを書く。
補足: ko/bounce/restOpp は相手キャラが対象。「相手の〜」でない効果には使わない。`;

async function shrink(file, max = 1568) {
  const bmp = await createImageBitmap(file);
  const s = Math.min(1, max / Math.max(bmp.width, bmp.height));
  if (s === 1 && file.size < 3.5e6) return file;
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * s); c.height = Math.round(bmp.height * s);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  return await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.9));
}

function parseJsonArray(text) {
  const t = text.replace(/```(json)?/g, '').trim();
  const a = t.indexOf('['), b = t.lastIndexOf(']');
  if (a < 0 || b < a) throw new Error('読み取り結果を解釈できませんでした');
  const v = JSON.parse(t.slice(a, b + 1));
  return Array.isArray(v) ? v : [v];
}

export async function readCardImage(sample, file, onText) {
  const img = await shrink(file);
  const res = await sample(PROMPT, { images: [img], modelTier: 'default', onText });
  if (!res?.text) throw new Error('読み取り結果が空でした');
  const list = parseJsonArray(res.text);
  const out = [];
  for (const r of list) {
    const row = Object.fromEntries([...CSV_COLUMNS, 'uncertain'].map((k) => [k, r[k] == null ? '' : String(r[k])]));
    const box = Array.isArray(r.box) ? r.box.map(Number) : null;
    const whole = !box || (list.length === 1 && box[2] * box[3] > 0.8);
    try { row._img = await toCardImage(file, whole ? null : box); } catch { row._img = null; }
    out.push(row);
  }
  return out;
}

export function checkRow(r) { try { rowToCard(r); return ''; } catch (e) { return e.message; } }
export const rowsToCSV = (rows) => toCSV([CSV_COLUMNS, ...rows.map((r) => CSV_COLUMNS.map((k) => r[k]))]);
