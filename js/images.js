// カード画像の保存(IndexedDB)。画像がないカードは文字表示。
const DB_NAME = 'opcg_sim', STORE = 'images';
const mem = new Map(); // cardId -> dataURL
let db = null;
export let persistent = false;

function req(r) { return new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); }
function tx(mode) { return db.transaction(STORE, mode).objectStore(STORE); }

export async function initImages() {
  try {
    const open = indexedDB.open(DB_NAME, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(STORE);
    db = await req(open);
    const store = tx('readonly');
    const [keys, vals] = await Promise.all([req(store.getAllKeys()), req(store.getAll())]);
    keys.forEach((k, i) => mem.set(k, vals[i]));
    persistent = true;
  } catch { db = null; persistent = false; }
}
const temp = new Map(); // 対戦中に受け取った画像(保存しない)
export const getImage = (id) => mem.get(id) || temp.get(id) || null;
export const setTempImage = (id, url) => { if (isImageData(url)) temp.set(id, url); };
export const clearTempImages = () => temp.clear();
export const imageCount = () => mem.size;
export const allImages = () => Object.fromEntries(mem);
export async function setImage(id, dataUrl) {
  if (!dataUrl) return deleteImage(id);
  mem.set(id, dataUrl);
  if (db) try { await req(tx('readwrite').put(dataUrl, id)); } catch {}
}
export async function deleteImage(id) {
  mem.delete(id);
  if (db) try { await req(tx('readwrite').delete(id)); } catch {}
}
export async function renameImage(from, to) {
  const v = mem.get(from); if (!v || from === to) return;
  await setImage(to, v); await deleteImage(from);
}

// 画像を縮小(必要なら切り抜き)して JPEG の dataURL にする。box は [x,y,w,h](0〜1の割合)
export async function toCardImage(blob, box = null, width = 320) {
  const bmp = await createImageBitmap(blob);
  let sx = 0, sy = 0, sw = bmp.width, sh = bmp.height;
  if (box && box.length === 4 && box.every((v) => typeof v === 'number' && v >= 0 && v <= 1) && box[2] > 0.05 && box[3] > 0.05) {
    sx = Math.round(box[0] * bmp.width); sy = Math.round(box[1] * bmp.height);
    sw = Math.min(bmp.width - sx, Math.round(box[2] * bmp.width)); sh = Math.min(bmp.height - sy, Math.round(box[3] * bmp.height));
  }
  const s = Math.min(1, width / sw);
  const c = document.createElement('canvas');
  c.width = Math.round(sw * s); c.height = Math.round(sh * s);
  c.getContext('2d').drawImage(bmp, sx, sy, sw, sh, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.82);
}
export const isImageData = (v) => typeof v === 'string' && /^data:image\/(jpeg|png|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(v);
