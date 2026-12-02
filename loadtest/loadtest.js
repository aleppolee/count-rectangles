// 數長方形壓力測試：模擬很多房間、很多玩家同時連線
// 用法：node loadtest.js <網址> <房間數> <每房人數> <保持連線秒數> <輸出檔>
'use strict';
const { io } = require('socket.io-client');
const fs = require('fs');

const [URL, ROOMS = '5', PER = '8', HOLD = '0', OUT = 'result.json'] = process.argv.slice(2);
const NR = +ROOMS, NP = +PER, HOLD_S = +HOLD;
const wait = ms => new Promise(r => setTimeout(r, ms));
const t0 = Date.now();
const since = () => ((Date.now() - t0) / 1000).toFixed(1);
const pct = (arr, p) => {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  return Math.round(s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]);
};

const R = {
  url: URL, rooms: NR, perRoom: NP, holdSec: HOLD_S, startedAt: new Date().toISOString(),
  connect: { ok: 0, fail: 0, errors: {}, ms: [] },
  join: { ok: 0, roomNotFound: 0, otherFail: 0 },
  roomsSplit: 0,            // 同一房間的玩家被分到不同實例（加入失敗）的房間數
  instancesSeen: {},        // 實例 ID → 連到它的玩家數
  fanoutMs: [],             // 搶答 → 同房其他人收到更新 的延遲
  fanoutMissing: 0,         // 有人沒收到更新
  disconnects: [],          // { atSec, afterConnectSec, reason }
  rejoin: { ok: 0, roomNotFound: 0, sameInstance: 0, differentInstance: 0 },
  httpInstances: {},
};

function makeClient(name, pid) {
  return new Promise(resolve => {
    const start = Date.now();
    const s = io(URL, { transports: ['websocket'], reconnectionDelay: 500, reconnectionDelayMax: 3000, timeout: 15000 });
    const c = { s, name, pid, code: null, instance: null, lastState: null, connectedAt: 0, hadFirst: false, waiters: [] };
    s.on('connect', () => {
      c.connectedAt = Date.now();
      if (!c.hadFirst) {
        c.hadFirst = true;
        R.connect.ok++;
        R.connect.ms.push(Date.now() - start);
        resolve(c);
      } else if (c.code) {
        // 斷線後自動重連 → 用同一個身分重新加入原本的房間
        const prevInst = c.instance;
        s.emit('join', { code: c.code, playerId: pid, name });
        c.onceJoined = (ok, inst) => {
          if (ok) {
            R.rejoin.ok++;
            if (inst === prevInst) R.rejoin.sameInstance++; else R.rejoin.differentInstance++;
          } else R.rejoin.roomNotFound++;
        };
      }
    });
    s.on('connect_error', e => {
      if (!c.hadFirst) {
        const k = String(e.message || e).slice(0, 80);
        R.connect.errors[k] = (R.connect.errors[k] || 0) + 1;
      }
    });
    s.on('disconnect', reason => {
      if (c.connectedAt) R.disconnects.push({ atSec: +since(), afterConnectSec: +((Date.now() - c.connectedAt) / 1000).toFixed(1), reason });
    });
    s.on('joined', ({ code, instance }) => {
      c.code = code; c.instance = instance;
      if (c.onceJoined) { c.onceJoined(true, instance); c.onceJoined = null; }
      if (c.joinResolve) { c.joinResolve(true); c.joinResolve = null; }
    });
    s.on('errorMsg', m => {
      if (c.onceJoined) { c.onceJoined(false); c.onceJoined = null; }
      if (c.joinResolve) { c.joinResolve(m); c.joinResolve = null; }
    });
    s.on('state', st => {
      c.lastState = st;
      c.waiters = c.waiters.filter(w => !w(st));
    });
    setTimeout(() => {
      if (!c.hadFirst) { R.connect.fail++; s.close(); resolve(null); }
    }, 20000);
  });
}

function join(c, payload) {
  return new Promise(res => {
    c.joinResolve = res;
    c.s.emit('join', payload);
    setTimeout(() => { if (c.joinResolve) { c.joinResolve('timeout'); c.joinResolve = null; } }, 10000);
  });
}

function waitState(c, pred, ms = 8000) {
  return new Promise(res => {
    const timer = setTimeout(() => res(null), ms);
    c.waiters.push(st => { if (pred(st)) { clearTimeout(timer); res(st); return true; } return false; });
  });
}

async function pool(items, n, fn) {
  const out = [];
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); }
  }));
  return out;
}

async function setupRoom(ri) {
  const host = await makeClient(`H${ri}`, `h${ri}-${t0}`);
  if (!host) return null;
  const r = await join(host, { create: true, name: `房主${ri}`, playerId: host.pid });
  if (r !== true) { R.join.otherFail++; return null; }
  R.join.ok++;
  const members = [host];
  let split = false;
  const guests = await pool(Array.from({ length: NP - 1 }, (_, k) => k), 4, async k => {
    const g = await makeClient(`P${ri}-${k}`, `p${ri}-${k}-${t0}`);
    if (!g) return null;
    const jr = await join(g, { code: host.code, name: `玩家${ri}-${k}`, playerId: g.pid });
    if (jr === true) { R.join.ok++; return g; }
    if (jr === '找不到這個房間代碼') { R.join.roomNotFound++; split = true; } else R.join.otherFail++;
    g.s.close();
    return null;
  });
  members.push(...guests.filter(Boolean));
  if (split) R.roomsSplit++;
  for (const m of members) R.instancesSeen[m.instance] = (R.instancesSeen[m.instance] || 0) + 1;
  return { host, members };
}

async function buzzTest(room) {
  const { host, members } = room;
  if (members.length < 2) return;
  host.s.emit('settings', { roundSeconds: 600, winScore: 10, difficulty: 'normal', mode: 'number' });
  await wait(300);
  host.s.emit('start');
  await waitState(host, st => st.phase === 'playing');
  for (let k = 0; k < 4; k++) {
    const buzzer = members[k % members.length];
    const others = members.filter(m => m !== buzzer);
    const t = Date.now();
    const got = others.map(o => waitState(o, st => st.round && st.round.buzz && st.round.buzz.playerId === buzzer.pid).then(st => (st ? Date.now() - t : null)));
    buzzer.s.emit('buzz');
    const res = await Promise.all(got);
    for (const v of res) (v === null ? R.fanoutMissing++ : R.fanoutMs.push(v));
    buzzer.s.emit('answer', 99999); // 故意答錯，讓下一個人可以搶
    await wait(600);
  }
}

async function httpProbe(n) {
  for (let i = 0; i < n; i++) {
    try {
      const j = await (await fetch(`${URL}/api/stats?i=${i}`, { cache: 'no-store' })).json();
      R.httpInstances[j.instance] = j;
    } catch (e) { R.httpInstances['error'] = String(e.message); }
  }
}

(async () => {
  console.log(`[${since()}s] 開始：${NR} 房 × ${NP} 人 = ${NR * NP} 條連線 → ${URL}`);
  const rooms = (await pool(Array.from({ length: NR }, (_, i) => i), 10, setupRoom)).filter(Boolean);
  console.log(`[${since()}s] 連線完成：成功 ${R.connect.ok}、失敗 ${R.connect.fail}；加入成功 ${R.join.ok}、找不到房間 ${R.join.roomNotFound}`);
  await httpProbe(20);
  await Promise.all(rooms.map(buzzTest));
  console.log(`[${since()}s] 搶答測試完成：延遲 p50 ${pct(R.fanoutMs, 50)}ms、p95 ${pct(R.fanoutMs, 95)}ms、漏收 ${R.fanoutMissing}`);
  if (HOLD_S > 0) {
    const end = Date.now() + HOLD_S * 1000;
    while (Date.now() < end) {
      await wait(30000);
      const alive = rooms.flatMap(r => r.members).filter(m => m.s.connected).length;
      console.log(`[${since()}s] 保持連線中：目前在線 ${alive}，累計斷線 ${R.disconnects.length}，重新加入成功 ${R.rejoin.ok}、找不到房間 ${R.rejoin.roomNotFound}`);
    }
  }
  const summary = {
    ...R,
    connect: { ...R.connect, ms: undefined, p50: pct(R.connect.ms, 50), p95: pct(R.connect.ms, 95), max: pct(R.connect.ms, 100) },
    fanoutMs: undefined,
    fanout: { samples: R.fanoutMs.length, p50: pct(R.fanoutMs, 50), p95: pct(R.fanoutMs, 95), max: pct(R.fanoutMs, 100), missing: R.fanoutMissing },
    disconnectCount: R.disconnects.length,
    disconnectAfterSec: { p50: pct(R.disconnects.map(d => d.afterConnectSec), 50), min: pct(R.disconnects.map(d => d.afterConnectSec), 0), max: pct(R.disconnects.map(d => d.afterConnectSec), 100) },
    disconnectReasons: R.disconnects.reduce((a, d) => ((a[d.reason] = (a[d.reason] || 0) + 1), a), {}),
    disconnects: undefined,
    instanceCount: Object.keys(R.instancesSeen).length,
    durationSec: +since(),
  };
  fs.writeFileSync(OUT, JSON.stringify(summary, null, 2));
  console.log(JSON.stringify(summary, null, 2));
  process.exit(0);
})();
