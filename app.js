(() => {
  'use strict';

  // ---------- Config / defaults ----------
  const DEFAULTS = {
    duration: 0,        // total session duration in seconds (0 = one cycle only)
    rest: 5,            // rest between exercises within a block (seconds)
    blockRest: 30,      // rest between blocks and between cycles (seconds)
    pulseDur: 2,        // seconds per rep for "contrai e solta"
    sound: true,
    vibrate: true,
    voice: true,
  };

  const STORAGE = {
    settings: 'pelvicos.settings.v1',
    daily:    'pelvicos.daily.v1',
  };

  // ---------- State ----------
  const state = {
    settings: { ...DEFAULTS },
    running: false,
    paused: false,
    cycle: [],
    phaseIdx: 0,
    phaseStartAt: 0,       // timestamp (ms) when current phase started (adjusted for pauses)
    pausedAt: 0,
    sessionStartAt: 0,
    cycleCount: 0,
    pulseStep: -1,         // last emitted pulse step (0=contrai, 1=solta)
    pulseRep: 0,
    wakeLock: null,
    audioCtx: null,
    tickHandle: null,
    lastTickSec: -1,       // for ticking sound
  };

  // ---------- DOM ----------
  const $ = (id) => document.getElementById(id);
  const screens = {
    home: $('screen-home'),
    exercise: $('screen-exercise'),
    complete: $('screen-complete'),
    settings: $('screen-settings'),
  };

  // ---------- Settings persistence ----------
  function loadSettings() {
    try {
      const s = JSON.parse(localStorage.getItem(STORAGE.settings) || '{}');
      state.settings = { ...DEFAULTS, ...s };
    } catch { state.settings = { ...DEFAULTS }; }
    // Duration options were simplified; coerce legacy values to the closest new option.
    const validDurations = [0, 600, 900];
    if (!validDurations.includes(state.settings.duration)) {
      state.settings.duration = DEFAULTS.duration;
    }
  }
  function saveSettings() {
    localStorage.setItem(STORAGE.settings, JSON.stringify(state.settings));
  }

  // ---------- Daily tracker ----------
  function todayKey() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
  }
  function getTodayCount() {
    try {
      const raw = JSON.parse(localStorage.getItem(STORAGE.daily) || '{}');
      return raw[todayKey()] || 0;
    } catch { return 0; }
  }
  function setTodayCount(n) {
    const raw = (() => {
      try { return JSON.parse(localStorage.getItem(STORAGE.daily) || '{}'); }
      catch { return {}; }
    })();
    // prune to last 14 days
    const keys = Object.keys(raw).sort();
    while (keys.length > 14) { delete raw[keys.shift()]; }
    raw[todayKey()] = n;
    localStorage.setItem(STORAGE.daily, JSON.stringify(raw));
  }
  function renderTracker() {
    const n = getTodayCount();
    document.querySelectorAll('.tracker-dots .dot').forEach((el, idx) => {
      el.classList.toggle('filled', idx < n);
    });
  }

  // ---------- Screen switching ----------
  function show(name) {
    Object.entries(screens).forEach(([k, el]) => el.classList.toggle('active', k === name));
  }

  // ---------- Cycle generator ----------
  // Builds one full cycle from the PDF protocol.
  function buildCycle() {
    const { rest, blockRest, pulseDur } = state.settings;
    const blocks = [15, 10, 5];
    const phases = [];
    phases.push({ type: 'prep', duration: 3, label: 'Prepare-se' });
    blocks.forEach((n, i) => {
      phases.push({ type: 'hold-half', duration: n, label: 'Contração leve', force: 0.5, block: i + 1, step: 1 });
      phases.push({ type: 'rest', duration: rest, label: 'Descanso', nextPreview: 'Contração forte' });
      phases.push({ type: 'hold-max',  duration: n, label: 'Contração forte', force: 1.0, block: i + 1, step: 2 });
      phases.push({ type: 'rest', duration: rest, label: 'Descanso', nextPreview: 'Contrai e solta' });
      phases.push({ type: 'pulse', reps: n, repDuration: pulseDur, label: 'Contrai e solta', block: i + 1, step: 3 });
      if (i < blocks.length - 1) {
        const nextN = blocks[i + 1];
        phases.push({ type: 'rest', long: true, duration: blockRest, label: 'Descanso entre blocos', nextPreview: `Bloco ${i + 2} · ${nextN}s` });
      }
    });
    return phases;
  }

  function phaseDuration(p) {
    if (p.type === 'pulse') return p.reps * p.repDuration;
    return p.duration;
  }

  function peekNextExercise(fromIdx) {
    for (let j = fromIdx + 1; j < state.cycle.length; j++) {
      const q = state.cycle[j];
      if (q.type !== 'rest' && q.type !== 'prep') return q;
    }
    return null;
  }

  // ---------- Audio ----------
  function ensureAudio() {
    if (!state.settings.sound) return null;
    if (!state.audioCtx) {
      try {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (AC) state.audioCtx = new AC();
      } catch { /* noop */ }
    }
    if (state.audioCtx && state.audioCtx.state === 'suspended') {
      state.audioCtx.resume().catch(() => {});
    }
    return state.audioCtx;
  }

  function beep(freq, duration = 0.15, volume = 0.25, type = 'sine') {
    const ctx = ensureAudio();
    if (!ctx) return;
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(volume, t + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.001, t + duration);
    osc.connect(gain).connect(ctx.destination);
    osc.start(t);
    osc.stop(t + duration + 0.02);
  }

  function chord(freqs, duration = 0.4) {
    freqs.forEach((f, i) => setTimeout(() => beep(f, duration, 0.22), i * 120));
  }

  function vibrate(pattern) {
    if (!state.settings.vibrate) return;
    if (navigator.vibrate) { try { navigator.vibrate(pattern); } catch {} }
  }

  function speak(text) {
    if (!state.settings.voice) return;
    if (!('speechSynthesis' in window)) return;
    try {
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'pt-BR';
      u.rate = 1.05;
      u.pitch = 1.0;
      u.volume = 0.9;
      window.speechSynthesis.speak(u);
    } catch {}
  }

  // ---------- Wake Lock ----------
  async function acquireWakeLock() {
    try {
      if ('wakeLock' in navigator) {
        state.wakeLock = await navigator.wakeLock.request('screen');
        state.wakeLock.addEventListener('release', () => { state.wakeLock = null; });
      }
    } catch { /* user may deny */ }
  }
  async function releaseWakeLock() {
    if (state.wakeLock) {
      try { await state.wakeLock.release(); } catch {}
      state.wakeLock = null;
    }
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && state.running && !state.paused && !state.wakeLock) {
      acquireWakeLock();
    }
  });

  // ---------- Formatting ----------
  function fmtMMSS(seconds) {
    const s = Math.max(0, Math.floor(seconds));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  }

  // ---------- Engine ----------
  function startSession() {
    ensureAudio();
    state.cycle = buildCycle();
    state.phaseIdx = 0;
    state.cycleCount = 0;
    state.sessionStartAt = performance.now();
    state.running = true;
    state.paused = false;
    acquireWakeLock();
    show('exercise');
    enterPhase();
    startTick();
  }

  function enterPhase() {
    const p = state.cycle[state.phaseIdx];
    state.phaseStartAt = performance.now();
    state.pulseStep = -1;
    state.pulseRep = 0;
    state.lastTickSec = -1;

    const exScreen = screens.exercise;
    exScreen.className = 'screen active';
    exScreen.classList.add(`phase-${p.type}`);

    const phaseLabel = $('phase-label');
    const pulseIndicator = $('pulse-indicator');

    phaseLabel.textContent = p.label;

    // Block info
    if (p.block) {
      $('ex-block-info').textContent = `Bloco ${p.block} de 3 · ${blockDurationLabel(p.block)}`;
    } else if (p.type === 'rest') {
      $('ex-block-info').textContent = p.long ? 'Descanso longo' : 'Descanso';
    } else {
      $('ex-block-info').textContent = 'Prepare-se';
    }

    // Force visual
    const forceFill = $('force-fill');
    if (p.type === 'hold-half') forceFill.style.width = '50%';
    else if (p.type === 'hold-max') forceFill.style.width = '100%';
    else forceFill.style.width = '0%';

    // Pulse vs timer
    if (p.type === 'pulse') {
      pulseIndicator.hidden = false;
      $('pulse-total').textContent = p.reps;
      $('pulse-current').textContent = '0';
      $('pulse-word').textContent = 'PREPARE';
      $('pulse-word').className = 'pulse-word';
    } else {
      pulseIndicator.hidden = true;
    }

    // Next up preview (skip rests to show the next real exercise)
    const nextReal = peekNextExercise(state.phaseIdx);
    if (nextReal) {
      $('next-up').textContent = `Próximo: ${nextReal.label}${nextReal.block ? ' · bloco ' + nextReal.block : ''}`;
    } else {
      const target = state.settings.duration;
      const willLoop = target > 0 && ((performance.now() - state.sessionStartAt) / 1000) < target;
      $('next-up').textContent = willLoop ? 'Novo ciclo a seguir' : 'Última etapa';
    }

    // Cues + announcements
    onPhaseEnter(p);

    updateDisplay();
  }

  function blockDurationLabel(b) {
    return b === 1 ? '15s' : b === 2 ? '10s' : '5s';
  }

  function onPhaseEnter(p) {
    switch (p.type) {
      case 'prep':
        beep(500, 0.15);
        vibrate(40);
        speak('Vamos começar');
        break;
      case 'hold-half':
        beep(600, 0.18);
        vibrate([60, 40, 60]);
        speak(`Contração leve, ${p.duration} segundos`);
        break;
      case 'hold-max':
        beep(720, 0.2);
        vibrate([80, 40, 100]);
        speak(`Contração forte, ${p.duration} segundos`);
        break;
      case 'pulse':
        beep(500, 0.1);
        setTimeout(() => beep(700, 0.12), 120);
        vibrate([50, 50, 80]);
        speak(`Contrai e solta, ${p.reps} vezes`);
        break;
      case 'rest': {
        beep(360, 0.35, 0.22, 'sine');
        vibrate(120);
        const prefix = p.long ? `Descanso de ${p.duration} segundos` : 'Descanso';
        if (p.nextPreview) speak(`${prefix}. Em seguida: ${p.nextPreview}`);
        else speak(prefix);
        break;
      }
    }
  }

  function isSessionFinishing() {
    const target = state.settings.duration;
    if (target === 0) return state.cycleCount >= 0 && state.phaseIdx >= state.cycle.length - 1;
    const elapsed = (performance.now() - state.sessionStartAt) / 1000;
    return elapsed >= target;
  }

  function startTick() {
    if (state.tickHandle) return;
    const loop = () => {
      state.tickHandle = requestAnimationFrame(loop);
      if (state.paused) return;
      updateDisplay();
      checkPhaseEnd();
    };
    loop();
  }

  function stopTick() {
    if (state.tickHandle) { cancelAnimationFrame(state.tickHandle); state.tickHandle = null; }
  }

  function updateDisplay() {
    const now = performance.now();
    const p = state.cycle[state.phaseIdx];
    const phaseElapsedMs = now - state.phaseStartAt;
    const phaseElapsed = phaseElapsedMs / 1000;
    const total = phaseDuration(p);
    const remaining = Math.max(0, total - phaseElapsed);

    // Session elapsed
    const sessionElapsed = (now - state.sessionStartAt) / 1000;
    $('ex-elapsed').textContent = fmtMMSS(sessionElapsed);

    // Progress bar
    const target = state.settings.duration;
    let progressFrac;
    if (target > 0) {
      progressFrac = Math.min(1, sessionElapsed / target);
    } else {
      // Fraction through current cycle
      const cycleStartIdx = 0; // cycle restarts each time
      let totalCycle = 0, elapsedInCycle = 0;
      for (let i = 0; i < state.cycle.length; i++) {
        const d = phaseDuration(state.cycle[i]);
        totalCycle += d;
        if (i < state.phaseIdx) elapsedInCycle += d;
        else if (i === state.phaseIdx) elapsedInCycle += Math.min(phaseElapsed, d);
      }
      progressFrac = Math.min(1, elapsedInCycle / totalCycle);
    }
    $('ex-progress-fill').style.width = `${progressFrac * 100}%`;

    // Big timer (not for pulse)
    if (p.type !== 'pulse') {
      const display = Math.ceil(remaining);
      $('timer-big').textContent = display;
      $('timer-unit').textContent = display === 1 ? 'segundo' : 'segundos';

      // Countdown tick sound for last 3 seconds of holds
      const secondsPassed = Math.floor(phaseElapsed);
      if (secondsPassed !== state.lastTickSec) {
        state.lastTickSec = secondsPassed;
        if ((p.type === 'hold-half' || p.type === 'hold-max') && remaining <= 3.5 && remaining > 0.5) {
          beep(900, 0.05, 0.12);
        }
      }
    } else {
      // Pulse logic
      const step = phaseElapsed / p.repDuration; // 0..p.reps
      const repIdx = Math.floor(step);             // 0-indexed
      const phaseWithinRep = step - repIdx;         // 0..1
      const isContrai = phaseWithinRep < 0.5;
      const encoded = repIdx * 2 + (isContrai ? 0 : 1);

      if (encoded !== state.pulseStep && repIdx < p.reps) {
        state.pulseStep = encoded;
        const word = isContrai ? 'CONTRAI' : 'SOLTA';
        const el = $('pulse-word');
        el.textContent = word;
        el.className = 'pulse-word ' + (isContrai ? 'contrai' : 'solta');
        $('pulse-current').textContent = Math.min(p.reps, repIdx + 1);
        if (isContrai) { beep(700, 0.08, 0.22); vibrate(40); }
        else           { beep(400, 0.07, 0.14); }
      }
    }
  }

  function checkPhaseEnd() {
    const now = performance.now();
    const p = state.cycle[state.phaseIdx];
    const elapsed = (now - state.phaseStartAt) / 1000;
    if (elapsed >= phaseDuration(p)) {
      advancePhase();
    }
  }

  function advancePhase() {
    // Finished a phase
    state.phaseIdx++;
    if (state.phaseIdx >= state.cycle.length) {
      // Cycle completed
      state.cycleCount++;
      const sessionElapsed = (performance.now() - state.sessionStartAt) / 1000;
      const target = state.settings.duration;
      const done = target === 0 ? true : sessionElapsed >= target;
      if (done) return finishSession();
      // Start next cycle, but first run a longer rest between cycles.
      // We repurpose index 0 (originally "prep") as a cycle-rest phase so the
      // engine runs it naturally on the next advance.
      state.cycle[0] = {
        type: 'rest',
        long: true,
        duration: state.settings.blockRest,
        label: 'Descanso entre ciclos',
        nextPreview: 'Contração leve',
      };
      state.phaseIdx = 0;
      state.phaseStartAt = performance.now();
    }
    enterPhase();
  }

  function finishSession() {
    state.running = false;
    state.paused = false;
    stopTick();
    releaseWakeLock();
    try { window.speechSynthesis.cancel(); } catch {}

    // Celebrate
    chord([523.25, 659.25, 783.99], 0.3);
    vibrate([120, 80, 120, 80, 200]);
    speak('Sessão concluída. Parabéns');

    // Bump daily count (up to 2 shown, but cap stored at 2 so meta shows)
    const n = Math.min(2, getTodayCount() + 1);
    setTodayCount(n);
    renderTracker();

    // Stats
    const sessionElapsed = (performance.now() - state.sessionStartAt) / 1000;
    const cycles = state.cycleCount || 1;
    $('complete-stats').textContent = `Você treinou por ${fmtMMSS(sessionElapsed)} · ${cycles} ciclo${cycles > 1 ? 's' : ''} completo${cycles > 1 ? 's' : ''}.`;

    show('complete');
  }

  function pauseSession() {
    if (!state.running || state.paused) return;
    state.paused = true;
    state.pausedAt = performance.now();
    $('btn-pause').textContent = 'Retomar';
    $('btn-pause').classList.add('paused');
    try { window.speechSynthesis.pause(); } catch {}
    releaseWakeLock();
  }

  function resumeSession() {
    if (!state.running || !state.paused) return;
    const gap = performance.now() - state.pausedAt;
    state.phaseStartAt += gap;
    state.sessionStartAt += gap;
    state.paused = false;
    $('btn-pause').textContent = 'Pausar';
    $('btn-pause').classList.remove('paused');
    try { window.speechSynthesis.resume(); } catch {}
    acquireWakeLock();
  }

  function stopSession() {
    state.running = false;
    state.paused = false;
    stopTick();
    releaseWakeLock();
    try { window.speechSynthesis.cancel(); } catch {}
    show('home');
    renderTracker();
  }

  // ---------- Settings UI ----------
  function applySettingsToUI() {
    $('set-duration').value = String(state.settings.duration);
    $('set-rest').value = String(state.settings.rest);
    $('set-block-rest').value = String(state.settings.blockRest);
    $('set-pulse').value = String(state.settings.pulseDur);
    $('set-sound').checked = state.settings.sound;
    $('set-vibrate').checked = state.settings.vibrate;
    $('set-voice').checked = state.settings.voice;
  }
  function bindSettingsInputs() {
    $('set-duration').addEventListener('change', (e) => { state.settings.duration = Number(e.target.value); saveSettings(); });
    $('set-rest').addEventListener('change',     (e) => { state.settings.rest = Number(e.target.value); saveSettings(); });
    $('set-block-rest').addEventListener('change', (e) => { state.settings.blockRest = Number(e.target.value); saveSettings(); });
    $('set-pulse').addEventListener('change',    (e) => { state.settings.pulseDur = Number(e.target.value); saveSettings(); });
    $('set-sound').addEventListener('change',    (e) => { state.settings.sound = e.target.checked; saveSettings(); if (e.target.checked) { ensureAudio(); beep(660, 0.1); } });
    $('set-vibrate').addEventListener('change',  (e) => { state.settings.vibrate = e.target.checked; saveSettings(); if (e.target.checked) vibrate(60); });
    $('set-voice').addEventListener('change',    (e) => { state.settings.voice = e.target.checked; saveSettings(); if (e.target.checked) speak('Voz ativada'); });
  }

  // ---------- Button wiring ----------
  function bindButtons() {
    $('btn-start').addEventListener('click', () => {
      ensureAudio();
      startSession();
    });
    $('btn-settings').addEventListener('click', () => { applySettingsToUI(); show('settings'); });
    $('btn-settings-close').addEventListener('click', () => show('home'));
    $('btn-reset-today').addEventListener('click', () => {
      if (confirm('Zerar o contador de sessões de hoje?')) {
        setTodayCount(0);
        renderTracker();
      }
    });
    $('btn-pause').addEventListener('click', () => {
      if (state.paused) resumeSession(); else pauseSession();
    });
    $('btn-stop').addEventListener('click', () => {
      if (!state.running) { show('home'); return; }
      if (confirm('Encerrar a sessão? O progresso de hoje não será contado.')) {
        stopSession();
      }
    });
    $('btn-home').addEventListener('click', () => show('home'));

    // Swipe down prevention on exercise screen — simple: no-op, iOS handles via CSS overscroll-behavior
  }

  // ---------- Init ----------
  function init() {
    loadSettings();
    applySettingsToUI();
    bindSettingsInputs();
    bindButtons();
    renderTracker();

    // Register service worker if available (optional, makes it installable)
    // Skipped to keep this a truly single-drop GitHub Pages app.
  }

  document.addEventListener('DOMContentLoaded', init);
})();
