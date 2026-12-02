// 數長方形：出題與計數核心（瀏覽器與伺服器共用）
// 題目格式：
//   cells[r][c]  = 整數（已乘上 scale）、0 = 空白格、null = 沒有格子（空缺，長方形不能跨過）
//   labels[r][c] = 格子上顯示的文字（'' 空白、null 空缺）
//   scale        = 分數題用 12（1/2 → 6），其他題 1
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.RectPuzzle = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ---------- 亂數（可用種子碼重現） ----------
  const SEED_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  function newSeed() {
    let s = '';
    for (let i = 0; i < 6; i++) s += SEED_CHARS[Math.floor(Math.random() * SEED_CHARS.length)];
    return s;
  }
  function makeRng(seed) {
    let h = 1779033703 ^ String(seed).length;
    for (const ch of String(seed).toUpperCase()) {
      h = Math.imul(h ^ ch.charCodeAt(0), 3432918353);
      h = (h << 13) | (h >>> 19);
    }
    let a = h >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const randInt = (a, b, rnd) => a + Math.floor(rnd() * (b - a + 1));
  const pick = (arr, rnd) => arr[Math.floor(rnd() * arr.length)];
  const shuffle = (arr, rnd) => {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
    return a;
  };
  const grid = (R, C, fn) => Array.from({ length: R }, (_, r) => Array.from({ length: C }, (_, c) => fn(r, c)));

  // ---------- 計數 ----------
  /** 所有不跨空缺的長方形和它們的總和、格子數 */
  function allRects(cells) {
    const R = cells.length, C = cells[0].length, out = [];
    for (let r1 = 0; r1 < R; r1++)
      for (let c1 = 0; c1 < C; c1++) {
        if (cells[r1][c1] === null) continue;
        for (let r2 = r1; r2 < R; r2++)
          for (let c2 = c1; c2 < C; c2++) {
            let sum = 0, nums = 0, ok = true;
            for (let r = r1; r <= r2 && ok; r++)
              for (let c = c1; c <= c2; c++) {
                const v = cells[r][c];
                if (v === null) { ok = false; break; }
                sum += v;
                if (v !== 0) nums++;
              }
            if (ok) out.push({ rect: [r1, c1, r2, c2], sum, nums });
          }
      }
    return out;
  }
  const match = (sum, target, op) => (op === 'gte' ? sum >= target : op === 'lte' ? sum <= target : sum === target);
  function findRectangles(cells, target, op = 'eq') {
    return allRects(cells).filter(x => match(x.sum, target, op)).map(x => x.rect);
  }

  // ---------- 顯示 ----------
  const gcd = (a, b) => (b ? gcd(b, a % b) : Math.abs(a));
  /** 把放大過的整數轉回顯示文字（分數題會約分） */
  function fmtValue(v, scale = 1) {
    if (scale === 1) return String(v);
    const g = gcd(v, scale) || 1;
    const n = v / g, d = scale / g;
    return d === 1 ? String(n) : `${n}/${d}`;
  }
  const OP_WORD = { eq: '', gte: '以上', lte: '以下' };
  function targetLabel(target, op, scale = 1) {
    const t = fmtValue(target, scale);
    return OP_WORD[op] ? `${t} ${OP_WORD[op]}` : t;
  }
  /** 解答說明，例如「第 1 列 第 1~2 欄 · 6 + 2 = 8」 */
  function describeRect(p, [r1, c1, r2, c2]) {
    const span = (a, b) => (a === b ? `${a + 1}` : `${a + 1}~${b + 1}`);
    const where = `第 ${span(r1, r2)} 列 第 ${span(c1, c2)} 欄`;
    const terms = [];
    let sum = 0, cellCount = 0;
    for (let r = r1; r <= r2; r++)
      for (let c = c1; c <= c2; c++) {
        cellCount++;
        sum += p.cells[r][c];
        if (p.cells[r][c] !== 0) terms.push(p.labels[r][c]);
      }
    const total = fmtValue(sum, p.scale);
    let expr;
    if (!terms.length) expr = `全是空格 = 0`;
    else if (terms.length === 1) expr = `${terms[0]}${cellCount > 1 ? '（其他是空格）' : ''}`;
    else if (terms.length <= 8) expr = `${terms.map(t => (t.startsWith('-') ? `(${t})` : t)).join(' + ')} = ${total}`;
    else expr = `${terms.length} 個數字，總和 ${total}`;
    return `${where} · ${expr}`;
  }

  // ---------- 各種題型 ----------
  const TYPES = {
    random: { label: '隨機數字', weight: 20 },
    compare: { label: '以上／以下', weight: 12 },
    negative: { label: '負數', weight: 10 },
    uniform: { label: '全部同一個數字', weight: 10 },
    sparse: { label: '大多是空格', weight: 9 },
    cross: { label: '十字', weight: 8 },
    snake: { label: '之字形', weight: 8 },
    ring: { label: '外框', weight: 8 },
    hundreds: { label: '三位數', weight: 7 },
    fraction: { label: '分數', weight: 8 },
  };

  const plain = cells => cells.map(row => row.map(v => (v === null ? null : v === 0 ? '' : String(v))));

  /** 從實際存在的總和挑一個目標，讓答案落在 [lo, hi] */
  function chooseTarget(cells, rnd, lo, hi, filter = () => true) {
    const rects = allRects(cells);
    const counts = new Map();
    for (const x of rects) counts.set(x.sum, (counts.get(x.sum) || 0) + 1); // 答案要算全部長方形
    const allowed = new Set(rects.filter(filter).map(x => x.sum));          // 目標只從符合條件的總和挑
    const ok = [...counts.entries()].filter(([s, n]) => allowed.has(s) && n >= lo && n <= hi).map(([s]) => s);
    return ok.length ? pick(ok, rnd) : null;
  }

  const gen = {
    random(rnd) {
      const R = randInt(3, 6, rnd), C = randInt(3, 6, rnd);
      const blank = 0.12 + rnd() * 0.25;
      const cells = grid(R, C, () => (rnd() < blank ? 0 : randInt(1, 9, rnd)));
      const max = R * C > 20 ? 12 : 8;
      const target = chooseTarget(cells, rnd, 2, max, x => x.sum > 0 && x.nums >= 1);
      return target === null ? null : { cells, target, op: 'eq' };
    },
    compare(rnd) {
      const R = 3, C = randInt(3, 4, rnd);
      const cells = grid(R, C, () => (rnd() < 0.12 ? 0 : randInt(1, 9, rnd)));
      const op = rnd() < 0.6 ? 'gte' : 'lte';
      const sums = [...new Set(allRects(cells).map(x => x.sum))].sort((a, b) => a - b);
      for (let i = 0; i < 20; i++) {
        const target = sums[randInt(1, sums.length - 2, rnd)];
        const n = findRectangles(cells, target, op).length;
        if (n >= 6 && n <= 30) return { cells, target, op };
      }
      return null;
    },
    negative(rnd) {
      if (rnd() < 0.35) {
        // ±k 棋盤
        const R = 4, C = randInt(4, 5, rnd), k = randInt(1, 3, rnd);
        const cells = grid(R, C, (r, c) => ((r + c) % 2 ? -k : k));
        const target = pick([0, k, -k], rnd);
        const n = findRectangles(cells, target, 'eq').length;
        return n <= 40 ? { cells, target, op: 'eq' } : null;
      }
      const R = randInt(3, 4, rnd), C = 3;
      const cells = grid(R, C, () => { const v = randInt(1, 9, rnd); return rnd() < 0.5 ? -v : v; });
      const target = rnd() < 0.6 ? 0 : chooseTarget(cells, rnd, 2, 10);
      if (target === null) return null;
      const n = findRectangles(cells, target, 'eq').length;
      return n >= 2 && n <= 12 ? { cells, target, op: 'eq' } : null;
    },
    uniform(rnd) {
      const R = randInt(3, 7, rnd), C = randInt(3, 7, rnd), v = randInt(2, 9, rnd);
      const cells = grid(R, C, () => v);
      const fits = k => { for (let a = 1; a <= R; a++) if (k % a === 0 && k / a <= C) return true; return false; };
      const areas = [];
      for (let k = 2; k <= R * C; k++) areas.push(k);
      // 約 20% 出「答案是 0」的陷阱題
      const trick = areas.filter(k => !fits(k) && k <= Math.max(R, C) * 3);
      const normal = areas.filter(fits).filter(k => k <= 12 && findRectangles(cells, v * k, 'eq').length <= 75);
      const k = trick.length && rnd() < 0.2 ? pick(trick, rnd) : pick(normal, rnd);
      return { cells, target: v * k, op: 'eq', allowZero: true };
    },
    sparse(rnd) {
      const R = randInt(4, 6, rnd), C = randInt(3, 5, rnd);
      const cells = grid(R, C, () => 0);
      const spots = shuffle(Array.from({ length: R * C }, (_, i) => i), rnd).slice(0, randInt(2, 4, rnd));
      for (const s of spots) cells[Math.floor(s / C)][s % C] = randInt(1, 6, rnd);
      const target = chooseTarget(cells, rnd, 3, 60, x => x.sum > 0);
      return target === null ? null : { cells, target, op: 'eq' };
    },
    cross(rnd) {
      const n = pick([7, 9], rnd), m = (n - 1) / 2, L = (n - 3) / 2;
      const vals = shuffle(pick([[1, 4, 16, 64], [1, 2, 4, 8], [1, 3, 9, 27], [2, 5, 10, 20]], rnd), rnd);
      const cells = grid(n, n, () => 0);
      for (let i = 1; i <= L; i++) {
        cells[m - i][m] = vals[0];
        cells[m + i][m] = vals[1];
        cells[m][m - i] = vals[2];
        cells[m][m + i] = vals[3];
      }
      const target = chooseTarget(cells, rnd, 1, 6, x => x.nums >= 3);
      return target === null ? null : { cells, target, op: 'eq' };
    },
    snake(rnd) {
      const rows = pick([5, 7], rnd), C = randInt(6, 8, rnd);
      const vals = shuffle([3, 4, 5, 6, 7, 8, 10, 12, 15, 17, 20], rnd);
      const cells = grid(rows, C, (r) => (r % 2 === 0 ? vals[r / 2] : null));
      for (let r = 1; r < rows; r += 2) {
        const side = rnd() < 0.7 ? C - 1 : 0; // 接口大多在右邊
        cells[r][side] = 0;
      }
      const target = chooseTarget(cells, rnd, 2, 14, x => x.sum > 0);
      return target === null ? null : { cells, target, op: 'eq' };
    },
    ring(rnd) {
      const R = randInt(4, 5, rnd), C = randInt(5, 7, rnd);
      const cells = grid(R, C, (r, c) => {
        const edge = r === 0 || c === 0 || r === R - 1 || c === C - 1;
        if (!edge) return null;
        return rnd() < 0.25 ? 0 : randInt(1, 5, rnd);
      });
      const target = chooseTarget(cells, rnd, 2, 10, x => x.sum > 0);
      return target === null ? null : { cells, target, op: 'eq' };
    },
    hundreds(rnd) {
      for (let i = 0; i < 300; i++) {
        const cells = grid(3, 3, () => randInt(100, 999, rnd));
        const round = allRects(cells).filter(x => x.nums >= 2 && x.nums <= 3 && x.sum % 100 === 0);
        if (round.length) return { cells, target: pick(round, rnd).sum, op: 'eq' };
      }
      return null;
    },
    fraction(rnd) {
      const C = randInt(3, 4, rnd);
      const pool = [6, 4, 3, 4, 3, 3]; // 1/2、1/3、1/4（1/4 多一點）
      const cells = grid(3, C, () => pick(pool, rnd));
      const targets = shuffle([12, 12, 6, 18, 24], rnd); // 1、1/2、3/2、2
      for (const t of targets) {
        const n = findRectangles(cells, t, 'eq').length;
        if (n >= 2 && n <= 10) return { cells, target: t, op: 'eq', scale: 12 };
      }
      return null;
    },
  };

  /** 簡單九格（剛開始做的版本） */
  function classic(rnd) {
    for (let i = 0; i < 500; i++) {
      const cells = grid(3, 3, () => (rnd() < 0.3 ? 0 : randInt(1, 9, rnd)));
      if (cells.flat().filter(Boolean).length < 4) continue;
      const target = chooseTarget(cells, rnd, 2, 8, x => x.sum > 0);
      if (target !== null) return { type: 'random', cells, target, op: 'eq' };
    }
    return null;
  }

  function finish(type, raw) {
    const scale = raw.scale || 1;
    const labels = scale === 1
      ? plain(raw.cells)
      : raw.cells.map(row => row.map(v => (v === null ? null : v === 0 ? '' : fmtValue(v, scale))));
    const rects = findRectangles(raw.cells, raw.target, raw.op);
    return {
      type,
      typeLabel: TYPES[type].label,
      cells: raw.cells,
      labels,
      scale,
      target: raw.target,
      op: raw.op,
      label: targetLabel(raw.target, raw.op, scale),
      answer: rects.length,
      rects,
    };
  }

  /**
   * 產生一題。mode：'mixed'（所有題型）| 'classic'（只有 3×3 九格）
   * rnd 可以傳 makeRng(種子碼) 來重現同一組題目
   */
  function generatePuzzle(mode = 'mixed', rnd = Math.random) {
    if (mode === 'classic') {
      const raw = classic(rnd);
      if (raw) return finish('random', raw);
    }
    const total = Object.values(TYPES).reduce((s, t) => s + t.weight, 0);
    for (let tries = 0; tries < 40; tries++) {
      let x = rnd() * total, type = 'random';
      for (const [k, t] of Object.entries(TYPES)) { if ((x -= t.weight) < 0) { type = k; break; } }
      for (let i = 0; i < 60; i++) {
        const raw = gen[type](rnd);
        if (!raw) continue;
        const p = finish(type, raw);
        if (p.answer > 0 || raw.allowZero) return p;
      }
    }
    return finish('random', { cells: [[7, 0, 2], [0, 5, 0], [3, 0, 4]], target: 7, op: 'eq' });
  }

  /** 用種子碼產生一整組題目（單人模式） */
  function generateSet(seed, n = 5, mode = 'mixed') {
    const rnd = makeRng(seed);
    return Array.from({ length: n }, () => generatePuzzle(mode, rnd));
  }

  return { TYPES, findRectangles, generatePuzzle, generateSet, describeRect, fmtValue, targetLabel, newSeed, makeRng };
});
