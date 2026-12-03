'use strict';
process.env.PORT = '0';
delete process.env.VERCEL;
const test = require('node:test');
const assert = require('node:assert');
const { io: connect } = require('socket.io-client');
const { server, rooms } = require('../server');

const wait = ms => new Promise(r => setTimeout(r, ms));
function client(url) {
  const s = connect(url, { forceNew: true, transports: ['websocket'] });
  clients.push(s);
  s.states = [];
  s.errors = [];
  s.on('state', st => s.states.push(st));
  s.on('errorMsg', m => s.errors.push(m));
  s.last = () => s.states[s.states.length - 1];
  s.order = [];
  s.on('joined', () => s.order.push('joined'));
  s.on('state', () => s.order.push('state'));
  return s;
}

const clients = [];
test.after(() => { clients.forEach(s => s.disconnect()); server.close(); }); // 失敗時也能結束

test('多人流程（參考站規則）', async () => {
  await new Promise(r => (server.listening ? r() : server.once('listening', r)));
  const url = `http://localhost:${server.address().port}`;

  const a = client(url);
  a.emit('join', { create: true, name: 'Alice', playerId: 'pa' });
  await wait(150);
  const code = a.last().code;
  const b = client(url);
  b.emit('join', { code, name: 'Bob', playerId: 'pb' });
  const c = client(url);
  c.emit('join', { code, name: 'Cara', playerId: 'pc' });
  await wait(150);
  assert.strictEqual(a.last().players.length, 3);
  // 前端收到 joined 才進入多人模式，所以 joined 一定要比第一份 state 先到
  for (const s of [a, b, c]) assert.deepStrictEqual(s.order.slice(0, 2), ['joined', 'state'], 'joined 要比 state 先送');
  assert.notStrictEqual(a.last().players[0].color, a.last().players[1].color, '每人不同顏色');

  a.emit('settings', { winScore: 2 });
  a.emit('start');
  await wait(150);
  let st = b.last();
  assert.strictEqual(st.phase, 'playing');
  assert.ok(st.round.labels.length >= 3 && st.round.labels.length === st.round.cells.length);
  assert.ok(st.round.label && st.round.typeLabel);
  assert.strictEqual(st.round.answer, undefined, '不能洩漏答案');
  let ans = rooms.get(code).round.puzzle.answer;

  // Bob 答錯 → 答案公開，這題不能再搶
  b.emit('buzz');
  await wait(80);
  b.emit('answer', ans + 1);
  await wait(100);
  st = a.last();
  assert.deepStrictEqual(st.round.out, ['pb']);
  assert.deepStrictEqual(st.round.guesses, [{ playerId: 'pb', value: ans + 1, ok: false }]);
  b.emit('buzz');
  await wait(100);
  assert.strictEqual(a.last().round.buzz, null, '答錯的人這題不能再搶答');

  // Cara 也答錯、Alice 也答錯 → 全員答錯，自動公布
  c.emit('buzz'); await wait(80); c.emit('answer', ans + 2); await wait(100);
  assert.strictEqual(a.last().phase, 'playing');
  a.emit('buzz'); await wait(80); a.emit('answer', ans + 3); await wait(150);
  st = c.last();
  assert.strictEqual(st.phase, 'reveal');
  assert.strictEqual(st.round.answer, ans);
  assert.strictEqual(st.round.rects.length, ans);

  // 下一題：Alice 答對兩次 → 獲勝
  for (let k = 0; k < 2; k++) {
    a.emit('next');
    await wait(150);
    assert.strictEqual(a.last().phase, 'playing');
    assert.deepStrictEqual(a.last().round.out, [], '新的一題大家都可以答');
    ans = rooms.get(code).round.puzzle.answer;
    a.emit('buzz'); await wait(80); a.emit('answer', String(ans)); await wait(150);
  }
  st = b.last();
  assert.strictEqual(st.phase, 'over');
  assert.strictEqual(st.players.find(p => p.id === 'pa').score, 2);

  // 重連保留身分
  b.disconnect();
  await wait(100);
  const b2 = client(url);
  b2.emit('join', { code, playerId: 'pb' });
  await wait(150);
  assert.strictEqual(b2.last().players.find(p => p.id === 'pb').connected, true);

  // 找不到房間
  const d = client(url);
  d.emit('join', { code: 'ZZZZ', name: 'D', playerId: 'pd' });
  await wait(100);
  assert.deepStrictEqual(d.errors, ['找不到這個房間代碼']);

  [a, b2, c, d].forEach(s => s.disconnect());
});

test('一間房最多 15 人，每人顏色都不同，第 16 人進不去', async () => {
  await new Promise(r => (server.listening ? r() : server.once('listening', r)));
  const url = `http://localhost:${server.address().port}`;
  const host = client(url);
  host.emit('join', { create: true, name: 'P0', playerId: 'm0' });
  await wait(200);
  const code = host.last().code;
  for (let i = 1; i < 15; i++) client(url).emit('join', { code, name: `P${i}`, playerId: `m${i}` });
  await wait(600);
  const st = host.last();
  assert.strictEqual(st.players.length, 15);
  assert.strictEqual(st.maxPlayers, 15);
  assert.strictEqual(new Set(st.players.map(p => p.color)).size, 15, '15 個人 15 種顏色');
  const extra = client(url);
  extra.emit('join', { code, name: 'P15', playerId: 'm15' });
  await wait(200);
  assert.deepStrictEqual(extra.errors, ['房間已滿（最多 15 人）']);
});
