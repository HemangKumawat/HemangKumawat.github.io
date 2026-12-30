/* Interactive Labs & Expandable Card Controller — Zero External Dependencies */
(() => {
  'use strict';

  const cardsRoot = document.getElementById('cards-root');
  const allCards = () => Array.from(document.querySelectorAll('.topic-card'));
  const toggleAllBtn = document.getElementById('toggle-all-btn');
  const openCounter = document.getElementById('open-counter');

  /* ==================== 1. EXPAND / COLLAPSE ALL + FILTERS + ZOOM ==================== */
  function syncAccordionState() {
    const visibleCards = allCards().filter((d) => !d.closest('.chapter').hidden);
    const openCount = visibleCards.filter((d) => d.open).length;
    openCounter.textContent = `${openCount} of ${visibleCards.length} open`;
    toggleAllBtn.setAttribute('aria-expanded', String(visibleCards.length > 0 && openCount === visibleCards.length));
  }

  function runToggleAll() {
    const visibleCards = allCards().filter((d) => !d.closest('.chapter').hidden);
    const shouldOpen = toggleAllBtn.getAttribute('aria-expanded') !== 'true';
    for (const d of visibleCards) d.open = shouldOpen;
    syncAccordionState();
  }

  // Native Invoker Command support + progressive click fallback (per modern-web-guidance)
  if (Object.hasOwn(HTMLButtonElement.prototype, 'commandForElement')) {
    document.addEventListener('command', (e) => {
      if (e.command === '--toggle-all') runToggleAll();
    }, { capture: true });
  } else {
    toggleAllBtn.addEventListener('click', runToggleAll);
  }

  document.addEventListener('toggle', (e) => {
    if (e.target instanceof HTMLDetailsElement && e.target.classList.contains('topic-card')) {
      syncAccordionState();
      if (e.target.open) {
        if (e.target.id === 'card-audio-lab') renderSelectedClip();
        if (e.target.id === 'card-stats-lab') runBootstrapSim();
        if (e.target.id === 'card-pareto-lab') renderPareto();
      }
    }
  }, { capture: true });

  // Topic filter pills
  document.querySelectorAll('.filter-pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.filter-pill').forEach((b) => b.classList.remove('is-active'));
      btn.classList.add('is-active');
      const filter = btn.dataset.filter;
      document.querySelectorAll('.chapter').forEach((sec) => {
        sec.hidden = filter !== 'all' && sec.dataset.group !== filter;
      });
      syncAccordionState();
    });
  });

  // Presentation zoom for Google Meet screen-share legibility
  let zoom = 1;
  const setZoom = (val) => {
    zoom = Math.max(0.85, Math.min(1.3, Math.round(val * 100) / 100));
    document.documentElement.style.setProperty('--zoom-scale', String(zoom));
    document.getElementById('zoom-reset').textContent = `${Math.round(zoom * 100)}%`;
  };
  document.getElementById('zoom-in').addEventListener('click', () => setZoom(zoom + 0.08));
  document.getElementById('zoom-out').addEventListener('click', () => setZoom(zoom - 0.08));
  document.getElementById('zoom-reset').addEventListener('click', () => setZoom(1));

  document.addEventListener('keydown', (e) => {
    if (['INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName)) return;
    if (e.key === 'e' || e.key === 'E') runToggleAll();
    if (e.key === '+' || e.key === '=') setZoom(zoom + 0.08);
    if (e.key === '-') setZoom(zoom - 0.08);
  });

  /* ==================== 2. CARD 1: LIVE AUDIO & SPECTROGRAM LAB ==================== */
  const CLIP_NOTES = {
    vf_example_0: 'Listen to how the second person sits in the exact same voice frequency band (300–3,400 Hz) as the main caller. A classic EQ filter cannot cut out the background person without cutting out the caller too — which is why you need neural speaker isolation.',
    vf_example_2: 'Recorded out at Alexanderplatz. The background voice overlaps right on top of the caller’s own frequencies, and you can see on the spectrogram how tight the actual usable voice band is (99% of energy sits under 1.83 kHz).',
    drive_thru_0: 'Check the file header vs. reality: the file is stamped 48 kHz (so it could hold sound up to 24 kHz), yet 95% of the actual energy ends by 6.9 kHz — cheap intercom hardware kills the top end while engine noise floods the bottom. Green bars show the hand-drawn 10 ms human speech mask (60.5% speech).',
    drive_thru_1: 'Another real Berlin drive-thru burger order in a 48 kHz container whose real 95% energy rolls off at 6.4 kHz. Engine rumble, shifting head position, and a quiet -41 dBFS intercom make standard VADs miss nearly half the words.',
    test_call_2: 'Real phone call trimmed 0.15 s before the caller’s first word with a smooth 100 ms fade-in (so there’s no sharp splice click to fool a VAD). Notice how background speakers are deliberately left unmarked in the green foreground speech strip (79.0% foreground speech).',
  };

  let clips = [];
  let activeClipIdx = 0;
  let audioCtx = null;
  let analyser = null;
  let mediaSrc = null;
  let rafId = null;

  const audioEl = document.getElementById('lab-audio');
  const playBtn = document.getElementById('audio-play-btn');
  const timeReadout = document.getElementById('audio-time');
  const specCanvas = document.getElementById('spec-canvas');
  const vadCanvas = document.getElementById('vad-canvas');
  const fftCanvas = document.getElementById('fft-canvas');
  const vadWrap = document.getElementById('vad-strip-wrap');

  function formatSec(s) {
    if (!Number.isFinite(s) || s < 0) return '00.0s';
    return `${s < 10 ? '0' : ''}${s.toFixed(1)}s`;
  }

  function heatColor(v) {
    const x = Math.max(0, Math.min(1, v));
    // Warm acoustic amber/vermilion/cream magma scale
    const r = Math.round(24 + 231 * Math.pow(x, 0.7));
    const g = Math.round(24 + 170 * Math.pow(x, 1.35));
    const b = Math.round(32 + 95 * Math.pow(x, 2.2));
    return `rgb(${r},${g},${b})`;
  }

  function drawSpectrogram(clip, progress = 0) {
    if (!clip || !specCanvas) return;
    const ctx = specCanvas.getContext('2d');
    const W = specCanvas.width, H = specCanvas.height;
    ctx.fillStyle = '#17171B';
    ctx.fillRect(0, 0, W, H);

    const spec = clip.mix_stats?.spec_120x32 || [];
    const env = clip.mix_stats?.envelope || [];
    const specH = Math.round(H * 0.72);
    const waveY = specH + 4;
    const waveH = H - waveY - 4;

    if (spec.length) {
      const cols = spec.length;
      const rows = spec[0].length;
      const cw = W / cols;
      const ch = specH / rows;
      for (let c = 0; c < cols; c++) {
        for (let r = 0; r < rows; r++) {
          ctx.fillStyle = heatColor(spec[c][r]);
          ctx.fillRect(c * cw, specH - (r + 1) * ch, Math.ceil(cw), Math.ceil(ch));
        }
      }
    }

    // Draw BW99 horizontal reference line on spectrogram
    const nyq = clip.mix_stats?.nyquist_hz || 8000;
    const bw99 = clip.mix_stats?.bw99_hz || 0;
    if (bw99 > 0 && nyq > 0) {
      const yBw = specH - (Math.min(bw99, nyq) / nyq) * specH;
      ctx.save();
      ctx.strokeStyle = '#38D9C0';
      ctx.lineWidth = 1.6;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      ctx.moveTo(0, yBw);
      ctx.lineTo(W, yBw);
      ctx.stroke();
      const label = `BW99 ${(bw99 / 1000).toFixed(2)} kHz  ·  Nyquist ${(nyq / 1000).toFixed(0)} kHz`;
      ctx.font = '600 11px JetBrains Mono, monospace';
      const tw = ctx.measureText(label).width;
      const ly = Math.max(18, yBw - 6);
      ctx.fillStyle = 'rgba(23, 23, 27, 0.86)';
      ctx.fillRect(6, ly - 13, tw + 12, 18);
      ctx.fillStyle = '#38D9C0';
      ctx.fillText(label, 12, ly);
      ctx.restore();
    }

    // Waveform envelope below spectrogram
    if (env.length) {
      const barW = W / env.length;
      const mid = waveY + waveH / 2;
      for (let i = 0; i < env.length; i++) {
        const amp = Math.max(1, env[i] * (waveH * 0.92));
        ctx.fillStyle = i / env.length <= progress ? '#FF6B42' : 'rgba(231, 228, 220, 0.42)';
        ctx.fillRect(i * barW, mid - amp / 2, Math.max(1.5, barW - 1), amp);
      }
    }

    // Playhead
    if (progress > 0 && progress <= 1) {
      const px = progress * W;
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(px, 0);
      ctx.lineTo(px, H);
      ctx.stroke();
    }
  }

  function drawVadStrip(clip, progress = 0) {
    const bins = clip?.vad?.bins_240;
    if (!bins || !bins.length) {
      vadWrap.hidden = true;
      return;
    }
    vadWrap.hidden = false;
    const ctx = vadCanvas.getContext('2d');
    const W = vadCanvas.width, H = vadCanvas.height;
    ctx.fillStyle = '#222228';
    ctx.fillRect(0, 0, W, H);
    const bw = W / bins.length;
    for (let i = 0; i < bins.length; i++) {
      if (bins[i]) {
        ctx.fillStyle = '#2CC5AE';
        ctx.fillRect(i * bw, 3, Math.ceil(bw), H - 6);
      }
    }
    if (progress > 0) {
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(progress * W - 1, 0, 2, H);
    }
  }

  function drawIdleFFT() {
    const ctx = fftCanvas.getContext('2d');
    const W = fftCanvas.width, H = fftCanvas.height;
    ctx.fillStyle = '#17171B';
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = 'rgba(231,228,220,0.22)';
    ctx.font = '11px JetBrains Mono, monospace';
    ctx.fillText('Press Play to inspect real-time Web Audio FFT spectrum', 8, H / 2 + 4);
  }

  function pumpAudioVisuals() {
    const clip = clips[activeClipIdx];
    const dur = audioEl.duration || clip?.mix_stats?.duration_s || 1;
    const prog = Math.min(1, audioEl.currentTime / dur);
    timeReadout.textContent = `${formatSec(audioEl.currentTime)} / ${formatSec(dur)}`;
    drawSpectrogram(clip, prog);
    drawVadStrip(clip, prog);

    if (analyser) {
      const bins = new Uint8Array(analyser.frequencyBinCount);
      analyser.getByteFrequencyData(bins);
      const ctx = fftCanvas.getContext('2d');
      const W = fftCanvas.width, H = fftCanvas.height;
      ctx.fillStyle = '#17171B';
      ctx.fillRect(0, 0, W, H);
      const bars = 72;
      const step = Math.max(1, Math.floor(bins.length / bars));
      const bw = W / bars;
      for (let i = 0; i < bars; i++) {
        const val = bins[i * step] / 255;
        const bh = Math.max(2, val * (H - 4));
        ctx.fillStyle = val > 0.65 ? '#FF6B42' : '#38D9C0';
        ctx.fillRect(i * bw + 1, H - bh, Math.max(2, bw - 3), bh);
      }
    }

    if (!audioEl.paused && !audioEl.ended) {
      rafId = requestAnimationFrame(pumpAudioVisuals);
    }
  }

  function renderSelectedClip() {
    const clip = clips[activeClipIdx];
    if (!clip) return;
    audioEl.pause();
    if (rafId) cancelAnimationFrame(rafId);
    playBtn.textContent = '▶ Play clip';
    playBtn.disabled = false;
    audioEl.src = clip.mix_url;

    document.getElementById('clip-dataset').textContent = clip.dataset;
    document.getElementById('clip-title').textContent = clip.title;
    document.getElementById('clip-transcript').textContent = `“${clip.transcript}”`;
    document.getElementById('clip-why').textContent = CLIP_NOTES[clip.id] || clip.why_listen;

    const st = clip.mix_stats || {};
    timeReadout.textContent = `00.0s / ${formatSec(st.duration_s || 0)}`;
    document.getElementById('clip-vad-badge').textContent = clip.vad
      ? `Human 10ms speech mask: ${clip.vad.speech_pct}% foreground speech`
      : 'No human speech mask on this clip';

    const bwRatio = st.nyquist_hz ? (st.bw99_hz / st.nyquist_hz) : 1;
    const tiles = [
      { lbl: 'Container Rate', val: `${(st.sample_rate / 1000).toFixed(0)} kHz` },
      { lbl: 'Effective BW99', val: `${(st.bw99_hz / 1000).toFixed(2)} kHz`, cls: bwRatio < 0.45 ? 'is-alert' : 'is-good' },
      { lbl: 'BW95 Energy', val: `${(st.bw95_hz / 1000).toFixed(2)} kHz` },
      { lbl: 'RMS / Peak', val: `${st.rms_dbfs} / ${st.peak_dbfs} dBFS` },
      { lbl: 'Duration', val: `${st.duration_s}s` },
      { lbl: 'Clipping', val: `${st.clip_pct}%`, cls: st.clip_pct === 0 ? 'is-good' : 'is-alert' },
    ];
    document.getElementById('clip-telemetry').innerHTML = tiles
      .map((t) => `<div class="telem-tile ${t.cls || ''}"><span class="telem-val">${t.val}</span><span class="telem-lbl">${t.lbl}</span></div>`)
      .join('');

    drawSpectrogram(clip, 0);
    drawVadStrip(clip, 0);
    drawIdleFFT();
  }

  playBtn.addEventListener('click', async () => {
    if (!audioEl.src) return;
    if (!audioCtx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) {
        audioCtx = new AC();
        analyser = audioCtx.createAnalyser();
        analyser.fftSize = 256;
        mediaSrc = audioCtx.createMediaElementSource(audioEl);
        mediaSrc.connect(analyser);
        analyser.connect(audioCtx.destination);
      }
    }
    if (audioCtx?.state === 'suspended') await audioCtx.resume();
    if (audioEl.paused) {
      await audioEl.play();
      playBtn.textContent = '⏸ Pause';
      pumpAudioVisuals();
    } else {
      audioEl.pause();
      playBtn.textContent = '▶ Play clip';
    }
  });

  audioEl.addEventListener('ended', () => {
    playBtn.textContent = '▶ Replay clip';
    drawSpectrogram(clips[activeClipIdx], 0);
    drawVadStrip(clips[activeClipIdx], 0);
  });

  specCanvas.addEventListener('click', (e) => {
    const clip = clips[activeClipIdx];
    const dur = audioEl.duration || clip?.mix_stats?.duration_s;
    if (!dur) return;
    const rect = specCanvas.getBoundingClientRect();
    const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    audioEl.currentTime = frac * dur;
    drawSpectrogram(clip, frac);
    drawVadStrip(clip, frac);
    timeReadout.textContent = `${formatSec(audioEl.currentTime)} / ${formatSec(dur)}`;
  });

  fetch('samples/manifest.json')
    .then((r) => r.json())
    .then((data) => {
      clips = data;
      const host = document.getElementById('clip-buttons');
      const shortLabels = {
        vf_example_0: 'Voice Focus #1 (16 kHz)',
        vf_example_2: 'Voice Focus #3 · Alexanderplatz',
        drive_thru_0: 'Berlin Drive-Thru #1 (48 kHz)',
        drive_thru_1: 'Berlin Drive-Thru #2 (48 kHz)',
        test_call_2: 'Far-End Phone Call (16 kHz + VAD)',
      };
      host.innerHTML = clips
        .map((c, idx) => `<button type="button" class="clip-btn ${idx === 0 ? 'is-active' : ''}" data-idx="${idx}">${shortLabels[c.id] || c.title}</button>`)
        .join('');
      host.querySelectorAll('.clip-btn').forEach((b) => {
        b.addEventListener('click', () => {
          host.querySelectorAll('.clip-btn').forEach((x) => x.classList.remove('is-active'));
          b.classList.add('is-active');
          activeClipIdx = Number(b.dataset.idx);
          renderSelectedClip();
        });
      });
      renderSelectedClip();
    })
    .catch(() => {
      document.getElementById('clip-buttons').textContent = 'Audio manifest unavailable — serve via HTTP to load samples.';
    });

  /* ==================== 3. CARD 2: WER & NORMALIZATION LAB ==================== */
  const WER_CASES = [
    {
      label: 'Hinglish Script Drift',
      ref: 'kal subah 10 baje Hetzner server check karna hai',
      hyp: 'kal subah ten baje हेल्थनर server check karna hai',
      opts: { case: true, nums: true, fillers: false, script: true },
      note: 'This hit me right away in my 9-model Hinglish benchmark: a model hears the sentence fine, writes "ten" instead of "10", and flips "Hetzner" into Hindi script — making raw WER look terrible for the wrong reason.',
    },
    {
      label: 'Clipped Word Starts (VF 2.2→2.3)',
      ref: 'I want a spicy burger with hair thin fries please',
      hyp: 'I want a icy burger with air thin fries please',
      opts: { case: true, nums: true, fillers: false, script: false },
      note: 'Soft consonants like /s/ and /h/ physically look like quiet hiss. Push a noise filter too hard and it shaves off the start of words ("spicy" → "icy", "hair" → "air"). Headline WER barely twitches, but tracking clipped word starts catches it right away.',
    },
    {
      label: 'Dropped "don’t" (Meaning Flip)',
      ref: "please don't cancel order forty two hundred",
      hyp: 'please cancel order 4200',
      opts: { case: true, nums: true, fillers: false, script: false },
      note: 'Once "forty two hundred" matches "4200", WER is only 1 missing word out of 5 (20.0%) — yet dropping "don\'t" completely flips what the customer wanted! That’s why missing a caller’s word hurts way more than letting an extra background word slip in.',
    },
    {
      label: 'Fillers & Stutters',
      ref: 'yes my schedule is pretty packed right now',
      hyp: 'uh yes my schedule my schedule is um pretty packed right now',
      opts: { case: true, nums: true, fillers: true, script: false },
      note: 'Real people say "uh", "um", and repeat phrases mid-sentence. Toggle "Drop uh/um & stutters" to watch fake insertion errors disappear cleanly — the exact problem extended-wer-normalizer solves.',
    },
  ];

  const NUM_MAP = {
    'forty two hundred': '4200',
    'ten': '10',
    'zero': '0',
    'five': '5',
    'two': '2',
  };
  const SCRIPT_MAP = { 'हेल्थनर': 'hetzner', 'कल': 'kal', 'सुबह': 'subah' };
  const FILLERS = new Set(['uh', 'um', 'erm', 'like']);
  const CRITICAL_WORDS = new Set(["don't", 'dont', 'not', 'no', 'never', 'cancel', 'spicy', '4200', 'hetzner']);

  const refEl = document.getElementById('wer-ref');
  const hypEl = document.getElementById('wer-hyp');
  const optCase = document.getElementById('norm-case');
  const optNums = document.getElementById('norm-nums');
  const optFillers = document.getElementById('norm-fillers');
  const optScript = document.getElementById('norm-script');

  function normalizeText(raw) {
    let s = raw.trim();
    if (optCase.checked) s = s.toLowerCase().replace(/[.,!?;:"]/g, '');
    if (optNums.checked) {
      for (const [k, v] of Object.entries(NUM_MAP)) {
        s = s.replace(new RegExp(`\\b${k}\\b`, 'gi'), v);
      }
    }
    let toks = s.split(/\s+/).filter(Boolean);
    if (optScript.checked) toks = toks.map((t) => SCRIPT_MAP[t] || t);
    if (optFillers.checked) {
      toks = toks.filter((t) => !FILLERS.has(t.toLowerCase()));
      // Collapse immediate 1- or 2-word stutters ("my schedule my schedule")
      const dedup = [];
      for (let i = 0; i < toks.length; i++) {
        if (i >= 2 && toks[i] === toks[i - 2] && toks[i + 1] === toks[i - 1]) {
          i += 1;
          continue;
        }
        if (dedup.length && dedup[dedup.length - 1] === toks[i]) continue;
        dedup.push(toks[i]);
      }
      toks = dedup;
    }
    return toks;
  }

  function alignWords(ref, hyp) {
    const m = ref.length, n = hyp.length;
    const dp = Array.from({ length: m + 1 }, () => Array(n + 1).fill(0));
    const bt = Array.from({ length: m + 1 }, () => Array(n + 1).fill(''));
    for (let i = 1; i <= m; i++) { dp[i][0] = i; bt[i][0] = 'D'; }
    for (let j = 1; j <= n; j++) { dp[0][j] = j; bt[0][j] = 'I'; }
    for (let i = 1; i <= m; i++) {
      for (let j = 1; j <= n; j++) {
        if (ref[i - 1] === hyp[j - 1]) {
          dp[i][j] = dp[i - 1][j - 1]; bt[i][j] = 'M';
        } else {
          const sub = dp[i - 1][j - 1] + 1;
          const del = dp[i - 1][j] + 1;
          const ins = dp[i][j - 1] + 1;
          const best = Math.min(sub, del, ins);
          dp[i][j] = best;
          bt[i][j] = best === sub ? 'S' : best === del ? 'D' : 'I';
        }
      }
    }
    const ops = [];
    let i = m, j = n;
    while (i > 0 || j > 0) {
      const op = bt[i][j];
      if (op === 'M') { ops.push({ op: 'M', r: ref[i - 1], h: hyp[j - 1] }); i--; j--; }
      else if (op === 'S') { ops.push({ op: 'S', r: ref[i - 1], h: hyp[j - 1] }); i--; j--; }
      else if (op === 'D') { ops.push({ op: 'D', r: ref[i - 1], h: '' }); i--; }
      else { ops.push({ op: 'I', r: '', h: hyp[j - 1] }); j--; }
    }
    return ops.reverse();
  }

  function recomputeWer() {
    const ref = normalizeText(refEl.value);
    const hyp = normalizeText(hypEl.value);
    const ops = alignWords(ref, hyp);
    const S = ops.filter((o) => o.op === 'S').length;
    const D = ops.filter((o) => o.op === 'D').length;
    const I = ops.filter((o) => o.op === 'I').length;
    const M = ops.filter((o) => o.op === 'M').length;
    const wer = ref.length ? ((S + D + I) / ref.length) * 100 : 0;

    document.getElementById('wer-score').textContent = `${wer.toFixed(1)}%`;

    const critHit = ops.some((o) => o.op !== 'M' && (CRITICAL_WORDS.has(o.r.toLowerCase()) || CRITICAL_WORDS.has(o.h.toLowerCase())));
    const riskEl = document.getElementById('wer-risk');
    riskEl.className = 'kpi-value kpi-risk ' + (critHit ? 'is-high' : wer > 20 ? 'is-med' : 'is-low');
    riskEl.textContent = critHit ? 'High · meaning flip' : wer > 20 ? 'Medium' : 'Low';

    const total = Math.max(1, M + S + D + I);
    document.getElementById('sdi-bar').innerHTML = `
      <div class="sdi-seg-ok" style="width:${(M / total) * 100}%"></div>
      <div class="sdi-seg-s" style="width:${(S / total) * 100}%"></div>
      <div class="sdi-seg-d" style="width:${(D / total) * 100}%"></div>
      <div class="sdi-seg-i" style="width:${(I / total) * 100}%"></div>`;
    document.getElementById('sdi-legend').innerHTML = `
      <span>Match: ${M}</span><span>Sub: ${S}</span><span>Del: ${D}</span><span>Ins: ${I}</span><span>Ref words: ${ref.length}</span>`;

    document.getElementById('wer-diff').innerHTML = ops.map((o) => {
      if (o.op === 'M') return `<span class="tok tok-ok">${o.r}</span>`;
      if (o.op === 'S') return `<span class="tok tok-sub" title="Substitution">${o.r} → ${o.h}</span>`;
      if (o.op === 'D') return `<span class="tok tok-del" title="Deletion">−${o.r}</span>`;
      return `<span class="tok tok-ins" title="Insertion">+${o.h}</span>`;
    }).join('');
  }

  const presetHost = document.getElementById('wer-presets');
  presetHost.innerHTML = WER_CASES.map((c, idx) =>
    `<button type="button" class="clip-btn ${idx === 0 ? 'is-active' : ''}" data-widx="${idx}">${c.label}</button>`
  ).join('');
  function loadWerCase(idx) {
    const c = WER_CASES[idx];
    refEl.value = c.ref;
    hypEl.value = c.hyp;
    optCase.checked = c.opts.case;
    optNums.checked = c.opts.nums;
    optFillers.checked = c.opts.fillers;
    optScript.checked = c.opts.script;
    document.getElementById('wer-note').textContent = c.note;
    recomputeWer();
  }
  presetHost.querySelectorAll('.clip-btn').forEach((b) => {
    b.addEventListener('click', () => {
      presetHost.querySelectorAll('.clip-btn').forEach((x) => x.classList.remove('is-active'));
      b.classList.add('is-active');
      loadWerCase(Number(b.dataset.widx));
    });
  });
  [refEl, hypEl, optCase, optNums, optFillers, optScript].forEach((el) => el.addEventListener('input', recomputeWer));
  loadWerCase(0);

  /* ==================== 4. CARD 3: SPEAKER-CLUSTERED BOOTSTRAP SIM ==================== */
  const simDelta = document.getElementById('sim-delta');
  const simSkew = document.getElementById('sim-skew');
  const simSpeakers = document.getElementById('sim-speakers');
  const bootCanvas = document.getElementById('boot-canvas');

  function randNorm() {
    let u = 0, v = 0;
    while (u === 0) u = Math.random();
    while (v === 0) v = Math.random();
    return Math.sqrt(-2.0 * Math.log(u)) * Math.cos(2.0 * Math.PI * v);
  }

  function runBootstrapSim() {
    const targetDelta = -Number(simDelta.value); // negative = WER reduction
    const skewFrac = Number(simSkew.value) / 100;
    const nSpk = Number(simSpeakers.value);
    const totalClips = Math.max(34, nSpk * 6);

    document.getElementById('sim-delta-val').textContent = `${targetDelta.toFixed(1)} pp`;
    document.getElementById('sim-skew-val').textContent = `${Math.round(skewFrac * 100)}%`;
    document.getElementById('sim-speakers-val').textContent = String(nSpk);

    // Build synthetic speakers with realistic inter-speaker random effects (sd = 3.2 pp)
    const spkCounts = [];
    const domClips = Math.max(2, Math.round(totalClips * skewFrac));
    spkCounts.push(domClips);
    let rem = totalClips - domClips;
    for (let s = 1; s < nSpk; s++) {
      const c = s === nSpk - 1 ? Math.max(1, rem) : Math.max(1, Math.round(rem / (nSpk - s)));
      spkCounts.push(c);
      rem -= c;
    }

    // Speaker effects centered so observed weighted mean matches targetDelta
    const rawSpkEff = spkCounts.map((_, idx) => (idx === 0 ? -2.2 : randNorm() * 3.1));
    const spkClips = spkCounts.map((cnt, idx) =>
      Array.from({ length: cnt }, () => rawSpkEff[idx] + randNorm() * 1.4)
    );
    const allObs = spkClips.flat();
    const curMean = allObs.reduce((a, b) => a + b, 0) / allObs.length;
    const shift = targetDelta - curMean;
    const centeredSpk = spkClips.map((arr) => arr.map((x) => x + shift));
    const flat = centeredSpk.flat();

    const TRIALS = 1000;
    const clipMeans = [];
    const clusMeans = [];
    for (let t = 0; t < TRIALS; t++) {
      let s1 = 0;
      for (let i = 0; i < flat.length; i++) s1 += flat[Math.floor(Math.random() * flat.length)];
      clipMeans.push(s1 / flat.length);

      let s2 = 0, c2 = 0;
      for (let s = 0; s < nSpk; s++) {
        const picked = centeredSpk[Math.floor(Math.random() * nSpk)];
        for (let k = 0; k < picked.length; k++) { s2 += picked[k]; c2++; }
      }
      clusMeans.push(s2 / Math.max(1, c2));
    }
    clipMeans.sort((a, b) => a - b);
    clusMeans.sort((a, b) => a - b);
    const ci = (arr) => [arr[Math.floor(TRIALS * 0.025)], arr[Math.floor(TRIALS * 0.5)], arr[Math.floor(TRIALS * 0.975)]];
    const [cLo, cMid, cHi] = ci(clipMeans);
    const [kLo, kMid, kHi] = ci(clusMeans);

    // Draw comparison plot
    const ctx = bootCanvas.getContext('2d');
    const W = bootCanvas.width, H = bootCanvas.height;
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, W, H);

    const minX = -10, maxX = 4;
    const padL = 195, padR = 26, padT = 28, padB = 34;
    const xOf = (v) => padL + ((Math.max(minX, Math.min(maxX, v)) - minX) / (maxX - minX)) * (W - padL - padR);

    // Gridlines + 0 line
    ctx.font = '11px JetBrains Mono, monospace';
    for (let v = -10; v <= 4; v += 2) {
      const x = xOf(v);
      ctx.strokeStyle = v === 0 ? '#C9421A' : '#ECE8DF';
      ctx.lineWidth = v === 0 ? 2 : 1;
      ctx.beginPath(); ctx.moveTo(x, padT); ctx.lineTo(x, H - padB); ctx.stroke();
      ctx.fillStyle = v === 0 ? '#C9421A' : '#6D6A62';
      ctx.fillText(`${v > 0 ? '+' : ''}${v} pp`, x - 16, H - 12);
    }
    ctx.fillStyle = '#C9421A';
    ctx.fillText('No improvement (0 pp)', xOf(0) - 56, 17);

    const drawRow = (label, lo, mid, hi, y, color) => {
      ctx.fillStyle = '#18181B';
      ctx.font = '600 13px Space Grotesk, sans-serif';
      ctx.fillText(label, 14, y + 4);

      ctx.strokeStyle = color;
      ctx.lineWidth = 6;
      ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(xOf(lo), y); ctx.lineTo(xOf(hi), y); ctx.stroke();

      ctx.fillStyle = '#FFFFFF';
      ctx.strokeStyle = color;
      ctx.lineWidth = 3;
      ctx.beginPath(); ctx.arc(xOf(mid), y, 6, 0, Math.PI * 2); ctx.fill(); ctx.stroke();

      ctx.fillStyle = '#4E4C46';
      ctx.font = '600 11px JetBrains Mono, monospace';
      const ciLabel = `95% CI: [${lo.toFixed(2)}, ${hi.toFixed(2)}] pp`;
      const lw = ctx.measureText(ciLabel).width;
      const lx = Math.max(padL + 4, Math.min(W - padR - lw - 4, xOf(mid) - lw / 2));
      ctx.fillText(ciLabel, lx, y - 14);
    };

    drawRow('Clip-level 95% CI', cLo, cMid, cHi, 82, '#0F6E66');
    drawRow('Speaker-clustered CI', kLo, kMid, kHi, 146, kHi < 0 ? '#0F6E66' : '#C9421A');

    const clipPass = cHi < 0;
    const clusPass = kHi < 0;
    document.getElementById('sim-verdicts').innerHTML = `
      <div class="verdict-box">
        <span class="verdict-badge ${clipPass ? 'vb-ship' : 'vb-hold'}">Clip-by-Clip Gate: ${clipPass ? 'LOOKS LIKE A WIN' : 'HOLD'}</span>
        <div>95% CI: <code>[${cLo.toFixed(2)}, ${cHi.toFixed(2)}] pp</code> (pretends all ${flat.length} clips came from separate people).</div>
      </div>
      <div class="verdict-box">
        <span class="verdict-badge ${clusPass ? 'vb-ship' : 'vb-hold'}">Speaker-by-Speaker Gate: ${clusPass ? 'REAL WIN' : 'HOLD — TOO FEW SPEAKERS'}</span>
        <div>95% CI: <code>[${kLo.toFixed(2)}, ${kHi.toFixed(2)}] pp</code> resampling across ${nSpk} people. ${!clusPass && clipPass ? '<strong>Caught a false ship!</strong>' : ''}</div>
      </div>`;
  }

  [simDelta, simSkew, simSpeakers].forEach((el) => el.addEventListener('input', runBootstrapSim));
  document.getElementById('sim-run-btn').addEventListener('click', runBootstrapSim);
  runBootstrapSim();

  /* ==================== 5. CARD 4: PARETO & TYTO EXPLORER ==================== */
  const envSnr = document.getElementById('env-snr');
  const envInterf = document.getElementById('env-interferer');
  const envReverb = document.getElementById('env-reverb');
  let gateMode = 'adaptive';

  document.querySelectorAll('#gate-mode-pills .mini-pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#gate-mode-pills .mini-pill').forEach((b) => b.classList.remove('is-active'));
      btn.classList.add('is-active');
      gateMode = btn.dataset.mode;
      renderPareto();
    });
  });

  function renderPareto() {
    const snr = Number(envSnr.value);
    const interf = Number(envInterf.value);
    const reverb = Number(envReverb.value);
    document.getElementById('env-snr-val').textContent = `${snr} dB`;
    document.getElementById('env-interferer-val').textContent = `${interf}%`;
    document.getElementById('env-reverb-val').textContent = `${reverb}%`;

    const noiseRisk = Math.max(0, Math.min(100, Math.round((24 - snr) * 4.2)));
    const dims = [
      { name: 'interfering_speech', val: interf },
      { name: 'noise', val: noiseRisk },
      { name: 'speaker_reverb', val: reverb },
      { name: 'speaker_loudness', val: Math.max(12, Math.round(35 - snr * 0.8)) },
      { name: 'packet_loss', val: 8 },
      { name: 'codec_degradation', val: 14 },
    ];
    document.getElementById('tyto-bars').innerHTML = dims.map((d) => {
      const col = d.val > 60 ? '#C9421A' : d.val > 30 ? '#D97706' : '#0F6E66';
      return `<div class="tyto-row"><span>${d.name}</span><div class="tyto-track"><div class="tyto-fill" style="width:${d.val}%;background:${col}"></div></div><span>${d.val}%</span></div>`;
    }).join('');

    // Enhancement strength recommendation
    let strength = 0;
    if (gateMode === 'vf23') strength = 1.0;
    else if (gateMode === 'raw') strength = 0.0;
    else {
      // Adaptive: gentle/bypass when interfering_speech low & SNR > 12 dB; ramp hard on competing talker or <8 dB SNR
      const sInterf = interf / 100;
      const sNoise = snr < 10 ? (10 - snr) / 10 : 0;
      const sRev = (reverb / 100) * 0.45;
      strength = Math.max(0, Math.min(1, Math.max(sInterf * 1.15, sNoise * 0.9, sRev)));
    }

    const canvas = document.getElementById('pareto-canvas');
    const ctx = canvas.getContext('2d');
    const W = canvas.width, H = canvas.height;
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, W, H);

    const pL = 68, pR = 22, pT = 30, pB = 42;
    const xOf = (lone) => pL + ((lone - 6) / 24) * (W - pL - pR);       // 6% to 30%
    const yOf = (comp) => H - pB - ((comp - 12) / 28) * (H - pT - pB); // 12% to 40%

    // Axes & grid
    ctx.strokeStyle = '#ECE8DF';
    ctx.lineWidth = 1;
    ctx.font = '11px JetBrains Mono, monospace';
    for (let x = 8; x <= 28; x += 4) {
      const px = xOf(x);
      ctx.beginPath(); ctx.moveTo(px, pT); ctx.lineTo(px, H - pB); ctx.stroke();
      ctx.fillStyle = '#6D6A62'; ctx.fillText(`${x}%`, px - 10, H - 22);
    }
    for (let y = 15; y <= 35; y += 5) {
      const py = yOf(y);
      ctx.beginPath(); ctx.moveTo(pL, py); ctx.lineTo(W - pR, py); ctx.stroke();
      ctx.fillStyle = '#6D6A62'; ctx.fillText(`${y}%`, 28, py + 4);
    }
    ctx.fillStyle = '#4E4C46';
    ctx.font = '600 11px Inter, sans-serif';
    ctx.fillText('Lone Quiet Speaker WER (lower = less over-deletion) →', pL + 40, H - 6);
    ctx.save();
    ctx.translate(14, H / 2 + 65);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText('Competing-Talker WER →', 0, 0);
    ctx.restore();

    // Dashed adaptive hypothesis frontier (Raw -> Adaptive Sweet Spot -> VF 2.3)
    ctx.save();
    ctx.strokeStyle = '#0F6E66';
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 4]);
    ctx.beginPath();
    ctx.moveTo(xOf(9.4), yOf(33.2));
    ctx.quadraticCurveTo(xOf(9.8), yOf(18.6), xOf(12.1), yOf(18.3));
    ctx.stroke();
    ctx.restore();

    // Verified public Nov 2026 operating points
    const pts = [
      { label: 'Raw (9.4% / 33.2%)', x: 9.4, y: 33.2, col: '#6D6A62', dx: 8, dy: 4 },
      { label: 'VF 2.2 L (26.1% / 18.5%)', x: 26.1, y: 18.5, col: '#D97706', dx: -135, dy: -10 },
      { label: 'VF 2.3 L (12.1% / 18.3%)', x: 12.1, y: 18.3, col: '#3B4998', dx: 10, dy: 14 },
    ];
    for (const pt of pts) {
      ctx.fillStyle = pt.col;
      ctx.beginPath(); ctx.arc(xOf(pt.x), yOf(pt.y), 6, 0, Math.PI * 2); ctx.fill();
      ctx.font = '600 11px JetBrains Mono, monospace';
      ctx.fillText(pt.label, xOf(pt.x) + pt.dx, yOf(pt.y) + pt.dy);
    }

    // Current active policy dot
    const curLone = gateMode === 'raw' ? 9.4 : gateMode === 'vf23' ? 12.1 : 9.4 + strength * 2.5 * (interf > 25 ? 0.55 : 0.35);
    const curComp = gateMode === 'raw' ? 33.2 : gateMode === 'vf23' ? 18.3 : 33.2 - (33.2 - 18.4) * Math.pow(strength, 0.65);
    ctx.fillStyle = '#C9421A';
    ctx.strokeStyle = '#FFFFFF';
    ctx.lineWidth = 2.5;
    ctx.beginPath(); ctx.arc(xOf(curLone), yOf(curComp), 8, 0, Math.PI * 2); ctx.fill(); ctx.stroke();

    document.getElementById('gate-readout').innerHTML = `
      <strong>Mode:</strong> <code>${gateMode === 'adaptive' ? 'Tyto-Adaptive' : gateMode === 'vf23' ? 'Always-On VF 2.3' : 'Off (Raw)'}</code> ·
      Dialed <code>enhancement_level = ${(strength * 100).toFixed(0)}%</code> ·
      ${strength < 0.25 ? 'Quiet lone caller — barely touching the audio keeps soft consonant starts intact (no +2.7 pp quiet-caller penalty).'
        : strength < 0.7 ? 'Moderate room noise/echo — light isolation keeps turn-taking steady without swallowing quiet words.'
        : 'Loud competing talker or harsh noise — full Voice Focus kicks in so background chatter doesn’t flood the transcript.'}`;
  }

  [envSnr, envInterf, envReverb].forEach((el) => el.addEventListener('input', renderPareto));
  renderPareto();

  /* ==================== 6. CARD 5: 9-MODEL HINGLISH BENCHMARK ==================== */
  const HINGLISH_MODELS = [
    { name: 'Trelis whisper-hinglish', wer: 0.308, cer: 0.173, note: 'Devanagari drift' },
    { name: 'Oriserve Apex', wer: 0.312, cer: 0.169, chosen: true, note: 'Chosen · Apache-2.0 · Roman · RTF 0.011' },
    { name: 'Oriserve Swift', wer: 0.338, cer: 0.141, note: 'Best raw CER' },
    { name: 'whisper-turbo', wer: 0.350, cer: 0.231, note: 'Translates Hindi→EN' },
    { name: 'Qwen3-ASR-1.7B', wer: 0.354, cer: 0.203, note: 'Used as agreement cross-check' },
    { name: 'shunya', wer: 0.372, cer: 0.228, note: 'Devanagari drift' },
    { name: 'whisper-large-v3', wer: 0.373, cer: 0.255, note: 'Translates Hindi→EN' },
    { name: 'Oriserve Prime', wer: 0.403, cer: 0.267, note: 'Higher latency' },
    { name: 'Srota-0.6B', wer: 1.030, cer: 0.850, loop: true, note: 'Repetition loops' },
  ];

  function renderHinglishBars(sortKey = 'wer') {
    const sorted = [...HINGLISH_MODELS].sort((a, b) => a[sortKey] - b[sortKey]);
    const maxVal = sortKey === 'wer' ? 1.05 : 0.9;
    document.getElementById('hinglish-bars').innerHTML = sorted.map((m) => {
      const pct = Math.min(100, (m[sortKey] / maxVal) * 100);
      const cls = m.chosen ? 'is-chosen' : m.loop ? 'is-loop' : '';
      return `
        <div class="bench-row ${cls}" title="${m.note}">
          <span class="bench-name">${m.name} ${m.chosen ? '<span class="bench-badge">SERVED</span>' : ''}</span>
          <div class="bench-track"><div class="bench-fill" style="width:${pct}%"></div></div>
          <span class="bench-nums">WER ${(m.wer * 100).toFixed(1)}% · CER ${(m.cer * 100).toFixed(1)}%</span>
        </div>`;
    }).join('');
  }

  document.querySelectorAll('.sort-controls .mini-pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.sort-controls .mini-pill').forEach((b) => b.classList.remove('is-active'));
      btn.classList.add('is-active');
      renderHinglishBars(btn.dataset.sort);
    });
  });
  renderHinglishBars('wer');

  /* ==================== 7. CARD 8: LAKEHOUSE PIPELINE STAGES ==================== */
  const STAGES = [
    {
      num: '01',
      name: 'Ingest & License',
      title: 'Hash Every Clip & Lock Down Consent at the Door',
      desc: 'Before a recording lands in Parquet, hash the audio so duplicates get rejected on sight, attach machine-readable license & consent info, and run a quick PII check. Stops messy files or unclear rights from sneaking into training or customer evals.',
      chips: ['SHA-256 dedup', 'License & consent card', 'PII check', 'Versioned HF Parquet'],
    },
    {
      num: '02',
      name: 'Audio Physics',
      title: 'Measure What Is Actually Inside the Waveform Once',
      desc: 'Compute loudness (BS.1770 LUFS), noise level, room echo proxy, clipping %, and real 95%/99% frequency bandwidth (catching cheap 8 kHz phone audio disguised inside a 48 kHz WAV!) plus Tyto’s 6 dimensions once at ingest — then query any slice in milliseconds with DuckDB.',
      chips: ['BS.1770 loudness', 'Real bandwidth vs header', 'Echo / clipping %', 'Tyto 6-dim tags'],
    },
    {
      num: '03',
      name: 'Leak Firewall',
      title: 'Stop the Same Voice from Showing Up in Both Train & Test',
      desc: 'As you scale from 96 to 1,000+ datasets, messy speaker IDs can’t be trusted. Run fast ECAPA/WavLM voice embeddings across incoming splits and block any train clip whose voice matches a locked eval speaker — so benchmark gains always reflect real generalization.',
      chips: ['ECAPA / WavLM voice check', 'Cross-split collision block', 'Speaker balance check'],
    },
    {
      num: '04',
      name: 'Live Eval',
      title: 'Repeatable 1.0× Streaming Runs & Honest Error Bars',
      desc: 'Run cached 1.0× real-time streaming STT sweeps via uv + SkyPilot (always saving raw transcripts first!), normalize cleanly with extended-wer-normalizer, split errors into Deletions / Substitutions / Insertions, and run speaker-clustered bootstrap CIs before calling a winner.',
      chips: ['uv + SkyPilot', 'Cached 1.0× streaming STT', 'D / S / I + word-start slice', 'Speaker-clustered CI'],
    },
    {
      num: '05',
      name: '1-Hr Report',
      title: 'Turn Custom Customer Benchmarks into a Fast Playable Report',
      desc: 'Plug ai-coustics/skills into an automated HTML report builder: before/after WER, parameter sweep, and playable worst/best clips side by side. Turns days of manual benchmark plumbing into under an hour.',
      chips: ['ai-coustics/skills', 'Playable HTML report', 'Before/after clip player', 'Fast customer proof'],
    },
  ];

  const stageStrip = document.getElementById('stage-strip');
  const stageDetail = document.getElementById('stage-detail');

  function renderStage(idx) {
    const s = STAGES[idx];
    stageStrip.querySelectorAll('.stage-tab').forEach((b, i) => {
      b.classList.toggle('is-active', i === idx);
      b.setAttribute('aria-selected', String(i === idx));
    });
    stageDetail.innerHTML = `
      <h3>${s.num} · ${s.title}</h3>
      <p>${s.desc}</p>
      <div class="stage-chips">${s.chips.map((c) => `<span class="stage-chip">${c}</span>`).join('')}</div>`;
  }

  stageStrip.innerHTML = STAGES.map((s, idx) => `
    <button type="button" class="stage-tab ${idx === 0 ? 'is-active' : ''}" role="tab" aria-selected="${idx === 0}" data-sidx="${idx}">
      <span class="st-num">STAGE ${s.num}</span>
      <span class="st-name">${s.name}</span>
    </button>`).join('');
  stageStrip.querySelectorAll('.stage-tab').forEach((b) => {
    b.addEventListener('click', () => renderStage(Number(b.dataset.sidx)));
  });
  renderStage(0);

  // Initial counter sync
  syncAccordionState();
})();
