/* 數長方形：前端（多人＋單人） */
(() => {
  'use strict';
  const $ = s => document.querySelector(s);
  const $$ = s => [...document.querySelectorAll(s)];
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const P = window.RectPuzzle;

  // 每個分頁一個玩家身分（重新整理會回到原本房間）
  const pid = sessionStorage.getItem('cr_pid') || (crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2));
  sessionStorage.setItem('cr_pid', pid);
  $('#nameInput').value = localStorage.getItem('cr_name') || '';
  const urlRoom = new URLSearchParams(location.search).get('room');
  if (urlRoom) $('#codeInput').value = urlRoom.toUpperCase();

  let mode = 'home'; // home | multi | solo

  // ---------- 小工具 ----------
  let toastTimer = null;
  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.add('hidden'), 2600);
  }
  function show(id) {
    for (const s of ['home', 'lobby', 'game']) $('#' + s).classList.toggle('hidden', s !== id);
  }
  const myName = () => {
    const n = $('#nameInput').value.trim();
    if (n) localStorage.setItem('cr_name', n);
    return n;
  };
  const fmtDown = ms => {
    const s = Math.max(0, Math.ceil(ms / 1000));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  };
  const fmtUp = ms => {
    const t = Math.max(0, ms) / 1000;
    return `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;
  };
  const targetHTML = label => {
    const [n, word] = String(label).split(' ');
    return word ? `${esc(n)}<small>${esc(word)}</small>` : esc(n);
  };
  function setFeedback(text, cls = '') {
    const f = $('#feedback');
    f.textContent = text;
    f.className = 'feedback ' + cls;
  }

  // ---------- 音效 ----------
  let sound = localStorage.getItem('cr_sound') !== 'off';
  let actx = null;
  function beep(freqs, dur = 0.12, type = 'sine') {
    if (!sound) return;
    try {
      actx = actx || new (window.AudioContext || window.webkitAudioContext)();
      let t = actx.currentTime;
      for (const f of freqs) {
        const o = actx.createOscillator(), g = actx.createGain();
        o.type = type; o.frequency.value = f;
        g.gain.setValueAtTime(0.16, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
        o.connect(g).connect(actx.destination); o.start(t); o.stop(t + dur);
        t += dur * 0.9;
      }
    } catch (_) { /* 沒有音效也沒關係 */ }
  }
  const sfx = {
    buzz: () => beep([880], 0.16, 'square'),
    good: () => beep([660, 880, 1175], 0.12),
    bad: () => beep([220, 165], 0.16, 'sawtooth'),
    round: () => beep([523, 784], 0.1),
  };
  const soundIcon = () => ($('#soundBtn').textContent = sound ? '🔊' : '🔇');
  $('#soundBtn').onclick = () => { sound = !sound; localStorage.setItem('cr_sound', sound ? 'on' : 'off'); soundIcon(); };
  soundIcon();

  // ---------- 規則 ----------
  const openRules = () => $('#rulesModal').classList.remove('hidden');
  $('#rulesBtn').onclick = openRules;
  $$('.rules-open').forEach(b => (b.onclick = openRules));
  $$('.rules-close').forEach(b => (b.onclick = () => $('#rulesModal').classList.add('hidden')));
  $('#rulesModal').onclick = e => { if (e.target.id === 'rulesModal') $('#rulesModal').classList.add('hidden'); };

  // ---------- 板子：畫格子、拖曳標記、顯示解答 ----------
  const Board = (() => {
    const el = $('#board');
    let cells = null; // labels：'' 空白、null 空缺
    let values = null; // 數值（分數題已乘上 scale）
    let info = { scale: 1, target: null, op: 'eq' };
    let marks = [];
    let start = null;
    let enabled = true;

    const area = ([r1, c1, r2, c2]) => `${r1 + 1} / ${c1 + 1} / ${r2 + 2} / ${c2 + 2}`;
    const norm = (a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])];
    const same = (x, y) => x.every((v, i) => v === y[i]);

    function overlay(cls, rect) {
      const d = document.createElement('div');
      d.className = cls;
      d.style.gridArea = area(rect);
      el.appendChild(d);
      return d;
    }
    // ---- 幫忙算總和 ----
    function sumOf([r1, c1, r2, c2]) {
      let s = 0;
      for (let r = r1; r <= r2; r++) for (let c = c1; c <= c2; c++) s += values[r][c] || 0;
      return s;
    }
    const hits = s => info.target !== null && (info.op === 'gte' ? s >= info.target : info.op === 'lte' ? s <= info.target : s === info.target);
    function labelSum(d, rect) {
      const s = sumOf(rect);
      const ok = hits(s);
      d.classList.toggle('hit', ok);
      d.innerHTML = `<span class="sum">${esc(P.fmtValue(s, info.scale))}${ok ? ' ✓' : ''}</span>`;
      return { s, ok };
    }
    function showSel(rect) {
      const box = $('#selInfo');
      if (!rect) { box.textContent = ''; box.className = 'sel-info'; return; }
      const { s, ok } = { s: sumOf(rect), ok: hits(sumOf(rect)) };
      const w = rect[3] - rect[1] + 1, h = rect[2] - rect[0] + 1;
      box.textContent = `選取 ${w}×${h}：總和 ${P.fmtValue(s, info.scale)}${ok ? '　✓ 符合目標' : ''}`;
      box.className = 'sel-info' + (ok ? ' hit' : '');
    }
    function redrawMarks() {
      el.querySelectorAll('.mark').forEach(n => n.remove());
      marks.forEach(m => labelSum(overlay('mark', m), m));
      const hitCount = marks.filter(m => hits(sumOf(m))).length;
      $('#markCount').textContent = `已標記 ${marks.length} 個` + (marks.length ? `（符合 ${hitCount} 個）` : '');
      $('#undoBtn').disabled = !marks.length;
      $('#clearBtn').disabled = !marks.length;
    }
    function draw(labels, vals, meta = {}) {
      cells = labels;
      values = vals || labels.map(row => row.map(v => (v ? +v : 0)));
      info = { scale: meta.scale || 1, target: meta.target ?? null, op: meta.op || 'eq' };
      showSel(null);
      marks = [];
      el.innerHTML = '';
      const R = labels.length, C = labels[0].length, n = Math.max(R, C);
      el.style.setProperty('--n', n);
      el.classList.toggle('big', n >= 6);
      el.style.gridTemplateColumns = `repeat(${C}, var(--cs))`;
      el.style.gridTemplateRows = `repeat(${R}, var(--cs))`;
      labels.forEach((row, r) => row.forEach((v, c) => {
        const d = document.createElement('div');
        const len = v ? v.length : 0;
        d.className = 'cell' + (v === null ? ' void' : v && v.includes('/') ? ' frac' : len >= 3 ? ' len3' : len === 2 ? ' len2' : '');
        d.dataset.r = r;
        d.dataset.c = c;
        d.style.gridArea = `${r + 1} / ${c + 1}`;
        if (v) d.textContent = v;
        el.appendChild(d);
      }));
      redrawMarks();
    }
    const cellAt = (x, y) => {
      const n = document.elementFromPoint(x, y);
      const c = n && n.closest && n.closest('#board .cell');
      return c && !c.classList.contains('void') ? [+c.dataset.r, +c.dataset.c] : null;
    };
    const hasVoid = ([r1, c1, r2, c2]) => {
      for (let r = r1; r <= r2; r++) for (let c = c1; c <= c2; c++) if (cells[r][c] === null) return true;
      return false;
    };
    function showPreview(rect) {
      let p = el.querySelector('.preview');
      if (!rect) { if (p) p.remove(); return; }
      if (!p) p = overlay('preview', rect);
      p.style.gridArea = area(rect);
      if (hasVoid(rect)) { p.innerHTML = '<span class="sum">跨過空缺</span>'; p.classList.remove('hit'); showSel(null); return; }
      labelSum(p, rect);
      showSel(rect);
    }
    el.addEventListener('pointerdown', e => {
      if (!enabled || !cells) return;
      const at = cellAt(e.clientX, e.clientY);
      if (!at) return;
      start = at;
      el.setPointerCapture(e.pointerId);
      showPreview(norm(at, at));
    });
    el.addEventListener('pointermove', e => {
      if (!start) return;
      const at = cellAt(e.clientX, e.clientY);
      if (at) showPreview(norm(start, at));
    });
    const finish = e => {
      if (!start) return;
      const at = cellAt(e.clientX, e.clientY) || start;
      const rect = norm(start, at);
      start = null;
      showPreview(null);
      if (hasVoid(rect)) { toast('長方形不能跨過空缺'); return; }
      const i = marks.findIndex(m => same(m, rect));
      if (i >= 0) marks.splice(i, 1); // 再拖一次同一個 = 取消標記
      else marks.push(rect);
      redrawMarks();
    };
    el.addEventListener('pointerup', finish);
    el.addEventListener('pointercancel', () => { start = null; showPreview(null); });
    $('#undoBtn').onclick = () => { marks.pop(); redrawMarks(); };
    $('#clearBtn').onclick = () => { marks = []; redrawMarks(); };

    function solutions(list) {
      el.querySelectorAll('.sol').forEach(n => n.remove());
      (list || []).forEach(r => overlay('sol', r));
    }
    return {
      draw, solutions,
      clearMarks() { marks = []; redrawMarks(); },
      setEnabled(v) { enabled = v; },
      shake() { el.classList.remove('shake'); void el.offsetWidth; el.classList.add('shake'); },
    };
  })();

  // ---------- 解答列表 ----------
  let playTimer = null;
  function stopPlay() {
    clearInterval(playTimer);
    playTimer = null;
    $('#playAllBtn').textContent = '▶ 逐一播放';
  }
  function showReveal(rects, answer, puzzle) {
    stopPlay();
    Board.clearMarks();
    $('#rectDesc').textContent = rects.length ? '點 #1、#2⋯ 看每個長方形的算式' : '這題一個符合的長方形都沒有！';
    $('#revealCard').classList.remove('hidden');
    $('#revealCount').textContent = `共 ${answer} 個`;
    $('#rectList').innerHTML = rects.map(([r1, c1, r2, c2], i) =>
      `<button class="chip" data-i="${i}" title="寬 ${c2 - c1 + 1} × 高 ${r2 - r1 + 1}">#${i + 1}</button>`).join('');
    const pick = i => {
      Board.solutions([rects[i]]);
      $('#rectDesc').textContent = `#${i + 1}　${P.describeRect(puzzle, rects[i])}`;
      $$('#rectList .chip').forEach(ch => ch.classList.toggle('on', +ch.dataset.i === i));
    };
    $$('#rectList .chip').forEach(ch => (ch.onclick = () => { stopPlay(); pick(+ch.dataset.i); }));
    $('#playAllBtn').onclick = () => {
      if (playTimer) { stopPlay(); Board.solutions([]); return; }
      if (!rects.length) return;
      let i = 0;
      pick(0);
      $('#playAllBtn').textContent = '■ 停止';
      playTimer = setInterval(() => { i = (i + 1) % rects.length; pick(i); }, 900);
    };
  }
  function hideReveal() {
    stopPlay();
    $('#revealCard').classList.add('hidden');
    $('#rectDesc').textContent = '';
    Board.solutions([]);
  }

  // ---------- 數字鍵盤 ----------
  const Pad = (() => {
    let value = '';
    let onSubmit = null;
    let deadline = 0;
    const disp = () => {
      const d = $('#padDisplay');
      d.textContent = value || '個數';
      d.classList.toggle('placeholder', !value);
    };
    function press(k) {
      if (!onSubmit) return;
      if (k === 'del') value = value.slice(0, -1);
      else if (k === 'ok') { if (value !== '') { const v = value; value = ''; disp(); onSubmit(+v); } return; }
      else if (value.length < 3) value = (value + k).replace(/^0+(?=\d)/, '');
      disp();
    }
    $$('#padModal [data-k]').forEach(b => (b.onclick = () => press(b.dataset.k)));
    document.addEventListener('keydown', e => {
      if (!onSubmit) return;
      if (/^\d$/.test(e.key)) press(e.key);
      else if (e.key === 'Backspace') press('del');
      else if (e.key === 'Enter') press('ok');
      else if (e.key === 'Escape' && !deadline) close();
      else return;
      e.preventDefault();
    });
    function open(cb, dl = 0) {
      onSubmit = cb;
      deadline = dl;
      value = '';
      disp();
      $('#padClose').classList.toggle('hidden', !!dl);
      $('#padModal').classList.remove('hidden');
    }
    function close() {
      onSubmit = null;
      deadline = 0;
      $('#padModal').classList.add('hidden');
    }
    $('#padClose').onclick = close;
    return { open, close, isOpen: () => !!onSubmit, deadline: () => deadline };
  })();

  // =================================================================
  // 多人模式
  // =================================================================
  let socket = null;
  let S = null;
  let prev = null;
  let clockOffset = 0;
  let boardKey = '';
  let controlsKey = '';
  let pendingAutoJoin = false;
  const serverNow = () => Date.now() + clockOffset;
  const me = () => S && S.players.find(p => p.id === pid);
  const isHost = () => S && S.hostId === pid;

  let earlyState = null; // joined 之前先到的 state
  function ensureSocket() {
    if (socket) return socket;
    if (typeof io !== 'function') { toast('連不到遊戲伺服器，可以先玩單人模式'); return null; }
    socket = io({ transports: ['websocket'] });
    socket.on('connect', () => {
      $('#connBanner').classList.add('hidden');
      const room = sessionStorage.getItem('cr_room');
      if (room) {
        pendingAutoJoin = true;
        socket.emit('join', { code: room, name: localStorage.getItem('cr_name') || '', playerId: pid });
      }
    });
    socket.on('disconnect', () => { if (mode === 'multi') $('#connBanner').classList.remove('hidden'); });
    socket.on('joined', ({ code }) => {
      pendingAutoJoin = false;
      mode = 'multi';
      sessionStorage.setItem('cr_room', code);
      history.replaceState(null, '', `/?room=${code}`);
      // 保險：如果 state 比 joined 先到，補上那一份，不要讓畫面停在空白
      if (earlyState && earlyState.code === code) applyState(earlyState);
      earlyState = null;
    });
    socket.on('errorMsg', msg => {
      if (pendingAutoJoin) {
        pendingAutoJoin = false;
        sessionStorage.removeItem('cr_room');
        mode = 'home';
        show('home');
        return toast('原本的房間已經不存在了');
      }
      toast(msg);
    });
    socket.on('state', st => {
      if (mode !== 'multi') { earlyState = st; return; }
      applyState(st);
    });
    function applyState(st) {
      prev = S;
      S = st;
      clockOffset = st.serverNow - Date.now();
      playSounds();
      renderMulti();
    }
    return socket;
  }
  if (sessionStorage.getItem('cr_room')) ensureSocket();

  $('#createBtn').onclick = () => {
    if (!myName()) return toast('先輸入你的名字');
    const s = ensureSocket();
    if (s) s.emit('join', { create: true, name: myName(), playerId: pid });
  };
  const doJoin = () => {
    const code = $('#codeInput').value.trim().toUpperCase();
    if (!myName()) return toast('先輸入你的名字');
    if (code.length !== 4) return toast('房間代碼是 4 個字');
    const s = ensureSocket();
    if (s) s.emit('join', { code, name: myName(), playerId: pid });
  };
  $('#joinBtn').onclick = doJoin;
  $('#codeInput').addEventListener('keydown', e => e.key === 'Enter' && doJoin());

  $$('.leaveBtn').forEach(b => (b.onclick = leaveMulti));
  function leaveMulti() {
    if (S && S.phase !== 'lobby' && !confirm('確定要離開這場遊戲嗎？')) return;
    if (socket) socket.emit('leave');
    sessionStorage.removeItem('cr_room');
    S = null;
    mode = 'home';
    Pad.close();
    history.replaceState(null, '', '/');
    show('home');
  }
  $('#copyLinkBtn').onclick = async () => {
    const link = `${location.origin}/?room=${S.code}`;
    try { await navigator.clipboard.writeText(link); toast('已複製邀請連結'); }
    catch (_) { prompt('複製這個連結給朋友：', link); }
  };
  const settingEls = { mode: '#setMode', winScore: '#setWin', roundSeconds: '#setTime' };
  for (const [key, sel] of Object.entries(settingEls)) {
    $(sel).onchange = () => socket.emit('settings', { [key]: $(sel).value });
  }
  $('#startBtn').onclick = () => socket.emit('start');
  $('#skipBtn').onclick = () => {
    if (mode === 'multi' && confirm('跳過這一題並公布答案？')) socket.emit('skip');
  };

  function playSounds() {
    if (!prev || !S || !S.round) return;
    const pr = prev.round, r = S.round;
    if (S.roundNo !== prev.roundNo && S.phase === 'playing') return sfx.round();
    if (r.buzz && (!pr || !pr.buzz)) return sfx.buzz();
    if (prev.phase === 'playing' && S.phase !== 'playing') return r.winnerId ? sfx.good() : sfx.bad();
    if (pr && r.guesses.length > pr.guesses.length) return sfx.bad();
  }

  function playerRow(p, extra = '', pts = '') {
    return `<span class="dot" style="background:${p.color}"></span>
      <span class="name">${esc(p.name)}</span>
      ${p.id === S.hostId ? '<span class="badge">房主</span>' : ''}
      ${p.id === pid ? '<span class="badge">你</span>' : ''}${extra}${pts}`;
  }

  function renderMulti() {
    if (!S) return;
    if (S.phase === 'lobby') {
      Pad.close();
      boardKey = ''; controlsKey = '';
      $('#lobbyCode').textContent = S.code;
      $('#playerCount').textContent = `${S.players.length} / ${S.maxPlayers || 15}`;
      $('#lobbyPlayers').classList.toggle('compact', S.players.length > 8);
      $('#lobbyPlayers').innerHTML = S.players.map(p => `<li class="${p.connected ? '' : 'off'}">${playerRow(p)}</li>`).join('');
      for (const [key, sel] of Object.entries(settingEls)) {
        $(sel).value = String(S.settings[key]);
        $(sel).disabled = !isHost();
      }
      $('#startBtn').classList.toggle('hidden', !isHost());
      $('#waitHost').classList.toggle('hidden', isHost());
      return show('lobby');
    }
    show('game');
    const r = S.round;
    $('.game-layout').classList.remove('solo');
    $('#side').classList.remove('hidden');
    $$('.multi-only').forEach(n => n.classList.remove('hidden'));
    $('#gameLeft').innerHTML = `房間 ${esc(S.code)} · 第 ${S.roundNo} 題`;
    $('#chances').textContent = '';
    $('#skipBtn').classList.toggle('hidden', !(isHost() && S.phase === 'playing'));
    $('#winTag').textContent = `先拿 ${S.settings.winScore} 分獲勝`;

    const key = `${S.code}-${S.roundNo}`;
    if (key !== boardKey) {
      boardKey = key;
      Board.draw(r.labels, r.cells, { scale: r.scale, target: r.target, op: r.op });
      hideReveal();
      setFeedback('');
      $('#targetText').innerHTML = targetHTML(r.label);
      $('#typeTag').textContent = r.typeLabel || '';
    }
    Board.setEnabled(true);

    const out = new Set(r.out);
    $('#scores').classList.toggle('compact', S.players.length > 8); // 人多時排緊一點
    $('#scores').innerHTML = [...S.players].sort((a, b) => b.score - a.score).map(p => {
      const extra = (r.buzz && r.buzz.playerId === p.id ? '<span class="badge buzz">作答中</span>' : '') +
        (S.phase === 'playing' && out.has(p.id) ? '<span class="badge out">答錯</span>' : '');
      return `<li class="${p.connected ? '' : 'off'}">${playerRow(p, extra, `<span class="pts">${p.score}</span>`)}</li>`;
    }).join('');
    $('#log').innerHTML = S.log.slice().reverse().map(l => `<li class="log-${l.type}">${esc(l.text)}</li>`).join('');

    // 最新一筆公開作答
    const last = r.guesses[r.guesses.length - 1];
    const prevCount = prev && prev.round && prev.roundNo === S.roundNo ? prev.round.guesses.length : 0;
    if (last && r.guesses.length > prevCount) {
      const who = S.players.find(p => p.id === last.playerId);
      setFeedback(`${who ? who.name : '有人'} ${last.value === null ? '沒有作答' : `答 ${last.value}`} ${last.ok ? '✓ 答對' : '✗ 答錯'}`, last.ok ? 'good' : 'bad');
      if (!last.ok) Board.shake();
    }

    if ((S.phase === 'reveal' || S.phase === 'over') && $('#revealCard').classList.contains('hidden')) {
      showReveal(r.rects, r.answer, r);
    }

    // 輪到我作答 → 打開數字鍵盤；不是我 → 關掉
    const myTurn = S.phase === 'playing' && r.buzz && r.buzz.playerId === pid;
    if (myTurn && !Pad.isOpen()) Pad.open(v => socket.emit('answer', v), r.buzz.endsAt);
    if (!myTurn && Pad.isOpen()) Pad.close();

    renderControls();
    tick();
  }

  function renderControls() {
    const r = S.round;
    const out = r.out.includes(pid);
    const buzzer = r.buzz && S.players.find(p => p.id === r.buzz.playerId);
    const winner = r.winnerId && S.players.find(p => p.id === r.winnerId);
    let m;
    if (S.phase === 'playing') m = r.buzz ? (r.buzz.playerId === pid ? 'mine' : 'other') : out ? 'out' : 'buzz';
    else m = S.phase;
    const key = `${m}|${r.buzz ? r.buzz.playerId : ''}|${S.roundNo}|${isHost()}`;
    if (key === controlsKey) return;
    controlsKey = key;
    const c = $('#controls');
    if (m === 'buzz') {
      c.innerHTML = '<button id="buzzBtn" class="buzz">搶答</button><div class="muted small center">想好答案就按，或按空白鍵</div>';
      $('#buzzBtn').onclick = () => socket.emit('buzz');
    } else if (m === 'out') {
      c.innerHTML = '<div class="status">這題你答錯了<span class="sub">等其他人作答</span></div>';
    } else if (m === 'mine') {
      c.innerHTML = '<div class="status">輪到你作答！<span class="sub">10 秒內輸入答案</span></div>';
    } else if (m === 'other') {
      c.innerHTML = `<div class="status">🔔 ${esc(buzzer ? buzzer.name : '有人')} 作答中⋯</div>`;
    } else if (m === 'reveal') {
      c.innerHTML = (winner
        ? `<div class="status good">${esc(winner.name)} 答對了！<span class="sub">答案是 ${r.answer} 個</span></div>`
        : `<div class="status">這題沒人答對<span class="sub">答案是 ${r.answer} 個</span></div>`) +
        (isHost() ? '<button id="nextBtn" class="btn primary big">下一題</button>' : '<div class="muted small center">看看解答，等房主出下一題</div>');
      if (isHost()) $('#nextBtn').onclick = () => socket.emit('next');
    } else if (m === 'over') {
      c.innerHTML = `<div class="status win">🏆 ${esc(winner ? winner.name : '')} 獲勝！<span class="sub">最後一題答案是 ${r.answer} 個</span></div>` +
        (isHost() ? '<button id="againBtn" class="btn primary big">再玩一次</button>' : '<div class="muted small center">等房主決定要不要再玩</div>');
      if (isHost()) $('#againBtn').onclick = () => socket.emit('backToLobby');
    }
  }

  // =================================================================
  // 單人模式：最快答對 5 題，答錯 +30 秒，同題錯 3 次失敗
  // =================================================================
  const SOLO_N = 5;
  const PENALTY = 30000;
  let solo = null;

  function soloElapsed() {
    if (!solo) return 0;
    const end = solo.endAt || Date.now();
    return end - solo.startAt + solo.penalty;
  }

  function startSolo(seed) {
    mode = 'solo';
    seed = typeof seed === 'string' ? seed : P.newSeed();
    solo = {
      seed,
      puzzles: P.generateSet(seed, SOLO_N, 'mixed'),
      idx: 0, wrong: 0, penalty: 0, startAt: Date.now(), endAt: 0, state: 'playing',
    };
    show('game');
    $('.game-layout').classList.add('solo');
    $('#side').classList.add('hidden');
    $$('.multi-only').forEach(n => n.classList.add('hidden'));
    $('#skipBtn').classList.add('hidden');
    $('#buzzBar').classList.add('hidden');
    soloRound();
  }

  function soloRound() {
    const p = solo.puzzles[solo.idx];
    solo.wrong = 0;
    $('#gameLeft').textContent = `${solo.idx + 1} / ${SOLO_N}`;
    $('#targetText').innerHTML = targetHTML(p.label);
    $('#typeTag').textContent = p.typeLabel;
    Board.draw(p.labels, p.cells, { scale: p.scale, target: p.target, op: p.op });
    Board.setEnabled(true);
    hideReveal();
    setFeedback('');
    soloChances();
    $('#controls').innerHTML = '<button id="soloAnswerBtn" class="btn primary big">輸入答案</button>';
    $('#soloAnswerBtn').onclick = () => Pad.open(soloSubmit);
    sfx.round();
  }

  function soloChances() {
    const left = 3 - solo.wrong;
    $('#chances').textContent = '●'.repeat(left) + '○'.repeat(3 - left);
  }

  function soloSubmit(v) {
    const p = solo.puzzles[solo.idx];
    Pad.close();
    if (v === p.answer) {
      sfx.good();
      setFeedback(`答對！${p.answer} 個`, 'good');
      solo.idx += 1;
      if (solo.idx >= SOLO_N) return soloEnd(true);
      $('#controls').innerHTML = '';
      setTimeout(() => solo && solo.state === 'playing' && soloRound(), 700);
    } else {
      sfx.bad();
      Board.shake();
      solo.wrong += 1;
      solo.penalty += PENALTY;
      soloChances();
      if (solo.wrong >= 3) return soloEnd(false);
      setFeedback(`答 ${v}，答錯 · 加 30 秒`, 'bad');
    }
  }

  function soloEnd(ok) {
    solo.endAt = Date.now();
    solo.state = ok ? 'done' : 'fail';
    const time = soloElapsed();
    const p = solo.puzzles[Math.min(solo.idx, SOLO_N - 1)];
    let html;
    if (ok) {
      const best = +localStorage.getItem('cr_solo_best') || 0;
      const isBest = !best || time < best;
      if (isBest) localStorage.setItem('cr_solo_best', String(time));
      html = `<div class="status win">🎉 完成 5 題！<span class="sub">用時 ${fmtUp(time)}${isBest ? '　新紀錄！' : `　最佳紀錄 ${fmtUp(best)}`}<br>種子碼 <b>${solo.seed}</b>（把 ${location.origin}/?seed=${solo.seed} 傳給朋友，就能挑戰同一組題目）</span></div>`;
    } else {
      Board.setEnabled(false);
      $('#side').classList.remove('hidden');
      $('.game-layout').classList.remove('solo');
      showReveal(p.rects, p.answer, p);
      html = `<div class="status">同一題答錯 3 次，挑戰失敗<span class="sub">這題答案是 ${p.answer} 個，右邊可以看解答<br>種子碼 ${solo.seed}</span></div>`;
      setFeedback('');
    }
    html += '<div class="row-gap"><button id="againSolo" class="btn primary big" style="flex:1">新題目</button><button id="sameSolo" class="btn big">同一組再玩</button><button id="homeSolo" class="btn big">回首頁</button></div>';
    $('#controls').innerHTML = html;
    const seed = solo.seed;
    $('#againSolo').onclick = () => startSolo();
    $('#sameSolo').onclick = () => startSolo(seed);
    $('#homeSolo').onclick = quitSolo;
    tick();
  }

  function quitSolo() {
    solo = null;
    mode = 'home';
    Pad.close();
    show('home');
  }

  $('#soloBtn').onclick = () => startSolo();
  // 網址帶 ?seed=XXXXXX 就直接挑戰那一組題目
  const urlSeed = new URLSearchParams(location.search).get('seed');
  if (urlSeed && !sessionStorage.getItem('cr_room')) setTimeout(() => startSolo(urlSeed.toUpperCase().slice(0, 12)), 0);
  $('#quitBtn').onclick = () => {
    if (mode === 'solo') {
      if (solo && solo.state === 'playing' && !confirm('確定要放棄這次挑戰嗎？')) return;
      quitSolo();
    } else leaveMulti();
  };

  // ---------- 計時（每 0.1 秒） ----------
  function tick() {
    const clock = $('#clock');
    if (mode === 'solo' && solo) {
      clock.textContent = fmtUp(soloElapsed());
      clock.classList.remove('warn');
      return;
    }
    if (mode !== 'multi' || !S || !S.round || S.phase === 'lobby') return;
    const r = S.round, t = serverNow();
    const left = S.phase === 'playing' ? r.endsAt - t : 0;
    clock.textContent = S.phase === 'playing' ? fmtDown(left) : '本題結束';
    clock.classList.toggle('warn', S.phase === 'playing' && left < 15000);
    const bar = $('#buzzBar');
    if (S.phase === 'playing' && r.buzz) {
      bar.classList.remove('hidden');
      const remain = Math.max(0, r.buzz.endsAt - t);
      bar.firstElementChild.style.width = `${(remain / 10000) * 100}%`;
      if (Pad.isOpen()) $('#padTimer').textContent = `剩 ${Math.ceil(remain / 1000)} 秒`;
    } else {
      bar.classList.add('hidden');
    }
    if (!Pad.isOpen() || mode === 'solo') $('#padTimer').textContent = '';
    // 時間已經到了但伺服器還沒公布 → 送 tick 提醒伺服器（伺服器是無狀態的，可能沒有機器在計時）
    const overdue = S.phase === 'playing' && (left < -500 || (r.buzz && r.buzz.endsAt - t < -500));
    if (overdue && socket && Date.now() - lastTickSent > 1500) {
      lastTickSent = Date.now();
      socket.emit('tick');
    }
  }
  let lastTickSent = 0;
  setInterval(tick, 100);

  document.addEventListener('keydown', e => {
    if (e.code !== 'Space' || mode !== 'multi' || !S || S.phase !== 'playing' || Pad.isOpen()) return;
    if (['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement.tagName)) return;
    e.preventDefault();
    const btn = $('#buzzBtn');
    if (btn) socket.emit('buzz');
  });

  show('home');
})();
