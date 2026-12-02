// 數長方形：多人連線伺服器（Express + Socket.IO）
'use strict';

const path = require('path');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');
const { generatePuzzle } = require('./public/puzzle');

const PORT = process.env.PORT || 3000;
const INSTANCE = Math.random().toString(36).slice(2, 8); // 觀察 Vercel 是否把玩家分到不同實例
const BOOTED = Date.now();
const BUZZ_SECONDS = 10;
const MAX_PLAYERS = 8;
const ROOM_IDLE_MS = 10 * 60 * 1000;

const app = express();
app.use(express.static(path.join(__dirname, 'public')));
app.get('/healthz', (_req, res) => res.send('ok'));
app.get('/api/stats', (_req, res) => {
  let sockets = 0;
  for (const r of rooms.values()) for (const p of r.players.values()) sockets += p.sockets;
  res.json({ instance: INSTANCE, uptimeSec: Math.round((Date.now() - BOOTED) / 1000), rooms: rooms.size, sockets });
});
const server = http.createServer(app);
const io = new Server(server, { transports: ['websocket'] });

/** @type {Map<string, any>} */
const rooms = new Map();

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function newCode() {
  let code;
  do {
    code = Array.from({ length: 4 }, () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]).join('');
  } while (rooms.has(code));
  return code;
}

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const cleanName = s => String(s || '').trim().slice(0, 12) || '玩家';
const COLORS = ['#ef5350', '#ffa726', '#29b6f6', '#66bb6a', '#ab47bc', '#ffee58', '#ec407a', '#26a69a'];

function createRoom() {
  const room = {
    code: newCode(),
    hostId: null,
    players: new Map(),
    settings: { mode: 'mixed', winScore: 3, roundSeconds: 180 },
    phase: 'lobby', // lobby | playing | reveal | over
    roundNo: 0,
    round: null,
    log: [],
    timers: {},
    idleSince: null,
  };
  rooms.set(room.code, room);
  return room;
}

function addLog(room, text, type = 'info') {
  room.log.push({ text, type, t: Date.now() });
  if (room.log.length > 40) room.log.shift();
}

function clearTimer(room, key) {
  if (room.timers[key]) clearTimeout(room.timers[key]);
  delete room.timers[key];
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
    serverNow: Date.now(),
    instance: INSTANCE,
    players: [...room.players.values()].map(p => ({
      id: p.id, name: p.name, score: p.score, connected: p.connected, color: p.color,
    })),
    round: r && {
      cells: r.puzzle.cells,
      labels: r.puzzle.labels,
      scale: r.puzzle.scale,
      typeLabel: r.puzzle.typeLabel,
      label: r.puzzle.label,
      target: r.puzzle.target,  // 給前端算「選取的總和有沒有符合目標」
      op: r.puzzle.op,
      endsAt: r.endsAt,
      buzz: r.buzz,
      out: [...r.out],          // 這題已經答錯的玩家
      guesses: r.guesses,       // 公開的作答紀錄
      winnerId: r.winnerId,
      answer: show ? r.puzzle.answer : undefined,
      rects: show ? r.puzzle.rects : undefined,
    },
    log: room.log.slice(-15),
  };
}

function broadcast(room) {
  io.to(room.code).emit('state', publicState(room));
}

function startRound(room) {
  clearTimer(room, 'round');
  clearTimer(room, 'buzz');
  room.roundNo += 1;
  const puzzle = generatePuzzle(room.settings.mode);
  room.round = {
    puzzle,
    endsAt: Date.now() + room.settings.roundSeconds * 1000,
    buzz: null,
    out: new Set(),
    guesses: [],
    winnerId: null,
  };
  room.phase = 'playing';
  addLog(room, `第 ${room.roundNo} 題：目標 ${puzzle.label}`, 'round');
  room.timers.round = setTimeout(() => endRound(room, null, '時間到'), room.settings.roundSeconds * 1000);
  broadcast(room);
}

function endRound(room, winnerId, reason) {
  if (room.phase !== 'playing') return;
  clearTimer(room, 'round');
  clearTimer(room, 'buzz');
  const r = room.round;
  r.buzz = null;
  r.winnerId = winnerId;
  if (winnerId) {
    const w = room.players.get(winnerId);
    w.score += 1;
    addLog(room, `${w.name} 答對！答案是 ${r.puzzle.answer} 個`, 'good');
    if (w.score >= room.settings.winScore) {
      room.phase = 'over';
      addLog(room, `🏆 ${w.name} 拿到 ${w.score} 分，獲勝！`, 'win');
      broadcast(room);
      return;
    }
  } else {
    addLog(room, `${reason}，沒有人答對。答案是 ${r.puzzle.answer} 個`, 'bad');
  }
  room.phase = 'reveal';
  broadcast(room);
}

/** 所有在線玩家都答錯了 → 直接公布 */
function checkAllOut(room) {
  const online = [...room.players.values()].filter(p => p.connected);
  if (online.length && online.every(p => room.round.out.has(p.id))) endRound(room, null, '大家都答錯了');
}

function wrong(room, player, text) {
  const r = room.round;
  clearTimer(room, 'buzz');
  r.buzz = null;
  r.out.add(player.id);
  addLog(room, `${player.name} ${text}`, 'bad');
  checkAllOut(room);
}

function ensureHost(room) {
  const host = room.players.get(room.hostId);
  if (host && host.connected) return;
  const next = [...room.players.values()].find(p => p.connected);
  if (next && next.id !== room.hostId) {
    room.hostId = next.id;
    addLog(room, `${next.name} 成為房主`);
  }
}

function nextColor(room) {
  const used = new Set([...room.players.values()].map(p => p.color));
  return COLORS.find(c => !used.has(c)) || COLORS[room.players.size % COLORS.length];
}

io.on('connection', socket => {
  let room = null;
  let me = null;

  const fail = msg => socket.emit('errorMsg', msg);
  const isHost = () => room && me && room.hostId === me.id;

  socket.on('join', ({ code, name, playerId, create } = {}) => {
    if (room) return;
    const pid = String(playerId || '').slice(0, 40) || socket.id;
    let target;
    if (create) {
      target = createRoom();
    } else {
      target = rooms.get(String(code || '').toUpperCase().trim());
      if (!target) return fail('找不到這個房間代碼');
    }
    let p = target.players.get(pid);
    if (!p) {
      if (target.players.size >= MAX_PLAYERS) return fail(`房間已滿（最多 ${MAX_PLAYERS} 人）`);
      p = { id: pid, name: cleanName(name), score: 0, connected: true, sockets: 0, color: nextColor(target) };
      target.players.set(pid, p);
      addLog(target, `${p.name} 加入房間`);
    } else if (name) {
      p.name = cleanName(name);
    }
    p.connected = true;
    p.sockets += 1;
    room = target;
    me = p;
    room.idleSince = null;
    if (!room.hostId) room.hostId = p.id;
    ensureHost(room);
    socket.join(room.code);
    socket.emit('joined', { code: room.code, playerId: p.id, instance: INSTANCE });
    broadcast(room);
  });

  socket.on('settings', s => {
    if (!isHost() || room.phase !== 'lobby' || !s) return;
    const cur = room.settings;
    if (['mixed', 'classic'].includes(s.mode)) cur.mode = s.mode;
    if (s.winScore !== undefined) cur.winScore = clamp(parseInt(s.winScore, 10) || 3, 1, 10);
    if (s.roundSeconds !== undefined) cur.roundSeconds = clamp(parseInt(s.roundSeconds, 10) || 180, 30, 600);
    broadcast(room);
  });

  socket.on('start', () => {
    if (!isHost() || room.phase !== 'lobby') return;
    for (const p of room.players.values()) p.score = 0;
    room.roundNo = 0;
    addLog(room, '遊戲開始！');
    startRound(room);
  });

  socket.on('next', () => {
    if (!isHost() || room.phase !== 'reveal') return;
    startRound(room);
  });

  socket.on('skip', () => {
    if (!isHost() || room.phase !== 'playing') return;
    endRound(room, null, '房主跳過');
  });

  socket.on('backToLobby', () => {
    if (!isHost() || room.phase === 'lobby') return;
    clearTimer(room, 'round');
    clearTimer(room, 'buzz');
    room.phase = 'lobby';
    room.round = null;
    room.roundNo = 0;
    for (const p of room.players.values()) p.score = 0;
    addLog(room, '回到大廳');
    broadcast(room);
  });

  socket.on('buzz', () => {
    if (!room || room.phase !== 'playing') return;
    const r = room.round;
    if (r.buzz || r.out.has(me.id)) return; // 有人在答，或自己這題已答錯
    const now = Date.now();
    r.buzz = { playerId: me.id, endsAt: now + BUZZ_SECONDS * 1000 };
    addLog(room, `🔔 ${me.name} 搶答`, 'buzz');
    const who = me;
    const rm = room;
    rm.timers.buzz = setTimeout(() => {
      if (rm.phase === 'playing' && rm.round === r && r.buzz && r.buzz.playerId === who.id) {
        r.guesses.push({ playerId: who.id, value: null, ok: false });
        wrong(rm, who, '超過 10 秒沒有作答');
        broadcast(rm);
      }
    }, BUZZ_SECONDS * 1000);
    broadcast(room);
  });

  socket.on('answer', value => {
    if (!room || room.phase !== 'playing') return;
    const r = room.round;
    if (!r.buzz || r.buzz.playerId !== me.id) return;
    const n = parseInt(value, 10);
    if (!Number.isFinite(n) || n < 0 || n > 999) return fail('請輸入 0～999 的整數');
    const ok = n === r.puzzle.answer;
    r.guesses.push({ playerId: me.id, value: n, ok });
    if (ok) {
      endRound(room, me.id);
    } else {
      wrong(room, me, `答 ${n}，答錯了`);
      broadcast(room);
    }
  });

  socket.on('leave', () => leave(true));
  socket.on('disconnect', () => leave(false));

  function leave(explicit) {
    if (!room || !me) return;
    me.sockets = Math.max(0, me.sockets - 1);
    if (me.sockets === 0) {
      me.connected = false;
      const r = room.round;
      if (room.phase === 'playing' && r && r.buzz && r.buzz.playerId === me.id) {
        clearTimer(room, 'buzz');
        r.buzz = null;
        addLog(room, `${me.name} 斷線了`, 'bad');
      }
      if (explicit && room.phase === 'lobby') {
        room.players.delete(me.id);
        addLog(room, `${me.name} 離開房間`);
      }
      ensureHost(room);
      if (room.phase === 'playing') checkAllOut(room);
      if (![...room.players.values()].some(p => p.connected)) room.idleSince = Date.now();
    }
    socket.leave(room.code);
    broadcast(room);
    room = null;
    me = null;
  }
});

setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms) {
    if (room.idleSince && now - room.idleSince > ROOM_IDLE_MS) {
      Object.keys(room.timers).forEach(k => clearTimer(room, k));
      rooms.delete(code);
    }
  }
}, 60 * 1000).unref();

// 在 Vercel 上由平台接手；在自己電腦或 Render 上自己 listen
if (!process.env.VERCEL) {
  server.listen(PORT, () => console.log(`數長方形伺服器啟動：http://localhost:${PORT}`));
}

module.exports = server;
module.exports.rooms = rooms;
module.exports.server = server;
