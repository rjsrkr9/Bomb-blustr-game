// ── DOM refs ──────────────────────────────────────────────
const lights       = [1,2,3].map(i => document.getElementById(`light${i}`));
const defuseBtn    = document.getElementById('defuseBtn');
const resetBtn     = document.getElementById('resetBtn');
const statusEl     = document.getElementById('status');
const statusLabel  = document.getElementById('statusLabel');
const timerEl      = document.getElementById('timer');
const bombShell    = document.getElementById('bombShell');
const explosionOv  = document.getElementById('explosionOverlay');
const winOv        = document.getElementById('winOverlay');

// ── State ─────────────────────────────────────────────────
let activeLights  = 3;
let timerInterval = null;
let processing    = false;

// ══════════════════════════════════════════════════════════
//  AUDIO ENGINE  (Web Audio API — no files needed)
// ══════════════════════════════════════════════════════════
let audioCtx = null;

function getCtx() {
  if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  if (audioCtx.state === 'suspended') audioCtx.resume();
  return audioCtx;
}

// ── 1. BACKGROUND HUM ─────────────────────────────────────
// Low electrical drone + filtered noise static, loops forever
let bgNodes = [];

function startBackgroundHum() {
  if (bgNodes.length) return;          // already running
  const ctx = getCtx();
  const t   = ctx.currentTime;

  // Sub-bass drone 40 Hz
  const osc1  = ctx.createOscillator();
  const gain1 = ctx.createGain();
  osc1.type   = 'sine';
  osc1.frequency.setValueAtTime(40, t);
  gain1.gain.setValueAtTime(0, t);
  gain1.gain.linearRampToValueAtTime(0.09, t + 2);
  osc1.connect(gain1); gain1.connect(ctx.destination);
  osc1.start(t);

  // Mid electrical hum 120 Hz
  const osc2  = ctx.createOscillator();
  const gain2 = ctx.createGain();
  osc2.type   = 'sawtooth';
  osc2.frequency.setValueAtTime(120, t);
  gain2.gain.setValueAtTime(0, t);
  gain2.gain.linearRampToValueAtTime(0.025, t + 2);
  osc2.connect(gain2); gain2.connect(ctx.destination);
  osc2.start(t);

  // Band-passed white noise static
  const bufSize = ctx.sampleRate * 3;
  const nBuf    = ctx.createBuffer(1, bufSize, ctx.sampleRate);
  const nData   = nBuf.getChannelData(0);
  for (let i = 0; i < bufSize; i++) nData[i] = Math.random() * 2 - 1;
  const noise   = ctx.createBufferSource();
  noise.buffer  = nBuf; noise.loop = true;
  const nFilt   = ctx.createBiquadFilter();
  nFilt.type    = 'bandpass';
  nFilt.frequency.setValueAtTime(180, t);
  nFilt.Q.setValueAtTime(0.6, t);
  const nGain   = ctx.createGain();
  nGain.gain.setValueAtTime(0, t);
  nGain.gain.linearRampToValueAtTime(0.013, t + 2);
  noise.connect(nFilt); nFilt.connect(nGain); nGain.connect(ctx.destination);
  noise.start(t);

  bgNodes = [
    { node: osc1,  gain: gain1 },
    { node: osc2,  gain: gain2 },
    { node: noise, gain: nGain }
  ];
}

function stopBackgroundHum() {
  if (!bgNodes.length) return;
  const ctx = getCtx();
  bgNodes.forEach(({ node, gain }) => {
    gain.gain.linearRampToValueAtTime(0, ctx.currentTime + 0.5);
    try { node.stop(ctx.currentTime + 0.55); } catch(e) {}
  });
  bgNodes = [];
}

// ── 2. WARNING BEEPS (during 4-second defuse wait) ────────
// Escalating beep pattern + tension buzz underneath
let warnNodes = [];

function startWarningBeeps() {
  stopBackgroundHum();
  const ctx = getCtx();
  const t   = ctx.currentTime;

  // Build beep schedule: slow → rapid
  const schedule = [];
  let cur = t + 0.05;
  for (let i = 0; i < 5; i++)  { schedule.push(cur); cur += 0.38; } // relaxed
  for (let i = 0; i < 10; i++) { schedule.push(cur); cur += 0.19; } // panic

  schedule.forEach((st, idx) => {
    const osc  = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type   = 'square';
    osc.frequency.setValueAtTime(900 + idx * 28, st);
    gain.gain.setValueAtTime(0, st);
    gain.gain.linearRampToValueAtTime(0.16, st + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.001, st + 0.13);
    osc.connect(gain); gain.connect(ctx.destination);
    osc.start(st); osc.stop(st + 0.15);
    warnNodes.push(osc);
  });

  // Tension buzz rising in pitch
  const buzz  = ctx.createOscillator();
  const bGain = ctx.createGain();
  buzz.type   = 'sawtooth';
  buzz.frequency.setValueAtTime(55, t);
  buzz.frequency.linearRampToValueAtTime(80, t + 4);
  bGain.gain.setValueAtTime(0.055, t);
  buzz.connect(bGain); bGain.connect(ctx.destination);
  buzz.start(t); buzz.stop(t + 4.1);
  warnNodes.push(buzz);
}

function stopWarningBeeps() {
  warnNodes.forEach(n => { try { n.stop(); } catch(e) {} });
  warnNodes = [];
}

// ── 3. BLAST SOUND ────────────────────────────────────────
// Noise burst + sub thud + metallic ring-off

function playBlastSound() {
  const ctx = getCtx();
  const t   = ctx.currentTime;

  // Noise explosion
  const bLen  = ctx.sampleRate * 2;
  const bBuf  = ctx.createBuffer(1, bLen, ctx.sampleRate);
  const bData = bBuf.getChannelData(0);
  for (let i = 0; i < bLen; i++) bData[i] = Math.random() * 2 - 1;
  const nSrc  = ctx.createBufferSource();
  nSrc.buffer = bBuf;
  const nLPF  = ctx.createBiquadFilter();
  nLPF.type   = 'lowpass';
  nLPF.frequency.setValueAtTime(900, t);
  nLPF.frequency.exponentialRampToValueAtTime(55, t + 1.6);
  const nG    = ctx.createGain();
  nG.gain.setValueAtTime(1.3, t);
  nG.gain.exponentialRampToValueAtTime(0.001, t + 2.2);
  nSrc.connect(nLPF); nLPF.connect(nG); nG.connect(ctx.destination);
  nSrc.start(t); nSrc.stop(t + 2.3);

  // Sub thud
  const thud  = ctx.createOscillator();
  const tG    = ctx.createGain();
  thud.type   = 'sine';
  thud.frequency.setValueAtTime(110, t);
  thud.frequency.exponentialRampToValueAtTime(18, t + 0.55);
  tG.gain.setValueAtTime(1.0, t);
  tG.gain.exponentialRampToValueAtTime(0.001, t + 0.55);
  thud.connect(tG); tG.connect(ctx.destination);
  thud.start(t); thud.stop(t + 0.6);

  // High metallic ring decay
  const ring  = ctx.createOscillator();
  const rG    = ctx.createGain();
  ring.type   = 'sine';
  ring.frequency.setValueAtTime(2600, t + 0.04);
  rG.gain.setValueAtTime(0, t);
  rG.gain.setValueAtTime(0.28, t + 0.04);
  rG.gain.exponentialRampToValueAtTime(0.001, t + 2.0);
  ring.connect(rG); rG.connect(ctx.destination);
  ring.start(t); ring.stop(t + 2.05);
}

// ── 4. RELIEF / SAVED CHIME ───────────────────────────────
// Ascending C major arpeggio — tension dissolved

function playReliefSound() {
  const ctx   = getCtx();
  const t     = ctx.currentTime;
  const notes = [523.25, 659.25, 783.99, 1046.5]; // C5 E5 G5 C6

  notes.forEach((freq, i) => {
    const st = t + i * 0.14;

    const osc  = ctx.createOscillator();
    const g    = ctx.createGain();
    osc.type   = 'sine';
    osc.frequency.setValueAtTime(freq, st);
    g.gain.setValueAtTime(0, st);
    g.gain.linearRampToValueAtTime(0.22, st + 0.04);
    g.gain.exponentialRampToValueAtTime(0.001, st + 0.75);
    osc.connect(g); g.connect(ctx.destination);
    osc.start(st); osc.stop(st + 0.8);

    // Octave harmonic shimmer
    const osc2 = ctx.createOscillator();
    const g2   = ctx.createGain();
    osc2.type  = 'sine';
    osc2.frequency.setValueAtTime(freq * 2, st);
    g2.gain.setValueAtTime(0, st);
    g2.gain.linearRampToValueAtTime(0.07, st + 0.04);
    g2.gain.exponentialRampToValueAtTime(0.001, st + 0.5);
    osc2.connect(g2); g2.connect(ctx.destination);
    osc2.start(st); osc2.stop(st + 0.55);
  });

  // Resume background hum after chime finishes
  setTimeout(() => startBackgroundHum(), 750);
}

// ══════════════════════════════════════════════════════════
//  UI HELPERS
// ══════════════════════════════════════════════════════════
function setStatus(msg, color = '#8ab0cc') {
  statusEl.textContent = msg;
  statusEl.style.color = color;
}

function setStatusLabel(txt, color = '#00ff88') {
  statusLabel.textContent = txt;
  statusLabel.style.color = color;
}

const pad = n => String(n).padStart(2, '0');

function startTimer() {
  let total = 240;
  clearInterval(timerInterval);
  timerEl.classList.remove('danger');
  timerInterval = setInterval(() => {
    total--;
    timerEl.textContent = `${pad(Math.floor(total/60))}:${pad(total%60)}`;
    if (total <= 60) timerEl.classList.add('danger');
    if (total <= 0)  clearInterval(timerInterval);
  }, 1000);
}

function stopTimer() { clearInterval(timerInterval); }

// ── Spark canvas ──────────────────────────────────────────
(function initSparks() {
  const canvas = document.getElementById('sparks');
  const ctx    = canvas.getContext('2d');
  const sparks = [];

  function resize() {
    canvas.width  = window.innerWidth;
    canvas.height = window.innerHeight;
  }
  resize();
  window.addEventListener('resize', resize);

  function spawnSpark() {
    sparks.push({
      x: Math.random() * canvas.width,
      y: Math.random() * canvas.height,
      vx: (Math.random() - 0.5) * 1.2,
      vy: (Math.random() - 0.5) * 1.2,
      life: 1,
      decay: 0.005 + Math.random() * 0.008,
      size: Math.random() * 2 + 0.5,
      color: Math.random() > 0.5 ? '#00ff88' : '#00aaff'
    });
  }

  function drawSparks() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    for (let i = sparks.length - 1; i >= 0; i--) {
      const s = sparks[i];
      s.x += s.vx; s.y += s.vy; s.life -= s.decay;
      if (s.life <= 0) { sparks.splice(i, 1); continue; }
      ctx.globalAlpha = s.life * 0.4;
      ctx.fillStyle   = s.color;
      ctx.beginPath();
      ctx.arc(s.x, s.y, s.size, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    if (Math.random() < 0.15) spawnSpark();
    requestAnimationFrame(drawSparks);
  }

  for (let i = 0; i < 40; i++) spawnSpark();
  drawSparks();
})();

// ══════════════════════════════════════════════════════════
//  GAME LOGIC
// ══════════════════════════════════════════════════════════
let pool = ['Saved', 'Saved', 'Blast'];

function defusePick() {
  if (pool.length === 0) return 'Game Over';
  const idx    = Math.floor(Math.random() * pool.length);
  const result = pool[idx];
  pool.splice(idx, 1);
  return result;
}

function resetPool() {
  pool = ['Saved', 'Saved', 'Blast'];
}

// Start background hum on first user interaction (browser audio policy)
let humStarted = false;
document.addEventListener('click', () => {
  if (!humStarted) {
    humStarted = true;
    startBackgroundHum();
  }
}, { once: true });

// ── Defuse button ─────────────────────────────────────────
defuseBtn.addEventListener('click', () => {
  if (processing) return;
  processing = true;
  defuseBtn.disabled = true;

  startWarningBeeps();                // ← WARNING SOUND starts

  setStatus('ANALYZING CIRCUITS… ⚡', '#ffaa00');
  setStatusLabel('PROCESSING', '#ffaa00');
  bombShell.classList.add('processing');

  lights.slice(0, activeLights).forEach(l => {
    l.classList.remove('off');
    l.style.background = '';
    l.classList.add('red');
  });

  startTimer();

  setTimeout(() => {
    stopTimer();
    stopWarningBeeps();
    bombShell.classList.remove('processing');

    const result = defusePick();

    if (result === 'Saved')      handleSaved();
    else if (result === 'Blast') handleBlast();
    else {
      setStatus('GAME OVER — RESET TO CONTINUE', '#ff6622');
      setStatusLabel('INACTIVE', '#ff6622');
      lights.forEach(l => { l.classList.remove('red'); l.classList.add('off'); });
      processing = false;
      startBackgroundHum();
    }
  }, 4000);
});

function handleSaved() {
  playReliefSound();                  // ← RELIEF CHIME (bg hum resumes inside)

  const off = activeLights - 1;
  lights[off].classList.remove('red');
  lights[off].classList.add('off');
  activeLights--;

  for (let i = 0; i < activeLights; i++) {
    lights[i].classList.remove('red');
    lights[i].style.background = '';
  }

  timerEl.textContent = '00:00';
  timerEl.classList.remove('danger');

  if (activeLights === 0) {
    setStatus('✓ ALL WIRES CUT — BOMB DEFUSED', '#00ff88');
    setStatusLabel('COMPLETE', '#00ff88');
    winOv.classList.add('active');
    defuseBtn.disabled = true;
  } else {
    setStatus(`✓ WIRE CUT — ${activeLights} REMAINING`, '#00ff88');
    setStatusLabel('STANDBY', '#00ff88');
    processing = false;
    defuseBtn.disabled = false;
  }
}

function handleBlast() {
  playBlastSound();                   // ← EXPLOSION SOUND

  lights.forEach(l => { l.classList.add('red'); });
  setStatus('💥 DETONATION — MISSION FAILED', '#ff2244');
  setStatusLabel('DETONATED', '#ff2244');
  timerEl.textContent = '00:00';
  timerEl.classList.add('danger');

  explosionOv.classList.add('active');
  defuseBtn.disabled = true;

  // Auto-reset after 3 s
  setTimeout(() => {
    resetPool();
    activeLights = 3;
    processing   = false;

    explosionOv.classList.remove('active');
    bombShell.classList.remove('processing');
    timerEl.classList.remove('danger');
    timerEl.textContent = '00:00';

    lights.forEach(l => {
      l.classList.remove('red', 'off');
      l.style.background = '';
    });

    setStatus('GAME RESET — READY TO DEFUSE', '#ffaa00');
    setStatusLabel('STANDBY', '#00ff88');
    defuseBtn.disabled = false;

    startBackgroundHum();             // ← BG HUM resumes after reset
  }, 3000);
}

// ── Manual reset ──────────────────────────────────────────
resetBtn.addEventListener('click', () => {
  stopWarningBeeps();
  stopBackgroundHum();

  resetPool();
  activeLights = 3;
  processing   = false;

  clearInterval(timerInterval);
  timerEl.textContent = '00:00';
  timerEl.classList.remove('danger');

  explosionOv.classList.remove('active');
  winOv.classList.remove('active');
  bombShell.classList.remove('processing');

  lights.forEach(l => {
    l.classList.remove('red', 'off');
    l.style.background = '';
  });

  setStatus('AWAITING INPUT…', '#8ab0cc');
  setStatusLabel('STANDBY', '#00ff88');
  defuseBtn.disabled = false;

  setTimeout(() => startBackgroundHum(), 300); // ← BG HUM restarts
});
