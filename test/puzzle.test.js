'use strict';
const test = require('node:test');
const assert = require('node:assert');
const P = require('../public/puzzle');
const { findRectangles: F } = P;

// '.' 空白格、'_' 沒有格子
const parse = s => s.split('/').map(row => row.trim().split(/\s+/).map(x => (x === '_' ? null : x === '.' ? 0 : +x)));

test('參考站實測題（都是參考站判定正確的答案）', () => {
  const cases = [
    ['6 2 4 / 5 6 4 / 6 4 3', 8, 'gte', 24],
    ['. . 2 / . . 4 / . . . / . . . / . . .', 4, 'eq', 12],
    ['5 5 5 5 5 5 5 5 / _ _ _ _ _ _ _ . / 15 15 15 15 15 15 15 15 / _ _ _ _ _ _ _ . / 20 20 20 20 20 20 20 20', 40, 'eq', 9],
    ['. . . . . . . . . / . . . . 16 . . . . / . . . . 16 . . . . / . . . . 16 . . . . / . 64 64 64 . 1 1 1 . / . . . . 4 . . . . / . . . . 4 . . . . / . . . . 4 . . . . / . . . . . . . . .', 37, 'eq', 1],
    ['8 -9 1 / -7 6 -1 / 9 -6 -3 / 9 -9 1', 0, 'eq', 5],
    ['1 -1 1 -1 / -1 1 -1 1 / 1 -1 1 -1 / -1 1 -1 1', 1, 'eq', 18],
    ['4 4 4 4 4 / 4 4 4 4 4 / 4 4 4 4 4 / 4 4 4 4 4', 24, 'eq', 17],
    ['5 5 5 5 5 5 / 5 5 5 5 5 5 / 5 5 5 5 5 5 / 5 5 5 5 5 5 / 5 5 5 5 5 5 / 5 5 5 5 5 5', 70, 'eq', 0],
    ['5 5 5 5 5 5 5 / 5 5 5 5 5 5 5 / 5 5 5 5 5 5 5 / 5 5 5 5 5 5 5 / 5 5 5 5 5 5 5 / 5 5 5 5 5 5 5', 10, 'eq', 71],
    ['3 3 3 / 3 3 3 / 3 3 3', 18, 'eq', 4],
    ['237 685 598 / 650 529 147 / 380 286 834', 1500, 'eq', 2],
    ['8 4 7 1 8 . / 3 6 7 . 3 . / 6 8 . 5 4 3 / 5 . . . . . / 6 8 . 2 . 1 / 7 9 8 7 . .', 26, 'eq', 7],
    ['9 . 1 2 / 7 3 . . / 2 5 8 . / 3 . . 6', 17, 'eq', 4],
    ['4 4 6 / 6 5 3 / 1 2 6', 8, 'gte', 24],
  ];
  for (const [b, t, op, ans] of cases) assert.strictEqual(F(parse(b), t, op).length, ans, `${b} 目標 ${t}`);
});

test('分數：1/2 + 1/4 + 1/4 = 1', () => {
  const cells = [[6, 3, 3]]; // 乘 12
  assert.strictEqual(F(cells, 12, 'eq').length, 1);
  assert.strictEqual(P.fmtValue(18, 12), '3/2');
  assert.strictEqual(P.fmtValue(12, 12), '1');
});

test('種子碼：同一個種子產生同一組題目', () => {
  const a = P.generateSet('ABC234'), b = P.generateSet('ABC234'), c = P.generateSet('XYZ789');
  assert.deepStrictEqual(a.map(p => p.labels), b.map(p => p.labels));
  assert.notDeepStrictEqual(a.map(p => p.labels), c.map(p => p.labels));
});

test('隨機出題：每種題型都會出現、答案正確、說明文字正確', () => {
  const seen = {};
  for (let i = 0; i < 1500; i++) {
    const p = P.generatePuzzle('mixed');
    seen[p.type] = (seen[p.type] || 0) + 1;
    assert.strictEqual(p.answer, F(p.cells, p.target, p.op).length);
    assert.ok(p.answer > 0 || p.type === 'uniform', `${p.type} 答案 0`);
    for (const r of p.rects.slice(0, 3)) {
      const d = P.describeRect(p, r);
      assert.match(d, /^第 /);
    }
  }
  for (const t of Object.keys(P.TYPES)) assert.ok(seen[t] > 20, `題型 ${t} 出現太少：${seen[t]}`);
});

test('簡單九格模式：都是 3×3', () => {
  for (let i = 0; i < 200; i++) {
    const p = P.generatePuzzle('classic');
    assert.strictEqual(p.cells.length, 3);
    assert.ok(p.cells.every(r => r.length === 3));
  }
});
