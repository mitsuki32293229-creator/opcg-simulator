// オンライン対戦の通信(アーティファクトの room 機能)。1メッセージ4KB制限があるので分割して送る。
// claude.ai 上ではアーティファクトの room 機能、それ以外(GitHub Pages など)では PeerJS による P2P 通信を使う。
// どちらも join(name, role) で同じ形の「部屋」を返す。
let roomPromise = null;
export function getRoom() {
  if (!roomPromise) roomPromise = (async () => {
    try {
      const r = window.claude?.use ? await window.claude.use('room') : null;
      if (r) return { kind: 'claude', join: (name) => r.join(name) };
    } catch {}
    return { kind: 'p2p', join: (name, role) => PeerRoom.join(name, role) };
  })();
  return roomPromise;
}

const PEERJS_URL = 'https://cdn.jsdelivr.net/npm/peerjs@1.5.4/dist/peerjs.min.js';
function loadPeerJs() {
  if (window.Peer) return Promise.resolve(window.Peer);
  return new Promise((res, rej) => {
    const s = document.createElement('script'); s.src = PEERJS_URL;
    s.onload = () => (window.Peer ? res(window.Peer) : rej(new Error('PeerJSを読み込めませんでした')));
    s.onerror = () => rej(new Error('PeerJSを読み込めませんでした(ネットワークを確認してください)'));
    document.head.appendChild(s);
  });
}
const withTimeout = (p, ms, msg) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(msg)), ms))]);

class PeerRoom {
  static async join(name, role) {
    const Peer = await loadPeerJs();
    const r = new PeerRoom(name, role);
    const hostId = 'opcgsim-' + name + '-host';
    r.peer = new Peer(role === 'host' ? hostId : undefined, { debug: 0 });
    await withTimeout(new Promise((res, rej) => {
      r.peer.on('open', res);
      r.peer.on('error', (e) => rej(new Error(e?.type === 'unavailable-id' ? 'この部屋コードは使用中です。もう一度お試しください' : '接続サーバーにつながりませんでした')));
    }), 15000, '接続サーバーにつながりませんでした');
    r.myId = r.peer.id;
    r.peer.on('error', (e) => { if (e?.type === 'peer-unavailable') r.notFound?.(); });
    if (role === 'host') r.peer.on('connection', (c) => r.addConn(c));
    else {
      const c = r.peer.connect(hostId, { reliable: true });
      await withTimeout(new Promise((res, rej) => { r.notFound = () => rej(new Error('部屋が見つかりませんでした')); c.on('open', res); r.addConn(c); }), 12000, '部屋が見つかりませんでした');
    }
    return r;
  }
  constructor(name, role) { this.name = name; this.role = role; this.conns = new Map(); this.pres = new Map(); this.myPres = {}; this.subs = []; this.psubs = []; }
  addConn(c) {
    const ready = () => { this.conns.set(c.peer, c); try { c.send({ k: 'pres', p: this.myPres }); } catch {} };
    if (c.open) ready(); else c.on('open', ready);
    c.on('data', (d) => this.onData(c.peer, d));
    c.on('close', () => this.drop(c.peer));
    c.on('error', () => this.drop(c.peer));
  }
  drop(id) {
    if (!this.conns.has(id) && !this.pres.has(id)) return;
    this.conns.delete(id); const had = this.pres.delete(id);
    if (had) this.notify([], [{ peer: id }]);
  }
  info(id) { return { peer: id, presence: this.pres.get(id) || {}, isMe: false, sameTab: false, kind: 'viewer', guest: false, by: null, updatedAt: Date.now() }; }
  onData(from, d) {
    if (!d || typeof d !== 'object') return;
    if (d.k === 'pres' && d.p && typeof d.p === 'object') { const isNew = !this.pres.has(from); this.pres.set(from, d.p); this.notify(isNew ? [this.info(from)] : [], []); }
    else if (d.k === 'emit') for (const s of this.subs) if (s.topic === d.topic) { try { s.fn({ topic: d.topic, data: d.data, peer: from, isMe: false, sameTab: false, kind: 'viewer', guest: false, by: null }); } catch (e) { console.error(e); } }
  }
  notify(joined, left) { const ch = { peers: this.peers(), joined, left, updated: [] }; setTimeout(() => this.psubs.forEach((f) => f(ch)), 0); }
  peers() { return [{ peer: this.myId, presence: this.myPres, isMe: true, sameTab: true, kind: 'viewer', guest: false, by: null, updatedAt: Date.now() }, ...[...this.pres.keys()].map((id) => this.info(id))]; }
  async emit(topic, data) { for (const c of this.conns.values()) { try { c.send({ k: 'emit', topic, data }); } catch {} } }
  on(topic, fn) { const s = { topic, fn }; this.subs.push(s); return () => { const i = this.subs.indexOf(s); if (i >= 0) this.subs.splice(i, 1); }; }
  async presence(p) { this.myPres = { ...this.myPres, ...p }; for (const c of this.conns.values()) { try { c.send({ k: 'pres', p: this.myPres }); } catch {} } }
  onPeers(fn) { this.psubs.push(fn); this.notify(this.peers().filter((x) => !x.isMe), []); return () => {}; }
  connected() { return !this.peer?.destroyed; }
  async leave() { try { this.peer.destroy(); } catch {} }
}
export const randCode = () => Array.from(crypto.getRandomValues(new Uint8Array(5)), (b) => 'abcdefghjkmnpqrstuvwxyz23456789'[b % 31]).join('');

export class Link {
  constructor(named, fast = false) {
    this.fast = fast; // P2P は 4KB 制限や送信回数制限がないので大きく速く送る
    this.r = named; this.handlers = []; this.buf = new Map(); this.q = []; this.low = []; this.timer = null;
    this.unsub = named.on('net', (m) => this.onMsg(m), (e) => this.onError?.(e));
  }
  me() { if (!this._me) this._me = this.r.peers().find((p) => p.sameTab)?.peer; return this._me; }
  on(fn) { this.handlers.push(fn); }
  send(to, obj, low = false) {
    const s = JSON.stringify(obj);
    const size = this.fast ? 60000 : /^[\x20-\x7e]*$/.test(s) ? 3000 : 1000;
    const id = Math.random().toString(36).slice(2, 10);
    const n = Math.ceil(s.length / size) || 1;
    for (let i = 0; i < n; i++) (low ? this.low : this.q).push({ k: 'c', m: id, i, n, to, p: s.slice(i * size, (i + 1) * size) });
    this.pump();
  }
  pump() {
    if (this.timer) return;
    const tick = () => {
      let b = this.fast ? 40 : 4;
      while (b-- > 0 && this.q.length) this.r.emit('net', this.q.shift()).catch(() => {});
      for (let k = 0; k < (this.fast ? 10 : 2) && this.low.length; k++) this.r.emit('net', this.low.shift()).catch(() => {});
      this.timer = (this.q.length || this.low.length) ? setTimeout(tick, 200) : null;
    };
    tick();
  }
  onMsg(m) {
    if (m.sameTab) return;
    const d = m.data;
    if (!d || d.k !== 'c' || typeof d.p !== 'string' || typeof d.m !== 'string' || !(d.n >= 1 && d.n <= 400) || !(d.i >= 0 && d.i < d.n)) return;
    const me = this.me();
    if (d.to !== '*' && me && d.to !== me) return;
    const key = m.peer + ':' + d.m;
    let e = this.buf.get(key);
    if (!e) {
      if (this.buf.size > 60) { const now = Date.now(); for (const [k, v] of this.buf) if (now - v.t > 60000) this.buf.delete(k); if (this.buf.size > 60) return; }
      e = { parts: new Array(d.n), got: 0, t: Date.now() }; this.buf.set(key, e);
    }
    if (e.parts[d.i] == null) { e.parts[d.i] = d.p; e.got++; }
    if (e.got < d.n) return;
    this.buf.delete(key);
    let obj; try { obj = JSON.parse(e.parts.join('')); } catch { return; }
    if (!obj || typeof obj !== 'object') return;
    for (const fn of this.handlers) { try { fn(obj, m.peer); } catch (err) { console.error(err); } }
  }
  close() { this.unsub?.(); clearTimeout(this.timer); this.q = []; this.low = []; this.r.leave?.().catch(() => {}); }
}
