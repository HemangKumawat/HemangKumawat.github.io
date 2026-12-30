/* Sonometry Live Playable Report Controller — Zero External Dependencies */
(() => {
  'use strict';

  let DATA = null;
  let physFilter = 'all';
  let physMode = 'bw_lufs';
  let activeSttModel = 'large-v3';
  let activeMrModel = 'large-v3';
  let activeRoomIdx = 2; // default to Negative-DRR Tiled Bathroom or Reverberant Hall
  let activeCaseIdx = 0;
  let activeTrackIdx = 0;
  let activeDuckIdx = 0;

  let audioCtx = null;
  let analyser = null;
  let mediaSrc = null;
  let rafId = null;

  const DS_COLORS = {
    dawn_chorus_en: '#0F6E66',
    aic_test_calls_en: '#3B4998',
    aic_drive_thru_intercom_en: '#C9421A',
    voice_focus_examples: '#D97706',
    hemang_hinglish_voice: '#7C3AED',
  };
  const DS_LABELS = {
    dawn_chorus_en: 'ai-coustics · Dawn Chorus (450)',
    aic_test_calls_en: 'ai-coustics · Test Calls (110)',
    aic_drive_thru_intercom_en: 'ai-coustics · Drive-Thru (34)',
    voice_focus_examples: 'ai-coustics · VF Examples (10)',
    hemang_hinglish_voice: 'MY DATA · Hinglish Phone (109)',
  };

  // Presentation Zoom
  let zoom = 1;
  const setZoom = (v) => {
    zoom = Math.max(0.85, Math.min(1.3, Math.round(v * 100) / 100));
    document.documentElement.style.setProperty('--zoom-scale', String(zoom));
    document.getElementById('zoom-reset').textContent = `${Math.round(zoom * 100)}%`;
  };
  document.getElementById('zoom-in').addEventListener('click', () => setZoom(zoom + 0.08));
  document.getElementById('zoom-out').addEventListener('click', () => setZoom(zoom - 0.08));
  document.getElementById('zoom-reset').addEventListener('click', () => setZoom(1));

  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
  }

  /* ==================== 1. KPI RIBBON & HEADLINE FINDINGS ==================== */
  function renderHeaderAndFindings() {
    const t = DATA.totals;
    const ec = DATA.ecapa_audit;
    const kpis = [
      { val: `${t.catalog_clips}`, lbl: `${t.official_aic_clips} ai-coustics + ${t.hinglish_clips} Hinglish clips`, cls: '' },
      { val: `${t.total_stt_runs_scored.toLocaleString()}`, lbl: 'Cached GPU STT runs (3 models)', cls: 'is-teal' },
      { val: `${t.mit_real_rooms} rooms`, lbl: `Real MIT RIRs · ${t.multi_room_stress_clips} stress clips`, cls: '' },
      { val: `${ec.cross_dataset_clip_pairs_ge_065_count} leaks`, lbl: `ECAPA cross-dataset pairs ≥ 0.65`, cls: 'is-accent' },
      { val: `${t.container_rate_lies} lies`, lbl: '48 kHz files w/ BW99 < 45% Nyquist', cls: 'is-accent' },
      { val: `${t.lean4_theorems} / 0`, lbl: 'Lean 4 theorems / sorry · 0 Rust unsafe', cls: 'is-teal' },
    ];
    document.getElementById('kpi-ribbon').innerHTML = kpis.map((k) =>
      `<div class="kpi-card"><span class="kpi-val ${k.cls}">${esc(k.val)}</span><span class="kpi-lbl">${esc(k.lbl)}</span></div>`
    ).join('');

    const dcLv3Mix = DATA.summary_matrix['dawn_chorus_en|mix|large-v3'] || {};
    const dcLv3Sp = DATA.summary_matrix['dawn_chorus_en|speech|large-v3'] || {};
    const dcHum = DATA.dawn_chorus_slices?.['large-v3']?.by_speech_source?.human || {};
    const dcMach = DATA.dawn_chorus_slices?.['large-v3']?.by_speech_source?.machine || {};
    const ltiGate = DATA.bootstrap_gates.dawn_mix_vs_lti_eq_large_v3 || {};
    const dtGate = DATA.bootstrap_gates.drive_thru_small_vs_large_v3 || {};
    const drift = ec.dawn_chorus_speech_vs_mix_drift || {};

    const findings = [
      {
        num: `${t.exact_file_dups}/10 exact dups`,
        cls: '',
        title: 'SHA-256 & ECAPA Caught 100% Reuse + Unlabeled Speaker Match',
        body: `All 10 clips of voice_focus_examples are byte-identical SHA-256 duplicates of aic_test_calls_en (saving 30 cached STT runs). ECAPA-TDNN also flagged cos=0.643 between test_calls:1 and drive_thru:4 across renumbered IDs.`,
      },
      {
        num: `${drift.below_060_pct ?? '—'}% drift < 0.60`,
        cls: '',
        title: 'Competing Speech Breaks Naive Leak Firewalls',
        body: `On Dawn Chorus, mean ECAPA cosine between clean foreground speech and its own noisy mix drops to ${drift.mean_cosine_speech_vs_mix ?? '—'} — ${drift.below_060_pct ?? '—'}% fall below 0.60. Lakehouse leak-checks must embed isolated foreground stems or calibrate lower thresholds.`,
      },
      {
        num: `${dcHum.wer_ext_pct ?? '—'}% vs ${dcMach.wer_ext_pct ?? '—'}%`,
        cls: 'is-teal',
        title: 'Human Speech Is 2.86× Harder Than Machine TTS in Dawn Chorus',
        body: `Pooled Dawn Chorus mix WER (${dcLv3Mix.wer_ext_pct ?? '—'}%) hides a huge split: human foreground (294 clips) hits ${dcHum.wer_ext_pct ?? '—'}% WER (10.9% critical flips) vs ${dcMach.wer_ext_pct ?? '—'}% on machine TTS (156 clips). Classical LTI EQ moved mix WER ${ltiGate.observed_delta_pp > 0 ? '+' : ''}${ltiGate.observed_delta_pp ?? '—'} pp (${ltiGate.verdict || '—'}).`,
      },
      {
        num: `${t.container_rate_lies}/34 rate lies`,
        cls: 'is-indigo',
        title: '100% of Drive-Thru 48 kHz Files Lie + +2–4.7 pp Norm Inflation',
        body: `All 34 Drive-Thru WAVs are stamped 48 kHz yet average 8.43 kHz BW99 and −37.9 LUFS. Naive WER inflates errors +2.00 pp (Dawn Chorus) to +4.66 pp (VF Examples) vs. Joschka's extended-wer-normalizer.`,
      },
    ];
    document.getElementById('findings-grid').innerHTML = findings.map((f) =>
      `<article class="finding-card"><span class="finding-num ${f.cls}">${esc(f.num)}</span><div class="finding-title">${esc(f.title)}</div><p class="finding-body">${esc(f.body)}</p></article>`
    ).join('');

    document.getElementById('footer-stamp').textContent = `Built ${DATA.generated_at_utc} · Scoring + DuckDB: ${DATA.pipeline_wall_s}s`;
  }

  /* ==================== 2. STAGES 1-2: PHYSICS SCATTER & TABLE ==================== */
  let plottedPts = [];
  function drawPhysicsScatter() {
    const canvas = document.getElementById('physics-scatter');
    const ctx = canvas.getContext('2d');
    const W = canvas.width, H = canvas.height;
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, W, H);

    const pts = DATA.scatter_points.filter((p) => physFilter === 'all' || p.ds === physFilter);
    const pL = 76, pR = 24, pT = 24, pB = 42;
    const isBw = physMode === 'bw_lufs';
    const xMin = isBw ? -55 : -25;
    const xMax = isBw ? -5 : 15;
    const yMin = isBw ? 0 : 0;
    const yMax = isBw ? 12 : 100;

    const xOf = (v) => pL + ((Math.max(xMin, Math.min(xMax, v)) - xMin) / (xMax - xMin)) * (W - pL - pR);
    const yOf = (v) => H - pB - ((Math.max(yMin, Math.min(yMax, v)) - yMin) / (yMax - yMin)) * (H - pT - pB);

    // Grid
    ctx.strokeStyle = '#ECE8DF';
    ctx.lineWidth = 1;
    ctx.font = '11px JetBrains Mono, monospace';
    for (let i = 0; i <= 5; i++) {
      const xv = xMin + (i / 5) * (xMax - xMin);
      const px = xOf(xv);
      ctx.beginPath(); ctx.moveTo(px, pT); ctx.lineTo(px, H - pB); ctx.stroke();
      ctx.fillStyle = '#6D6A62';
      ctx.fillText(isBw ? `${xv.toFixed(0)} LUFS` : `${xv > 0 ? '+' : ''}${xv.toFixed(0)} dB`, px - 22, H - 20);

      const yv = yMin + (i / 5) * (yMax - yMin);
      const py = yOf(yv);
      ctx.beginPath(); ctx.moveTo(pL, py); ctx.lineTo(W - pR, py); ctx.stroke();
      ctx.fillText(isBw ? `${yv.toFixed(1)}k` : `${yv.toFixed(0)}%`, 26, py + 4);
    }

    // Highlight threshold line
    ctx.save();
    ctx.setLineDash([5, 4]);
    ctx.strokeStyle = '#C9421A';
    ctx.lineWidth = 1.4;
    if (isBw) {
      const xq = xOf(-35);
      ctx.beginPath(); ctx.moveTo(xq, pT); ctx.lineTo(xq, H - pB); ctx.stroke();
      ctx.fillStyle = '#C9421A';
      ctx.fillText('Quiet mic <-35 LUFS', xq + 6, pT + 14);
    } else {
      const yl = yOf(45);
      ctx.beginPath(); ctx.moveTo(pL, yl); ctx.lineTo(W - pR, yl); ctx.stroke();
      ctx.fillStyle = '#C9421A';
      ctx.fillText('Container-rate lie ceiling (45% Nyquist)', pL + 8, yl - 6);
    }
    ctx.restore();

    // Axis titles
    ctx.fillStyle = '#4E4C46';
    ctx.font = '600 11px Inter, sans-serif';
    ctx.fillText(isBw ? 'Integrated Loudness (ITU-R BS.1770-4 LUFS) →' : 'Mud-to-Body Ratio (200–450 Hz vs 450–1200 Hz, dB) →', W / 2 - 140, H - 4);
    ctx.save();
    ctx.translate(14, H / 2 + 65);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText(isBw ? 'Effective BW99 (kHz)' : 'BW99 / Nyquist (%)', 0, 0);
    ctx.restore();

    plottedPts = [];
    for (const p of pts) {
      const xv = isBw ? p.lufs : p.mud;
      const yv = isBw ? p.bw99 / 1000 : p.bw_rat * 100;
      const px = xOf(xv);
      const py = yOf(yv);
      plottedPts.push({ px, py, p });
      ctx.fillStyle = DS_COLORS[p.ds] || '#18181B';
      ctx.globalAlpha = p.lie ? 0.95 : 0.62;
      ctx.beginPath();
      ctx.arc(px, py, p.lie ? 5 : 3.6, 0, Math.PI * 2);
      ctx.fill();
      if (p.lie) {
        ctx.strokeStyle = '#18181B';
        ctx.lineWidth = 1.2;
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;

    // In-canvas color legend (top-right) so My Data vs Public HF sets are unmistakable
    const legItems = [
      { k: 'hemang_hinglish_voice', t: 'MY DATA: Hinglish Phone (109)', bold: true },
      { k: 'dawn_chorus_en', t: 'Public: Dawn Chorus (450)' },
      { k: 'aic_test_calls_en', t: 'Public: Test Calls (110)' },
      { k: 'aic_drive_thru_intercom_en', t: 'Public: Drive-Thru (34 · 48kHz lie)' },
      { k: 'voice_focus_examples', t: 'Public: VF Examples (10)' },
    ];
    const lx = W - 266, ly = pT + 6, lw = 240, lh = legItems.length * 18 + 12;
    ctx.fillStyle = 'rgba(255,255,255,0.93)';
    ctx.strokeStyle = '#DDD7CA';
    ctx.lineWidth = 1;
    ctx.fillRect(lx, ly, lw, lh);
    ctx.strokeRect(lx, ly, lw, lh);
    legItems.forEach((it, i) => {
      const y = ly + 16 + i * 18;
      ctx.fillStyle = DS_COLORS[it.k];
      ctx.beginPath(); ctx.arc(lx + 12, y - 4, 4.5, 0, Math.PI * 2); ctx.fill();
      if (it.k === 'aic_drive_thru_intercom_en') {
        ctx.strokeStyle = '#18181B'; ctx.lineWidth = 1; ctx.stroke();
      }
      ctx.fillStyle = it.bold ? '#5B21B6' : '#18181B';
      ctx.font = it.bold ? '700 11px Inter, sans-serif' : '500 11px Inter, sans-serif';
      ctx.fillText(it.t, lx + 23, y);
    });
  }

  function setupPhysicsSection() {
    const host = document.getElementById('phys-ds-filters');
    const keys = ['all', 'hemang_hinglish_voice', 'dawn_chorus_en', 'aic_test_calls_en', 'aic_drive_thru_intercom_en', 'voice_focus_examples'];
    host.innerHTML = keys.map((k) => {
      const dot = k === 'all' ? '' : `<span style="display:inline-block;width:9px;height:9px;border-radius:50%;background:${DS_COLORS[k]};${k === 'aic_drive_thru_intercom_en' ? 'border:1.2px solid #18181B;' : ''}"></span>`;
      const extraStyle = k === 'hemang_hinglish_voice' ? ' style="border-color:#7C3AED;color:#5B21B6;background:#F5F0FF;"' : '';
      return `<button type="button" class="mini-pill ${k === 'all' ? 'is-active' : ''}" data-ds="${k}"${extraStyle}>${dot}${k === 'all' ? 'All 713 Clips' : DS_LABELS[k]}</button>`;
    }).join('');
    host.querySelectorAll('.mini-pill').forEach((b) => {
      b.addEventListener('click', () => {
        host.querySelectorAll('.mini-pill').forEach((x) => x.classList.remove('is-active'));
        b.classList.add('is-active');
        physFilter = b.dataset.ds;
        drawPhysicsScatter();
      });
    });
    document.querySelectorAll('#phys-mode-toggle .mini-pill').forEach((b) => {
      b.addEventListener('click', () => {
        document.querySelectorAll('#phys-mode-toggle .mini-pill').forEach((x) => x.classList.remove('is-active'));
        b.classList.add('is-active');
        physMode = b.dataset.mode;
        drawPhysicsScatter();
      });
    });

    const canvas = document.getElementById('physics-scatter');
    const hoverBar = document.getElementById('physics-hover');
    canvas.addEventListener('mousemove', (e) => {
      const rect = canvas.getBoundingClientRect();
      const mx = ((e.clientX - rect.left) / rect.width) * canvas.width;
      const my = ((e.clientY - rect.top) / rect.height) * canvas.height;
      let best = null, bestD = 225;
      for (const item of plottedPts) {
        const d = (item.px - mx) ** 2 + (item.py - my) ** 2;
        if (d < bestD) { bestD = d; best = item.p; }
      }
      if (best) {
        hoverBar.textContent = `${best.ds} · ${best.id} (spk: ${best.spk}) | SR ${(best.sr/1000).toFixed(0)} kHz · BW99 ${(best.bw99/1000).toFixed(2)} kHz (${(best.bw_rat*100).toFixed(1)}% Nyq) · ${best.lufs} LUFS · Mud/Body ${best.mud > 0 ? '+' : ''}${best.mud} dB${best.lie ? ' · ⚠ CONTAINER RATE LIE' : ''}`;
      }
    });

    // Render DuckDB Query 0 (Dataset Physics Summary) directly here
    const q0 = DATA.duckdb_queries[0];
    if (q0) {
      document.getElementById('physics-summary-table').innerHTML = renderTable(q0.columns, q0.rows);
    }
    drawPhysicsScatter();
  }

  function renderTable(cols, rows) {
    const head = `<thead><tr>${cols.map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead>`;
    const body = `<tbody>${rows.map((r) => `<tr>${r.map((v) => {
      const isNum = typeof v === 'number';
      return `<td class="${isNum ? 'num' : ''}">${esc(v)}</td>`;
    }).join('')}</tr>`).join('')}</tbody>`;
    return `<table>${head}${body}</table>`;
  }

  /* ==================== 3. STAGE 3: ECAPA VOICE LEAKAGE FIREWALL ==================== */
  function renderEcapaSection() {
    const ec = DATA.ecapa_audit;
    const names = ['dawn_chorus_en', 'aic_test_calls_en', 'aic_drive_thru_intercom_en', 'voice_focus_examples', 'hemang_hinglish_voice'];
    const shortNames = {
      dawn_chorus_en: 'Dawn Chorus',
      aic_test_calls_en: 'Test Calls',
      aic_drive_thru_intercom_en: 'Drive-Thru',
      voice_focus_examples: 'VF Examples',
      hemang_hinglish_voice: 'Hinglish',
    };

    let html = '<table><thead><tr><th>Dataset</th>' + names.map((n) => `<th>${shortNames[n]}</th>`).join('') + '</tr></thead><tbody>';
    ec.cross_dataset_matrix.forEach((row, i) => {
      html += `<tr><td><strong>${shortNames[names[i]]}</strong></td>`;
      row.forEach((cell, j) => {
        const c = cell.max_cos;
        const bg = i === j ? '#EFECE4' : c >= 0.75 ? '#FDEEE8' : c >= 0.58 ? '#FDF3E1' : '#E6F4F2';
        const fg = i === j ? '#4E4C46' : c >= 0.75 ? '#C9421A' : c >= 0.58 ? '#A15C07' : '#0F6E66';
        html += `<td><div class="heat-cell" style="background:${bg};color:${fg}">${c.toFixed(3)}<div style="font-size:0.68rem;font-weight:500">${cell.pairs_ge_65} pairs</div></div></td>`;
      });
      html += '</tr>';
    });
    html += '</tbody></table>';
    document.getElementById('ecapa-matrix-wrap').innerHTML = html;

    const dr = ec.dawn_chorus_speech_vs_mix_drift;
    document.getElementById('ecapa-drift-box').innerHTML = `
      <div class="drift-grid">
        <div class="drift-tile"><strong>${dr.mean_cosine_speech_vs_mix}</strong><span>Mean cos(speech, mix)</span></div>
        <div class="drift-tile"><strong>${dr.p10_cosine}</strong><span>10th pct (worst mixes)</span></div>
        <div class="drift-tile"><strong>${dr.p50_cosine}</strong><span>Median cosine</span></div>
        <div class="drift-tile"><strong style="color:var(--accent)">${dr.below_060_pct}%</strong><span>Drop below 0.60</span></div>
      </div>
      <p class="micro-note">Across ${dr.n_pairs} Dawn Chorus pairs, competing background speakers pull raw-mix ECAPA embeddings below 0.60 on nearly 1 in 4 clips — proving noisy-mix firewalls need foreground isolation or dual-threshold review.</p>`;

    const hf = ec.hinglish_train_vs_heldout_firewall;
    document.getElementById('hinglish-firewall-box').innerHTML = `
      <div class="drift-grid">
        <div class="drift-tile"><strong>${hf.n_train} / ${hf.n_heldout}</strong><span>Train / Held-out</span></div>
        <div class="drift-tile"><strong style="color:var(--accent)">${hf.heldout_clips_matching_train_ge_065}/${hf.n_heldout}</strong><span>Held-out ≥ 0.65 match</span></div>
        <div class="drift-tile"><strong>${hf.mean_max_cosine_to_train}</strong><span>Mean max cosine</span></div>
      </div>
      <p class="micro-note">${esc(hf.verdict || '')}</p>`;

    const colRows = ec.cross_dataset_collisions_ge_055.slice(0, 12).map((c) => [
      c.cosine.toFixed(4),
      `${c.dataset_a} (${c.speaker_a})`,
      c.clip_a,
      `${c.dataset_b} (${c.speaker_b})`,
      c.clip_b,
      c.cosine >= 0.90 ? 'EXACT / CLONE' : c.cosine >= 0.63 ? 'LIKELY SAME VOICE' : 'REVIEW',
    ]);
    document.getElementById('ecapa-collisions-table').innerHTML = renderTable(
      ['ECAPA Cos', 'Dataset A (speaker_id)', 'Clip A', 'Dataset B (speaker_id)', 'Clip B', 'Firewall Status'],
      colRows
    );
  }

  /* ==================== 4. STAGE 4: MULTI-STT & RUST BOOTSTRAP FOREST ==================== */
  function renderSttSection() {
    const m = activeSttModel;
    const rows = [
      { key: `dawn_chorus_en|speech|${m}`, label: 'Dawn Chorus · Clean Studio', sub: '450 clips · foreground ceiling' },
      { key: `dawn_chorus_en|mix|${m}`, label: 'Dawn Chorus · Noisy Mix', sub: '450 clips · competing talker + real codec' },
      { key: `dawn_chorus_en|lti_eq|${m}`, label: 'Dawn Chorus · Mix + Classical LTI EQ', sub: '64 clips · 120Hz HP + 300Hz cut + 2.8kHz boost' },
      { key: `aic_test_calls_en|mix|${m}`, label: 'AIC Test Calls · Far-End Phone', sub: '110 clips · 16 kHz trimmed calls' },
      { key: `aic_drive_thru_intercom_en|mix|${m}`, label: 'Berlin Drive-Thru Intercom', sub: '34 clips · 48 kHz container / 4 speakers' },
      { key: `voice_focus_examples|mix|${m}`, label: 'Voice Focus Examples', sub: '10 clips · hard background speech' },
    ];

    const maxWer = Math.max(45, ...rows.map((r) => (DATA.summary_matrix[r.key]?.wer_ext_pct || 0) + 5));
    let html = `<div class="sdi-legend-bar">
      <span><span class="leg-dot seg-s"></span>Substitutions (S)</span>
      <span><span class="leg-dot seg-d"></span>Deletions (D — missing words!)</span>
      <span><span class="leg-dot seg-i"></span>Insertions (I — background leaks!)</span>
    </div>`;

    for (const r of rows) {
      const st = DATA.summary_matrix[r.key];
      if (!st) continue;
      const wS = Math.min(100, (st.sub_pct / maxWer) * 100);
      const wD = Math.min(100 - wS, (st.del_pct / maxWer) * 100);
      const wI = Math.min(100 - wS - wD, (st.ins_pct / maxWer) * 100);
      html += `
        <div class="sdi-row">
          <div class="sdi-label">${esc(r.label)}<span class="sdi-sub">${esc(r.sub)} · ${st.n_speakers} spk</span></div>
          <div class="sdi-track" title="S:${st.sub_pct}% D:${st.del_pct}% I:${st.ins_pct}%">
            <div class="seg-s" style="width:${wS}%"></div>
            <div class="seg-d" style="width:${wD}%"></div>
            <div class="seg-i" style="width:${wI}%"></div>
          </div>
          <div class="sdi-nums"><strong>${st.wer_ext_pct.toFixed(1)}%</strong> ext <span style="color:var(--ink-subtle)">(${st.wer_naive_pct.toFixed(1)}% raw · ${st.norm_inflation_pp >= 0 ? '+' : ''}${st.norm_inflation_pp.toFixed(1)}pp)</span></div>
        </div>`;
    }
    const sl = DATA.dawn_chorus_slices?.[m]?.by_speech_source;
    if (sl?.human && sl?.machine) {
      html += `<div class="hover-bar" style="margin-top:6px"><strong>Dawn Chorus Foreground Slice (${esc(m)}):</strong> Real Human Speech (${sl.human.n_clips} clips, ${sl.human.n_speakers} spk) = <strong>${sl.human.wer_ext_pct}% WER</strong> (S:${sl.human.sub_pct}% D:${sl.human.del_pct}% I:${sl.human.ins_pct}%, ${sl.human.critical_flip_rate_pct}% critical flips)  vs.  Machine TTS (${sl.machine.n_clips} clips, ${sl.machine.n_speakers} spk) = <strong>${sl.machine.wer_ext_pct}% WER</strong> (S:${sl.machine.sub_pct}% D:${sl.machine.del_pct}% I:${sl.machine.ins_pct}%).</div>`;
    }
    document.getElementById('stt-sdi-bars').innerHTML = html;
    document.getElementById('stt-cache-badge').textContent = `${DATA.totals.total_stt_runs_scored.toLocaleString()} scored STT runs · extended-wer-normalizer v0.8.0`;
  }

  function renderBootstrapForest() {
    const gateList = [
      { id: 'dawn_mix_vs_studio_large_v3', label: 'Dawn Chorus: Mix → Studio (large-v3)' },
      { id: 'dawn_mix_vs_lti_eq_large_v3', label: 'Dawn Chorus: Mix → LTI EQ (large-v3)' },
      { id: 'dawn_mix_vs_lti_eq_small_en', label: 'Dawn Chorus: Mix → LTI EQ (small.en)' },
      { id: 'dawn_mix_small_vs_large_v3', label: 'Dawn Chorus: small.en → large-v3' },
      { id: 'test_calls_small_vs_large_v3', label: 'Test Calls: small.en → large-v3' },
      { id: 'drive_thru_small_vs_large_v3', label: 'Drive-Thru (4 spk): small → large-v3' },
      { id: 'drive_thru_base_vs_small_en', label: 'Drive-Thru (4 spk): base → small.en' },
    ].map((x) => ({ ...x, g: DATA.bootstrap_gates[x.id] })).filter((x) => x.g && x.g.verdict);

    const canvas = document.getElementById('bootstrap-forest');
    const ctx = canvas.getContext('2d');
    const W = canvas.width, H = canvas.height;
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, W, H);

    const pL = 275, pR = 30, pT = 30, pB = 34;
    const minX = -45, maxX = 15;
    const xOf = (v) => pL + ((Math.max(minX, Math.min(maxX, v)) - minX) / (maxX - minX)) * (W - pL - pR);

    ctx.font = '11px JetBrains Mono, monospace';
    for (let v = -40; v <= 10; v += 10) {
      const x = xOf(v);
      ctx.strokeStyle = v === 0 ? '#C9421A' : '#ECE8DF';
      ctx.lineWidth = v === 0 ? 2 : 1;
      ctx.beginPath(); ctx.moveTo(x, pT); ctx.lineTo(x, H - pB); ctx.stroke();
      ctx.fillStyle = v === 0 ? '#C9421A' : '#6D6A62';
      ctx.fillText(`${v > 0 ? '+' : ''}${v} pp`, x - 16, H - 12);
    }
    ctx.fillStyle = '#C9421A';
    ctx.fillText('0 pp (no gain)', xOf(0) - 36, 18);

    const rowH = (H - pT - pB) / Math.max(1, gateList.length);
    gateList.forEach((item, idx) => {
      const g = item.g;
      const cy = pT + rowH * (idx + 0.5);
      ctx.fillStyle = '#18181B';
      ctx.font = '600 12px Inter, sans-serif';
      ctx.fillText(item.label, 10, cy + 4);

      // Clip-level CI (thin teal bar above center)
      const yClip = cy - 7;
      ctx.strokeStyle = '#0F6E66';
      ctx.lineWidth = 3;
      ctx.beginPath(); ctx.moveTo(xOf(g.clip_level.ci95_low_pp), yClip); ctx.lineTo(xOf(g.clip_level.ci95_high_pp), yClip); ctx.stroke();

      // Speaker-clustered CI (thick bar below center)
      const ySpk = cy + 7;
      const spkCol = g.speaker_clustered.significant_improvement ? '#0F6E66' : g.verdict === 'REJECT_REGRESSION' ? '#C9421A' : '#D97706';
      ctx.strokeStyle = spkCol;
      ctx.lineWidth = 6;
      ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(xOf(g.speaker_clustered.ci95_low_pp), ySpk); ctx.lineTo(xOf(g.speaker_clustered.ci95_high_pp), ySpk); ctx.stroke();

      ctx.fillStyle = '#FFFFFF';
      ctx.strokeStyle = spkCol;
      ctx.lineWidth = 2.5;
      ctx.beginPath(); ctx.arc(xOf(g.observed_delta_pp), ySpk, 4.5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    });

    const tblRows = gateList.map(({ label, g }) => {
      const badgeCls = g.verdict === 'SHIP_VERIFIED' ? 'b-ship' : g.verdict === 'REJECT_REGRESSION' ? 'b-reject' : 'b-hold';
      return [
        label,
        `${g.n_clips} / ${g.n_speakers}`,
        `${g.baseline_wer_pct.toFixed(1)}% → ${g.candidate_wer_pct.toFixed(1)}%`,
        `${g.observed_delta_pp >= 0 ? '+' : ''}${g.observed_delta_pp.toFixed(2)} pp`,
        `[${g.clip_level.ci95_low_pp.toFixed(2)}, ${g.clip_level.ci95_high_pp.toFixed(2)}]`,
        `[${g.speaker_clustered.ci95_low_pp.toFixed(2)}, ${g.speaker_clustered.ci95_high_pp.toFixed(2)}]`,
        `p=${g.wilcoxon_speaker_p_approx.toFixed(3)}`,
        `<span class="badge ${badgeCls}">${esc(g.verdict)}</span>`,
      ];
    });
    const cols = ['Comparison', 'Clips/Spk', 'Base → Cand', 'Delta', 'Clip 95% CI', 'Speaker 95% CI', 'Wilcoxon', 'Gate Verdict'];
    document.getElementById('bootstrap-table').innerHTML =
      `<table><thead><tr>${cols.map((c) => `<th>${c}</th>`).join('')}</tr></thead><tbody>${tblRows.map((r) => `<tr>${r.map((c, idx) => `<td class="${idx >= 1 && idx <= 6 ? 'num' : ''}">${idx === 7 ? c : esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
  }

  /* ==================== 5. MULTI-ROOM & CAMILLADSP CORRECTION ==================== */
  function drawMultiRoomChart() {
    const rooms = DATA.multi_room_benchmark;
    if (!rooms || !rooms.length) return;
    const m = activeMrModel;
    const canvas = document.getElementById('multiroom-chart');
    const ctx = canvas.getContext('2d');
    const W = canvas.width, H = canvas.height;
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, W, H);

    const studioWer = rooms[0].models[m]?.studio?.wer_ext_pct || 0;
    const items = [
      { label: 'Studio\n(0.0s)', wet: studioWer, eq: studioWer, isStudio: true },
      ...rooms.map((r) => ({
        label: `${r.tier_label.split(' ')[0]}\nT20 ${r.t20_s}s`,
        wet: r.models[m]?.wet?.wer_ext_pct || 0,
        eq: r.models[m]?.eq_corrected?.wer_ext_pct || 0,
        isStudio: false,
      })),
    ];

    const maxY = Math.max(12, Math.ceil(Math.max(...items.flatMap((i) => [i.wet, i.eq])) / 5) * 5 + 5);
    const pL = 46, pR = 16, pT = 26, pB = 46;
    const yOf = (v) => H - pB - (v / maxY) * (H - pT - pB);

    ctx.strokeStyle = '#ECE8DF';
    ctx.font = '10px JetBrains Mono, monospace';
    for (let i = 0; i <= 4; i++) {
      const yv = (i / 4) * maxY;
      const py = yOf(yv);
      ctx.beginPath(); ctx.moveTo(pL, py); ctx.lineTo(W - pR, py); ctx.stroke();
      ctx.fillStyle = '#6D6A62';
      ctx.fillText(`${yv.toFixed(0)}%`, 6, py + 4);
    }

    const slotW = (W - pL - pR) / items.length;
    items.forEach((it, idx) => {
      const cx = pL + slotW * (idx + 0.5);
      const bw = Math.min(24, slotW * 0.34);
      if (it.isStudio) {
        const y = yOf(it.wet);
        ctx.fillStyle = '#0F6E66';
        ctx.fillRect(cx - bw / 2, y, bw, H - pB - y);
        ctx.fillStyle = '#18181B';
        ctx.fillText(`${it.wet.toFixed(1)}%`, cx - 14, y - 5);
      } else {
        const yW = yOf(it.wet);
        const yE = yOf(it.eq);
        ctx.fillStyle = '#C9421A';
        ctx.fillRect(cx - bw - 2, yW, bw, H - pB - yW);
        ctx.fillStyle = '#3B4998';
        ctx.fillRect(cx + 2, yE, bw, H - pB - yE);
        ctx.fillStyle = '#C9421A';
        ctx.fillText(`${it.wet.toFixed(1)}`, cx - bw - 2, yW - 4);
        ctx.fillStyle = '#3B4998';
        ctx.fillText(`${it.eq.toFixed(1)}`, cx + 2, yE - 4);
      }
      ctx.fillStyle = '#4E4C46';
      it.label.split('\n').forEach((line, li) => {
        ctx.fillText(line, cx - 26, H - 24 + li * 12);
      });
    });

    // Legend
    ctx.fillStyle = '#0F6E66'; ctx.fillRect(pL, 8, 10, 10);
    ctx.fillStyle = '#18181B'; ctx.fillText('Studio', pL + 14, 16);
    ctx.fillStyle = '#C9421A'; ctx.fillRect(pL + 72, 8, 10, 10);
    ctx.fillStyle = '#18181B'; ctx.fillText('Raw Room', pL + 86, 16);
    ctx.fillStyle = '#3B4998'; ctx.fillRect(pL + 158, 8, 10, 10);
    ctx.fillStyle = '#18181B'; ctx.fillText('CamillaDSP EQ', pL + 172, 16);

    const hall = rooms[rooms.length - 1];
    const hw = hall.models[m]?.wet?.wer_ext_pct || 0;
    const he = hall.models[m]?.eq_corrected?.wer_ext_pct || 0;
    document.getElementById('multiroom-takeaway').textContent =
      `${m}: Reverberant hall (T20=${hall.t20_s}s, DRR=${hall.drr_db} dB) moves WER from ${studioWer.toFixed(1)}% (Studio) → ${hw.toFixed(1)}% (Raw Room) → ${he.toFixed(1)}% (CamillaDSP modal EQ). Minimum-phase EQ tames modal boom cleanly, while late reverberant tails (>50 ms) require dereverberation/neural restoration.`;
  }

  function renderSelectedRoom() {
    const rooms = DATA.multi_room_benchmark;
    const rm = rooms[activeRoomIdx] || rooms[0];
    if (!rm) return;

    // Draw Schroeder EDC curve
    const canvas = document.getElementById('edc-canvas');
    const ctx = canvas.getContext('2d');
    const W = canvas.width, H = canvas.height;
    ctx.fillStyle = '#17171B';
    ctx.fillRect(0, 0, W, H);

    const edc = rm.edc_curve_db_64 || [];
    const pL = 44, pR = 14, pT = 16, pB = 26;
    const xOf = (i) => pL + (i / Math.max(1, edc.length - 1)) * (W - pL - pR);
    const yOf = (db) => pT + ((-Math.max(-65, Math.min(0, db))) / 65) * (H - pT - pB);

    ctx.strokeStyle = 'rgba(255,255,255,0.12)';
    ctx.font = '10px JetBrains Mono, monospace';
    for (const db of [0, -20, -40, -60]) {
      const py = yOf(db);
      ctx.beginPath(); ctx.moveTo(pL, py); ctx.lineTo(W - pR, py); ctx.stroke();
      ctx.fillStyle = '#B8B4AA';
      ctx.fillText(`${db} dB`, 4, py + 3);
    }

    ctx.strokeStyle = '#38D9C0';
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    edc.forEach((db, i) => {
      if (i === 0) ctx.moveTo(xOf(i), yOf(db));
      else ctx.lineTo(xOf(i), yOf(db));
    });
    ctx.stroke();

    ctx.fillStyle = '#F6F4EF';
    ctx.fillText(`Schroeder EDC · ${rm.room_name}`, pL + 6, 13);

    document.getElementById('room-kpis').innerHTML = [
      { v: `${rm.t20_s}s`, l: 'T20 (RT60)' },
      { v: `${rm.drr_db > 0 ? '+' : ''}${rm.drr_db} dB`, l: 'DRR' },
      { v: `${rm.c50_db > 0 ? '+' : ''}${rm.c50_db} dB`, l: 'C50 Speech Clarity' },
      { v: `${rm.correction_eq.length} bands`, l: 'CamillaDSP EQ' },
    ].map((k) => `<div class="room-kpi"><strong>${k.v}</strong><span>${k.l}</span></div>`).join('');

    document.getElementById('room-yaml-box').textContent = rm.camilladsp_yaml;
  }

  function setupRoomsSection() {
    const rooms = DATA.multi_room_benchmark;
    if (activeRoomIdx >= rooms.length) activeRoomIdx = rooms.length - 1;
    const host = document.getElementById('room-selector-pills');
    host.innerHTML = rooms.map((r, idx) =>
      `<button type="button" class="mini-pill ${idx === activeRoomIdx ? 'is-active' : ''}" data-ridx="${idx}">${esc(r.tier_label)}</button>`
    ).join('');
    host.querySelectorAll('.mini-pill').forEach((b) => {
      b.addEventListener('click', () => {
        host.querySelectorAll('.mini-pill').forEach((x) => x.classList.remove('is-active'));
        b.classList.add('is-active');
        activeRoomIdx = Number(b.dataset.ridx);
        renderSelectedRoom();
      });
    });

    document.querySelectorAll('#mr-model-pills .mini-pill').forEach((b) => {
      b.addEventListener('click', () => {
        document.querySelectorAll('#mr-model-pills .mini-pill').forEach((x) => x.classList.remove('is-active'));
        b.classList.add('is-active');
        activeMrModel = b.dataset.mrmodel;
        drawMultiRoomChart();
      });
    });

    document.getElementById('copy-yaml-btn').addEventListener('click', () => {
      const txt = document.getElementById('room-yaml-box').textContent;
      navigator.clipboard?.writeText(txt).then(() => {
        const btn = document.getElementById('copy-yaml-btn');
        btn.textContent = 'Copied!';
        setTimeout(() => { btn.textContent = 'Copy YAML'; }, 1400);
      });
    });

    drawMultiRoomChart();
    renderSelectedRoom();
  }

  /* ==================== 6. STAGE 5: PLAYABLE AUDIO LAB ==================== */
  const audioEl = document.getElementById('report-audio');
  const playBtn = document.getElementById('play-toggle-btn');
  const timeEl = document.getElementById('play-time');
  const specCanvas = document.getElementById('play-spec-canvas');
  const fftCanvas = document.getElementById('play-fft-canvas');

  function heatColor(v) {
    const x = Math.max(0, Math.min(1, v));
    const r = Math.round(24 + 231 * Math.pow(x, 0.7));
    const g = Math.round(24 + 170 * Math.pow(x, 1.35));
    const b = Math.round(32 + 95 * Math.pow(x, 2.2));
    return `rgb(${r},${g},${b})`;
  }

  function currentTrack() {
    const cs = DATA.playable_cases[activeCaseIdx];
    return cs?.tracks?.[activeTrackIdx] || null;
  }

  function drawPlaySpec(track, progress = 0) {
    const ctx = specCanvas.getContext('2d');
    const W = specCanvas.width, H = specCanvas.height;
    ctx.fillStyle = '#17171B';
    ctx.fillRect(0, 0, W, H);
    if (!track) return;

    const ph = track.physics || {};
    const spec = ph.spec_96x32 || [];
    const env = ph.envelope_160 || [];
    const specH = Math.round(H * 0.72);
    const waveY = specH + 4;
    const waveH = H - waveY - 4;

    if (spec.length) {
      const cols = spec.length, rows = spec[0].length;
      const cw = W / cols, ch = specH / rows;
      for (let c = 0; c < cols; c++) {
        for (let r = 0; r < rows; r++) {
          ctx.fillStyle = heatColor(spec[c][r]);
          ctx.fillRect(c * cw, specH - (r + 1) * ch, Math.ceil(cw), Math.ceil(ch));
        }
      }
    }

    if (ph.bw99_hz && ph.nyquist_hz) {
      const yBw = specH - (Math.min(ph.bw99_hz, ph.nyquist_hz) / ph.nyquist_hz) * specH;
      ctx.save();
      ctx.strokeStyle = '#38D9C0';
      ctx.lineWidth = 1.6;
      ctx.setLineDash([6, 4]);
      ctx.beginPath(); ctx.moveTo(0, yBw); ctx.lineTo(W, yBw); ctx.stroke();
      const lbl = `BW99 ${(ph.bw99_hz/1000).toFixed(2)} kHz · Nyquist ${(ph.nyquist_hz/1000).toFixed(0)} kHz`;
      ctx.font = '600 11px JetBrains Mono, monospace';
      const tw = ctx.measureText(lbl).width;
      const ly = Math.max(18, yBw - 6);
      ctx.fillStyle = 'rgba(23,23,27,0.85)';
      ctx.fillRect(6, ly - 13, tw + 12, 18);
      ctx.fillStyle = '#38D9C0';
      ctx.fillText(lbl, 12, ly);
      ctx.restore();
    }

    if (env.length) {
      const bw = W / env.length;
      const mid = waveY + waveH / 2;
      for (let i = 0; i < env.length; i++) {
        const amp = Math.max(1, env[i] * (waveH * 0.9));
        ctx.fillStyle = i / env.length <= progress ? '#FF6B42' : 'rgba(231,228,220,0.42)';
        ctx.fillRect(i * bw, mid - amp / 2, Math.max(1.5, bw - 1), amp);
      }
    }

    if (progress > 0 && progress <= 1) {
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(progress * W, 0); ctx.lineTo(progress * W, H); ctx.stroke();
    }
  }

  function drawIdleFft() {
    const ctx = fftCanvas.getContext('2d');
    ctx.fillStyle = '#17171B';
    ctx.fillRect(0, 0, fftCanvas.width, fftCanvas.height);
    ctx.fillStyle = 'rgba(231,228,220,0.32)';
    ctx.font = '11px JetBrains Mono, monospace';
    ctx.fillText('Press Play to inspect live Web Audio FFT', 8, 22);
  }

  function pumpPlay() {
    const tr = currentTrack();
    const dur = audioEl.duration || tr?.physics?.duration_s || 1;
    const prog = Math.min(1, audioEl.currentTime / dur);
    timeEl.textContent = `${audioEl.currentTime.toFixed(1)}s / ${dur.toFixed(1)}s`;
    drawPlaySpec(tr, prog);
    if (analyser) {
      const bins = new Uint8Array(analyser.frequencyBinCount);
      analyser.getByteFrequencyData(bins);
      const ctx = fftCanvas.getContext('2d');
      const W = fftCanvas.width, H = fftCanvas.height;
      ctx.fillStyle = '#17171B'; ctx.fillRect(0, 0, W, H);
      const bars = 72, step = Math.max(1, Math.floor(bins.length / bars)), bw = W / bars;
      for (let i = 0; i < bars; i++) {
        const val = bins[i * step] / 255;
        const bh = Math.max(2, val * (H - 4));
        ctx.fillStyle = val > 0.62 ? '#FF6B42' : '#38D9C0';
        ctx.fillRect(i * bw + 1, H - bh, Math.max(2, bw - 3), bh);
      }
    }
    if (!audioEl.paused && !audioEl.ended) rafId = requestAnimationFrame(pumpPlay);
  }

  function renderPlayableTrack() {
    const cs = DATA.playable_cases[activeCaseIdx];
    const tr = currentTrack();
    if (!cs || !tr) return;
    audioEl.pause();
    if (rafId) cancelAnimationFrame(rafId);
    playBtn.textContent = '▶ Play';
    audioEl.src = tr.url;

    document.getElementById('play-case-title').textContent = cs.title;
    document.getElementById('play-case-sub').textContent = cs.subtitle;
    document.getElementById('play-track-sdi').textContent = `WER ${tr.wer_pct}% · ${tr.sdi}`;
    document.getElementById('play-ref-text').textContent = cs.ref;
    document.getElementById('play-hyp-text').textContent = tr.hyp || '(empty hypothesis)';
    document.getElementById('play-wer-badge').textContent = `${tr.wer_pct}% ext-WER · ${tr.sdi}`;

    const ph = tr.physics || {};
    timeEl.textContent = `00.0s / ${(ph.duration_s || 0).toFixed(1)}s`;
    const tiles = [
      { v: `${((ph.sample_rate || 0) / 1000).toFixed(0)} kHz`, l: 'Container SR' },
      { v: `${((ph.bw99_hz || 0) / 1000).toFixed(2)} kHz`, l: 'True BW99', cls: ph.container_rate_lie ? 'is-alert' : 'is-good' },
      { v: `${ph.lufs ?? '—'} LUFS`, l: 'BS.1770 Loudness' },
      { v: `${ph.true_peak_dbtp ?? '—'} dBTP`, l: '4× True Peak' },
      { v: `${ph.mud_to_body_db > 0 ? '+' : ''}${ph.mud_to_body_db ?? '—'} dB`, l: 'Mud / Body' },
      { v: `${ph.presence_to_body_db > 0 ? '+' : ''}${ph.presence_to_body_db ?? '—'} dB`, l: 'Presence / Body' },
    ];
    document.getElementById('play-physics-tiles').innerHTML = tiles.map((t) =>
      `<div class="telem-tile ${t.cls || ''}"><span class="telem-val">${esc(t.v)}</span><span class="telem-lbl">${esc(t.l)}</span></div>`
    ).join('');

    drawPlaySpec(tr, 0);
    drawIdleFft();
  }

  function renderPlayableCase() {
    const cs = DATA.playable_cases[activeCaseIdx];
    if (!cs) return;
    activeTrackIdx = 0;
    const tHost = document.getElementById('playable-track-tabs');
    tHost.innerHTML = cs.tracks.map((t, idx) =>
      `<button type="button" class="mini-pill ${idx === 0 ? 'is-active' : ''}" data-tidx="${idx}">${esc(t.label)} (${t.wer_pct}%)</button>`
    ).join('');
    tHost.querySelectorAll('.mini-pill').forEach((b) => {
      b.addEventListener('click', () => {
        tHost.querySelectorAll('.mini-pill').forEach((x) => x.classList.remove('is-active'));
        b.classList.add('is-active');
        activeTrackIdx = Number(b.dataset.tidx);
        renderPlayableTrack();
      });
    });
    renderPlayableTrack();
  }

  function setupPlayableLab() {
    const cHost = document.getElementById('playable-case-tabs');
    cHost.innerHTML = DATA.playable_cases.map((c, idx) =>
      `<button type="button" class="mini-pill ${idx === 0 ? 'is-active' : ''}" data-cidx="${idx}">${esc(c.title.split('·')[0].trim())} #${idx + 1}</button>`
    ).join('');
    cHost.querySelectorAll('.mini-pill').forEach((b) => {
      b.addEventListener('click', () => {
        cHost.querySelectorAll('.mini-pill').forEach((x) => x.classList.remove('is-active'));
        b.classList.add('is-active');
        activeCaseIdx = Number(b.dataset.cidx);
        renderPlayableCase();
      });
    });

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
        pumpPlay();
      } else {
        audioEl.pause();
        playBtn.textContent = '▶ Play';
      }
    });

    audioEl.addEventListener('ended', () => {
      playBtn.textContent = '▶ Replay';
      drawPlaySpec(currentTrack(), 0);
    });

    specCanvas.addEventListener('click', (e) => {
      const tr = currentTrack();
      const dur = audioEl.duration || tr?.physics?.duration_s;
      if (!dur) return;
      const rect = specCanvas.getBoundingClientRect();
      const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      audioEl.currentTime = frac * dur;
      drawPlaySpec(tr, frac);
    });

    renderPlayableCase();
  }

  /* ==================== 7. DUCKDB QUERIES ==================== */
  function renderDuckQuery() {
    const q = DATA.duckdb_queries[activeDuckIdx];
    if (!q) return;
    document.getElementById('duck-query-title').textContent = q.title;
    document.getElementById('duck-query-ms').textContent = `${q.elapsed_ms} ms`;
    document.getElementById('duck-sql-box').textContent = q.sql;
    document.getElementById('duck-result-table').innerHTML = renderTable(q.columns, q.rows);
  }

  function setupDuckSection() {
    const host = document.getElementById('duck-query-tabs');
    host.innerHTML = DATA.duckdb_queries.map((q, idx) =>
      `<button type="button" class="mini-pill ${idx === 0 ? 'is-active' : ''}" data-qidx="${idx}">${esc(q.title.split('(')[0].trim())} (${q.elapsed_ms} ms)</button>`
    ).join('');
    host.querySelectorAll('.mini-pill').forEach((b) => {
      b.addEventListener('click', () => {
        host.querySelectorAll('.mini-pill').forEach((x) => x.classList.remove('is-active'));
        b.classList.add('is-active');
        activeDuckIdx = Number(b.dataset.qidx);
        renderDuckQuery();
      });
    });
    renderDuckQuery();
  }

  /* ==================== BOOT ==================== */
  document.querySelectorAll('#stt-model-pills .mini-pill').forEach((b) => {
    b.addEventListener('click', () => {
      document.querySelectorAll('#stt-model-pills .mini-pill').forEach((x) => x.classList.remove('is-active'));
      b.classList.add('is-active');
      activeSttModel = b.dataset.model;
      renderSttSection();
    });
  });

  fetch('data/master_report_data.json')
    .then((r) => {
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.json();
    })
    .then((json) => {
      DATA = json;
      renderHeaderAndFindings();
      setupPhysicsSection();
      renderEcapaSection();
      renderSttSection();
      renderBootstrapForest();
      setupRoomsSection();
      setupPlayableLab();
      setupDuckSection();
    })
    .catch((err) => {
      document.getElementById('findings-grid').innerHTML = `<div class="finding-card"><div class="finding-title">Report data unavailable</div><p class="finding-body">${esc(err.message)}</p></div>`;
    });
})();
