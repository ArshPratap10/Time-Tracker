/* ═══════════════════════════════════════════════════
   StudyPulse — Application Logic
   ═══════════════════════════════════════════════════ */

(function () {
  'use strict';

  // ─── Constants ───
  const STORAGE_KEYS = {
    THEME:    'sp_theme',
    SUBJECTS: 'sp_subjects',
    ACTIVE:   'sp_activeSubject',
    COUNTERS: 'sp_counters',
    LOG:      'sp_log',
    TIME_LIMIT: 'sp_timeLimit',
  };

  const DEFAULT_SUBJECTS = ['Physics', 'Chemistry', 'Mathematics', 'Biology'];
  const CIRCUMFERENCE    = 2 * Math.PI * 120; // progress ring r=120
  const BEEP_FREQ_WARN   = 880;
  const BEEP_FREQ_END    = 440;

  // ─── State ───
  let subjects       = [];
  let activeSubject   = '';
  let counters        = {};          // { subject: { attempts, correct, wrong, timeout } }
  let log             = [];          // [ { id, subject, timestamp, limit, taken, status, result } ]
  let timeLimitSec    = 180;         // current time limit in seconds
  let remainingSec    = 180;         // current countdown
  let elapsedMs       = 0;           // precise elapsed tracker
  let timerState      = 'stopped';   // stopped | running | paused
  let timerInterval   = null;
  let lastTick        = 0;
  let answerChoice    = null;        // 'correct' | 'incorrect' | null (skip)
  let attemptLogged   = true;        // prevent duplicate log for same session

  // Audio context (lazy)
  let audioCtx = null;
  function getAudioCtx() {
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    return audioCtx;
  }

  /**
   * Play a loud metallic "ting" bell sound.
   * Uses layered oscillators for a rich, piercing tone.
   * @param {number} freq  - base frequency (Hz)
   * @param {number} duration - length in ms
   * @param {number} volume - 0..1  (default 1 = max)
   */
  function beep(freq, duration = 300, volume = 1) {
    try {
      const ctx = getAudioCtx();
      const t = ctx.currentTime;
      const dur = duration / 1000;

      // Master gain — LOUD
      const master = ctx.createGain();
      master.gain.setValueAtTime(volume, t);
      master.gain.exponentialRampToValueAtTime(0.001, t + dur);
      master.connect(ctx.destination);

      // Layer 1: fundamental sine
      const osc1 = ctx.createOscillator();
      osc1.type = 'sine';
      osc1.frequency.value = freq;
      const g1 = ctx.createGain();
      g1.gain.value = 0.6;
      osc1.connect(g1).connect(master);
      osc1.start(t);
      osc1.stop(t + dur);

      // Layer 2: bright triangle harmonic (2×)
      const osc2 = ctx.createOscillator();
      osc2.type = 'triangle';
      osc2.frequency.value = freq * 2;
      const g2 = ctx.createGain();
      g2.gain.value = 0.35;
      osc2.connect(g2).connect(master);
      osc2.start(t);
      osc2.stop(t + dur);

      // Layer 3: high shimmer (3×) for metallic character
      const osc3 = ctx.createOscillator();
      osc3.type = 'sine';
      osc3.frequency.value = freq * 3;
      const g3 = ctx.createGain();
      g3.gain.value = 0.15;
      osc3.connect(g3).connect(master);
      osc3.start(t);
      osc3.stop(t + dur);
    } catch (_) { /* silent fail */ }
  }

  /**
   * Play a loud, repeating alarm ting pattern (6 hits).
   * Designed to be unmissable.
   */
  function playAlarm() {
    // Pattern: 6 rapid ting hits, alternating pitch
    const schedule = [
      { delay: 0,    freq: 1200, dur: 250 },
      { delay: 300,  freq: 1600, dur: 200 },
      { delay: 550,  freq: 1200, dur: 250 },
      { delay: 850,  freq: 1600, dur: 200 },
      { delay: 1200, freq: 1000, dur: 350 },
      { delay: 1650, freq: 1400, dur: 400 },
    ];
    schedule.forEach(({ delay, freq, dur }) => {
      setTimeout(() => beep(freq, dur, 1), delay);
    });
  }

  // ─── DOM References ───
  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => document.querySelectorAll(sel);

  const dom = {
    themeToggle:   $('#themeToggle'),
    subjectChips:  $('#subjectChips'),
    newSubjectIn:  $('#newSubjectInput'),
    addSubjectBtn: $('#addSubjectBtn'),
    statCards:     $('#statCards'),
    presetBtns:    $$('.preset-btn'),
    customMin:     $('#customMinutes'),
    customSec:     $('#customSeconds'),
    setCustom:     $('#setCustomTime'),
    progressCircle:$('#progressCircle'),
    timerMin:      $('#timerMinutes'),
    timerSec:      $('#timerSeconds'),
    timerStatus:   $('#timerStatus'),
    btnStart:      $('#btnStart'),
    btnPause:      $('#btnPause'),
    btnReset:      $('#btnReset'),
    btnCorrect:    $('#btnCorrect'),
    btnIncorrect:  $('#btnIncorrect'),
    btnSkip:       $('#btnSkipAnswer'),
    btnLog:        $('#btnLogAttempt'),
    logBody:       $('#logTableBody'),
    emptyLog:      $('#emptyLog'),
    totalTimeChip: $('#totalTimeChip'),
    totalAttempts: $('#totalAttemptsChip'),
    btnClearLog:   $('#btnClearLog'),
    btnResetAll:   $('#btnResetAll'),
    toastContainer:$('#toastContainer'),
  };

  // ═══════════════════ PERSISTENCE ═══════════════════
  function save(key, val) { localStorage.setItem(key, JSON.stringify(val)); }
  function load(key, fallback) {
    try { const v = JSON.parse(localStorage.getItem(key)); return v != null ? v : fallback; }
    catch { return fallback; }
  }

  function persist() {
    save(STORAGE_KEYS.SUBJECTS, subjects);
    save(STORAGE_KEYS.ACTIVE, activeSubject);
    save(STORAGE_KEYS.COUNTERS, counters);
    save(STORAGE_KEYS.LOG, log);
    save(STORAGE_KEYS.TIME_LIMIT, timeLimitSec);
  }

  // ═══════════════════ THEME ═══════════════════
  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    save(STORAGE_KEYS.THEME, theme);
  }
  dom.themeToggle.addEventListener('click', () => {
    const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    applyTheme(next);
  });

  // ═══════════════════ SUBJECTS ═══════════════════
  function renderSubjects() {
    dom.subjectChips.innerHTML = '';
    subjects.forEach((s) => {
      const chip = document.createElement('button');
      chip.className = `chip${s === activeSubject ? ' active' : ''}${!DEFAULT_SUBJECTS.includes(s) ? ' custom' : ''}`;
      chip.textContent = s;
      chip.addEventListener('click', () => selectSubject(s));

      // Remove button for custom subjects
      if (!DEFAULT_SUBJECTS.includes(s)) {
        const rm = document.createElement('button');
        rm.className = 'chip-remove';
        rm.innerHTML = '✕';
        rm.title = `Remove ${s}`;
        rm.addEventListener('click', (e) => { e.stopPropagation(); removeSubject(s); });
        chip.appendChild(rm);
      }
      dom.subjectChips.appendChild(chip);
    });
    renderStatCards();
  }

  function selectSubject(name) {
    activeSubject = name;
    persist();
    renderSubjects();
  }

  function addSubject(name) {
    name = name.trim();
    if (!name || subjects.includes(name)) return;
    subjects.push(name);
    if (!counters[name]) counters[name] = { attempts: 0, correct: 0, wrong: 0, timeout: 0 };
    selectSubject(name);
    toast(`Subject "${name}" added`, 'success');
  }

  function removeSubject(name) {
    if (DEFAULT_SUBJECTS.includes(name)) return;
    subjects = subjects.filter(s => s !== name);
    delete counters[name];
    if (activeSubject === name) activeSubject = subjects[0] || '';
    persist();
    renderSubjects();
    toast(`Subject "${name}" removed`, 'info');
  }

  dom.addSubjectBtn.addEventListener('click', () => {
    addSubject(dom.newSubjectIn.value);
    dom.newSubjectIn.value = '';
  });
  dom.newSubjectIn.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { addSubject(dom.newSubjectIn.value); dom.newSubjectIn.value = ''; }
  });

  // ═══════════════════ STAT CARDS ═══════════════════
  function renderStatCards() {
    dom.statCards.innerHTML = '';
    subjects.forEach((s) => {
      const c = counters[s] || { attempts: 0, correct: 0, wrong: 0, timeout: 0 };
      const card = document.createElement('div');
      card.className = `stat-card${s === activeSubject ? ' active' : ''}`;
      card.innerHTML = `
        <span class="stat-subject">${escHtml(s)}</span>
        <span class="stat-count">${c.attempts}</span>
        <span class="stat-label">attempts</span>
        <div class="stat-row">
          <span class="stat-correct">✓ ${c.correct}</span>
          <span class="stat-wrong">✕ ${c.wrong}</span>
          <span class="stat-timeout">⏱ ${c.timeout}</span>
        </div>
      `;
      card.addEventListener('click', () => selectSubject(s));
      dom.statCards.appendChild(card);
    });
  }

  // ═══════════════════ TIME LIMIT ═══════════════════
  function setTimeLimit(sec) {
    if (sec < 1) sec = 1;
    if (sec > 7200) sec = 7200;
    timeLimitSec = sec;
    if (timerState === 'stopped') {
      remainingSec = sec;
      elapsedMs = 0;
      updateTimerDisplay();
    }
    highlightPreset();
    persist();
  }

  function highlightPreset() {
    dom.presetBtns.forEach(b => {
      b.classList.toggle('active', parseInt(b.dataset.seconds) === timeLimitSec);
    });
  }

  dom.presetBtns.forEach(b => {
    b.addEventListener('click', () => {
      setTimeLimit(parseInt(b.dataset.seconds));
      if (timerState === 'stopped') resetTimer();
    });
  });

  dom.setCustom.addEventListener('click', () => {
    const m = parseInt(dom.customMin.value) || 0;
    const s = parseInt(dom.customSec.value) || 0;
    const total = m * 60 + s;
    if (total < 1) { toast('Enter a valid time', 'warn'); return; }
    setTimeLimit(total);
    if (timerState === 'stopped') resetTimer();
    dom.customMin.value = '';
    dom.customSec.value = '';
    toast(`Timer set to ${fmtTime(total)}`, 'info');
  });

  // ═══════════════════ TIMER ENGINE ═══════════════════
  function updateTimerDisplay() {
    const m = Math.floor(remainingSec / 60);
    const s = remainingSec % 60;
    dom.timerMin.textContent = String(m).padStart(2, '0');
    dom.timerSec.textContent = String(s).padStart(2, '0');

    // Progress ring
    const fraction = timeLimitSec > 0 ? remainingSec / timeLimitSec : 0;
    const offset = CIRCUMFERENCE * (1 - fraction);
    dom.progressCircle.style.strokeDashoffset = offset;

    // Color shifts
    if (fraction <= 0) {
      dom.progressCircle.style.stroke = 'var(--danger)';
    } else if (fraction <= 10 / timeLimitSec) {
      dom.progressCircle.style.stroke = 'var(--danger)';
    } else if (fraction <= 0.25) {
      dom.progressCircle.style.stroke = 'var(--warn)';
    } else {
      dom.progressCircle.style.stroke = 'var(--accent)';
    }
  }

  function startTimer() {
    if (!activeSubject) { toast('Select a subject first', 'warn'); return; }
    if (timerState === 'running') return;

    if (timerState === 'stopped') {
      remainingSec = timeLimitSec;
      elapsedMs = 0;
      attemptLogged = false;
    }

    timerState = 'running';
    lastTick = performance.now();
    dom.timerStatus.textContent = 'Running';
    dom.timerStatus.className = 'timer-status running';
    dom.btnStart.disabled = true;
    dom.btnPause.disabled = false;

    timerInterval = setInterval(tick, 100);
  }

  let warnPlayed = false;
  function tick() {
    const now = performance.now();
    const delta = now - lastTick;
    lastTick = now;
    elapsedMs += delta;

    const totalElapsedSec = Math.floor(elapsedMs / 1000);
    remainingSec = Math.max(0, timeLimitSec - totalElapsedSec);
    updateTimerDisplay();

    // 10-second warning beep
    if (remainingSec === 10 && !warnPlayed) {
      warnPlayed = true;
      beep(BEEP_FREQ_WARN, 200, 0.8);
    }

    if (remainingSec <= 0) {
      onTimeout();
    }
  }

  function onTimeout() {
    clearInterval(timerInterval);
    timerInterval = null;
    timerState = 'stopped';
    remainingSec = 0;
    updateTimerDisplay();
    dom.timerStatus.textContent = 'Time\'s up!';
    dom.timerStatus.className = 'timer-status timeout';
    dom.btnStart.disabled = false;
    dom.btnPause.disabled = true;

    // LOUD alarm ting pattern
    playAlarm();

    toast('⏱ Time\'s up! Log your attempt.', 'error');
  }

  function pauseTimer() {
    if (timerState !== 'running') return;
    clearInterval(timerInterval);
    timerInterval = null;
    timerState = 'paused';
    dom.timerStatus.textContent = 'Paused';
    dom.timerStatus.className = 'timer-status paused';
    dom.btnStart.disabled = false;
    dom.btnPause.disabled = true;
  }

  function resetTimer() {
    clearInterval(timerInterval);
    timerInterval = null;
    timerState = 'stopped';
    remainingSec = timeLimitSec;
    elapsedMs = 0;
    warnPlayed = false;
    attemptLogged = true;
    updateTimerDisplay();
    dom.timerStatus.textContent = 'Ready';
    dom.timerStatus.className = 'timer-status';
    dom.btnStart.disabled = false;
    dom.btnPause.disabled = true;
  }

  dom.btnStart.addEventListener('click', startTimer);
  dom.btnPause.addEventListener('click', pauseTimer);
  dom.btnReset.addEventListener('click', resetTimer);

  // ═══════════════════ ANSWER CHOICE ═══════════════════
  function setAnswerChoice(choice) {
    answerChoice = choice;
    dom.btnCorrect.classList.toggle('active', choice === 'correct');
    dom.btnIncorrect.classList.toggle('active', choice === 'incorrect');
    dom.btnSkip.classList.toggle('active', choice === null);
  }

  dom.btnCorrect.addEventListener('click', () => setAnswerChoice('correct'));
  dom.btnIncorrect.addEventListener('click', () => setAnswerChoice('incorrect'));
  dom.btnSkip.addEventListener('click', () => setAnswerChoice(null));

  // ═══════════════════ LOG ATTEMPT ═══════════════════
  dom.btnLog.addEventListener('click', logAttempt);

  function logAttempt() {
    if (!activeSubject) { toast('Select a subject first', 'warn'); return; }
    if (attemptLogged) { toast('Start the timer first to log a new attempt', 'warn'); return; }

    // Pause if running
    if (timerState === 'running') {
      clearInterval(timerInterval);
      timerInterval = null;
    }

    const takenSec = Math.round(elapsedMs / 1000);
    const isTimeout = remainingSec <= 0;
    const status = isTimeout ? 'timeout' : 'completed';
    const result = answerChoice; // 'correct' | 'incorrect' | null

    // Update counters
    const c = counters[activeSubject];
    c.attempts++;
    if (result === 'correct') c.correct++;
    else if (result === 'incorrect') c.wrong++;
    if (isTimeout) c.timeout++;

    // Add log entry
    log.unshift({
      id: Date.now(),
      subject: activeSubject,
      timestamp: new Date().toISOString(),
      limit: timeLimitSec,
      taken: takenSec,
      status,
      result,
    });

    attemptLogged = true;
    persist();

    // Reset for next question
    timerState = 'stopped';
    remainingSec = timeLimitSec;
    elapsedMs = 0;
    warnPlayed = false;
    updateTimerDisplay();
    dom.timerStatus.textContent = 'Ready';
    dom.timerStatus.className = 'timer-status';
    dom.btnStart.disabled = false;
    dom.btnPause.disabled = true;

    // Reset answer choice
    setAnswerChoice(null);

    renderStatCards();
    renderLog();
    toast(`Attempt logged for ${activeSubject}`, 'success');
  }

  // ═══════════════════ SESSION LOG TABLE ═══════════════════
  function renderLog() {
    if (log.length === 0) {
      dom.emptyLog.style.display = 'flex';
      dom.logBody.innerHTML = '';
    } else {
      dom.emptyLog.style.display = 'none';
      dom.logBody.innerHTML = log.map((entry, i) => {
        const num = log.length - i;
        const d = new Date(entry.timestamp);
        const dateStr = d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short' });
        const timeStr = d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true });
        const statusClass = entry.status === 'timeout' ? 'status-timeout' : 'status-completed';
        const statusLabel = entry.status === 'timeout' ? '⏱ Timeout' : '✓ Done';
        let resultClass = 'result-skip';
        let resultLabel = '—';
        if (entry.result === 'correct')   { resultClass = 'result-correct'; resultLabel = '✓ Correct'; }
        if (entry.result === 'incorrect') { resultClass = 'result-wrong';   resultLabel = '✕ Wrong'; }

        return `<tr>
          <td>${num}</td>
          <td>${escHtml(entry.subject)}</td>
          <td>${dateStr} ${timeStr}</td>
          <td>${fmtTime(entry.limit)}</td>
          <td>${fmtTime(entry.taken)}</td>
          <td class="${statusClass}">${statusLabel}</td>
          <td class="${resultClass}">${resultLabel}</td>
        </tr>`;
      }).join('');
    }

    // Summaries
    const totalSec = log.reduce((s, e) => s + e.taken, 0);
    dom.totalTimeChip.textContent = `Total: ${fmtTimeLong(totalSec)}`;
    dom.totalAttempts.textContent = `Attempts: ${log.length}`;
  }

  // ═══════════════════ CLEAR / RESET ═══════════════════
  dom.btnClearLog.addEventListener('click', () => {
    confirmDialog('Clear Session Log?', 'This will remove all logged attempts but keep your subjects and counters.', () => {
      log = [];
      persist();
      renderLog();
      toast('Session log cleared', 'info');
    });
  });

  dom.btnResetAll.addEventListener('click', () => {
    confirmDialog('Reset All Data?', 'This will erase everything — subjects, counters, and log. This cannot be undone.', () => {
      subjects = [...DEFAULT_SUBJECTS];
      activeSubject = subjects[0];
      counters = {};
      subjects.forEach(s => counters[s] = { attempts: 0, correct: 0, wrong: 0, timeout: 0 });
      log = [];
      resetTimer();
      persist();
      renderSubjects();
      renderLog();
      toast('All data has been reset', 'info');
    });
  });

  // ═══════════════════ HELPERS ═══════════════════
  function fmtTime(sec) {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')}`;
  }

  function fmtTimeLong(sec) {
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    return `${String(h).padStart(2,'0')}:${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')}`;
  }

  function escHtml(str) {
    const d = document.createElement('div');
    d.textContent = str;
    return d.innerHTML;
  }

  // ─── Toast ───
  function toast(msg, type = 'info') {
    const el = document.createElement('div');
    el.className = `toast toast-${type}`;
    const icons = {
      success: '<svg class="toast-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg>',
      warn:    '<svg class="toast-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>',
      error:   '<svg class="toast-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>',
      info:    '<svg class="toast-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>',
    };
    el.innerHTML = `${icons[type] || icons.info}<span>${msg}</span>`;
    dom.toastContainer.appendChild(el);
    setTimeout(() => {
      el.classList.add('toast-out');
      el.addEventListener('animationend', () => el.remove());
    }, 3000);
  }

  // ─── Confirm Dialog ───
  function confirmDialog(title, message, onConfirm) {
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.innerHTML = `
      <div class="modal-box">
        <h3>${title}</h3>
        <p>${message}</p>
        <div class="modal-actions">
          <button class="btn btn-outline" id="modalCancel">Cancel</button>
          <button class="btn btn-danger" id="modalConfirm">Confirm</button>
        </div>
      </div>
    `;
    document.body.appendChild(overlay);

    overlay.querySelector('#modalCancel').addEventListener('click', () => overlay.remove());
    overlay.querySelector('#modalConfirm').addEventListener('click', () => { onConfirm(); overlay.remove(); });
    overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });
  }

  // ═══════════════════ INIT ═══════════════════
  function init() {
    // Theme
    const savedTheme = load(STORAGE_KEYS.THEME, 'dark');
    applyTheme(savedTheme);

    // Subjects
    subjects = load(STORAGE_KEYS.SUBJECTS, [...DEFAULT_SUBJECTS]);
    activeSubject = load(STORAGE_KEYS.ACTIVE, subjects[0] || '');
    counters = load(STORAGE_KEYS.COUNTERS, {});
    // Ensure all subjects have counter entries
    subjects.forEach(s => {
      if (!counters[s]) counters[s] = { attempts: 0, correct: 0, wrong: 0, timeout: 0 };
    });

    // Log
    log = load(STORAGE_KEYS.LOG, []);

    // Time limit
    timeLimitSec = load(STORAGE_KEYS.TIME_LIMIT, 180);
    remainingSec = timeLimitSec;

    // Render
    renderSubjects();
    highlightPreset();
    updateTimerDisplay();
    renderLog();

    // Default answer state
    setAnswerChoice(null);
  }

  init();
})();
