/* ============================================================================
 * NEON VOID · 霓虹虚空
 * A complete neon-vector space shooter in a single JS file.
 * - 5 levels, escalating waves, final boss
 * - Upgrade draft between levels (choose 1 of 3)
 * - Synthesized WebAudio SFX + procedural music loop (no external assets)
 * - Keyboard + mouse + touch controls, pause, high score (localStorage)
 * All art is drawn in code (Canvas vector style). No copyrighted assets.
 * ========================================================================== */
(function () {
  'use strict';

  /* ---------------- Config ---------------- */
  var W = 960, H = 640;
  var PLAYER_BASE_SPEED = 340;
  var PLAYER_BASE_FIRE = 0.16;      // seconds between shots
  var PLAYER_RADIUS = 14;
  var BULLET_SPEED = 640;
  var ENEMY_BULLET_SPEED = 260;
  var MAX_LIVES = 5;

  /* ---------------- Utils ---------------- */
  function rand(a, b) { return a + Math.random() * (b - a); }
  function randi(a, b) { return Math.floor(rand(a, b + 1)); }
  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function choice(arr) { return arr[Math.floor(Math.random() * arr.length)]; }
  function shuffle(arr) {
    var a = arr.slice();
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }
  function dist2(ax, ay, bx, by) { var dx = ax - bx, dy = ay - by; return dx * dx + dy * dy; }

  /* ---------------- DOM ---------------- */
  var canvas = document.getElementById('game');
  var ctx = canvas.getContext('2d');
  var btnPause = document.getElementById('btnPause');
  var btnMute = document.getElementById('btnMute');

  /* ---------------- Audio ---------------- */
  var AC = null;            // AudioContext (created lazily on first gesture)
  var masterGain = null;
  var musicGain = null;
  var sfxOn = true;
  var musicOn = true;
  var musicTimer = null;
  var musicStep = 0;
  var nextNoteTime = 0;

  function ensureAudio() {
    if (AC) { if (AC.state === 'suspended') { try { AC.resume(); } catch (e) {} } return true; }
    try {
      var Ctor = window.AudioContext || window.webkitAudioContext;
      if (!Ctor) return false;
      AC = new Ctor();
      masterGain = AC.createGain();
      masterGain.gain.value = 0.5;
      masterGain.connect(AC.destination);
      musicGain = AC.createGain();
      musicGain.gain.value = 0.14;
      musicGain.connect(masterGain);
      return true;
    } catch (e) { return false; }
  }

  // Simple oscillator blip with optional pitch slide.
  function tone(freq, dur, type, vol, slideTo, when) {
    if (!AC || !sfxOn) return;
    try {
      var t0 = (when || AC.currentTime);
      var o = AC.createOscillator();
      var g = AC.createGain();
      o.type = type || 'square';
      o.frequency.setValueAtTime(freq, t0);
      if (slideTo) o.frequency.exponentialRampToValueAtTime(Math.max(20, slideTo), t0 + dur);
      g.gain.setValueAtTime(vol || 0.2, t0);
      g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
      o.connect(g); g.connect(masterGain);
      o.start(t0); o.stop(t0 + dur + 0.02);
    } catch (e) {}
  }

  // Filtered noise burst (explosions).
  function noiseBurst(dur, vol, filterFreq) {
    if (!AC || !sfxOn) return;
    try {
      var len = Math.floor(AC.sampleRate * dur);
      var buf = AC.createBuffer(1, len, AC.sampleRate);
      var data = buf.getChannelData(0);
      for (var i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
      var src = AC.createBufferSource();
      src.buffer = buf;
      var f = AC.createBiquadFilter();
      f.type = 'lowpass'; f.frequency.value = filterFreq || 1200;
      var g = AC.createGain();
      g.gain.setValueAtTime(vol || 0.4, AC.currentTime);
      g.gain.exponentialRampToValueAtTime(0.001, AC.currentTime + dur);
      src.connect(f); f.connect(g); g.connect(masterGain);
      src.start();
    } catch (e) {}
  }

  var SFX = {
    shoot:   function () { tone(880, 0.07, 'square', 0.10, 320); },
    eshoot:  function () { tone(300, 0.12, 'sawtooth', 0.08, 140); },
    boom:    function () { noiseBurst(0.35, 0.45, 900); tone(120, 0.3, 'sine', 0.3, 40); },
    bigboom: function () { noiseBurst(0.7, 0.6, 700); tone(90, 0.6, 'sine', 0.4, 30); },
    hit:     function () { tone(180, 0.15, 'triangle', 0.25, 60); noiseBurst(0.12, 0.2, 2000); },
    powerup: function () { tone(523, 0.09, 'sine', 0.2); tone(659, 0.09, 'sine', 0.2, null, AC ? AC.currentTime + 0.09 : 0); tone(784, 0.16, 'sine', 0.22, null, AC ? AC.currentTime + 0.18 : 0); },
    levelup: function () { var t = AC ? AC.currentTime : 0; [523, 659, 784, 1047].forEach(function (f, i) { tone(f, 0.14, 'triangle', 0.2, null, t + i * 0.1); }); },
    alarm:   function () { tone(220, 0.25, 'sawtooth', 0.2, 220); tone(220, 0.25, 'sawtooth', 0.2, 220, AC ? AC.currentTime + 0.3 : 0); },
    click:   function () { tone(660, 0.05, 'sine', 0.15); },
    shield:  function () { tone(440, 0.2, 'sine', 0.2, 880); }
  };
  function sfx(name) { try { if (SFX[name]) SFX[name](); } catch (e) {} }

  /* ---- Procedural music: 132 BPM, A minor, 16-step loop ---- */
  var BPM = 132;
  var STEP = 60 / BPM / 2; // 8th notes
  // bass line (Hz), one bar of 16 steps; 0 = rest
  var BASS = [55, 0, 55, 0, 65.41, 0, 55, 0, 49, 0, 49, 0, 58.27, 0, 65.41, 0];
  // sparse lead arp (Hz)
  var LEAD = [440, 0, 523.25, 0, 659.25, 0, 523.25, 0, 440, 0, 392, 0, 493.88, 0, 587.33, 0];

  function scheduleNote(freq, t, dur, type, vol) {
    if (!AC || !musicOn) return;
    try {
      var o = AC.createOscillator();
      var g = AC.createGain();
      o.type = type; o.frequency.value = freq;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(vol, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.001, t + dur);
      o.connect(g); g.connect(musicGain);
      o.start(t); o.stop(t + dur + 0.05);
    } catch (e) {}
  }

  function musicScheduler() {
    if (!AC || !musicOn) return;
    try {
      if (nextNoteTime < AC.currentTime) nextNoteTime = AC.currentTime + 0.05;
      while (nextNoteTime < AC.currentTime + 0.25) {
        var i = musicStep % 16;
        var b = BASS[i], l = LEAD[i];
        if (b) scheduleNote(b, nextNoteTime, STEP * 0.95, 'triangle', 0.5);
        if (l && (musicStep % 4 === 2)) scheduleNote(l, nextNoteTime, STEP * 1.8, 'sine', 0.35);
        if (musicStep % 4 === 0) scheduleNote(1200, nextNoteTime, 0.03, 'square', 0.06); // hat tick
        musicStep++;
        nextNoteTime += STEP;
      }
    } catch (e) {}
  }

  function musicStart() {
    if (!ensureAudio()) return;
    if (musicTimer) return;
    musicStep = 0;
    nextNoteTime = AC.currentTime + 0.1;
    musicTimer = setInterval(musicScheduler, 90);
  }
  function musicStop() {
    if (musicTimer) { clearInterval(musicTimer); musicTimer = null; }
  }
  function setMuted(m) {
    musicOn = !m; sfxOn = !m;
    if (m) musicStop(); else if (state === 'playing') musicStart();
    if (btnMute) btnMute.textContent = m ? '♪✕' : '♪';
  }

  /* ---------------- Game state ---------------- */
  var state = 'menu'; // menu | playing | upgrade | paused | gameover | victory
  var prevState = 'menu';
  var score = 0, hiScore = 0, level = 1, lives = 3;
  var combo = 0, comboTimer = 0;
  var shake = 0, flash = 0;
  var elapsed = 0, lastTime = 0, rafId = 0;

  // Player stats (upgradable)
  var player = null;
  var fireRate = PLAYER_BASE_FIRE;
  var projectiles = 1;
  var pierce = false;
  var critChance = 0;
  var magnetRadius = 90;
  var shipSpeed = PLAYER_BASE_SPEED;
  var shield = 0;            // shield charges (absorb one hit each)
  var weaponLevel = 1;       // power-up driven, max 3

  // Entities
  var bullets = [], ebullets = [], enemies = [], parts = [], powerups = [], texts = [], stars = [];
  var spawnQueue = [], spawnTimer = 0, wave = 0, waveTotal = 0, wavePause = 0, bannerText = '', bannerTimer = 0;
  var boss = null, bossActive = false;
  var upgradeChoices = [];

  function loadHiScore() {
    try { hiScore = parseInt(localStorage.getItem('neonvoid_hiscore') || '0', 10) || 0; } catch (e) { hiScore = 0; }
  }
  function saveHiScore() {
    try { localStorage.setItem('neonvoid_hiscore', String(hiScore)); } catch (e) {}
  }

  function newPlayer() {
    return {
      x: W / 2, y: H - 90, r: PLAYER_RADIUS,
      vx: 0, vy: 0, cool: 0, inv: 0, flame: 0,
      tx: null, ty: null, // pointer target
      alive: true
    };
  }

  function resetGame() {
    score = 0; level = 1; lives = 3; combo = 0; comboTimer = 0;
    fireRate = PLAYER_BASE_FIRE; projectiles = 1; pierce = false;
    critChance = 0; magnetRadius = 90; shipSpeed = PLAYER_BASE_SPEED;
    shield = 0; weaponLevel = 1;
    bullets = []; ebullets = []; enemies = []; parts = []; powerups = []; texts = [];
    boss = null; bossActive = false; shake = 0; flash = 0;
    player = newPlayer();
  }

  function startGame() {
    ensureAudio(); musicStart();
    resetGame();
    state = 'playing';
    startLevel(1);
    sfx('click');
  }

  /* ---------------- Upgrades ---------------- */
  var UPGRADE_POOL = [
    { id: 'rapid',  name: '急速射击', icon: '»', desc: '射速 +25%', apply: function () { fireRate = Math.max(0.06, fireRate * 0.75); } },
    { id: 'twin',   name: '双重火力', icon: '‖', desc: '弹道 +1（最多 3 条）', apply: function () { if (projectiles < 3) projectiles++; else fireRate = Math.max(0.06, fireRate * 0.85); } },
    { id: 'pierce', name: '穿透弹药', icon: '→', desc: '子弹可以穿透敌人', apply: function () { pierce = true; } },
    { id: 'shield', name: '能量护盾', icon: '◈', desc: '获得 1 层护盾（可抵挡一次伤害）', apply: function () { shield = Math.min(3, shield + 1); } },
    { id: 'repair', name: '装甲修复', icon: '✚', desc: '生命 +1（最多 5）', apply: function () { lives = Math.min(MAX_LIVES, lives + 1); } },
    { id: 'magnet', name: '磁力核心', icon: '◎', desc: '拾取范围翻倍', apply: function () { magnetRadius *= 2; } },
    { id: 'engine', name: '引擎强化', icon: '▲', desc: '移动速度 +15%', apply: function () { shipSpeed *= 1.15; } },
    { id: 'crit',   name: '暴击核心', icon: '✦', desc: '15% 概率造成双倍伤害', apply: function () { critChance += 0.15; } }
  ];

  function rollUpgrades() {
    upgradeChoices = shuffle(UPGRADE_POOL).slice(0, 3);
  }

  function chooseUpgrade(i) {
    if (state !== 'upgrade' || !upgradeChoices[i]) return;
    upgradeChoices[i].apply();
    sfx('levelup');
    addText(W / 2, H / 2 - 40, upgradeChoices[i].name + '！', '#7df9ff');
    state = 'playing';
    startLevel(level + 1);
  }

  /* ---------------- Input ---------------- */
  var keys = {};
  var pointerActive = false;

  function onKeyDown(e) {
    var c = e.code || e.key;
    keys[c] = true;
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].indexOf(c) >= 0) { if (e.preventDefault) e.preventDefault(); }
    ensureAudio();
    if (c === 'Enter') {
      if (state === 'menu' || state === 'gameover' || state === 'victory') startGame();
    } else if (c === 'KeyP' || c === 'Escape') {
      togglePause();
    } else if (c === 'KeyM') {
      setMuted(musicOn);
    } else if (state === 'upgrade') {
      if (c === 'Digit1') chooseUpgrade(0);
      else if (c === 'Digit2') chooseUpgrade(1);
      else if (c === 'Digit3') chooseUpgrade(2);
    }
  }
  function onKeyUp(e) { keys[e.code || e.key] = false; }

  function canvasPos(e) {
    var r = canvas.getBoundingClientRect();
    var cx = (e.clientX !== undefined ? e.clientX : (e.touches && e.touches[0] ? e.touches[0].clientX : 0)) - r.left;
    var cy = (e.clientY !== undefined ? e.clientY : (e.touches && e.touches[0] ? e.touches[0].clientY : 0)) - r.top;
    return { x: cx * (W / r.width), y: cy * (H / r.height) };
  }

  function onPointerDown(e) {
    ensureAudio();
    var p = canvasPos(e);
    if (state === 'menu') { startGame(); return; }
    if (state === 'gameover' || state === 'victory') { startGame(); return; }
    if (state === 'upgrade') {
      var hit = upgradeHit(p.x, p.y);
      if (hit >= 0) { chooseUpgrade(hit); return; }
    }
    if (state === 'playing' && player) {
      pointerActive = true;
      player.tx = clamp(p.x, 20, W - 20);
      player.ty = clamp(p.y, 20, H - 20);
    }
    if (e.preventDefault) e.preventDefault();
  }
  function onPointerMove(e) {
    if (!pointerActive || state !== 'playing' || !player) return;
    var p = canvasPos(e);
    player.tx = clamp(p.x, 20, W - 20);
    player.ty = clamp(p.y, 20, H - 20);
    if (e.preventDefault) e.preventDefault();
  }
  function onPointerUp() { pointerActive = false; if (player) { player.tx = null; player.ty = null; } }

  // Upgrade card hit-test (cards are drawn in a row, centered).
  function upgradeHit(x, y) {
    var cw = 240, ch = 170, gap = 30;
    var total = cw * 3 + gap * 2;
    var x0 = (W - total) / 2, y0 = H / 2 - 60;
    for (var i = 0; i < 3; i++) {
      var cx = x0 + i * (cw + gap);
      if (x >= cx && x <= cx + cw && y >= y0 && y <= y0 + ch) return i;
    }
    return -1;
  }

  function togglePause() {
    if (state === 'playing') { prevState = 'playing'; state = 'paused'; musicStop(); sfx('click'); }
    else if (state === 'paused') { state = 'playing'; musicStart(); sfx('click'); }
  }

  /* ---------------- Level / waves ---------------- */
  // Enemy type table: hp, speed, radius, score, color
  var ETYPES = {
    drifter: { hp: 1, speed: 85,  r: 16, score: 100, color: '#ff4fd8' },
    weaver:  { hp: 2, speed: 130, r: 15, score: 150, color: '#ff9f1c' },
    shooter: { hp: 2, speed: 70,  r: 17, score: 200, color: '#b967ff' },
    tank:    { hp: 6, speed: 42,  r: 26, score: 300, color: '#ff3b30' }
  };

  function levelSpeedMult(n) { return 1 + (n - 1) * 0.12; }
  function levelHpBonus(n) { return n >= 4 ? 1 : 0; }

  function pickType(n) {
    var r = Math.random();
    if (n === 1) return 'drifter';
    if (n === 2) return r < 0.6 ? 'drifter' : 'weaver';
    if (n === 3) return r < 0.45 ? 'drifter' : (r < 0.75 ? 'weaver' : 'shooter');
    return r < 0.35 ? 'drifter' : (r < 0.6 ? 'weaver' : (r < 0.85 ? 'shooter' : 'tank'));
  }

  function startLevel(n) {
    level = n;
    wave = 0;
    boss = null; bossActive = false;
    ebullets = [];
    if (n === 5) {
      waveTotal = 1;
      bannerText = '最终关卡 · 虚空母舰来袭'; bannerTimer = 2.5;
      sfx('alarm');
      spawnQueue = [{ type: 'boss' }];
      spawnTimer = 1.0;
      wave = 1;
    } else {
      waveTotal = 2 + n; // L1: 3 waves ... L4: 6 waves
      nextWave();
    }
  }

  function nextWave() {
    wave++;
    var count = 6 + level * 2 + wave;
    spawnQueue = [];
    for (var i = 0; i < count; i++) spawnQueue.push({ type: pickType(level) });
    spawnTimer = 0.4;
    bannerText = '第 ' + level + ' 关 · 第 ' + wave + ' / ' + waveTotal + ' 波';
    bannerTimer = 1.6;
  }

  function levelComplete() {
    var bonus = 500 * level;
    score += bonus;
    addText(W / 2, H / 2 - 10, '关卡完成！奖励 +' + bonus, '#7df9ff');
    sfx('levelup');
    if (score > hiScore) { hiScore = score; saveHiScore(); }
    if (level >= 5) { victory(); return; }
    rollUpgrades();
    state = 'upgrade';
    musicStop();
  }

  function victory() {
    state = 'victory';
    musicStop();
    sfx('bigboom'); sfx('levelup');
    if (score > hiScore) { hiScore = score; saveHiScore(); }
  }

  function gameOver() {
    state = 'gameover';
    musicStop();
    sfx('bigboom');
    if (score > hiScore) { hiScore = score; saveHiScore(); }
  }

  /* ---------------- Spawning & combat ---------------- */
  function spawnEnemy(type, x, y) {
    if (type === 'boss') { spawnBoss(); return; }
    var t = ETYPES[type];
    enemies.push({
      type: type, x: (x !== undefined ? x : rand(40, W - 40)), y: (y !== undefined ? y : -30),
      hp: t.hp + levelHpBonus(level), maxHp: t.hp + levelHpBonus(level),
      speed: t.speed * levelSpeedMult(level) * rand(0.9, 1.1),
      r: t.r, score: t.score, color: t.color,
      t: rand(0, Math.PI * 2), fireCool: rand(1.2, 2.4), baseX: 0, hoverY: rand(140, 230)
    });
    var e = enemies[enemies.length - 1];
    e.baseX = e.x;
  }

  function spawnBoss() {
    boss = {
      type: 'boss', x: W / 2, y: -90, r: 62, hp: 170, maxHp: 170,
      speed: 46, score: 5000, color: '#ff2e63',
      t: 0, pattern: 0, patTimer: 2.0, fireCool: 1.2, minionTimer: 6, entering: true
    };
    bossActive = true;
    sfx('alarm');
  }

  function spawnPowerup(x, y, forceType) {
    var type = forceType || choice(['S', 'W', 'H', 'H', 'S']);
    powerups.push({ x: x, y: y, vy: 70, r: 13, type: type, t: 0 });
  }

  function firePlayer() {
    var n = projectiles + (weaponLevel >= 2 ? 1 : 0) + (weaponLevel >= 3 ? 1 : 0);
    n = Math.min(n, 5);
    for (var i = 0; i < n; i++) {
      var off = (i - (n - 1) / 2);
      bullets.push({
        x: player.x + off * 14, y: player.y - 18,
        vx: off * 90, vy: -BULLET_SPEED, r: 4, dmg: 1, pierceUsed: false
      });
    }
    sfx('shoot');
  }

  function enemyFire(e) {
    var dx = player.x - e.x, dy = player.y - e.y;
    var d = Math.sqrt(dx * dx + dy * dy) || 1;
    ebullets.push({ x: e.x, y: e.y + e.r, vx: dx / d * ENEMY_BULLET_SPEED, vy: dy / d * ENEMY_BULLET_SPEED, r: 5 });
    sfx('eshoot');
  }

  function bossFire(pattern) {
    if (!boss) return;
    if (pattern === 0) { // radial burst
      for (var i = 0; i < 10; i++) {
        var a = (i / 10) * Math.PI * 2;
        ebullets.push({ x: boss.x, y: boss.y + 20, vx: Math.cos(a) * 190, vy: Math.sin(a) * 190 + 60, r: 5 });
      }
    } else if (pattern === 1) { // aimed fan
      for (var k = -2; k <= 2; k++) {
        var dx = player.x - boss.x, dy = player.y - boss.y;
        var d = Math.sqrt(dx * dx + dy * dy) || 1;
        var base = Math.atan2(dy, dx);
        var ang = base + k * 0.16;
        ebullets.push({ x: boss.x, y: boss.y + 20, vx: Math.cos(ang) * ENEMY_BULLET_SPEED, vy: Math.sin(ang) * ENEMY_BULLET_SPEED, r: 5 });
      }
    } else { // sweeping side shots
      ebullets.push({ x: boss.x - 50, y: boss.y + 30, vx: -60, vy: ENEMY_BULLET_SPEED, r: 5 });
      ebullets.push({ x: boss.x + 50, y: boss.y + 30, vx: 60, vy: ENEMY_BULLET_SPEED, r: 5 });
    }
    sfx('eshoot');
  }

  function explode(x, y, color, n) {
    for (var i = 0; i < (n || 22); i++) {
      var a = rand(0, Math.PI * 2), sp = rand(40, 320);
      parts.push({ x: x, y: y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: rand(0.3, 0.8), max: 0.8, color: color, r: rand(2, 5) });
    }
  }

  function addText(x, y, str, color) {
    texts.push({ x: x, y: y, str: str, color: color || '#fff', life: 1.1 });
  }

  function damageEnemy(e, dmg, isCrit) {
    e.hp -= dmg;
    addText(e.x + rand(-8, 8), e.y - e.r - 4, (isCrit ? '暴击 ' : '') + dmg, isCrit ? '#ffd319' : '#ffffff');
    if (e.hp <= 0) {
      e.dead = true;
      var pts = e.score * (1 + Math.min(combo, 20) * 0.05);
      score += Math.round(pts);
      combo++; comboTimer = 3;
      explode(e.x, e.y, e.color, e.type === 'tank' ? 34 : 22);
      sfx('boom');
      shake = Math.max(shake, 6);
      if (Math.random() < 0.12) spawnPowerup(e.x, e.y);
      if (e.type === 'boss') { bossDown(); }
    }
  }

  function bossDown() {
    explode(boss.x, boss.y, '#ff2e63', 90);
    explode(boss.x, boss.y, '#ffd319', 50);
    shake = 18; flash = 0.6;
    sfx('bigboom');
    score += 5000;
    boss = null; bossActive = false;
    addText(W / 2, H / 2 - 60, '母舰已被摧毁！', '#ffd319');
    levelComplete();
  }

  function damagePlayer() {
    if (!player || !player.alive || player.inv > 0) return;
    if (shield > 0) {
      shield--;
      player.inv = 1.2;
      sfx('shield');
      addText(player.x, player.y - 30, '护盾抵挡！', '#7df9ff');
      explode(player.x, player.y, '#7df9ff', 14);
      return;
    }
    lives--;
    combo = 0;
    player.inv = 2.0;
    flash = 0.45; shake = 14;
    explode(player.x, player.y, '#7df9ff', 30);
    sfx('hit');
    if (lives <= 0) {
      player.alive = false;
      explode(player.x, player.y, '#ffffff', 60);
      gameOver();
    }
  }

  /* ---------------- Update ---------------- */
  function update(dt) {
    elapsed += dt;
    if (bannerTimer > 0) bannerTimer -= dt;
    if (flash > 0) flash -= dt;
    if (shake > 0) shake = Math.max(0, shake - dt * 30);
    if (comboTimer > 0) { comboTimer -= dt; if (comboTimer <= 0) combo = 0; }

    updateStars(dt);
    updateParticles(dt);
    updateTexts(dt);
    updatePowerups(dt);
    if (state !== 'playing') return;

    updatePlayer(dt);
    updateSpawning(dt);
    updateBullets(dt);
    updateEnemies(dt);
    updateBoss(dt);
    checkCollisions();

    // Wave / level progression (only while still playing)
    if (state === 'playing' && !bossActive && spawnQueue.length === 0 && enemies.length === 0) {
      if (wavePause > 0) {
        wavePause -= dt;
        if (wavePause <= 0) {
          if (wave < waveTotal) nextWave();
          else levelComplete();
        }
      } else {
        wavePause = 1.2;
      }
    }
  }

  function updateStars(dt) {
    for (var i = 0; i < stars.length; i++) {
      var s = stars[i];
      s.y += s.speed * dt;
      if (s.y > H + 2) { s.y = -2; s.x = rand(0, W); }
    }
  }

  function updateParticles(dt) {
    for (var i = parts.length - 1; i >= 0; i--) {
      var p = parts[i];
      p.life -= dt;
      p.x += p.vx * dt; p.y += p.vy * dt;
      p.vx *= 0.98; p.vy *= 0.98;
      if (p.life <= 0) parts.splice(i, 1);
    }
  }

  function updateTexts(dt) {
    for (var i = texts.length - 1; i >= 0; i--) {
      var t = texts[i];
      t.life -= dt; t.y -= 34 * dt;
      if (t.life <= 0) texts.splice(i, 1);
    }
  }

  function updatePowerups(dt) {
    for (var i = powerups.length - 1; i >= 0; i--) {
      var p = powerups[i];
      p.t += dt;
      p.y += p.vy * dt;
      if (player && player.alive) {
        var d2 = dist2(p.x, p.y, player.x, player.y);
        var mr = magnetRadius;
        if (d2 < mr * mr) { // magnet pull
          var d = Math.sqrt(d2) || 1;
          p.x += (player.x - p.x) / d * 260 * dt;
          p.y += (player.y - p.y) / d * 260 * dt;
        }
        if (d2 < (p.r + player.r + 6) * (p.r + player.r + 6)) {
          applyPowerup(p.type);
          powerups.splice(i, 1);
          continue;
        }
      }
      if (p.y > H + 20) powerups.splice(i, 1);
    }
  }

  function applyPowerup(type) {
    sfx('powerup');
    if (type === 'S') { shield = Math.min(3, shield + 1); addText(player.x, player.y - 30, '护盾 +1', '#7df9ff'); }
    else if (type === 'W') { weaponLevel = Math.min(3, weaponLevel + 1); addText(player.x, player.y - 30, '武器强化 Lv' + weaponLevel, '#ffd319'); }
    else if (type === 'H') { lives = Math.min(MAX_LIVES, lives + 1); addText(player.x, player.y - 30, '生命 +1', '#3dff7a'); }
  }

  function updatePlayer(dt) {
    if (!player || !player.alive) return;
    if (player.inv > 0) player.inv -= dt;
    var mx = 0, my = 0;
    if (keys['ArrowLeft'] || keys['KeyA']) mx -= 1;
    if (keys['ArrowRight'] || keys['KeyD']) mx += 1;
    if (keys['ArrowUp'] || keys['KeyW']) my -= 1;
    if (keys['ArrowDown'] || keys['KeyS']) my += 1;
    if (mx || my) {
      var d = Math.sqrt(mx * mx + my * my);
      player.x += (mx / d) * shipSpeed * dt;
      player.y += (my / d) * shipSpeed * dt;
      player.tx = null; player.ty = null;
    } else if (player.tx !== null && player.ty !== null) {
      var dx = player.tx - player.x, dy = player.ty - player.y;
      var dd = Math.sqrt(dx * dx + dy * dy);
      if (dd > 6) {
        var sp = Math.min(shipSpeed * 1.25, dd / dt);
        player.x += (dx / dd) * sp * dt;
        player.y += (dy / dd) * sp * dt;
      }
    }
    player.x = clamp(player.x, 20, W - 20);
    player.y = clamp(player.y, 20, H - 20);
    player.flame += dt * 20;

    // Auto-fire (always on: keyboard players just steer)
    player.cool -= dt;
    if (player.cool <= 0) {
      firePlayer();
      player.cool = fireRate;
    }
    // Engine trail
    if (Math.random() < 0.5) {
      parts.push({ x: player.x + rand(-4, 4), y: player.y + 16, vx: rand(-12, 12), vy: rand(60, 120), life: 0.3, max: 0.3, color: '#37e6ff', r: 2.5 });
    }
  }

  function updateSpawning(dt) {
    if (spawnQueue.length === 0) return;
    spawnTimer -= dt;
    if (spawnTimer <= 0) {
      var next = spawnQueue.shift();
      spawnEnemy(next.type);
      spawnTimer = Math.max(0.25, 0.9 - level * 0.06);
    }
  }

  function updateBullets(dt) {
    for (var i = bullets.length - 1; i >= 0; i--) {
      var b = bullets[i];
      b.x += b.vx * dt; b.y += b.vy * dt;
      if (b.y < -20 || b.x < -20 || b.x > W + 20) bullets.splice(i, 1);
    }
    for (var j = ebullets.length - 1; j >= 0; j--) {
      var eb = ebullets[j];
      eb.x += eb.vx * dt; eb.y += eb.vy * dt;
      if (eb.y > H + 20 || eb.y < -20 || eb.x < -20 || eb.x > W + 20) ebullets.splice(j, 1);
    }
  }

  function updateEnemies(dt) {
    for (var i = enemies.length - 1; i >= 0; i--) {
      var e = enemies[i];
      e.t += dt;
      if (e.type === 'drifter') {
        e.y += e.speed * dt;
        e.x = e.baseX + Math.sin(e.t * 2) * 40;
      } else if (e.type === 'weaver') {
        e.y += e.speed * dt;
        e.x = e.baseX + Math.sin(e.t * 5) * 90;
      } else if (e.type === 'shooter') {
        if (e.y < e.hoverY) e.y += e.speed * dt;
        else {
          e.x = e.baseX + Math.sin(e.t * 1.5) * 60;
          e.fireCool -= dt;
          if (e.fireCool <= 0 && player && player.alive) { enemyFire(e); e.fireCool = rand(1.8, 2.6); }
        }
      } else if (e.type === 'tank') {
        e.y += e.speed * dt;
        e.x = e.baseX + Math.sin(e.t) * 24;
      }
      if (e.y > H + 50) { enemies.splice(i, 1); continue; }
      if (e.dead) { enemies.splice(i, 1); }
    }
  }

  function updateBoss(dt) {
    if (!boss) return;
    boss.t += dt;
    if (boss.entering) {
      boss.y += 60 * dt;
      if (boss.y >= 130) { boss.entering = false; boss.y = 130; }
      return;
    }
    boss.x = W / 2 + Math.sin(boss.t * 0.5) * 260;
    boss.patTimer -= dt;
    if (boss.patTimer <= 0) {
      boss.pattern = (boss.pattern + 1) % 3;
      bossFire(boss.pattern);
      boss.patTimer = boss.pattern === 0 ? 2.6 : 1.8;
    }
    boss.minionTimer -= dt;
    if (boss.minionTimer <= 0 && enemies.length < 4) {
      spawnEnemy('drifter', boss.x - 60, boss.y + 40);
      spawnEnemy('drifter', boss.x + 60, boss.y + 40);
      boss.minionTimer = 7;
    }
    if (boss.hp <= 0 && !boss.dead) { boss.dead = true; bossDown(); }
  }

  function checkCollisions() {
    // Player bullets vs enemies (and boss)
    for (var i = bullets.length - 1; i >= 0; i--) {
      var b = bullets[i];
      var consumed = false;
      for (var j = enemies.length - 1; j >= 0; j--) {
        var e = enemies[j];
        if (e.dead) continue;
        var rr = (b.r + e.r) * (b.r + e.r);
        if (dist2(b.x, b.y, e.x, e.y) < rr) {
          var crit = Math.random() < critChance;
          damageEnemy(e, crit ? 2 : 1, crit);
          if (!pierce) { bullets.splice(i, 1); consumed = true; }
          break;
        }
      }
      if (consumed) continue;
      if (boss && !boss.dead) {
        var br = (b.r + boss.r) * (b.r + boss.r);
        if (dist2(b.x, b.y, boss.x, boss.y) < br) {
          var crit2 = Math.random() < critChance;
          boss.hp -= crit2 ? 2 : 1;
          addText(b.x, b.y - 10, crit2 ? '暴击 2' : '1', crit2 ? '#ffd319' : '#ffffff');
          if (boss.hp <= 0) { bossDown(); }
          if (!pierce) { bullets.splice(i, 1); }
        }
      }
    }
    // Remove dead enemies (boss handled separately)
    for (var k = enemies.length - 1; k >= 0; k--) {
      if (enemies[k].dead) enemies.splice(k, 1);
    }
    if (!player || !player.alive) return;
    // Enemy bullets vs player
    for (var m = ebullets.length - 1; m >= 0; m--) {
      var eb = ebullets[m];
      var pr = (eb.r + player.r - 4) * (eb.r + player.r - 4);
      if (dist2(eb.x, eb.y, player.x, player.y) < pr) {
        ebullets.splice(m, 1);
        damagePlayer();
        if (!player.alive) return;
      }
    }
    // Enemies vs player (ram)
    for (var n = enemies.length - 1; n >= 0; n--) {
      var en = enemies[n];
      if (en.dead) continue;
      var rr2 = (en.r + player.r - 4) * (en.r + player.r - 4);
      if (dist2(en.x, en.y, player.x, player.y) < rr2) {
        en.dead = true;
        explode(en.x, en.y, en.color, 20);
        damagePlayer();
        if (!player.alive) return;
      }
    }
    // Boss body vs player
    if (boss && !boss.dead) {
      var br2 = (boss.r + player.r - 6) * (boss.r + player.r - 6);
      if (dist2(boss.x, boss.y, player.x, player.y) < br2) damagePlayer();
    }
  }

  /* ---------------- Rendering ---------------- */
  function rr(x, y, w, h, r) { // rounded rect path
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function drawBackground() {
    var g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, '#050510');
    g.addColorStop(0.6, '#0a0a24');
    g.addColorStop(1, '#12082b');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
    // faint grid
    ctx.strokeStyle = 'rgba(80,120,255,0.06)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (var gx = 0; gx <= W; gx += 48) { ctx.moveTo(gx, 0); ctx.lineTo(gx, H); }
    for (var gy = 0; gy <= H; gy += 48) { ctx.moveTo(0, gy); ctx.lineTo(W, gy); }
    ctx.stroke();
    // stars
    for (var i = 0; i < stars.length; i++) {
      var s = stars[i];
      ctx.globalAlpha = s.a;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(s.x, s.y, s.size, s.size);
    }
    ctx.globalAlpha = 1;
  }

  function drawPlayer() {
    if (!player || !player.alive) return;
    if (player.inv > 0 && Math.floor(elapsed * 14) % 2 === 0) return; // blink while invincible
    ctx.save();
    ctx.translate(player.x, player.y);
    ctx.shadowColor = '#37e6ff'; ctx.shadowBlur = 18;
    // engine flame
    var fl = 12 + Math.sin(player.flame) * 5;
    ctx.fillStyle = '#ff9f1c';
    ctx.beginPath();
    ctx.moveTo(-6, 12); ctx.lineTo(0, 12 + fl); ctx.lineTo(6, 12);
    ctx.closePath(); ctx.fill();
    // hull
    ctx.fillStyle = '#19d3ff';
    ctx.beginPath();
    ctx.moveTo(0, -18); ctx.lineTo(12, 10); ctx.lineTo(5, 6); ctx.lineTo(-5, 6); ctx.lineTo(-12, 10);
    ctx.closePath(); ctx.fill();
    ctx.fillStyle = '#e8fbff';
    ctx.beginPath();
    ctx.arc(0, -4, 4, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
    // shield ring
    if (shield > 0) {
      ctx.save();
      ctx.strokeStyle = 'rgba(125,249,255,0.85)';
      ctx.lineWidth = 2.5;
      ctx.shadowColor = '#7df9ff'; ctx.shadowBlur = 12;
      ctx.beginPath(); ctx.arc(player.x, player.y, 26 + Math.sin(elapsed * 4) * 2, 0, Math.PI * 2); ctx.stroke();
      ctx.restore();
    }
  }

  function drawEnemy(e) {
    ctx.save();
    ctx.translate(e.x, e.y);
    ctx.shadowColor = e.color; ctx.shadowBlur = 14;
    ctx.fillStyle = e.color;
    ctx.strokeStyle = e.color; ctx.lineWidth = 2;
    if (e.type === 'drifter') {
      ctx.rotate(Math.sin(e.t * 2) * 0.3);
      ctx.beginPath();
      ctx.moveTo(0, -e.r); ctx.lineTo(e.r, 0); ctx.lineTo(0, e.r); ctx.lineTo(-e.r, 0);
      ctx.closePath(); ctx.fill();
      ctx.fillStyle = '#0a0a24';
      ctx.beginPath(); ctx.arc(0, 0, 4, 0, Math.PI * 2); ctx.fill();
    } else if (e.type === 'weaver') {
      ctx.beginPath();
      ctx.moveTo(0, -e.r); ctx.lineTo(e.r * 0.8, e.r * 0.6); ctx.lineTo(0, e.r * 0.2); ctx.lineTo(-e.r * 0.8, e.r * 0.6);
      ctx.closePath(); ctx.fill();
    } else if (e.type === 'shooter') {
      ctx.beginPath();
      for (var i = 0; i < 6; i++) {
        var a = (i / 6) * Math.PI * 2 + e.t;
        var px = Math.cos(a) * e.r, py = Math.sin(a) * e.r;
        if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      }
      ctx.closePath(); ctx.fill();
      ctx.fillStyle = '#0a0a24';
      ctx.beginPath(); ctx.arc(0, 0, 5, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = e.color;
      ctx.fillRect(-2, e.r - 2, 4, 10); // barrel
    } else if (e.type === 'tank') {
      ctx.rotate(e.t * 0.4);
      ctx.beginPath();
      for (var j = 0; j < 8; j++) {
        var a2 = (j / 8) * Math.PI * 2;
        var px2 = Math.cos(a2) * e.r, py2 = Math.sin(a2) * e.r;
        if (j === 0) ctx.moveTo(px2, py2); else ctx.lineTo(px2, py2);
      }
      ctx.closePath(); ctx.fill();
      ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(0, 0, e.r * 0.5, 0, Math.PI * 2); ctx.stroke();
    }
    ctx.restore();
    // hp bar for tough enemies
    if (e.maxHp > 2 && e.hp < e.maxHp) {
      ctx.fillStyle = 'rgba(255,255,255,0.25)';
      ctx.fillRect(e.x - 18, e.y - e.r - 12, 36, 4);
      ctx.fillStyle = '#ff3b30';
      ctx.fillRect(e.x - 18, e.y - e.r - 12, 36 * (e.hp / e.maxHp), 4);
    }
  }

  function drawBoss() {
    if (!boss) return;
    ctx.save();
    ctx.translate(boss.x, boss.y);
    ctx.shadowColor = '#ff2e63'; ctx.shadowBlur = 26;
    ctx.fillStyle = '#ff2e63';
    ctx.beginPath();
    ctx.moveTo(0, 44); ctx.lineTo(58, 10); ctx.lineTo(44, -34); ctx.lineTo(0, -22); ctx.lineTo(-44, -34); ctx.lineTo(-58, 10);
    ctx.closePath(); ctx.fill();
    ctx.fillStyle = '#7a0e2e';
    ctx.beginPath(); ctx.arc(0, 0, 26, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#ffd319';
    ctx.beginPath(); ctx.arc(0, 0, 12 + Math.sin(boss.t * 6) * 3, 0, Math.PI * 2); ctx.fill();
    // rotating prongs
    ctx.strokeStyle = '#ff7a9e'; ctx.lineWidth = 3;
    for (var i = 0; i < 3; i++) {
      var a = boss.t * 0.8 + (i / 3) * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * 30, Math.sin(a) * 30);
      ctx.lineTo(Math.cos(a) * 52, Math.sin(a) * 52);
      ctx.stroke();
    }
    ctx.restore();
  }

  function drawBullets() {
    ctx.save();
    ctx.shadowColor = '#37e6ff'; ctx.shadowBlur = 10;
    ctx.fillStyle = '#aef4ff';
    for (var i = 0; i < bullets.length; i++) {
      var b = bullets[i];
      ctx.beginPath(); ctx.arc(b.x, b.y, b.r, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = 'rgba(55,230,255,0.5)';
      ctx.fillRect(b.x - 1.5, b.y, 3, 14);
      ctx.fillStyle = '#aef4ff';
    }
    ctx.shadowColor = '#ff4fd8'; ctx.shadowBlur = 10;
    ctx.fillStyle = '#ffb3ec';
    for (var j = 0; j < ebullets.length; j++) {
      var eb = ebullets[j];
      ctx.beginPath(); ctx.arc(eb.x, eb.y, eb.r, 0, Math.PI * 2); ctx.fill();
    }
    ctx.restore();
  }

  function drawParticles() {
    for (var i = 0; i < parts.length; i++) {
      var p = parts[i];
      ctx.globalAlpha = Math.max(0, p.life / p.max);
      ctx.fillStyle = p.color;
      ctx.fillRect(p.x - p.r / 2, p.y - p.r / 2, p.r, p.r);
    }
    ctx.globalAlpha = 1;
  }

  function drawPowerups() {
    for (var i = 0; i < powerups.length; i++) {
      var p = powerups[i];
      var bob = Math.sin(p.t * 5) * 3;
      ctx.save();
      ctx.translate(p.x, p.y + bob);
      var col = p.type === 'S' ? '#7df9ff' : (p.type === 'W' ? '#ffd319' : '#3dff7a');
      ctx.shadowColor = col; ctx.shadowBlur = 12;
      ctx.fillStyle = 'rgba(10,10,36,0.9)';
      ctx.beginPath(); ctx.arc(0, 0, 13, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = col; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(0, 0, 13, 0, Math.PI * 2); ctx.stroke();
      ctx.fillStyle = col;
      ctx.font = 'bold 15px monospace';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(p.type, 0, 1);
      ctx.restore();
    }
  }

  function drawTexts() {
    ctx.save();
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.font = 'bold 16px monospace';
    for (var i = 0; i < texts.length; i++) {
      var t = texts[i];
      ctx.globalAlpha = clamp(t.life, 0, 1);
      ctx.fillStyle = t.color;
      ctx.fillText(t.str, t.x, t.y);
    }
    ctx.restore();
    ctx.globalAlpha = 1;
  }

  function drawHUD() {
    ctx.save();
    ctx.textBaseline = 'top';
    ctx.font = 'bold 18px monospace';
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'left';
    ctx.fillText('分数 ' + score, 16, 14);
    ctx.fillStyle = '#8b93b8';
    ctx.font = '14px monospace';
    ctx.fillText('最高 ' + hiScore, 16, 38);
    ctx.font = 'bold 18px monospace';
    ctx.fillStyle = '#7df9ff';
    ctx.textAlign = 'center';
    ctx.fillText('第 ' + level + ' / 5 关', W / 2, 14);
    // lives as small ships
    ctx.textAlign = 'right';
    ctx.fillStyle = '#ff5d73';
    var lx = W - 16;
    for (var i = 0; i < lives; i++) {
      ctx.beginPath();
      ctx.moveTo(lx, 18); ctx.lineTo(lx + 6, 32); ctx.lineTo(lx - 6, 32);
      ctx.closePath(); ctx.fill();
      lx -= 22;
    }
    ctx.fillStyle = '#7df9ff';
    ctx.font = '14px monospace';
    if (shield > 0) ctx.fillText('护盾 ×' + shield, W - 16, 40);
    if (combo >= 5) {
      ctx.fillStyle = '#ffd319';
      ctx.font = 'bold 16px monospace';
      ctx.textAlign = 'left';
      ctx.fillText('连击 ×' + combo, 16, 62);
    }
    ctx.restore();
    // Boss bar
    if (boss && bossActive) {
      ctx.save();
      var bw = 420, bx = (W - bw) / 2, by = H - 34;
      ctx.fillStyle = 'rgba(255,255,255,0.15)';
      rr(bx, by, bw, 14, 7); ctx.fill();
      ctx.fillStyle = '#ff2e63';
      rr(bx, by, bw * clamp(boss.hp / boss.maxHp, 0, 1), 14, 7); ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 13px monospace';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('虚空母舰', W / 2, by + 7);
      ctx.restore();
    }
    // Wave banner
    if (bannerTimer > 0) {
      ctx.save();
      ctx.globalAlpha = clamp(bannerTimer, 0, 1);
      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 30px monospace';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.shadowColor = '#37e6ff'; ctx.shadowBlur = 16;
      ctx.fillText(bannerText, W / 2, H / 2 - 120);
      ctx.restore();
    }
  }

  /* ---------------- Screens ---------------- */
  function drawMenu() {
    ctx.save();
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.shadowColor = '#ff4fd8'; ctx.shadowBlur = 30;
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 64px monospace';
    ctx.fillText('NEON VOID', W / 2, H / 2 - 130);
    ctx.shadowColor = '#37e6ff'; ctx.shadowBlur = 18;
    ctx.fillStyle = '#7df9ff';
    ctx.font = 'bold 26px monospace';
    ctx.fillText('霓 虹 虚 空', W / 2, H / 2 - 84);
    ctx.shadowBlur = 0;
    ctx.fillStyle = '#c9cede';
    ctx.font = '17px monospace';
    ctx.fillText('驾驶最后一艘战机，穿过 5 关敌潮，摧毁虚空母舰。', W / 2, H / 2 - 30);
    ctx.fillText('每过一关可三选一强化你的战机。', W / 2, H / 2 - 2);
    ctx.fillStyle = '#8b93b8';
    ctx.font = '15px monospace';
    ctx.fillText('移动：WASD / 方向键 / 拖动屏幕　　自动开火', W / 2, H / 2 + 38);
    ctx.fillText('P 暂停　　M 静音　　1/2/3 选择升级', W / 2, H / 2 + 62);
    if (hiScore > 0) {
      ctx.fillStyle = '#ffd319';
      ctx.font = 'bold 18px monospace';
      ctx.fillText('最高分 ' + hiScore, W / 2, H / 2 + 96);
    }
    // start button (pulsing)
    var pw = 240, ph = 56, px = (W - pw) / 2, py = H / 2 + 122;
    var pulse = 0.75 + Math.sin(elapsed * 4) * 0.25;
    ctx.globalAlpha = pulse;
    ctx.fillStyle = '#19d3ff';
    ctx.shadowColor = '#19d3ff'; ctx.shadowBlur = 22;
    rr(px, py, pw, ph, 12); ctx.fill();
    ctx.globalAlpha = 1;
    ctx.shadowBlur = 0;
    ctx.fillStyle = '#04121a';
    ctx.font = 'bold 22px monospace';
    ctx.fillText('开始游戏', W / 2, py + ph / 2 + 1);
    ctx.restore();
  }

  function drawUpgrade() {
    ctx.save();
    ctx.fillStyle = 'rgba(4,6,20,0.72)';
    ctx.fillRect(0, 0, W, H);
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 30px monospace';
    ctx.shadowColor = '#ffd319'; ctx.shadowBlur = 14;
    ctx.fillText('选择一项强化', W / 2, H / 2 - 130);
    ctx.shadowBlur = 0;
    var cw = 240, ch = 170, gap = 30;
    var total = cw * 3 + gap * 2;
    var x0 = (W - total) / 2, y0 = H / 2 - 60;
    for (var i = 0; i < 3; i++) {
      var u = upgradeChoices[i];
      var cx = x0 + i * (cw + gap);
      ctx.fillStyle = 'rgba(20,28,64,0.95)';
      ctx.strokeStyle = '#37e6ff'; ctx.lineWidth = 2;
      ctx.shadowColor = '#37e6ff'; ctx.shadowBlur = 10;
      rr(cx, y0, cw, ch, 14); ctx.fill(); ctx.stroke();
      ctx.shadowBlur = 0;
      ctx.fillStyle = '#ffd319';
      ctx.font = 'bold 40px monospace';
      ctx.fillText(u.icon, cx + cw / 2, y0 + 48);
      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 20px monospace';
      ctx.fillText(u.name, cx + cw / 2, y0 + 96);
      ctx.fillStyle = '#c9cede';
      ctx.font = '15px monospace';
      ctx.fillText(u.desc, cx + cw / 2, y0 + 128);
      ctx.fillStyle = '#8b93b8';
      ctx.font = '13px monospace';
      ctx.fillText('按 ' + (i + 1) + ' 或点击选择', cx + cw / 2, y0 + 152);
    }
    ctx.restore();
  }

  function drawPaused() {
    ctx.save();
    ctx.fillStyle = 'rgba(4,6,20,0.7)';
    ctx.fillRect(0, 0, W, H);
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 40px monospace';
    ctx.fillText('已暂停', W / 2, H / 2 - 20);
    ctx.fillStyle = '#8b93b8';
    ctx.font = '16px monospace';
    ctx.fillText('按 P 继续', W / 2, H / 2 + 24);
    ctx.restore();
  }

  function drawGameOver() {
    ctx.save();
    ctx.fillStyle = 'rgba(10,4,12,0.78)';
    ctx.fillRect(0, 0, W, H);
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillStyle = '#ff5d73';
    ctx.font = 'bold 48px monospace';
    ctx.shadowColor = '#ff2e63'; ctx.shadowBlur = 22;
    ctx.fillText('战机被摧毁', W / 2, H / 2 - 80);
    ctx.shadowBlur = 0;
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 26px monospace';
    ctx.fillText('得分 ' + score, W / 2, H / 2 - 16);
    ctx.fillStyle = '#ffd319';
    ctx.font = '18px monospace';
    ctx.fillText('最高分 ' + hiScore, W / 2, H / 2 + 20);
    ctx.fillStyle = '#8b93b8';
    ctx.font = '16px monospace';
    ctx.fillText('按 Enter 或点击重新开始', W / 2, H / 2 + 66);
    ctx.restore();
  }

  function drawVictory() {
    ctx.save();
    ctx.fillStyle = 'rgba(4,12,8,0.72)';
    ctx.fillRect(0, 0, W, H);
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillStyle = '#ffd319';
    ctx.font = 'bold 46px monospace';
    ctx.shadowColor = '#ffd319'; ctx.shadowBlur = 24;
    ctx.fillText('虚空已被净化！', W / 2, H / 2 - 80);
    ctx.shadowBlur = 0;
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 26px monospace';
    ctx.fillText('最终得分 ' + score, W / 2, H / 2 - 16);
    ctx.fillStyle = '#7df9ff';
    ctx.font = '18px monospace';
    ctx.fillText('你通关了 NEON VOID', W / 2, H / 2 + 20);
    ctx.fillStyle = '#8b93b8';
    ctx.font = '16px monospace';
    ctx.fillText('按 Enter 或点击再玩一次', W / 2, H / 2 + 66);
    ctx.restore();
  }

  function render() {
    ctx.save();
    if (shake > 0) ctx.translate(rand(-shake, shake) * 0.5, rand(-shake, shake) * 0.5);
    drawBackground();
    if (state === 'menu') {
      // idle demo starfield drift only
      drawMenu();
    } else {
      drawPowerups();
      for (var i = 0; i < enemies.length; i++) drawEnemy(enemies[i]);
      drawBoss();
      drawBullets();
      drawPlayer();
      drawParticles();
      drawTexts();
      drawHUD();
      if (state === 'upgrade') drawUpgrade();
      else if (state === 'paused') drawPaused();
      else if (state === 'gameover') drawGameOver();
      else if (state === 'victory') drawVictory();
    }
    ctx.restore();
    if (flash > 0) {
      ctx.fillStyle = 'rgba(255,255,255,' + clamp(flash, 0, 0.5) + ')';
      ctx.fillRect(0, 0, W, H);
    }
  }

  /* ---------------- Main loop ---------------- */
  function frame(t) {
    var now = t || 0;
    var dt = lastTime ? Math.min((now - lastTime) / 1000, 0.033) : 0.016;
    lastTime = now;
    if (state !== 'paused') update(dt);
    render();
    rafId = requestAnimationFrame(frame);
  }

  function initStars() {
    stars = [];
    for (var i = 0; i < 110; i++) {
      var layer = Math.random();
      stars.push({
        x: rand(0, W), y: rand(0, H),
        speed: layer < 0.5 ? 24 : (layer < 0.85 ? 60 : 120),
        size: layer < 0.5 ? 1 : (layer < 0.85 ? 2 : 3),
        a: rand(0.3, 1)
      });
    }
  }

  function init() {
    loadHiScore();
    initStars();
    player = newPlayer();
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    canvas.addEventListener('touchstart', function (e) { if (e.preventDefault) e.preventDefault(); }, { passive: false });
    if (btnPause) btnPause.addEventListener('click', function () { ensureAudio(); togglePause(); });
    if (btnMute) btnMute.addEventListener('click', function () { ensureAudio(); setMuted(musicOn); });
    document.addEventListener('visibilitychange', function () {
      if (document.hidden && state === 'playing') togglePause();
    });
    rafId = requestAnimationFrame(frame);
  }

  // Test/debug handle (harmless in production play).
  window.__game = {
    get state() { return state; },
    get score() { return score; },
    get level() { return level; },
    get lives() { return lives; },
    get enemies() { return enemies; },
    get boss() { return boss; },
    get upgradeChoices() { return upgradeChoices; },
    get player() { return player; },
    start: startGame,
    update: update,
    render: render,
    chooseUpgrade: chooseUpgrade,
    damagePlayer: damagePlayer,
    debug: {
      clearEnemies: function () { enemies.length = 0; spawnQueue.length = 0; },
      hurtBoss: function (n) { if (boss) { boss.hp -= n; } },
      setLevel: function (n) { startLevel(n); },
      spawn: function (type) { spawnEnemy(type); },
      powerup: function (t) { applyPowerup(t); }
    }
  };

  init();
})();
