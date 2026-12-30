/* Auto-applies color-coded provenance badges ("Built by Me" vs "My Engine x Public Data" vs "Public / External")
   and handles seamless iframe embedding + parent tab switching inside the unified single-page hub. */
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

  // Exact element ID -> origin mapping across all 3 pages
  const MAP = {
    // Page 1: Overview & Live Labs (overview.html)
    'card-audio-lab': { origin: 'hybrid', note: 'Public ai-coustics HF clips inspected in my Web Audio + BW99 analyzer' },
    'card-wer-lab': { origin: 'hybrid', note: 'Interactive WER normalizer built by me; mirrors extended-wer-normalizer concepts' },
    'card-stats-lab': { origin: 'me', note: 'Speaker-clustered bootstrap simulator built from my Münster physics stats workflow' },
    'card-pareto-lab': { origin: 'external', note: 'Plots public Nov 2026 ai-coustics blog points (Raw / VF 2.2 / VF 2.3) + simulated Tyto gate' },
    'card-hinglish': { origin: 'me', note: '100% my own audio corpus, 9-model GPU benchmark, 3 LoRA rounds & dubbing eval' },
    'card-physics': { origin: 'me', note: 'My Münster 3D FEM thesis, BioEM-RS, soma-hl Rust engine & 1,421 Lean 4 theorems' },
    'card-systems': { origin: 'me', note: 'My RTX 5070 Ti Basalt/Rust GPU driver, Pixel 4 XL Rust audio, Statera ERP & builds' },
    'card-lakehouse': { origin: 'me', note: 'My 5-stage Sonometry pure-Rust + GPU + DuckDB + Lean 4 architecture & live run' },
    'card-questions': { origin: 'me', note: 'My own technical questions from listening to the public HF sets' },

    // Page 2: 5-Stage Audio Dataset & Multi-Room Eval (report/index.html)
    'findings': { origin: 'hybrid', note: 'Original findings measured by my Rust/GPU pipeline on ai-coustics public HF sets' },
    'stage-physics': { origin: 'hybrid', note: 'My pure-Rust sonometry binary (1,073 files/s) auditing 4 public HF sets + my Hinglish notes' },
    'stage-leak': { origin: 'hybrid', note: 'My GPU ECAPA-TDNN firewall run across public HF sets + my Hinglish split' },
    'stage-stt': { origin: 'hybrid', note: 'My RTX 5070 Ti 3-model Whisper sweep + my Rust bootstrap CIs + public extended-wer-normalizer' },
    'stage-rooms': { origin: 'hybrid', note: '48 public MIT measured Room IRs → my Rust Schroeder analyzer & CamillaDSP EQ generator' },
    'stage-play': { origin: 'hybrid', note: 'Public Dawn Chorus & Drive-Thru clips + my Rust room convolutions & playable spectrogram lab' },
    'stage-proofs': { origin: 'me', note: 'My DuckDB Parquet lakehouse queries & my 9 zero-sorry Lean 4.36 formal theorems' },

    // Page 3: 3D Spatial Audio-Scene Lab (report/scene3d.html)
    'walkthrough': { origin: 'external', note: 'Plain-English bridge connecting my BioEM-RS FEM to published HUTUBS, Allen-Berkley & ai-coustics 2027 papers' },
    'room-sim': { origin: 'me', note: 'My interactive 3D wave/reflection visualizer + live Web Audio Woodworth-Schlosberg/Brown-Duda model' },
    'binaural-lab': { origin: 'hybrid', note: 'Public Dawn Chorus voices spatialized, separated & perceived live by my pure-Rust scene3d engine' },
    'benchmark': { origin: 'me', note: 'My 26-speaker RTX 5070 Ti 5-condition proof, AirTen-style 5.67 µs zero-alloc Rust kernel & Opus 16k finding' },
    'science-proofs': { origin: 'external', note: 'Published DOIs/arXiv papers + All_Science Rosetta v0.3 bridges paired with my 31 4-kernel Lean 4 theorems' },
  };

  function badgeEl(origin, note) {
    const span = document.createElement('span');
    span.className = `prov-badge is-${origin}`;
    span.textContent = LABELS[origin];
    if (note) span.title = note;
    return span;
  }

  function applyProvenance() {
    for (const [id, cfg] of Object.entries(MAP)) {
      const el = document.getElementById(id);
      if (!el || el.dataset.origin) continue;
      el.dataset.origin = cfg.origin;

      // Place badge inside card-meta (for overview <details>) or panel-head (for report sections)
      const meta = el.querySelector(':scope > summary .card-meta');
      if (meta) {
        meta.appendChild(badgeEl(cfg.origin, cfg.note));
        continue;
      }
      const head = el.querySelector(':scope > .panel-head');
      if (head) {
        const strip = document.createElement('div');
        strip.className = 'prov-strip';
        const existingTag = head.querySelector(':scope > .stage-tag');
        if (existingTag) {
          existingTag.replaceWith(strip);
          strip.appendChild(existingTag);
        } else {
          head.prepend(strip);
        }
        strip.appendChild(badgeEl(cfg.origin, cfg.note));
      }
    }

    // Fine-grained sub-card tagging inside #science-proofs on scene3d.html (External citations vs MY Lean 4 proofs!)
    const leanSection = document.getElementById('lean-theorems-list')?.closest('.sub-card');
    if (leanSection && !leanSection.dataset.origin) {
      leanSection.dataset.origin = 'me';
      const k = leanSection.querySelector('.sub-kicker');
      if (k) {
        k.style.display = 'flex';
        k.style.justifyContent = 'space-between';
        k.style.alignItems = 'center';
        k.style.flexWrap = 'wrap';
        k.style.gap = '8px';
        k.appendChild(badgeEl('me', 'All 31 theorems written by me & verified across 4 Lean kernels'));
      }
    }
    const citWrap = document.getElementById('science-citations-grid')?.closest('.sub-card');
    if (citWrap && !citWrap.dataset.origin) {
      citWrap.dataset.origin = 'external';
      const k = citWrap.querySelector('.sub-kicker');
      if (k) {
        k.style.display = 'flex';
        k.style.justifyContent = 'space-between';
        k.style.alignItems = 'center';
        k.style.flexWrap = 'wrap';
        k.style.gap = '8px';
        k.appendChild(badgeEl('external', 'Published peer-reviewed papers, RFCs & public datasets'));
      }
    }
  }

  // Intercept cross-page links when embedded so clicking switches tabs in the unified shell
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

    // Listen for parent zoom messages
    window.addEventListener('message', (ev) => {
      if (ev.data?.type === 'sonometry-zoom' && typeof ev.data.scale === 'number') {
        document.documentElement.style.setProperty('--zoom-scale', String(ev.data.scale));
      }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => { applyProvenance(); wireEmbedLinks(); });
  } else {
    applyProvenance();
    wireEmbedLinks();
  }
})();
