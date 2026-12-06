/* NEON VOID headless self-test (Node, no browser needed).
 * Stubs DOM / canvas / audio, loads game.js, then drives update()/render()
 * through a full playthrough: menu -> start -> shoot/kill -> clear levels ->
 * upgrade draft -> boss fight -> victory, plus game-over -> restart, pause,
 * power-ups and render passes in every state.
 * Exit code 0 = all pass.
 */
'use strict';
const fs = require('fs');
const vm = require('vm');
const path = require('path');

let failures = 0;
function ok(cond, name) {
  if (cond) console.log('  PASS  ' + name);
  else { failures++; console.log('  FAIL  ' + name); }
}
function run(name, fn) {
  console.log('\n[ ' + name + ' ]');
  try { fn(); } catch (e) { failures++; console.log('  FAIL  (threw) ' + e.stack.split('\n').slice(0, 3).join(' | ')); }
}

/* ---------- Stubs ---------- */
const listeners = {};
function makeCtx() {
  return new Proxy({}, {
    get(t, p) {
      if (p === 'measureText') return () => ({ width: 10 });
      if (p === 'createLinearGradient') return () => ({ addColorStop() {} });
      if (p === 'getImageData') return () => ({ data: [] });
      if (typeof p === 'string') return function () {};
      return undefined;
    },
    set() { return true; }
  });
}
function makeEl(kind) {
  const el = {
    style: {},
    width: 960, height: 640,
    textContent: '',
    addEventListener(evt, fn) { (listeners[kind + ':' + evt] = listeners[kind + ':' + evt] || []).push(fn); },
    getContext: () => makeCtx(),
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 960, height: 640 }),
    setPointerCapture() {}
  };
  return el;
}
const canvasEl = makeEl('canvas');
const pauseBtn = makeEl('pause');
const muteBtn = makeEl('mute');

const sandbox = {
  console,
  setInterval, clearInterval, setTimeout, clearTimeout,
  performance: { now: () => Date.now() },
  requestAnimationFrame: () => 1,
  cancelAnimationFrame: () => {},
  localStorage: {
    _d: {},
    getItem(k) { return this._d[k] || null; },
    setItem(k, v) { this._d[k] = String(v); }
  },
  document: {
    hidden: false,
    getElementById(id) {
      if (id === 'game') return canvasEl;
      if (id === 'btnPause') return pauseBtn;
      if (id === 'btnMute') return muteBtn;
      return makeEl(id);
    },
    addEventListener(evt, fn) { (listeners['doc:' + evt] = listeners['doc:' + evt] || []).push(fn); },
    createElement: () => makeEl('created')
  }
};
sandbox.window = sandbox;
sandbox.window.addEventListener = (evt, fn) => { (listeners['win:' + evt] = listeners['win:' + evt] || []).push(fn); };

vm.createContext(sandbox);
const code = fs.readFileSync(path.join(__dirname, 'game.js'), 'utf8');

run('load', () => {
  vm.runInContext(code, sandbox);
  ok(sandbox.__game, 'game exposes window.__game');
  ok(sandbox.__game.state === 'menu', 'initial state is menu');
});

const G = sandbox.__game;
const DT = 1 / 60;
function frames(n) { for (let i = 0; i < n; i++) { G.update(DT); G.render(); } }
function key(code) {
  (listeners['win:keydown'] || []).forEach(fn => fn({ code, preventDefault() {} }));
}

run('start game + first 10 seconds', () => {
  G.start();
  ok(G.state === 'playing', 'state playing after start');
  ok(G.level === 1, 'level 1');
  ok(G.lives === 3, '3 lives');
  frames(600);
  ok(G.state === 'playing', 'still playing after 10s');
  ok(G.score >= 0, 'score is a number');
});

run('shooting kills an enemy', () => {
  const before = G.score;
  G.debug.spawn('drifter');
  const e = G.enemies[G.enemies.length - 1];
  e.speed = 0;
  // Re-park the enemy in the bullet lane before every frame: the drifter's
  // sine wobble is relative to baseX, so pin baseX to the player's x.
  for (let i = 0; i < 60; i++) {
    if (!G.enemies.includes(e)) break;
    e.x = G.player.x; e.baseX = G.player.x; e.y = G.player.y - 120;
    G.update(DT); G.render();
  }
  ok(G.score > before, 'score increased after kill (was ' + before + ', now ' + G.score + ')');
  ok(!G.enemies.includes(e), 'enemy removed after death');
});

run('power-ups', () => {
  const l0 = G.lives;
  G.debug.powerup('H');
  ok(G.lives === Math.min(5, l0 + 1), 'repair power-up adds a life');
  G.debug.powerup('S');
  ok(true, 'shield power-up applied without error');
});

run('clear all waves of level 1 -> upgrade draft', () => {
  let guard = 0;
  while (G.state === 'playing' && guard++ < 40) {
    G.debug.clearEnemies();
    frames(150); // 2.5s: wave pause (1.2s) + next wave spawn
  }
  ok(G.state === 'upgrade', 'reached upgrade state (guard=' + guard + ')');
  ok(G.upgradeChoices && G.upgradeChoices.length === 3, '3 upgrade choices offered');
});

run('choose upgrade -> level 2', () => {
  G.chooseUpgrade(1);
  ok(G.state === 'playing', 'back to playing after choosing');
  ok(G.level === 2, 'advanced to level 2');
  frames(120);
  ok(G.state === 'playing', 'level 2 runs');
});

run('pause / resume via P key', () => {
  key('KeyP');
  ok(G.state === 'paused', 'paused on P');
  G.render();
  key('KeyP');
  ok(G.state === 'playing', 'resumed on P');
});

run('boss fight -> victory', () => {
  G.debug.setLevel(5);
  frames(150); // boss enters
  ok(G.boss, 'boss spawned');
  ok(G.boss.hp > 0, 'boss has HP');
  G.render();
  G.debug.hurtBoss(999);
  frames(30);
  ok(G.state === 'victory', 'victory after boss kill (state=' + G.state + ')');
  G.render();
});

run('game over -> restart', () => {
  G.start();
  ok(G.state === 'playing' && G.lives === 3, 'fresh run started');
  for (let i = 0; i < 3; i++) { G.player.inv = 0; G.damagePlayer(); }
  ok(G.lives === 0, 'lives exhausted');
  ok(G.state === 'gameover', 'game over state');
  G.render();
  G.start();
  ok(G.state === 'playing' && G.lives === 3 && G.score === 0, 'restart resets cleanly');
});

run('menu render + upgrade keyboard select', () => {
  // drive to upgrade state again quickly via level clear on level 1
  G.debug.clearEnemies();
  let guard = 0;
  while (G.state === 'playing' && guard++ < 40) { G.debug.clearEnemies(); frames(150); }
  ok(G.state === 'upgrade', 'upgrade state reached again');
  G.render();
  key('Digit2');
  ok(G.state === 'playing' && G.level === 2, 'keyboard 2 selects upgrade, level 2 starts');
});

console.log('\n' + (failures === 0 ? 'ALL TESTS PASSED' : failures + ' TEST(S) FAILED'));
process.exit(failures === 0 ? 0 : 1);
