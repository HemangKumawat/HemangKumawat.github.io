/* Explicit Provenance System across all 21 sections/cards:
   - Color-coded left border & badge ("Built & Measured by Hemang" / "My Engine × Public Data" / "Public Data / External Ref")
   - Visible 2-column "What I built & ran" + "Where the data came from" provenance receipt box in every single card/section
   - Dataset-cell tagging ("MY DATA" vs "PUBLIC HF") across tables & matrices
   - Seamless iframe tab switching & zoom sync inside the unified single-page hub
*/
(() => {
  'use strict';

  const params = new URLSearchParams(window.location.search);
  const isEmbed = params.get('embed') === '1' || window.self !== window.top;
  if (isEmbed) document.body.classList.add('is-embedded');

  const LABELS = {
    me: 'Built & Measured by Hemang',
    hybrid: 'My Engine × Public Data',
    external: 'Public Data / External Ref',
  };

  // Complete provenance registry for ALL 21 sections/cards across all 3 tabs
  const MAP = {
    // ==================== TAB 01: OVERVIEW & LIVE LABS ====================
    'card-audio-lab': {
      origin: 'hybrid',
      built: 'My zero-dependency Web Audio FFT + BW99 spectrogram inspector & Python/Rust acoustic extractor.',
      data: 'Public HF audio downloaded directly from ai-coustics/voice-focus-examples, aic_drive_thru_intercom_en & aic_test_calls_en.',
    },
    'card-wer-lab': {
      origin: 'hybrid',
      built: 'Interactive Levenshtein alignment + critical-meaning flip checker built by me (incl. my real Hinglish drift case).',
      data: 'Presets inspired by my 9-model Hinglish ASR benchmark + public ai-coustics/extended-wer-normalizer & VF 2.2→2.3 blog examples.',
    },
    'card-stats-lab': {
      origin: 'me',
      built: 'Live 1,000-draw clip-level vs. speaker-clustered bootstrap simulator written by me (mirroring my Münster FEM thesis stats gate).',
      data: 'Synthetic Monte Carlo draws parameterized directly in-browser from your slider settings (real empirical CIs are on Tabs 02 & 03).',
    },
    'card-pareto-lab': {
      origin: 'external',
      built: 'Interactive adaptive-gate trade-off visualization built by me to explore Tyto-guided enhancement.',
      data: 'Solid anchor points are published public numbers from ai-coustics’ Nov 2026 blog (Raw 9.4/33.2%, VF 2.2 26.1/18.5%, VF 2.3 12.1/18.3%); dashed curve is an illustrative hypothesis.',
    },
    'card-hinglish': {
      origin: 'me',
      built: '100% built & run on my RTX 5070 Ti: 9-model ASR bake-off, 3 nightly LoRA rounds (auto-rejecting R2 & R3), ECAPA + Whisper-v3 dubbing eval & ~89 MB local laptop STT.',
      data: '100% MY OWN DATA: 109 personal Telegram/WhatsApp Hinglish voice notes (audio kept private, only aggregate metrics shown) + my own DE/FR dubbing test runs.',
    },
    'card-physics': {
      origin: 'me',
      built: 'My Münster Wolters Group 3D head-mesh FEM thesis, pure-Rust BioEM-RS (Vulkan RT), 741 KB pure-Rust soma-hl, and 1,421 zero-sorry Lean 4 theorems.',
      data: '100% MY OWN RESEARCH & CODE (public GitHub repos: bioem-rs, sky-open-science, claim-guard-research).',
    },
    'card-systems': {
      origin: 'me',
      built: 'My RTX 5070 Ti Rust GPU driver (nvidia_rs.ko PR #1547), custom CUDA Basalt v0.12 (PR #3363), Pixel 4 XL Rust ALSA/DSP bring-up, Statera v0.17 Rust ERP, and hardware builds.',
      data: '100% MY OWN HARDWARE, BENCHMARKS & OPEN-SOURCE PRS (plus 5,079 real hospitality docs from my Berlin client project, kept private).',
    },
    'card-lakehouse': {
      origin: 'me',
      built: 'My end-to-end 5-stage Sonometry pure-Rust + GPU + DuckDB + Lean 4 architecture — executed live across Tabs 02 & 03.',
      data: 'Executed on all 4 public ai-coustics HF datasets + 48 public MIT Room IRs + my 109 Hinglish clips (click Tab 02 or Tab 03 for full receipts).',
    },
    'card-questions': {
      origin: 'me',
      built: 'My own technical questions written after auditing all 4 public HF sets & listening to the 21 public ai-coustics talks.',
      data: 'Grounded in public ai-coustics Hugging Face datasets and public YouTube / Voice AI Space talks.',
    },

    // ==================== TAB 02: 5-STAGE DATASET & 48-ROOM EVAL ====================
    'findings': {
      origin: 'hybrid',
      built: 'Every headline number measured live today by my pure-Rust sonometry CLI + RTX 5070 Ti GPU pipeline + DuckDB.',
      data: '4 public HF Parquet datasets downloaded from huggingface.co/datasets/ai-coustics/* (604 clips) + MY DATA: 109 private Hinglish phone clips (physics & ECAPA only, no private audio published).',
    },
    'stage-physics': {
      origin: 'hybrid',
      built: 'Pure-Rust sonometry physics binary (0 unsafe, 1,073 WAVs/sec via rayon + ebur128 + realfft + SHA-256) built & executed by me.',
      data: '604 public clips from ai-coustics/{dawn_chorus_en, aic_test_calls_en, aic_drive_thru_intercom_en, voice-focus-examples} + 109 MY DATA Hinglish voice notes (purple dots).',
    },
    'stage-leak': {
      origin: 'hybrid',
      built: 'My GPU leakage firewall script running SpeechBrain ECAPA-TDNN on my RTX 5070 Ti (1,163 waveforms in 22.4s) + cosine collision matrix & noisy-mix drift analysis.',
      data: 'Pretrained open weights: speechbrain/spkrec-ecapa-voxceleb · Audio: 4 public ai-coustics HF datasets + MY DATA Hinglish train/held-out split.',
    },
    'stage-stt': {
      origin: 'hybrid',
      built: 'My content-addressed GPU cache (4,122 scored runs on RTX 5070 Ti), classical LTI-EQ control, and pure-Rust 2,000-draw speaker-clustered bootstrap release gate.',
      data: 'Public models: Systran/faster-whisper-{base.en, small.en, large-v3} · Public normalizer: ai-coustics/extended-wer-normalizer v0.8.0 · Audio: 4 public ai-coustics HF datasets.',
    },
    'stage-rooms': {
      origin: 'hybrid',
      built: 'My pure-Rust sonometry room-ir (Schroeder EDC, RT60/DRR/C50, bounded CamillaDSP YAML generator) + sonometry convolve + RTX 5070 Ti multi-room WER evaluation.',
      data: '48 real measured physical Room Impulse Responses downloaded from HF davidscripka/MIT_environmental_impulse_responses (MIT IR Survey) convolved with 32 public Dawn Chorus studio utterances.',
    },
    'stage-play': {
      origin: 'hybrid',
      built: 'My playable spectrogram + BW99 + Web Audio FFT lab, my Rust LTI-EQ & MIT-room convolutions + CamillaDSP EQ outputs, and my cached large-v3 hypotheses.',
      data: 'Source speech & mixes from public ai-coustics/{dawn_chorus_en, aic_drive_thru_intercom_en} + public MIT physical RIRs (zero private audio exposed).',
    },
    'stage-proofs': {
      origin: 'me',
      built: '100% MY WORK: DuckDB Parquet lakehouse + Croissant JSON-LD schema + 9 zero-sorry Lean 4.36 theorems (SonometryInvariants.lean) verified live.',
      data: 'Parquet tables built directly from my Stage 1–4 measured runs on this box (queries run live in 2–6 ms).',
    },

    // ==================== TAB 03: 3D SPATIAL & BINAURAL LAB ====================
    'walkthrough': {
      origin: 'external',
      built: 'My plain-English mathematical synthesis connecting my BioEM-RS FEM thesis to 3D acoustics and ai-coustics’ 2027 roadmap.',
      data: 'Published physics: Höltershinken et al. SIAM 2025 (Local Subtraction FEM), TU Berlin HUTUBS HRTF (Brinkmann et al. JAES 2019), Allen-Berkley (1979), Woodworth-Schlosberg (1954), Brown-Duda (1998), Knapp-Carter (1976).',
    },
    'room-sim': {
      origin: 'me',
      built: '100% MY CODE: Interactive 3D room & mirror-image wavefront visualizer, live Woodworth-Schlosberg ITD / Brown-Duda ILD math, and Web Audio binaural preview.',
      data: 'Exact analytical equations grounded in my All_Science Rosetta spec (c=343 m/s, head radius a=0.0875 m, d=0.175 m, f_alias=980 Hz).',
    },
    'binaural-lab': {
      origin: 'hybrid',
      built: 'My pure-Rust sonometry scene3d engine (Allen-Berkley ISM direct+boundary synthesis, 2-mic wave-physics separator, AirTen-style 5.67 µs zero-alloc GCC-PHAT kernel, Opus/8kHz codec & Gilbert-Elliott packet-loss runner) + live 360° radar UI.',
      data: 'Dry human foreground & competing voices sourced from public HF ai-coustics/dawn_chorus_en (studio speech stems); all 13 binaural stereo WAVs & transcripts generated locally on my RTX 5070 Ti.',
    },
    'benchmark': {
      origin: 'me',
      built: '100% MY EXPERIMENT: 26-speaker RTX 5070 Ti 5-condition spatial & codec proof, forensic RFC 6716 Opus 16k stereo-collapse discovery, edge-first control, and pure-Rust speaker-clustered 95% CIs.',
      data: '26 unique human speakers drawn from public ai-coustics/dawn_chorus_en studio stems · Scored with public faster-whisper-large-v3 + ai-coustics/extended-wer-normalizer v0.8.0.',
    },
    'science-proofs': {
      origin: 'hybrid',
      built: 'My All_Science Rosetta v0.3 ontology queries + 31 original Lean 4.36 theorems (21 3D acoustics + 10 5-stage) independently audited across 4 formal kernels (Lean 4.36, con-leche, con-ron, nanoda_bin).',
      data: '16 live-verified external peer-reviewed papers/DOIs/arXiv IDs & RFC 6716 (clearly separated in the Slate-Blue Citations card vs. Emerald Lean 4 card below).',
    },
  };

  function badgeEl(origin, title) {
    const span = document.createElement('span');
    span.className = `prov-badge is-${origin}`;
    span.textContent = LABELS[origin];
    if (title) span.title = title;
    return span;
  }

  function receiptEl(cfg) {
    const div = document.createElement('div');
    div.className = `prov-receipt is-${cfg.origin}`;
    div.innerHTML =
      `<div><strong>What I built / ran:</strong> ${cfg.built}</div>` +
      `<div><strong>Data &amp; sources:</strong> ${cfg.data}</div>`;
    return div;
  }

  function applyProvenance() {
    for (const [id, cfg] of Object.entries(MAP)) {
      const el = document.getElementById(id);
      if (!el || el.dataset.originApplied === '1') continue;
      el.dataset.origin = cfg.origin;
      el.dataset.originApplied = '1';

      // Case 1: Overview <details class="topic-card">
      const meta = el.querySelector(':scope > summary .card-meta');
      if (meta) {
        if (!meta.querySelector('.prov-badge')) {
          meta.appendChild(badgeEl(cfg.origin, `${cfg.built} | ${cfg.data}`));
        }
        const body = el.querySelector(':scope > .card-body');
        if (body && !body.querySelector(':scope > .prov-receipt')) {
          body.prepend(receiptEl(cfg));
        }
        continue;
      }

      // Case 2: Report / Scene3D <section class="panel">
      const head = el.querySelector(':scope > .panel-head');
      if (head) {
        if (!head.querySelector('.prov-badge')) {
          const strip = document.createElement('div');
          strip.className = 'prov-strip';
          const existingTag = head.querySelector(':scope > .stage-tag');
          if (existingTag) {
            existingTag.replaceWith(strip);
            strip.appendChild(existingTag);
          } else {
            head.prepend(strip);
          }
          strip.appendChild(badgeEl(cfg.origin, `${cfg.built} | ${cfg.data}`));
        }
        if (!el.querySelector(':scope > .prov-receipt')) {
          head.insertAdjacentElement('afterend', receiptEl(cfg));
        }
      }
    }

    // Fine-grained sub-card color coding inside Tab 03 #science-proofs
    const subTargets = [
      { sel: '#lean-theorems-list', origin: 'me', note: '31 Lean 4.36 theorems authored by Hemang & checked across 4 kernels' },
      { sel: '#science-citations-grid', origin: 'external', note: '16 peer-reviewed published papers, RFCs & public datasets (DOIs/arXiv verified)' },
      { sel: '#science-traps-grid', origin: 'external', note: 'Published numerical/DSP failure modes cataloged in All_Science Negative Atlas' },
      { sel: '#science-rosetta-grid', origin: 'hybrid', note: 'My All_Science Rosetta v0.3 formal bridge across published physics operators' },
    ];
    for (const st of subTargets) {
      const card = document.querySelector(st.sel)?.closest('.sub-card');
      if (card && !card.dataset.origin) {
        card.dataset.origin = st.origin;
        const k = card.querySelector('.sub-kicker');
        if (k && !k.querySelector('.prov-badge')) {
          k.style.display = 'flex';
          k.style.justifyContent = 'space-between';
          k.style.alignItems = 'center';
          k.style.flexWrap = 'wrap';
          k.style.gap = '8px';
          k.appendChild(badgeEl(st.origin, st.note));
        }
      }
    }
  }

  // Tag dataset rows inside dynamic tables (Tab 02 DuckDB summary, ECAPA matrix & collisions) so MY DATA vs PUBLIC HF jumps out!
  function tagDatasetCells() {
    const PUBLIC_DS = new Set([
      'dawn_chorus_en', 'aic_test_calls_en', 'aic_drive_thru_intercom_en', 'voice_focus_examples',
      'Dawn Chorus', 'Test Calls', 'Drive-Thru', 'VF Examples',
    ]);
    document.querySelectorAll('table td').forEach((td) => {
      if (td.dataset.dsTagged) return;
      const txt = td.textContent.trim();
      if (txt === 'hemang_hinglish_voice' || txt === 'Hinglish' || txt.startsWith('hemang_hinglish_voice')) {
        td.dataset.dsTagged = '1';
        td.innerHTML = `<span class="ds-pill-me">MY DATA</span>` + td.innerHTML;
      } else if (PUBLIC_DS.has(txt) || /^(dawn_chorus_en|aic_test_calls_en|aic_drive_thru_intercom_en|voice_focus_examples)\b/.test(txt)) {
        td.dataset.dsTagged = '1';
        td.innerHTML = `<span class="ds-pill-pub">PUBLIC HF</span>` + td.innerHTML;
      }
    });
  }

  function wireEmbedLinks() {
    if (!isEmbed) return;
    document.addEventListener('click', (e) => {
      const a = e.target.closest('a[href]');
      if (!a) return;
      const href = a.getAttribute('href') || '';
      if (href.includes('scene3d.html')) {
        e.preventDefault();
        window.parent.postMessage({ type: 'sonometry-switch-tab', tab: 'scene3d' }, '*');
      } else if (href === 'report/' || href === 'report/index.html' || href === 'index.html') {
        e.preventDefault();
        window.parent.postMessage({ type: 'sonometry-switch-tab', tab: 'eval' }, '*');
      } else if (href === '../' || href === '../index.html') {
        e.preventDefault();
        window.parent.postMessage({ type: 'sonometry-switch-tab', tab: 'overview' }, '*');
      }
    });
    window.addEventListener('message', (ev) => {
      if (ev.data?.type === 'sonometry-zoom' && typeof ev.data.scale === 'number') {
        document.documentElement.style.setProperty('--zoom-scale', String(ev.data.scale));
      }
    });
  }

  function boot() {
    applyProvenance();
    wireEmbedLinks();
    tagDatasetCells();
    // Re-tag after async JSON fetch renders tables
    const obs = new MutationObserver(() => {
      applyProvenance();
      tagDatasetCells();
    });
    obs.observe(document.body, { childList: true, subtree: true });
    setTimeout(() => { applyProvenance(); tagDatasetCells(); }, 1200);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
