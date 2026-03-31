// Matter.js Module Aliases
const { Engine, Render, Runner, World, Bodies, Body, Events, Composite, Vector } = Matter;

// ─── Device detection ────────────────────────────────────────────────────────
const isTouchDevice = () => (('ontouchstart' in window) || (navigator.maxTouchPoints > 0));

// Game State
let gameState = {
  score: 0,
  lives: 5,
  combo: 1,
  isPlaying: false,
  spawnRate: 1000,
  baseGravityY: 0.8,
  invertedControls: false,
  windActive: false,
  eventTimer: null,
  spawnTimer: null
};

let highScore = localStorage.getItem('chaosCatcherHighScore') || 0;

// Texture Cache for Emojis
const textureCache = {};
function getEmojiTexture(emoji, size) {
  if (textureCache[emoji]) return textureCache[emoji];
  const c = document.createElement('canvas');
  c.width = size * 2.5;
  c.height = size * 2.5;
  const ctx = c.getContext('2d');
  ctx.font = `${size * 1.8}px 'Segoe UI Emoji', Arial`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(emoji, c.width / 2, c.height / 2 + (size * 0.15));
  textureCache[emoji] = c.toDataURL();
  return textureCache[emoji];
}

const ITEMS = {
  grape:   { shape: 'circle', r: 18, emoji: '🍇', pts: 10,  type: 'good',    weight: 45 },
  feather: { shape: 'rect',   w: 30, h: 30, emoji: '🦚', pts: 25,  type: 'good',    weight: 15 },
  gem:     { shape: 'circle', r: 20, emoji: '💎', pts: 50,  type: 'good',    weight: 5  },
  ball:    { shape: 'circle', r: 16, emoji: '⚽', pts: 0,   type: 'neutral', weight: 10, bounce: 0.9 },
  leaf:    { shape: 'rect',   w: 25, h: 25, emoji: '🍂', pts: 0,   type: 'neutral', weight: 10, float: 0.08 },
  rock:    { shape: 'circle', r: 18, emoji: '🪨', pts: -15, type: 'bad',     weight: 8,  dense: true },
  bomb:    { shape: 'circle', r: 22, emoji: '💣', pts: -30, type: 'bad',     weight: 4,  bomb: true  },
  fire:    { shape: 'circle', r: 20, emoji: '🔥', pts: 0,   type: 'bad',     weight: 3,  infect: true}
};

const lootTable = [];
for (const [key, val] of Object.entries(ITEMS)) {
  for (let i = 0; i < val.weight; i++) lootTable.push(val);
}

const engine = Engine.create();
const world  = engine.world;
engine.gravity.y = gameState.baseGravityY;

const container = document.getElementById('game-container');

// Read dimensions after the browser has laid out the page
function getContainerSize() {
  return {
    w: container.offsetWidth  || window.innerWidth,
    h: container.offsetHeight || window.innerHeight
  };
}

let { w: width, h: height } = getContainerSize();

const render = Render.create({
  element: container,
  engine: engine,
  options: {
    width: width,
    height: height,
    wireframes: false,
    background: 'transparent',
    pixelRatio: Math.min(window.devicePixelRatio || 1, 2), // cap at 2× for perf on mobile
    hasBounds: false
  }
});

// Make the injected canvas fill the container without distortion
const cv = render.canvas;
cv.style.position = 'absolute';
cv.style.top      = '0';
cv.style.left     = '0';
cv.style.width    = width  + 'px';
cv.style.height   = height + 'px';
cv.style.zIndex   = '1';
cv.style.display  = 'block';

Events.on(render, 'beforeRender', function () {
  const ctx = render.context;
  ctx.shadowColor   = 'rgba(0,0,0,0.3)';
  ctx.shadowBlur    = 10;
  ctx.shadowOffsetY = 5;
});

Render.run(render);
const runner = Runner.create();
Runner.run(runner, engine);

let walls = [];
let catcher;
let targetCatcherX = width / 2;

// ─── Mobile catcher speed (button hold) ──────────────────────────────────────
let mobileDir = 0; // -1 left, 0 none, +1 right
const MOBILE_SPEED = 8; // px per frame

function getEl(id) { return document.getElementById(id); }

// ─── UI update ───────────────────────────────────────────────────────────────
function updateUI() {
  getEl('score-display').innerText = gameState.score;
  const comboEl = getEl('combo-display');
  comboEl.innerText = `x${gameState.combo}`;
  comboEl.parentElement.classList.add('active');
  setTimeout(() => comboEl.parentElement.classList.remove('active'), 100);

  for (let i = 0; i < 5; i++) {
    let icon = getEl(`life-${i}`);
    if (icon) {
      if (i < gameState.lives) icon.classList.remove('lost');
      else icon.classList.add('lost');
    }
  }
}

// ─── Catcher Y: stay above mobile controls ───────────────────────────────────
// Button zone: ~90px buttons + 16px bottom padding + safe-area = ~120–160px
// We use a generous offset so catcher is always visible above arrow buttons.
function getCatcherBottomOffset() {
  // On very short screens (landscape), use a smaller offset
  if (height < 400) return 90;
  return 160;
}
const FLOOR_Y_OFFSET = 50; // px below the catcher centre

// ─── Arena setup ─────────────────────────────────────────────────────────────
function createArena() {
  Composite.clear(world);
  Engine.clear(engine);

  const CATCHER_BOTTOM_OFFSET = getCatcherBottomOffset();
  const catcherWidth = Math.max(110, Math.min(150, width * 0.32));
  const catcherY     = height - CATCHER_BOTTOM_OFFSET;
  const floorY       = catcherY + FLOOR_Y_OFFSET; // just beneath the catcher

  const wallOptions = { isStatic: true, render: { visible: false } };
  walls = [
    // floor sensor — below the catcher so items must reach the catcher first
    Bodies.rectangle(width / 2, floorY + 50, width * 2, 100,
      { ...wallOptions, isBottom: true, isSensor: true }),
    // side walls
    Bodies.rectangle(-25, height / 2, 50, height * 2, wallOptions),
    Bodies.rectangle(width + 25, height / 2, 50, height * 2, wallOptions)
  ];

  catcher = Bodies.rectangle(width / 2, catcherY, catcherWidth, 28, {
    isStatic: true,
    friction: 1,
    render: {
      fillStyle: '#8e44ad',    // vivid purple — visible on any background
      strokeStyle: '#ffffff',  // white border for extra pop
      lineWidth: 4
    },
    isCatcher: true,
    chamfer: { radius: 13 }
  });

  walls.push(catcher);
  World.add(world, walls);
}

// ─── Item spawning ────────────────────────────────────────────────────────────
function spawnItem() {
  if (!gameState.isPlaying) return;

  const conf      = lootTable[Math.floor(Math.random() * lootTable.length)];
  const x         = Math.max(40, Math.min(width - 40, Math.random() * width));
  const baseSize  = conf.r || conf.w || 20;
  const textureData = getEmojiTexture(conf.emoji, baseSize);

  let itemOptions = {
    restitution: conf.bounce || 0.3,
    frictionAir: conf.float  || 0.01,
    density:     conf.dense  ? 0.08 : 0.001,
    render: { sprite: { texture: textureData, xScale: 1, yScale: 1 } },
    isItem: true,
    itemConfig: conf
  };

  let body;
  if (conf.shape === 'circle') body = Bodies.circle(x, -30, conf.r, itemOptions);
  else if (conf.shape === 'rect') body = Bodies.rectangle(x, -30, conf.w, conf.h, itemOptions);
  else if (conf.shape === 'poly') body = Bodies.polygon(x, -30, conf.sides, conf.r, itemOptions);

  Body.setAngularVelocity(body, (Math.random() - 0.5) * 0.1);
  World.add(world, body);

  gameState.spawnRate = Math.max(300, gameState.spawnRate - 10);
  gameState.spawnTimer = setTimeout(spawnItem, gameState.spawnRate);
}

// ─── Input: pointer (mouse + stylus + touch-via-pointer-events) ──────────────
container.addEventListener('pointermove', function (e) {
  if (!gameState.isPlaying) return;
  const rect = container.getBoundingClientRect();
  let mx = e.clientX - rect.left;

  if (gameState.invertedControls) {
    let centerDist = mx - (width / 2);
    mx = (width / 2) - centerDist;
  }
  targetCatcherX = mx;
});

// Touch move: identical logic, keeps the catcher tracking the finger
container.addEventListener('touchmove', function (e) {
  if (!gameState.isPlaying) return;
  e.preventDefault(); // prevent page scroll
  const touch = e.touches[0];
  const rect  = container.getBoundingClientRect();
  let mx      = touch.clientX - rect.left;

  if (gameState.invertedControls) {
    let centerDist = mx - (width / 2);
    mx = (width / 2) - centerDist;
  }
  targetCatcherX = mx;
}, { passive: false });

// ─── Mobile button controls (left / right arrows) ────────────────────────────
function setupMobileControls() {
  const mobileControls = getEl('mobile-controls');
  const btnLeft  = getEl('btn-left');
  const btnRight = getEl('btn-right');

  // Always show controls — useful on both touch AND desktop (arrow keys still work)
  mobileControls.classList.add('visible');

  function startMove(dir) {
    return function (e) {
      e.preventDefault();
      mobileDir = dir;
      (dir === -1 ? btnLeft : btnRight).classList.add('pressed');
    };
  }
  function stopMove(btn) {
    return function (e) {
      e.preventDefault();
      mobileDir = 0;
      btn.classList.remove('pressed');
    };
  }

  // Touch events for left button
  btnLeft.addEventListener('touchstart',  startMove(-1), { passive: false });
  btnLeft.addEventListener('touchend',    stopMove(btnLeft),  { passive: false });
  btnLeft.addEventListener('touchcancel', stopMove(btnLeft),  { passive: false });

  // Touch events for right button
  btnRight.addEventListener('touchstart',  startMove(1), { passive: false });
  btnRight.addEventListener('touchend',    stopMove(btnRight),  { passive: false });
  btnRight.addEventListener('touchcancel', stopMove(btnRight),  { passive: false });

  // Also support pointer events for hybrid devices
  btnLeft.addEventListener('pointerdown',  startMove(-1));
  btnLeft.addEventListener('pointerup',    stopMove(btnLeft));
  btnRight.addEventListener('pointerdown', startMove(1));
  btnRight.addEventListener('pointerup',   stopMove(btnRight));
}

// ─── Physics update loop ──────────────────────────────────────────────────────
Events.on(engine, 'beforeUpdate', function () {
  if (catcher && gameState.isPlaying) {
    const CATCHER_BOTTOM_OFFSET = getCatcherBottomOffset();
    // Apply mobile button direction to targetX
    const halfCatcher = (catcher.bounds.max.x - catcher.bounds.min.x) / 2 + 5;
    if (mobileDir !== 0) {
      let step = MOBILE_SPEED * (gameState.invertedControls ? -mobileDir : mobileDir);
      targetCatcherX = Math.max(halfCatcher, Math.min(width - halfCatcher, targetCatcherX + step));
    }

    let diff  = targetCatcherX - catcher.position.x;
    let newX  = catcher.position.x + (diff * 0.3);
    newX      = Math.max(halfCatcher, Math.min(width - halfCatcher, newX));
    Body.setPosition(catcher, { x: newX, y: height - CATCHER_BOTTOM_OFFSET });
  }
});

// ─── Collision handling ───────────────────────────────────────────────────────
Events.on(engine, 'collisionStart', function (event) {
  if (!gameState.isPlaying) return;
  for (let i = 0; i < event.pairs.length; i++) {
    const { bodyA, bodyB } = event.pairs[i];
    const playerHit = bodyA.isCatcher ? bodyA : (bodyB.isCatcher ? bodyB : null);
    const bottomHit = bodyA.isBottom  ? bodyA : (bodyB.isBottom  ? bodyB : null);
    const item      = bodyA.isItem    ? bodyA : (bodyB.isItem    ? bodyB : null);

    if (item && playerHit) handleCatch(item);
    else if (item && bottomHit) handleDrop(item);
  }
});

function handleCatch(item) {
  const cfg = item.itemConfig;
  World.remove(world, item);

  if (cfg.type === 'good') {
    gameState.score += Math.floor(cfg.pts * gameState.combo);
    gameState.combo++;
    catcher.render.strokeStyle = '#2ecc71';
  } else if (cfg.type === 'bad') {
    if (cfg.bomb) {
      triggerShake('shake-extreme');
      gameOver('YOU CAUGHT A BOMB! INSTANT DEATH💀');
      return;
    }
    gameState.score = Math.max(0, gameState.score + cfg.pts);
    gameState.combo = 1;
    catcher.render.fillStyle  = '#e74c3c';
    catcher.render.strokeStyle = '#ffffff';
    if (cfg.infect) triggerInvert();
  }

  setTimeout(() => { if (catcher) { catcher.render.strokeStyle = '#ffffff'; catcher.render.fillStyle = '#8e44ad'; } }, 200);
  updateUI();
}

function handleDrop(item) {
  const cfg = item.itemConfig;
  World.remove(world, item);

  if (cfg.type === 'good') {
    gameState.lives--;
    gameState.combo = 1;
    updateUI();
    triggerShake('shake-med');
    if (gameState.lives <= 0) gameOver('You missed too many items!');
  }
}

// ─── Chaos events ─────────────────────────────────────────────────────────────
function triggerEventLoop() {
  if (!gameState.isPlaying) return;
  const events = ['wind', 'storm', 'fog', 'gravity'];
  const ev     = events[Math.floor(Math.random() * events.length)];
  fireChaosEvent(ev);
  gameState.eventTimer = setTimeout(triggerEventLoop, 8000 + (Math.random() * 6000));
}

function fireChaosEvent(type) {
  showBanner('EVENT: ' + type.toUpperCase(), 'event-danger');

  if (type === 'wind') {
    engine.gravity.x = Math.random() > 0.5 ? 0.3 : -0.3;
    getEl('weather-layer').classList.remove('hidden');
    setTimeout(() => {
      engine.gravity.x = 0;
      getEl('weather-layer').classList.add('hidden');
    }, 4000);
  } else if (type === 'storm') {
    showBanner('STORM! FAST FALL', 'event-storm');
    engine.gravity.y = 2.0;
    setTimeout(() => engine.gravity.y = gameState.baseGravityY, 3000);
  } else if (type === 'fog') {
    getEl('fog-overlay').classList.remove('hidden');
    setTimeout(() => getEl('fog-overlay').classList.add('hidden'), 5000);
  } else if (type === 'gravity') {
    engine.gravity.y = 0.2;
    showBanner('LOW GRAVITY', 'event-positive');
    setTimeout(() => engine.gravity.y = gameState.baseGravityY, 4000);
  }
}

function triggerInvert() {
  gameState.invertedControls = true;
  showBanner('CONTROLS INVERTED!', 'event-danger');
  catcher.render.fillStyle  = '#ff7675';
  catcher.render.strokeStyle = '#fff';
  setTimeout(() => {
    gameState.invertedControls = false;
    catcher.render.fillStyle  = '#8e44ad';
    catcher.render.strokeStyle = '#ffffff';
  }, 2500);
}

function showBanner(text, cssClass) {
  const banner = getEl('event-banner');
  getEl('event-text').innerText = text;
  banner.className = cssClass;
  setTimeout(() => banner.classList.add('hidden'), 2000);
}

function triggerShake(type) {
  container.classList.remove(type);
  void container.offsetWidth;
  container.classList.add(type);
}

// ─── Game over ────────────────────────────────────────────────────────────────
function gameOver(reason) {
  gameState.isPlaying = false;
  clearTimeout(gameState.spawnTimer);
  clearTimeout(gameState.eventTimer);

  if (gameState.score > highScore) {
    highScore = gameState.score;
    localStorage.setItem('chaosCatcherHighScore', highScore);
  }

  getEl('gameover-reason').innerText    = reason;
  getEl('final-score').innerText        = gameState.score;
  getEl('highscore-display').innerText  = highScore;

  getEl('gameover-overlay').classList.remove('hidden');
  getEl('fog-overlay').classList.add('hidden');
  getEl('weather-layer').classList.add('hidden');
  engine.gravity.x = 0;
  engine.gravity.y = gameState.baseGravityY;

  mobileDir = 0;
}

// ─── Start / restart ──────────────────────────────────────────────────────────
function startGame() {
  handleResize(); // Force calculate exact current dimensions before setup

  gameState = {
    score: 0, lives: 5, combo: 1, isPlaying: true,
    spawnRate: 1000, baseGravityY: 0.8,
    invertedControls: false, windActive: false,
    eventTimer: null, spawnTimer: null
  };
  mobileDir = 0;

  getEl('dashboard-overlay').classList.add('hidden');
  getEl('gameover-overlay').classList.add('hidden');
  getEl('highscore-display').innerText = highScore;

  const livesContainer = getEl('lives-container');
  livesContainer.innerHTML = '';
  for (let i = 0; i < 5; i++) {
    let div = document.createElement('div');
    div.className = 'life-icon';
    div.id        = `life-${i}`;
    livesContainer.appendChild(div);
  }

  createArena();
  updateUI();

  engine.gravity.x = 0;
  engine.gravity.y = gameState.baseGravityY;

  // Show touch hint briefly on touch devices
  if (isTouchDevice()) {
    const hint = getEl('touch-hint');
    hint.classList.remove('visible');
    void hint.offsetWidth; // force reflow to restart animation
    hint.classList.add('visible');
    setTimeout(() => hint.classList.remove('visible'), 3600);
  }

  setTimeout(() => {
    gameState.spawnTimer = setTimeout(spawnItem, gameState.spawnRate);
    gameState.eventTimer = setTimeout(triggerEventLoop, 8000);
  }, 1000);
}

getEl('start-btn').onclick   = startGame;
getEl('restart-btn').onclick = startGame;

// ─── Resize handler (handles orientation change too) ─────────────────────────
function handleResize() {
  const sz = getContainerSize();
  width  = sz.w;
  height = sz.h;

  const CATCHER_BOTTOM_OFFSET = getCatcherBottomOffset();

  // Update canvas pixel dimensions to match new layout size
  render.canvas.width    = width  * (render.options.pixelRatio || 1);
  render.canvas.height   = height * (render.options.pixelRatio || 1);
  render.canvas.style.width  = width  + 'px';
  render.canvas.style.height = height + 'px';
  render.options.width   = width;
  render.options.height  = height;

  // Reposition floor sensor just beneath catcher
  const newFloorY = (height - CATCHER_BOTTOM_OFFSET) + FLOOR_Y_OFFSET + 50;
  let floor = walls.find(w => w.isBottom);
  if (floor) Body.setPosition(floor, { x: width / 2, y: newFloorY });

  // Reposition side walls
  let leftWall  = walls.find((w, i) => i === 1);
  let rightWall = walls.find((w, i) => i === 2);
  if (leftWall)  Body.setPosition(leftWall,  { x: -25, y: height / 2 });
  if (rightWall) Body.setPosition(rightWall, { x: width + 25, y: height / 2 });

  // Keep catcher visible and above the arrow buttons
  if (catcher) {
    let cx = Math.max(55, Math.min(width - 55, catcher.position.x));
    Body.setPosition(catcher, { x: cx, y: height - CATCHER_BOTTOM_OFFSET });
    targetCatcherX = cx;
  }

  // Re-calibrate targetCatcherX to stay in bounds
  targetCatcherX = Math.max(55, Math.min(width - 55, targetCatcherX));
}

window.addEventListener('resize', handleResize);
// orientationchange fires before resize completes on iOS, add a small delay
window.addEventListener('orientationchange', () => setTimeout(handleResize, 150));

// ─── Keyboard controls (desktop) ─────────────────────────────────────────────
const keysDown = {};
window.addEventListener('keydown', e => {
  keysDown[e.key] = true;
  if (e.key === 'ArrowLeft' || e.key === 'a' || e.key === 'A') mobileDir = -1;
  if (e.key === 'ArrowRight'|| e.key === 'd' || e.key === 'D') mobileDir = 1;
});
window.addEventListener('keyup', e => {
  delete keysDown[e.key];
  if (
    (e.key === 'ArrowLeft'  || e.key === 'a' || e.key === 'A') && mobileDir === -1 ||
    (e.key === 'ArrowRight' || e.key === 'd' || e.key === 'D') && mobileDir === 1
  ) mobileDir = 0;
});

// ─── Init ─────────────────────────────────────────────────────────────────────
setupMobileControls();
getEl('highscore-display').innerText = highScore;
