// 數長方形：多人連線伺服器（Express + Socket.IO）
//
// 房間資料放在哪裡？
//   - 有設定 REDIS_URL（例如 Vercel 上接了 Upstash Redis）→ 存在 Redis，
//     不管玩家被 Vercel 分到哪一台機器，讀到的都是同一份房間資料；
//     廣播也透過 Redis 轉發到每一台機器（@socket.io/redis-adapter）。
//   - 沒有 REDIS_URL（自己電腦、跑測試）→ 存在這台伺服器的記憶體。
//
// 伺服器本身不保存任何遊戲狀態（無狀態設計），所以 Vercel 開幾台、關幾台都沒關係。
'use strict';

const path = require('path');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const { Server } = require('socket.io');
const { generatePuzzle } = require('./public/puzzle');

const PORT = process.env.PORT || 3000;
const REDIS_URL = process.env.REDIS_URL || process.env.KV_URL || '';
const INSTANCE = Math.random().toString(36).slice(2, 8); // 觀察 Vercel 是否把玩家分到不同機器
const BOOTED = Date.now();
const BUZZ_SECONDS = 10;
const MAX_PLAYERS = 15;
const ROOM_TTL_SEC = 60 * 60;          // Redis：房間 1 小時沒有任何動作就自動刪除
const ROOM_IDLE_MS = 10 * 60 * 1000;   // 記憶體：沒人在線 10 分鐘就刪除

// ---------------------------------------------------------------------------
// 房間存放處（Store）：create / get / update 三個動作，兩種實作
// update(code, fn)：同一個房間同一時間只會有一個 fn 在跑（避免兩人同時搶答都成功）
// ---------------------------------------------------------------------------

function memoryStore() {
  const rooms = new Map();
  const chains = new Map();
  return {
    kind: 'memory',
    rooms,
    async create(room) {
      if (rooms.has(room.code)) return false;
      rooms.set(room.code, room);
      return true;
    },
    async get(code) {
      return rooms.get(code) || null;
    },
    update(code, fn) {
      const run = (chains.get(code) || Promise.resolve()).then(() => fn(rooms.get(code) || null));
      chains.set(code, run.catch(() => {}));
      return run;
    },
    async count() {
      return rooms.size;
    },
    sweep(now) {
      for (const [code, room] of rooms) {
        if (!room.players.some(p => p.socks.length) && now - room.updatedAt > ROOM_IDLE_MS) rooms.delete(code);
      }
    },
  };
}

function redisStore(db) {
  const key = code => `room:${code}`;
  const lockKey = code => `lock:${code}`;
  const UNLOCK = "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end";
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  return {
    kind: 'redis',
    async create(room) {
      return (await db.set(key(room.code), JSON.stringify(room), 'EX', ROOM_TTL_SEC, 'NX')) === 'OK';
    },
    async get(code) {
      const raw = await db.get(key(code));
      return raw ? JSON.parse(raw) : null;
    },
    // 用一把短暫的鎖（SET NX PX）確保同一房間一次只處理一個動作
    async update(code, fn) {
      const token = crypto.randomUUID();
      const deadline = Date.now() + 5000;
      while ((await db.set(lockKey(code), token, 'PX', 3000, 'NX')) !== 'OK') {
        if (Date.now() > deadline) throw new Error('房間忙碌中，請再試一次');
        await sleep(10 + Math.random() * 20);
      }
      try {
        const raw = await db.get(key(code));
        const room = raw ? JSON.parse(raw) : null;
        const result = await fn(room);
        if (room && result && result.changed) await db.set(key(code), JSON.stringify(room), 'EX', ROOM_TTL_SEC);
        return result;
      } finally {
        db.eval(UNLOCK, 1, lockKey(code), token).catch(() => {});
      }
    },
    async count() {
      let n = 0, cursor = '0';
      do {
        const [next, keys] = await db.scan(cursor, 'MATCH', 'room:*', 'COUNT', 200);
        cursor = next;
        n += keys.length;
      } while (cursor !== '0');
      return n;
    },
    sweep() {}, // Redis 用 TTL 自動清除
  };
}

// ---------------------------------------------------------------------------
// HTTP + Socket.IO
// ---------------------------------------------------------------------------

const app = express();
app.use(express.static(path.join(__dirname, 'public')));
app.get('/healthz', (_req, res) => res.send('ok'));
const server = http.createServer(app);
const io = new Server(server, { transports: ['websocket'] });

let store;
if (REDIS_URL) {
  const IORedis = require('ioredis');
  const Redis = IORedis.Redis || IORedis;
  const { createAdapter } = require('@socket.io/redis-adapter');
  const pub = new Redis(REDIS_URL, { maxRetriesPerRequest: 3 });
  const sub = pub.duplicate();
  for (const c of [pub, sub]) c.on('error', e => console.error('[redis]', e.message));
  io.adapter(createAdapter(pub, sub)); // 跨機器廣播
  store = redisStore(pub);
} else {
  store = memoryStore();
}

app.get('/api/stats', async (_req, res) => {
  res.json({
    instance: INSTANCE,
    store: store.kind,
    uptimeSec: Math.round((Date.now() - BOOTED) / 1000),
    rooms: await store.count().catch(() => null),
    socketsOnThisInstance: io.of('/').sockets.size,
  });
});

// ---------------------------------------------------------------------------
// 遊戲規則（純函式：只改傳進來的 room 物件，不碰計時器、不碰網路）
// ---------------------------------------------------------------------------

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const newCode = () => Array.from({ length: 4 }, () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]).join('');
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const cleanName = s => String(s || '').trim().slice(0, 12) || '玩家';
// 每位玩家一個顏色（最多 15 人，所以準備 15 個彼此分得開的顏色）
const COLORS = [
  '#ef5350', '#ffa726', '#29b6f6', '#66bb6a', '#ab47bc', '#ffee58', '#ec407a', '#26a69a',
  '#8d6e63', '#5c6bc0', '#d4e157', '#ff7043', '#78909c', '#9ccc65', '#f48fb1',
];
const player = (room, id) => room.players.find(p => p.id === id);
const online = p => p.socks.length > 0;

function blankRoom(code) {
  return {
    code,
    hostId: null,
    players: [], // { id, name, score, color, socks: [socketId...] }
    settings: { mode: 'mixed', winScore: 3, roundSeconds: 180 },
    phase: 'lobby', // lobby | playing | reveal | over
    roundNo: 0,
    round: null,
    log: [],
    updatedAt: Date.now(),
  };
}

function addLog(room, text, type = 'info') {
  room.log.push({ text, type, t: Date.now() });
  if (room.log.length > 40) room.log.shift();
}

/** 公開狀態：遊戲進行中絕不包含答案 */
function publicState(room) {
  const r = room.round;
  const show = room.phase === 'reveal' || room.phase === 'over';
  return {
    code: room.code,
    hostId: room.hostId,
    phase: room.phase,
    settings: room.settings,
    roundNo: room.roundNo,
    maxPlayers: MAX_PLAYERS,
    serverNow: Date.now(),
    instance: INSTANCE,
    players: room.players.map(p => ({ id: p.id, name: p.name, score: p.score, connected: online(p), color: p.color })),
    round: r && {
      cells: r.puzzle.cells,
      labels: r.puzzle.labels,
      scale: r.puzzle.scale,
      typeLabel: r.puzzle.typeLabel,
      label: r.puzzle.label,
      target: r.puzzle.target,
      op: r.puzzle.op,
      endsAt: r.endsAt,
      buzz: r.buzz,
      out: r.out,
      guesses: r.guesses,
      winnerId: r.winnerId,
      answer: show ? r.puzzle.answer : undefined,
      rects: show ? r.puzzle.rects : undefined,
    },
    log: room.log.slice(-15),
  };
}

function startRound(room, now) {
  room.roundNo += 1;
  const puzzle = generatePuzzle(room.settings.mode);
  room.round = { puzzle, endsAt: now + room.settings.roundSeconds * 1000, buzz: null, out: [], guesses: [], winnerId: null };
  room.phase = 'playing';
  addLog(room, `第 ${room.roundNo} 題：目標 ${puzzle.label}`, 'round');
}

function endRound(room, winnerId, reason) {
  if (room.phase !== 'playing') return;
  const r = room.round;
  r.buzz = null;
  r.winnerId = winnerId;
  if (winnerId) {
    const w = player(room, winnerId);
    w.score += 1;
    addLog(room, `${w.name} 答對！答案是 ${r.puzzle.answer} 個`, 'good');
    if (w.score >= room.settings.winScore) {
      room.phase = 'over';
      addLog(room, `🏆 ${w.name} 拿到 ${w.score} 分，獲勝！`, 'win');
      return;
    }
  } else {
    addLog(room, `${reason}，沒有人答對。答案是 ${r.puzzle.answer} 個`, 'bad');
  }
  room.phase = 'reveal';
}

/** 所有在線玩家都答錯了 → 直接公布 */
function checkAllOut(room) {
  const on = room.players.filter(online);
  if (on.length && on.every(p => room.round.out.includes(p.id))) endRound(room, null, '大家都答錯了');
}

function wrong(room, p, text) {
  const r = room.round;
  r.buzz = null;
  if (!r.out.includes(p.id)) r.out.push(p.id);
  addLog(room, `${p.name} ${text}`, 'bad');
  checkAllOut(room);
}

function ensureHost(room) {
  const host = player(room, room.hostId);
  if (host && online(host)) return;
  const next = room.players.find(online);
  if (next && next.id !== room.hostId) {
    room.hostId = next.id;
    addLog(room, `${next.name} 成為房主`);
  }
}

function nextColor(room) {
  const used = new Set(room.players.map(p => p.color));
  return COLORS.find(c => !used.has(c)) || COLORS[room.players.length % COLORS.length];
}

/**
 * 時間到的處理。沒有「某台機器上的計時器」可以依賴（機器隨時可能被關掉），
 * 所以每次有人對房間做任何動作時，先看看搶答 10 秒或本題時間是不是已經過了。
 */
function advance(room, now) {
  if (room.phase !== 'playing') return false;
  const r = room.round;
  let changed = false;
  if (r.buzz && now >= r.buzz.endsAt) {
    const p = player(room, r.buzz.playerId);
    r.guesses.push({ playerId: r.buzz.playerId, value: null, ok: false });
    if (p) wrong(room, p, '超過 10 秒沒有作答');
    else r.buzz = null;
    changed = true;
  }
  if (room.phase === 'playing' && now >= r.endsAt) {
    endRound(room, null, '時間到');
    changed = true;
  }
  return changed;
}

// ---------------------------------------------------------------------------
// 把規則接上 Socket.IO
// ---------------------------------------------------------------------------

/** 對房間做一個動作：上鎖 → 讀取 → 先處理到期 → fn → 存回 → 廣播 */
async function act(code, fn, { broadcast = true } = {}) {
  const result = await store.update(code, room => {
    if (!room) return { missing: true };
    const now = Date.now();
    const timed = advance(room, now);
    const res = (room && fn ? fn(room, now) : null) || {};
    res.changed = Boolean(res.changed || timed);
    if (res.changed) room.updatedAt = now;
    res.room = room;
    return res;
  });
  if (broadcast && result.room && result.changed) {
    io.to(code).emit('state', publicState(result.room));
    schedule(result.room);
  }
  return result;
}

// 這台機器上的「提醒」：到期時去房間看一下。就算這台機器被關掉，
// 下一個動作（或前端送來的 tick）也會觸發 advance()，所以不會卡住。
const reminders = new Map();
function schedule(room) {
  clearTimeout(reminders.get(room.code));
  reminders.delete(room.code);
  if (room.phase !== 'playing') return;
  const due = Math.min(room.round.endsAt, room.round.buzz ? room.round.buzz.endsAt : Infinity);
  const t = setTimeout(() => {
    reminders.delete(room.code);
    act(room.code, null).catch(e => console.error('[reminder]', e.message));
  }, Math.max(0, due - Date.now()) + 50);
  if (t.unref) t.unref();
  reminders.set(room.code, t);
}

io.on('connection', socket => {
  const fail = msg => socket.emit('errorMsg', msg);
  const ctx = { code: null, pid: null, busy: false, lastTick: 0 };

  // 每個事件都包一層：出錯時回報給玩家，不讓伺服器掛掉
  const on = (ev, handler) => socket.on(ev, async (...args) => {
    try {
      await handler(...args);
    } catch (e) {
      console.error(`[${ev}]`, e.message);
      fail('伺服器忙碌中，請再試一次');
    }
  });
  const roomAct = async fn => {
    if (!ctx.code) return null;
    const res = await act(ctx.code, room => fn(room, player(room, ctx.pid)));
    if (res.err) fail(res.err);
    return res;
  };
  const isHost = room => room.hostId === ctx.pid;

  on('join', async ({ code, name, playerId, create } = {}) => {
    if (ctx.code || ctx.busy) return;
    ctx.busy = true;
    try {
      const pid = String(playerId || '').slice(0, 40) || socket.id;
      let target = String(code || '').toUpperCase().trim();
      if (create) {
        do target = newCode();
        while (!(await store.create(blankRoom(target))));
      }
      const res = await act(target, room => {
        let p = player(room, pid);
        if (!p) {
          if (room.players.length >= MAX_PLAYERS) return { err: `房間已滿（最多 ${MAX_PLAYERS} 人）` };
          p = { id: pid, name: cleanName(name), score: 0, color: nextColor(room), socks: [] };
          room.players.push(p);
          addLog(room, `${p.name} 加入房間`);
        } else if (name) {
          p.name = cleanName(name);
        }
        p.socks = [socket.id]; // 重新連線時，舊的連線紀錄作廢
        if (!room.hostId) room.hostId = p.id;
        ensureHost(room);
        return { changed: true };
      }, { broadcast: false });
      if (res.missing || res.err) return fail(res.missing ? '找不到這個房間代碼' : res.err);
      ctx.code = target;
      ctx.pid = pid;
      // 順序很重要：先告訴這位玩家「你已加入」，再讓他進廣播群組、再廣播房間狀態。
      // 前端收到 joined 才會進入多人模式；如果先進群組，別人剛好在這時加入，
      // 他就會先收到 state、後收到 joined，第一份 state 被前端丟掉，畫面卡住。
      socket.emit('joined', { code: target, playerId: pid, instance: INSTANCE });
      await socket.join(target);
      io.to(target).emit('state', publicState(res.room));
      schedule(res.room);
    } finally {
      ctx.busy = false;
    }
  });

  on('settings', s => roomAct(room => {
    if (!isHost(room) || room.phase !== 'lobby' || !s) return;
    const cur = room.settings;
    if (['mixed', 'classic'].includes(s.mode)) cur.mode = s.mode;
    if (s.winScore !== undefined) cur.winScore = clamp(parseInt(s.winScore, 10) || 3, 1, 10);
    if (s.roundSeconds !== undefined) cur.roundSeconds = clamp(parseInt(s.roundSeconds, 10) || 180, 30, 600);
    return { changed: true };
  }));

  on('start', () => roomAct((room, _me) => {
    if (!isHost(room) || room.phase !== 'lobby') return;
    for (const p of room.players) p.score = 0;
    room.roundNo = 0;
    addLog(room, '遊戲開始！');
    startRound(room, Date.now());
    return { changed: true };
  }));

  on('next', () => roomAct(room => {
    if (!isHost(room) || room.phase !== 'reveal') return;
    startRound(room, Date.now());
    return { changed: true };
  }));

  on('skip', () => roomAct(room => {
    if (!isHost(room) || room.phase !== 'playing') return;
    endRound(room, null, '房主跳過');
    return { changed: true };
  }));

  on('backToLobby', () => roomAct(room => {
    if (!isHost(room) || room.phase === 'lobby') return;
    room.phase = 'lobby';
    room.round = null;
    room.roundNo = 0;
    for (const p of room.players) p.score = 0;
    addLog(room, '回到大廳');
    return { changed: true };
  }));

  // 搶答：在鎖裡面判斷，所以兩個人同時按也只有一個人搶到
  on('buzz', () => roomAct((room, me, now = Date.now()) => {
    if (!me || room.phase !== 'playing') return;
    const r = room.round;
    if (r.buzz || r.out.includes(me.id)) return;
    r.buzz = { playerId: me.id, endsAt: now + BUZZ_SECONDS * 1000 };
    addLog(room, `🔔 ${me.name} 搶答`, 'buzz');
    return { changed: true };
  }));

  on('answer', value => roomAct((room, me) => {
    if (!me || room.phase !== 'playing') return;
    const r = room.round;
    if (!r.buzz || r.buzz.playerId !== me.id) return;
    const n = parseInt(value, 10);
    if (!Number.isFinite(n) || n < 0 || n > 999) return { err: '請輸入 0～999 的整數' };
    const ok = n === r.puzzle.answer;
    r.guesses.push({ playerId: me.id, value: n, ok });
    if (ok) endRound(room, me.id);
    else wrong(room, me, `答 ${n}，答錯了`);
    return { changed: true };
  }));

  // 前端看到時間已經到了，會送 tick 來「叫醒」房間（備援：負責計時的機器可能已被關掉）
  on('tick', async () => {
    const now = Date.now();
    if (now - ctx.lastTick < 1000) return;
    ctx.lastTick = now;
    await roomAct(() => null);
  });

  on('leave', () => leave(true));
  socket.on('disconnect', () => leave(false).catch(e => console.error('[disconnect]', e.message)));

  async function leave(explicit) {
    if (!ctx.code) return;
    const code = ctx.code;
    const pid = ctx.pid;
    ctx.code = ctx.pid = null;
    socket.leave(code);
    await act(code, room => {
      const me = player(room, pid);
      if (!me || !me.socks.includes(socket.id)) return;
      me.socks = me.socks.filter(id => id !== socket.id);
      if (!online(me)) {
        const r = room.round;
        if (room.phase === 'playing' && r && r.buzz && r.buzz.playerId === me.id) {
          r.buzz = null;
          addLog(room, `${me.name} 斷線了`, 'bad');
        }
        if (explicit && room.phase === 'lobby') {
          room.players = room.players.filter(p => p !== me);
          addLog(room, `${me.name} 離開房間`);
        }
        ensureHost(room);
        if (room.phase === 'playing') checkAllOut(room);
      }
      return { changed: true };
    });
  }
});

setInterval(() => store.sweep(Date.now()), 60 * 1000).unref();

// 在 Vercel 上由平台接手；在自己電腦或 Render 上自己 listen
if (!process.env.VERCEL) {
  server.listen(PORT, () => console.log(`數長方形伺服器啟動：http://localhost:${PORT}（房間存放：${store.kind}）`));
}

module.exports = server;
module.exports.server = server;
module.exports.store = store;
module.exports.rooms = store.rooms; // 只有記憶體模式有（測試用）
