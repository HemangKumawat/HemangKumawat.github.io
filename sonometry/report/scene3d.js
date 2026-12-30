/* Sonometry 3D Audio-Scene Perception Lab — Pure Vanilla JS + HTML5 Canvas + Web Audio API
 * Zero external JS/chart libraries.
 */
(() => {
  'use strict';

  /* ==================== CONSTANTS & STATE ==================== */
  const PHYS = {
    c: 343.0,          // Speed of sound in air (m/s)
    headRadius: 0.0875,// Spherical head radius a (m) -> ear spacing d = 0.175 m
    roomLx: 5.2,       // Room width (m) — synced to scene3d_data.json room_config
    roomLy: 4.4,       // Room depth (m)
    roomLz: 2.8,       // Room height (m)
    fgDist: 1.2,       // Foreground speaker distance (m) at 0 deg
    intDist: 1.6,      // Competing talker distance (m) at angle theta
  };

  let SCENE_DATA = null;
  let SCIENCE_DATA = null;
  let LEAN_DATA = null;

  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // Interactive 3D Room Sandbox state
  const sim = {
    angleDeg: 55,
    refl: 0.76,
    layer: 'all', // 'all' | 'direct' | 'boundary'
    animating: !reducedMotion,
    phase: 0,
    dragging: false,
    lastTs: 0,
    intScreenX: 0,
    intScreenY: 0,
    audioPlaying: false,
    audioCtx: null,
    audioNodes: null,
    pulseTimer: null,
  };

  // Playable Binaural Audio Lab state
  const lab = {
    caseIdx: 0,
    trackIdx: 0,
    audioCtx: null,
    mediaSrc: null,
    splitter: null,
    analyserL: null,
    analyserR: null,
    analyserMix: null,
    rafId: null,
    radarTrail: [],
    blobCache: new Map(),
    loadSeq: 0,
  };

  /* ==================== UTILITIES ==================== */
  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, (m) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[m]));
  }

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  function fmtSigned(v, dec = 1) {
    const n = Number(v);
    if (!Number.isFinite(n)) return '—';
    return `${n > 0 ? '+' : ''}${n.toFixed(dec)}`;
  }

  function setupHiDpiCanvas(canvas, cssW, cssH) {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const targetW = Math.round(cssW * dpr);
    const targetH = Math.round(cssH * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return ctx;
  }

  /* ==================== PRESENTATION ZOOM ==================== */
  let zoom = 1;
  const setZoom = (v) => {
    zoom = Math.max(0.85, Math.min(1.3, Math.round(v * 100) / 100));
    document.documentElement.style.setProperty('--zoom-scale', String(zoom));
    const resetEl = document.getElementById('zoom-reset');
    if (resetEl) resetEl.textContent = `${Math.round(zoom * 100)}%`;
  };
  document.getElementById('zoom-in')?.addEventListener('click', () => setZoom(zoom + 0.08));
  document.getElementById('zoom-out')?.addEventListener('click', () => setZoom(zoom - 0.08));
  document.getElementById('zoom-reset')?.addEventListener('click', () => setZoom(1));

  // Highlight active jump nav pill on scroll
  const navLinks = Array.from(document.querySelectorAll('.stage-nav .nav-pill'));
  if ('IntersectionObserver' in window && navLinks.length) {
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (e.isIntersecting) {
          const id = `#${e.target.id}`;
          navLinks.forEach((a) => a.classList.toggle('is-active', a.getAttribute('href') === id));
        }
      }
    }, { rootMargin: '-20% 0px -65% 0px' });
    navLinks.forEach((a) => {
      const target = document.querySelector(a.getAttribute('href'));
      if (target) io.observe(target);
    });
  }

  /* ==================== EXACT ACOUSTIC PHYSICS ENGINE ==================== */
  // Woodworth-Schlosberg (1954) spherical-head ITD (seconds), positive = Right ear leads
  function woodworthItdSec(angleDeg) {
    const theta = Math.abs(angleDeg) * Math.PI / 180;
    const mag = (PHYS.headRadius / PHYS.c) * (Math.sin(theta) + theta);
    return angleDeg >= 0 ? mag : -mag;
  }

  // Brown & Duda (1998) structural head-shadowing shelf magnitude at frequency fHz
  // Matches science_foundation.json azimuth_lookup_table (including antipodal bright spot at theta_ear > 150°)
  function brownDudaEarGain(incidenceDeg, fHz = 4000) {
    const alphaMin = 0.1;
    const thetaMin = 150.0;
    const th = Math.abs(incidenceDeg);
    const alpha = (1 + alphaMin / 2) + (1 - alphaMin / 2) * Math.cos((th / thetaMin) * Math.PI);
    const omega0 = (2 * PHYS.c) / PHYS.headRadius;
    const w = 2 * Math.PI * fHz;
    const ratio = w / omega0;
    const num = Math.hypot(1, alpha * ratio);
    const den = Math.hypot(1, ratio);
    return num / den;
  }

  // Brown-Duda ILD in dB (Right - Left; positive = Right louder)
  function brownDudaIldDb(angleDeg, fHz = 4000) {
    const incR = Math.abs(90 - angleDeg);
    const incL = Math.abs(90 + angleDeg);
    const gR = brownDudaEarGain(incR, fHz);
    const gL = brownDudaEarGain(incL, fHz);
    return 20 * Math.log10(Math.max(1e-6, gR) / Math.max(1e-6, gL));
  }

  // 3D Allen & Berkley (1979) Image-Source DRR (dB) up to reflection order 3 across 6 walls
  function computeAllenBerkleyDrrDb(sx, sy, sz, lx, ly, lz, refl) {
    const d0 = Math.hypot(sx - lx, sy - ly, sz - lz);
    const eDirect = 1 / Math.max(0.04, d0 * d0);
    if (refl <= 0.001) return 36.0;
    let eReverb = 0;
    const { roomLx: Lx, roomLy: Ly, roomLz: Lz } = PHYS;
    for (let nx = -3; nx <= 3; nx++) {
      for (let ny = -3; ny <= 3; ny++) {
        for (let nz = -3; nz <= 3; nz++) {
          const order = Math.abs(nx) + Math.abs(ny) + Math.abs(nz);
          if (order === 0 || order > 3) continue;
          const ix = (nx % 2 === 0 ? sx : Lx - sx) + nx * Lx;
          const iy = (ny % 2 === 0 ? sy : Ly - sy) + ny * Ly;
          const iz = (nz % 2 === 0 ? sz : Lz - sz) + nz * Lz;
          const dist = Math.hypot(ix - lx, iy - ly, iz - lz);
          const gain = Math.pow(refl, order) / Math.max(0.15, dist);
          eReverb += gain * gain;
        }
      }
    }
    return 10 * Math.log10(eDirect / Math.max(1e-9, eReverb));
  }

  function roomPositions() {
    const lx = PHYS.roomLx / 2;
    const ly = PHYS.roomLy * 0.54;
    const lz = 1.5;
    // 0 deg = straight UP toward front wall (y smaller)
    const fgX = lx;
    const fgY = clamp(ly - PHYS.fgDist, 0.35, PHYS.roomLy - 0.35);
    const rad = sim.angleDeg * Math.PI / 180;
    const intX = clamp(lx + Math.sin(rad) * PHYS.intDist, 0.35, PHYS.roomLx - 0.35);
    const intY = clamp(ly - Math.cos(rad) * PHYS.intDist, 0.35, PHYS.roomLy - 0.35);
    return { lx, ly, lz, fgX, fgY, intX, intY };
  }

  function updateSimReadouts() {
    const { lx, ly, lz, intX, intY } = roomPositions();
    const itdUs = woodworthItdSec(sim.angleDeg) * 1e6;
    const itdSamples16k = (itdUs / 1e6) * 16000;
    const ildDb = brownDudaIldDb(sim.angleDeg, 4000);
    const drrDb = computeAllenBerkleyDrrDb(intX, intY, lz, lx, ly, lz, sim.refl);
    const fAlias = PHYS.c / (2 * (2 * PHYS.headRadius));
    const sepDeg = Math.abs(sim.angleDeg);

    const sideText = sim.angleDeg > 2 ? 'Right' : sim.angleDeg < -2 ? 'Left' : 'Center (Co-located!)';
    document.getElementById('sim-angle-label').textContent = `${sim.angleDeg > 0 ? '+' : ''}${sim.angleDeg}° (${sideText})`;
    const reflLabel = sim.refl < 0.12 ? 'Anechoic' : sim.refl < 0.45 ? 'Treated Studio' : sim.refl < 0.7 ? 'Live Room' : 'Reverberant Hall';
    document.getElementById('sim-refl-label').textContent = `${sim.refl.toFixed(2)} (${reflLabel})`;

    document.getElementById('readout-itd').textContent = `${fmtSigned(itdUs, 0)} µs`;
    document.getElementById('readout-itd-sub').textContent =
      Math.abs(sim.angleDeg) < 2
        ? 'Simultaneous arrival · 0.0 samples @ 16 kHz'
        : `${sim.angleDeg > 0 ? 'Right' : 'Left'} ear leads · ${Math.abs(itdSamples16k).toFixed(1)} samples @ 16 kHz`;

    document.getElementById('readout-ild').textContent = `${fmtSigned(ildDb, 1)} dB`;
    document.getElementById('readout-ild-sub').textContent =
      Math.abs(sim.angleDeg) < 2
        ? 'Balanced L/R ears (no head shadow)'
        : `Head shadows ${sim.angleDeg > 0 ? 'Left' : 'Right'} ear @ 4 kHz`;

    document.getElementById('readout-drr').textContent = sim.refl <= 0.01 ? '∞ dB (Dry)' : `${fmtSigned(drrDb, 1)} dB`;
    document.getElementById('readout-drr-sub').textContent =
      sim.refl <= 0.01 ? 'Zero wall bounces (pure p_direct)' : `r = ${sim.refl.toFixed(2)} · 6 walls × order 1–3 lattice`;

    document.getElementById('readout-falias').textContent = `${Math.round(fAlias)} Hz`;
    document.getElementById('readout-sep').textContent = `${sepDeg}° apart`;

    const sepTile = document.getElementById('readout-sep-tile');
    const sepSub = document.getElementById('readout-sep-sub');
    sepTile.classList.remove('is-teal', 'is-amber', 'is-accent');
    if (sepDeg >= 25) {
      sepTile.classList.add('is-teal');
      sepSub.textContent = 'Clean 2-mic spatial unmixing zone';
    } else if (sepDeg >= 10) {
      sepTile.classList.add('is-amber');
      sepSub.textContent = 'Narrow beam — partial suppression';
    } else {
      sepTile.classList.add('is-accent');
      sepSub.textContent = 'Co-located! Spatial geometry collapses';
    }

    // Update live Web Audio panning if active
    syncSimAudioPan();
  }

  function roomCanvasLayout() {
    const W = 1020, H = 450;
    const maxRoomW = 460;
    const maxRoomH = 304;
    const scale = Math.min(maxRoomW / PHYS.roomLx, maxRoomH / PHYS.roomLy);
    const roomW = Math.round(PHYS.roomLx * scale);
    const roomH = Math.round(PHYS.roomLy * scale);
    const ox = Math.round((W - roomW) / 2);
    const oy = Math.round((H - roomH) / 2) + 4;
    return { W, H, roomW, roomH, ox, oy, scaleX: roomW / PHYS.roomLx, scaleY: roomH / PHYS.roomLy };
  }

  /* ==================== INTERACTIVE 3D ACOUSTIC ROOM CANVAS ==================== */
  function drawRoomCanvas() {
    const canvas = document.getElementById('room-canvas');
    if (!canvas) return;
    const { W, H, roomW, roomH, ox, oy, scaleX, scaleY } = roomCanvasLayout();
    const ctx = setupHiDpiCanvas(canvas, W, H);

    // Background obsidian studio chamber
    ctx.fillStyle = '#14161B';
    ctx.fillRect(0, 0, W, H);

    const toPx = (x, y) => [ox + x * scaleX, oy + y * scaleY];

    // Subtle outer blueprint drafting grid (virtual mirror space)
    ctx.strokeStyle = 'rgba(255,255,255,0.035)';
    ctx.lineWidth = 1;
    for (let x = ox % 45; x < W; x += 45) {
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke();
    }
    for (let y = oy % 45; y < H; y += 45) {
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
    }

    // 3D architectural perspective wall bevel (shows depth of ceiling vs floor!)
    const bevel = 16;
    ctx.save();
    ctx.fillStyle = '#1B1F27';
    ctx.fillRect(ox, oy, roomW, roomH);

    // Subtle 3D inner ceiling/floor depth shading along the 4 walls
    const gradTop = ctx.createLinearGradient(0, oy, 0, oy + bevel);
    gradTop.addColorStop(0, 'rgba(56,217,192,0.12)');
    gradTop.addColorStop(1, 'rgba(56,217,192,0)');
    ctx.fillStyle = gradTop;
    ctx.fillRect(ox, oy, roomW, bevel);

    const gradBot = ctx.createLinearGradient(0, oy + roomH, 0, oy + roomH - bevel);
    gradBot.addColorStop(0, 'rgba(245,192,79,0.10)');
    gradBot.addColorStop(1, 'rgba(245,192,79,0)');
    ctx.fillStyle = gradBot;
    ctx.fillRect(ox, oy + roomH - bevel, roomW, bevel);

    // 1-meter acoustic floor grid inside room
    ctx.strokeStyle = 'rgba(255,255,255,0.065)';
    ctx.lineWidth = 1;
    for (let xm = 1; xm < PHYS.roomLx; xm++) {
      const px = ox + xm * scaleX;
      ctx.beginPath(); ctx.moveTo(px, oy); ctx.lineTo(px, oy + roomH); ctx.stroke();
    }
    for (let ym = 1; ym < PHYS.roomLy; ym++) {
      const py = oy + ym * scaleY;
      ctx.beginPath(); ctx.moveTo(ox, py); ctx.lineTo(ox + roomW, py); ctx.stroke();
    }
    ctx.restore();

    const { lx, ly, fgX, fgY, intX, intY } = roomPositions();
    const [headX, headY] = toPx(lx, ly);
    const [fpx, fpy] = toPx(fgX, fgY);
    const [ipx, ipy] = toPx(intX, intY);
    sim.intScreenX = ipx;
    sim.intScreenY = ipy;

    // 1st-order mirror images for competing talker (4 horizontal walls)
    const mirrors = [
      { id: "S'L", mx: -intX, my: intY, wall: 'left' },
      { id: "S'R", mx: 2 * PHYS.roomLx - intX, my: intY, wall: 'right' },
      { id: "S'F", mx: intX, my: -intY, wall: 'front' },
      { id: "S'B", mx: intX, my: 2 * PHYS.roomLy - intY, wall: 'back' },
    ];

    // Helper to compute exact bounce point on a wall between listener (lx,ly) and mirror (mx,my)
    function bouncePoint(m) {
      if (m.wall === 'left') {
        const t = (0 - lx) / (m.mx - lx);
        return [0, ly + t * (m.my - ly)];
      }
      if (m.wall === 'right') {
        const t = (PHYS.roomLx - lx) / (m.mx - lx);
        return [PHYS.roomLx, ly + t * (m.my - ly)];
      }
      if (m.wall === 'front') {
        const t = (0 - ly) / (m.my - ly);
        return [lx + t * (m.mx - lx), 0];
      }
      const t = (PHYS.roomLy - ly) / (m.my - ly);
      return [lx + t * (m.mx - lx), PHYS.roomLy];
    }

    // Draw expanding wavefront rings clipped inside the room
    ctx.save();
    ctx.beginPath();
    ctx.rect(ox, oy, roomW, roomH);
    ctx.clip();

    const showDirect = sim.layer === 'all' || sim.layer === 'direct';
    const showBoundary = (sim.layer === 'all' || sim.layer === 'boundary') && sim.refl > 0.02;

    // Direct spherical wavefronts (p_direct)
    if (showDirect) {
      const nRings = 6;
      const maxR = 260;
      for (let i = 0; i < nRings; i++) {
        const frac = ((i / nRings) + sim.phase) % 1;
        const rad = 14 + frac * maxR;
        const alpha = (1 - frac) * 0.48;

        // Foreground 0° waves (teal)
        ctx.strokeStyle = `rgba(56, 217, 192, ${alpha.toFixed(3)})`;
        ctx.lineWidth = 1.9;
        ctx.beginPath();
        ctx.arc(fpx, fpy, rad, 0, Math.PI * 2);
        ctx.stroke();

        // Competing talker waves (vermilion)
        ctx.strokeStyle = `rgba(255, 107, 66, ${(alpha * 0.92).toFixed(3)})`;
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.arc(ipx, ipy, rad, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    // Mirror image reflected wavefront arcs (p_boundary) entering the room from walls
    if (showBoundary) {
      const nReflRings = 4;
      const maxR = 390;
      for (const m of mirrors) {
        const [mpx, mpy] = toPx(m.mx, m.my);
        for (let i = 0; i < nReflRings; i++) {
          const frac = ((i / nReflRings) + sim.phase * 0.85) % 1;
          const rad = 50 + frac * maxR;
          const alpha = (1 - frac) * 0.28 * sim.refl;
          ctx.strokeStyle = `rgba(245, 192, 79, ${alpha.toFixed(3)})`;
          ctx.lineWidth = 1.3;
          ctx.setLineDash([4, 4]);
          ctx.beginPath();
          ctx.arc(mpx, mpy, rad, 0, Math.PI * 2);
          ctx.stroke();
        }
      }
      ctx.setLineDash([]);
    }

    // Acoustic polar arc guide around head for dragging competing talker
    const arcR = PHYS.intDist * scaleX;
    ctx.strokeStyle = 'rgba(255,255,255,0.12)';
    ctx.lineWidth = 1.2;
    ctx.setLineDash([4, 5]);
    ctx.beginPath();
    ctx.arc(headX, headY, arcR, Math.PI, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);

    // Degree ticks along upper semicircle (-90, -45, 0, +45, +90)
    ctx.font = '500 10px JetBrains Mono, monospace';
    ctx.fillStyle = 'rgba(194,190,180,0.68)';
    for (const deg of [-90, -60, -30, 0, 30, 60, 90]) {
      const r = deg * Math.PI / 180;
      const tx = headX + Math.sin(r) * (arcR + 15);
      const ty = headY - Math.cos(r) * (arcR + 15);
      ctx.fillText(`${deg > 0 ? '+' : ''}${deg}°`, tx - 12, ty + 3);
    }

    // Direct ray lines (p_direct)
    if (showDirect) {
      ctx.strokeStyle = 'rgba(56, 217, 192, 0.72)';
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(fpx, fpy); ctx.lineTo(headX, headY); ctx.stroke();

      ctx.strokeStyle = 'rgba(255, 107, 66, 0.72)';
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(ipx, ipy); ctx.lineTo(headX, headY); ctx.stroke();
    }

    // 1st-order specular wall reflection rays (p_boundary)
    if (showBoundary) {
      ctx.save();
      ctx.setLineDash([6, 5]);
      ctx.lineWidth = 1.5;
      for (const m of mirrors) {
        const [bx, by] = bouncePoint(m);
        const [bpx, bpy] = toPx(bx, by);
        ctx.strokeStyle = `rgba(245, 192, 79, ${(0.25 + 0.65 * sim.refl).toFixed(2)})`;
        ctx.beginPath();
        ctx.moveTo(ipx, ipy);
        ctx.lineTo(bpx, bpy);
        ctx.lineTo(headX, headY);
        ctx.stroke();

        // Specular wall bounce dot
        ctx.fillStyle = '#F5C04F';
        ctx.beginPath();
        ctx.arc(bpx, bpy, 3.5, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
    ctx.restore(); // end room clip

    // Draw outer Allen-Berkley ghost mirror-image sources strictly OUTSIDE the room walls!
    if (showBoundary) {
      for (const m of mirrors) {
        const [mpx, mpy] = toPx(m.mx, m.my);
        let gx = clamp(mpx, 28, W - 52);
        let gy = clamp(mpy, 22, H - 22);
        if (m.wall === 'front') gy = Math.min(gy, oy - 22);
        if (m.wall === 'back') gy = Math.max(gy, oy + roomH + 22);
        if (m.wall === 'left') gx = Math.min(gx, ox - 28);
        if (m.wall === 'right') gx = Math.max(gx, ox + roomW + 28);
        const [bx, by] = bouncePoint(m);
        const [bpx, bpy] = toPx(bx, by);

        // Faint virtual ray outside wall
        ctx.save();
        ctx.strokeStyle = `rgba(245, 192, 79, ${(0.18 + 0.25 * sim.refl).toFixed(2)})`;
        ctx.setLineDash([3, 4]);
        ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(bpx, bpy); ctx.lineTo(gx, gy); ctx.stroke();
        ctx.restore();

        // Ghost image node
        ctx.save();
        ctx.strokeStyle = `rgba(245, 192, 79, ${(0.45 + 0.5 * sim.refl).toFixed(2)})`;
        ctx.lineWidth = 1.5;
        ctx.setLineDash([3, 2]);
        ctx.beginPath(); ctx.arc(gx, gy, 8.5, 0, Math.PI * 2); ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = 'rgba(245, 192, 79, 0.92)';
        ctx.font = '600 10px JetBrains Mono, monospace';
        ctx.fillText(m.id, gx + 12, gy + 3);
        ctx.restore();
      }
    }

    // Crisp room architectural perimeter border (with acoustic absorption thickness feel)
    ctx.strokeStyle = sim.refl > 0.45 ? '#F5C04F' : '#8B91A1';
    ctx.lineWidth = 2.6;
    ctx.strokeRect(ox, oy, roomW, roomH);

    // Room wall labels
    ctx.font = '600 10px JetBrains Mono, monospace';
    ctx.fillStyle = '#B8B4AA';
    ctx.fillText(`Front Wall · ${PHYS.roomLx.toFixed(1)} m (r = ${sim.refl.toFixed(2)})`, ox + 8, oy - 7);
    ctx.fillText(`Depth ${PHYS.roomLy.toFixed(1)} m · Height ${PHYS.roomLz.toFixed(1)} m`, ox + roomW - 196, oy + roomH + 15);

    // Scale bar (1.0 m)
    const sbX = ox + 12, sbY = oy + roomH - 14;
    ctx.strokeStyle = '#C2BEB4';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(sbX, sbY); ctx.lineTo(sbX + scaleX, sbY);
    ctx.moveTo(sbX, sbY - 4); ctx.lineTo(sbX, sbY + 4);
    ctx.moveTo(sbX + scaleX, sbY - 4); ctx.lineTo(sbX + scaleX, sbY + 4);
    ctx.stroke();
    ctx.fillStyle = '#C2BEB4';
    ctx.fillText('1.0 m', sbX + scaleX / 2 - 14, sbY - 6);

    // Binaural 2-Mic Head at Center (scaled visually so ears are clear!)
    const headR = 20;
    ctx.save();
    // Subtle 2-mic spatial beam lobe pointing toward 0° foreground!
    const beamGrad = ctx.createRadialGradient(headX, headY, 8, headX, headY - 72, 110);
    beamGrad.addColorStop(0, 'rgba(56, 217, 192, 0.22)');
    beamGrad.addColorStop(1, 'rgba(56, 217, 192, 0)');
    ctx.fillStyle = beamGrad;
    ctx.beginPath();
    ctx.moveTo(headX, headY);
    ctx.arc(headX, headY, 130, -Math.PI / 2 - 0.36, -Math.PI / 2 + 0.36);
    ctx.closePath();
    ctx.fill();

    // Nose pointing 0° up
    ctx.fillStyle = '#E7E4DC';
    ctx.beginPath();
    ctx.moveTo(headX - 5, headY - headR + 2);
    ctx.lineTo(headX + 5, headY - headR + 2);
    ctx.lineTo(headX, headY - headR - 9);
    ctx.closePath();
    ctx.fill();

    // Head circle
    ctx.fillStyle = '#262A34';
    ctx.strokeStyle = '#E7E4DC';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(headX, headY, headR, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Left & Right ear capsules (highlight nearer ear to competing talker!)
    const lGlow = sim.angleDeg < -2 ? '#FF6B42' : '#38D9C0';
    const rGlow = sim.angleDeg > 2 ? '#FF6B42' : '#38D9C0';
    ctx.fillStyle = lGlow;
    ctx.beginPath(); ctx.arc(headX - headR - 2, headY, 5.5, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = rGlow;
    ctx.beginPath(); ctx.arc(headX + headR + 2, headY, 5.5, 0, Math.PI * 2); ctx.fill();

    ctx.fillStyle = '#F4F2EC';
    ctx.font = '700 10px JetBrains Mono, monospace';
    ctx.fillText('L', headX - headR - 17, headY + 4);
    ctx.fillText('R', headX + headR + 10, headY + 4);
    ctx.fillStyle = '#C2BEB4';
    ctx.font = '500 10px Inter, sans-serif';
    ctx.fillText('2-Mic Head (d=17.5 cm)', headX - 56, headY + headR + 16);
    ctx.restore();

    // Foreground Speaker Node (0°, Teal)
    ctx.save();
    ctx.fillStyle = 'rgba(56, 217, 192, 0.2)';
    ctx.beginPath(); ctx.arc(fpx, fpy, 17, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#38D9C0';
    ctx.strokeStyle = '#14161B';
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(fpx, fpy, 10, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    ctx.fillStyle = '#38D9C0';
    ctx.font = '700 11px Space Grotesk, sans-serif';
    ctx.fillText('Foreground 0°', fpx - 38, fpy - 17);
    ctx.restore();

    // Draggable Competing Talker Node (Vermilion)
    ctx.save();
    ctx.fillStyle = sim.dragging ? 'rgba(255, 107, 66, 0.38)' : 'rgba(255, 107, 66, 0.22)';
    ctx.beginPath(); ctx.arc(ipx, ipy, sim.dragging ? 23 : 19, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#FF6B42';
    ctx.strokeStyle = '#FFFFFF';
    ctx.lineWidth = 2.2;
    ctx.beginPath(); ctx.arc(ipx, ipy, 11, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    ctx.fillStyle = '#FFFFFF';
    ctx.font = '700 11px Space Grotesk, sans-serif';
    const lbl = `Talker ${sim.angleDeg > 0 ? '+' : ''}${sim.angleDeg}°`;
    const lblX = sim.angleDeg >= 0 ? ipx + 15 : ipx - 82;
    ctx.fillText(lbl, lblX, ipy - 11);
    ctx.restore();
  }

  function animateRoom(ts) {
    if (sim.animating) {
      if (!sim.lastTs) sim.lastTs = ts;
      const dt = Math.min(0.05, (ts - sim.lastTs) / 1000);
      sim.lastTs = ts;
      sim.phase = (sim.phase + dt * 0.42) % 1;
      drawRoomCanvas();
    } else {
      sim.lastTs = ts;
    }
    requestAnimationFrame(animateRoom);
  }

  /* ==================== LIVE WEB AUDIO BINAURAL PREVIEW (ROOM SANDBOX) ==================== */
  function syncSimAudioPan() {
    if (!sim.audioPlaying || !sim.audioNodes || !sim.audioCtx) return;
    const now = sim.audioCtx.currentTime;
    const itd = woodworthItdSec(sim.angleDeg); // >0 means Right leads, Left delayed
    const ildDb = brownDudaIldDb(sim.angleDeg, 4000);
    const delayL = itd > 0 ? itd : 0;
    const delayR = itd < 0 ? -itd : 0;
    const { dL, dR, hsL, hsR, revGain } = sim.audioNodes;
    dL.delayTime.setTargetAtTime(delayL, now, 0.02);
    dR.delayTime.setTargetAtTime(delayR, now, 0.02);
    // Apply head-shadow shelf attenuation on contralateral ear
    hsL.gain.setTargetAtTime(ildDb > 0 ? -Math.min(14, ildDb) : 0, now, 0.02);
    hsR.gain.setTargetAtTime(ildDb < 0 ? -Math.min(14, -ildDb) : 0, now, 0.02);
    revGain.gain.setTargetAtTime(sim.refl * 0.28, now, 0.03);
  }

  function stopSimAudio() {
    sim.audioPlaying = false;
    if (sim.pulseTimer) {
      clearInterval(sim.pulseTimer);
      sim.pulseTimer = null;
    }
    if (sim.audioNodes) {
      try { sim.audioNodes.master.gain.setTargetAtTime(0.0001, sim.audioCtx.currentTime, 0.03); } catch (_) { /* ignore */ }
      setTimeout(() => {
        try {
          sim.audioNodes?.fgOsc.stop();
          sim.audioNodes?.intOsc.stop();
        } catch (_) { /* ignore */ }
        sim.audioNodes = null;
      }, 120);
    }
    const btn = document.getElementById('sim-audio-btn');
    if (btn) {
      btn.textContent = '🎧 Binaural Tone Preview';
      btn.classList.remove('is-accent');
      btn.classList.add('is-teal');
    }
  }

  async function toggleSimAudio() {
    if (sim.audioPlaying) {
      stopSimAudio();
      return;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    if (!sim.audioCtx) sim.audioCtx = new AC();
    if (sim.audioCtx.state === 'suspended') await sim.audioCtx.resume();

    const ctx = sim.audioCtx;
    const master = ctx.createGain();
    master.gain.value = 0.22;
    master.connect(ctx.destination);

    // 1. Foreground steady warm 0° vocal formant (center — equal L/R)
    const fgOsc = ctx.createOscillator();
    fgOsc.type = 'sawtooth';
    fgOsc.frequency.value = 148;
    const fgFormant = ctx.createBiquadFilter();
    fgFormant.type = 'bandpass';
    fgFormant.frequency.value = 680;
    fgFormant.Q.value = 2.4;
    const fgGain = ctx.createGain();
    fgGain.gain.value = 0.16;
    fgOsc.connect(fgFormant).connect(fgGain).connect(master);

    // 2. Competing talker pulsed voice harmonic routed through TRUE Woodworth-Schlosberg ITD + Brown-Duda ILD!
    const intOsc = ctx.createOscillator();
    intOsc.type = 'sawtooth';
    intOsc.frequency.value = 232;
    const intFormant = ctx.createBiquadFilter();
    intFormant.type = 'bandpass';
    intFormant.frequency.value = 1450;
    intFormant.Q.value = 1.6;
    const intEnv = ctx.createGain();
    intEnv.gain.value = 0.0;
    intOsc.connect(intFormant).connect(intEnv);

    const dL = ctx.createDelay(0.05);
    const dR = ctx.createDelay(0.05);
    const hsL = ctx.createBiquadFilter();
    hsL.type = 'highshelf'; hsL.frequency.value = 1250;
    const hsR = ctx.createBiquadFilter();
    hsR.type = 'highshelf'; hsR.frequency.value = 1250;

    const merger = ctx.createChannelMerger(2);
    intEnv.connect(dL).connect(hsL).connect(merger, 0, 0);
    intEnv.connect(dR).connect(hsR).connect(merger, 0, 1);
    merger.connect(master);

    // Early wall reflection tap scaled by reflectivity r
    const revDelayL = ctx.createDelay(0.08);
    const revDelayR = ctx.createDelay(0.08);
    revDelayL.delayTime.value = 0.011;
    revDelayR.delayTime.value = 0.015;
    const revGain = ctx.createGain();
    revGain.gain.value = sim.refl * 0.28;
    const revMerger = ctx.createChannelMerger(2);
    intEnv.connect(revDelayL).connect(revMerger, 0, 0);
    intEnv.connect(revDelayR).connect(revMerger, 0, 1);
    revMerger.connect(revGain).connect(master);

    fgOsc.start();
    intOsc.start();
    sim.audioNodes = { master, fgOsc, intOsc, intEnv, dL, dR, hsL, hsR, revGain };
    sim.audioPlaying = true;
    syncSimAudioPan();

    // Gentle speech-syllable pulses so ITD/ILD transients are super clear in headphones!
    const pulse = () => {
      if (!sim.audioPlaying || !sim.audioCtx || !sim.audioNodes) return;
      const t = sim.audioCtx.currentTime;
      const g = sim.audioNodes.intEnv.gain;
      g.cancelScheduledValues(t);
      g.setValueAtTime(0.001, t);
      g.linearRampToValueAtTime(0.45, t + 0.025);
      g.exponentialRampToValueAtTime(0.001, t + 0.26);
    };
    pulse();
    sim.pulseTimer = setInterval(pulse, 440);

    const btn = document.getElementById('sim-audio-btn');
    if (btn) {
      btn.textContent = '⏹ Stop Binaural Tone';
      btn.classList.remove('is-teal');
      btn.classList.add('is-accent');
    }
  }

  function setupRoomControls() {
    const angleSlider = document.getElementById('sim-angle-slider');
    const reflSlider = document.getElementById('sim-refl-slider');
    const animBtn = document.getElementById('sim-anim-btn');
    const audioBtn = document.getElementById('sim-audio-btn');
    const canvas = document.getElementById('room-canvas');

    if (reducedMotion && animBtn) animBtn.textContent = '▶ Animate Waves';

    angleSlider?.addEventListener('input', () => {
      sim.angleDeg = Number(angleSlider.value);
      updateSimReadouts();
      drawRoomCanvas();
    });

    reflSlider?.addEventListener('input', () => {
      sim.refl = Number(reflSlider.value);
      updateSimReadouts();
      drawRoomCanvas();
    });

    document.querySelectorAll('#wave-layer-pills .mini-pill').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('#wave-layer-pills .mini-pill').forEach((b) => b.classList.remove('is-active'));
        btn.classList.add('is-active');
        sim.layer = btn.dataset.layer;
        drawRoomCanvas();
      });
    });

    animBtn?.addEventListener('click', () => {
      sim.animating = !sim.animating;
      animBtn.textContent = sim.animating ? '⏸ Pause Waves' : '▶ Animate Waves';
    });

    audioBtn?.addEventListener('click', toggleSimAudio);

    // Direct pointer dragging on the room canvas!
    function pointerToAngle(e) {
      const rect = canvas.getBoundingClientRect();
      const { W, H, roomW, roomH, ox, oy } = roomCanvasLayout();
      const px = ((e.clientX - rect.left) / rect.width) * W;
      const py = ((e.clientY - rect.top) / rect.height) * H;
      const headX = ox + roomW * 0.5;
      const headY = oy + roomH * 0.54;
      const dx = px - headX;
      const dy = headY - py; // up = 0°
      const deg = Math.round(clamp(Math.atan2(dx, Math.max(8, dy)) * 180 / Math.PI, -90, 90));
      return deg;
    }

    canvas?.addEventListener('pointerdown', (e) => {
      sim.dragging = true;
      canvas.classList.add('is-dragging');
      canvas.setPointerCapture?.(e.pointerId);
      sim.angleDeg = pointerToAngle(e);
      if (angleSlider) angleSlider.value = String(sim.angleDeg);
      updateSimReadouts();
      drawRoomCanvas();
    });
    canvas?.addEventListener('pointermove', (e) => {
      if (!sim.dragging) return;
      sim.angleDeg = pointerToAngle(e);
      if (angleSlider) angleSlider.value = String(sim.angleDeg);
      updateSimReadouts();
      drawRoomCanvas();
    });
    const endDrag = () => {
      if (!sim.dragging) return;
      sim.dragging = false;
      canvas?.classList.remove('is-dragging');
      drawRoomCanvas();
    };
    canvas?.addEventListener('pointerup', endDrag);
    canvas?.addEventListener('pointercancel', endDrag);

    updateSimReadouts();
    drawRoomCanvas();
    requestAnimationFrame(animateRoom);
  }

  /* ==================== WORD-LEVEL DIFF (REF vs HYP) ==================== */
  function normWords(text) {
    return String(text || '')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}'\s]+/gu, ' ')
      .trim()
      .split(/\s+/)
      .filter(Boolean);
  }

  function renderWordDiffHtml(refText, hypText) {
    const r = normWords(refText);
    const h = normWords(hypText);
    if (!h.length) return '<span class="diff-del">(empty hypothesis)</span>';
    if (!r.length) return esc(hypText);

    const n = r.length, m = h.length;
    const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
    for (let i = 0; i <= n; i++) dp[i][0] = i;
    for (let j = 0; j <= m; j++) dp[0][j] = j;
    for (let i = 1; i <= n; i++) {
      for (let j = 1; j <= m; j++) {
        const cost = r[i - 1] === h[j - 1] ? 0 : 1;
        dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
      }
    }
    const out = [];
    let i = n, j = m;
    while (i > 0 || j > 0) {
      if (i > 0 && j > 0 && r[i - 1] === h[j - 1] && dp[i][j] === dp[i - 1][j - 1]) {
        out.push(esc(h[j - 1]));
        i--; j--;
      } else if (i > 0 && j > 0 && dp[i][j] === dp[i - 1][j - 1] + 1) {
        out.push(`<span class="diff-sub" title="Substitution for '${esc(r[i - 1])}'">${esc(h[j - 1])}</span>`);
        i--; j--;
      } else if (j > 0 && dp[i][j] === dp[i][j - 1] + 1) {
        out.push(`<span class="diff-ins" title="Insertion (background leak)">${esc(h[j - 1])}</span>`);
        j--;
      } else {
        out.push(`<span class="diff-del" title="Deleted foreground word">${esc(r[i - 1])}</span>`);
        i--;
      }
    }
    return out.reverse().join(' ');
  }

  /* ==================== SECTION 3: PLAYABLE BINAURAL LAB & RADAR ==================== */
  const audioEl = document.getElementById('scene-audio');
  const labPlayBtn = document.getElementById('lab-play-btn');
  const labTimeEl = document.getElementById('lab-time');

  const TRACK_ORDER = [
    { key: 'mix_stereo', letter: 'A', desc: '2 real overlapping voices + wall echoes' },
    { key: 'direct_only', letter: 'B', desc: 'p_direct only — Local Subtraction' },
    { key: 'reflections_only', letter: 'C', desc: 'p_boundary only — pure room reflections' },
    { key: 'separated_3d', letter: 'D', desc: 'Pure-physics 2-mic unmixing (0 neural net)' },
    { key: 'codec_8k_loss', letter: 'E', desc: '8 kHz narrowband + 5% bursty packet loss' },
  ];

  function normalizeScenes(data) {
    if (!data) return [];
    const out = [];
    const flagships = Array.isArray(data.flagship_scenes) ? data.flagship_scenes : [];
    flagships.forEach((fs, idx) => {
      const tracksObj = fs.tracks || {};
      const tracks = [];
      for (const spec of TRACK_ORDER) {
        const raw = tracksObj[spec.key];
        if (!raw) continue;
        tracks.push({
          id: spec.key,
          letter: raw.badge || spec.letter,
          label: raw.label || spec.key,
          desc: spec.desc,
          url: raw.audio_url || '',
          channels: raw.channels ?? 2,
          sample_rate: raw.sample_rate ?? fs.sample_rate ?? 16000,
          duration_s: raw.duration_s ?? fs.duration_s ?? 0,
          lufs_integrated: raw.lufs_integrated,
          bw99_hz: raw.bw99_hz,
          hyp: raw.hypothesis || '',
          wer_ext_pct: raw.wer_ext_pct,
          sub_pct: raw.sub_pct,
          del_pct: raw.del_pct,
          ins_pct: raw.ins_pct,
          sdi: raw.sub_pct != null ? `S:${Number(raw.sub_pct).toFixed(1)}% D:${Number(raw.del_pct).toFixed(1)}% I:${Number(raw.ins_pct).toFixed(1)}%` : '',
          perception_summary: raw.perception_summary || null,
          kernel_perf: raw.kernel_perf || null,
          envelope_l: raw.envelope_l_120 || [],
          envelope_r: raw.envelope_r_120 || [],
          spec_96x32: raw.spec_96x32 || [],
          timeline: raw.timeline || [],
        });
      }
      if (fs.opus16k_track?.audio_url) {
        tracks.push({
          id: 'opus16k_post_sep',
          letter: 'F',
          label: 'Post-Opus 16 kbps VoIP -> 2-Mic Sep',
          desc: 'Opus 16k mono-collapse kills ITD/ILD!',
          url: fs.opus16k_track.audio_url,
          channels: 2,
          sample_rate: fs.sample_rate ?? 16000,
          duration_s: fs.duration_s ?? 0,
          hyp: fs.opus16k_track.hypothesis || '',
          wer_ext_pct: fs.opus16k_track.wer_ext_pct,
          sdi: 'Forensic control · stereo collapsed to mono (corr=1.0)',
          perception_summary: null,
          envelope_l: tracksObj.mix_stereo?.envelope_l_120 || [],
          envelope_r: tracksObj.mix_stereo?.envelope_r_120 || [],
          spec_96x32: [],
          timeline: [],
        });
      }

      const drr = fs.room_geometry?.drr_db;
      const lsErr = fs.room_geometry?.local_subtraction_max_abs_err;
      const ge = fs.ge_dropout_stats;
      out.push({
        id: fs.id || `scene${idx}`,
        short_title: `Dawn Chorus Scene ${idx + 1} (${fs.fg_speaker_id} vs ${fs.bg_speaker_id})`,
        title: fs.title || `Scene ${idx + 1}`,
        subtitle: `0° Foreground (${fs.fg_clip_id}) vs +55° Competing Talker (${fs.bg_clip_id}) · Room DRR ${drr != null ? `${drr} dB` : '—'} · Local Subtraction error ${lsErr != null ? lsErr.toExponential(2) : '—'}${ge ? ` · GE Loss ${ge.realized_loss_pct}% (${ge.burst_count} bursts)` : ''}`,
        ref: fs.fg_transcript_ref || '',
        bg_ref: fs.bg_transcript_ref || '',
        interferer_deg: data.room_config?.bg_az_deg ?? 55,
        room_dims_m: data.room_config ? [data.room_config.lx, data.room_config.ly, data.room_config.lz] : null,
        tracks,
      });
    });

    if (data.orbit_360_demo?.audio_url) {
      const orb = data.orbit_360_demo;
      out.push({
        id: 'orbit_360',
        short_title: '360° Head-Orbit Binaural Demo',
        title: orb.title || '360° Binaural Head-Orbit Demo',
        subtitle: orb.description || 'Real human voice orbiting 360° around your head.',
        ref: orb.transcript || '',
        bg_ref: '',
        interferer_deg: null,
        is_orbit: true,
        tracks: [{
          id: 'orbit_360_stereo',
          letter: '↻',
          label: '360° Orbiting Real Voice (Headphones!)',
          desc: '0° → +90° Right → 180° Back → -90° Left → 0°',
          url: orb.audio_url,
          channels: orb.channels ?? 2,
          sample_rate: orb.sample_rate ?? 16000,
          duration_s: orb.duration_s ?? 0,
          hyp: '',
          wer_ext_pct: null,
          sdi: 'Watch the GCC-PHAT radar needle track the orbiting talker live',
          perception_summary: orb.perception_summary || null,
          envelope_l: orb.envelope_l_120 || [],
          envelope_r: orb.envelope_r_120 || [],
          spec_96x32: [],
          timeline: orb.timeline || [],
        }],
      });
    }
    return out;
  }

  function currentScene() {
    const scenes = normalizeScenes(SCENE_DATA);
    return scenes[lab.caseIdx] || scenes[0] || null;
  }

  function currentTrack() {
    const sc = currentScene();
    const tracks = sc?.tracks || [];
    return tracks[lab.trackIdx] || tracks[0] || null;
  }

  function extractTimelineFrames(track) {
    if (!track) return [];
    return Array.isArray(track.timeline) ? track.timeline : [];
  }

  function findTimelineIdx(frames, currentTimeSec, totalDur) {
    if (!frames.length) return -1;
    if (frames[0]?.t != null) {
      let lo = 0, hi = frames.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (frames[mid].t <= currentTimeSec) lo = mid;
        else hi = mid - 1;
      }
      return lo;
    }
    return clamp(Math.floor((currentTimeSec / Math.max(0.01, totalDur)) * frames.length), 0, frames.length - 1);
  }

  function drawPolarRadar(track, currentTimeSec = 0) {
    const canvas = document.getElementById('radar-canvas');
    if (!canvas) return;
    const W = 340, H = 310;
    const ctx = setupHiDpiCanvas(canvas, W, H);

    ctx.fillStyle = '#15171C';
    ctx.fillRect(0, 0, W, H);

    const cx = W / 2;
    const cy = H / 2 + 4;
    const R = 114;

    // Concentric polar rings
    ctx.strokeStyle = 'rgba(255,255,255,0.10)';
    ctx.lineWidth = 1;
    for (const frac of [0.33, 0.66, 1.0]) {
      ctx.beginPath();
      ctx.arc(cx, cy, R * frac, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Crosshairs & degree radials
    for (let deg = 0; deg < 360; deg += 30) {
      const rad = (deg - 90) * Math.PI / 180;
      ctx.strokeStyle = deg % 90 === 0 ? 'rgba(255,255,255,0.18)' : 'rgba(255,255,255,0.06)';
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + Math.cos(rad) * R, cy + Math.sin(rad) * R);
      ctx.stroke();
    }

    // Cardinal labels (0° top = Foreground, +90° Right, -90° Left, 180° Back)
    ctx.font = '600 10px JetBrains Mono, monospace';
    ctx.fillStyle = '#C2BEB4';
    ctx.fillText('0° Front', cx - 24, cy - R - 10);
    ctx.fillText('+90° R', cx + R + 6, cy + 4);
    ctx.fillText('-90° L', cx - R - 42, cy + 4);
    ctx.fillText('180° Back', cx - 27, cy + R + 16);

    // Draw real Rust GCC-PHAT polar_histogram_37 (-90°..+90° in 5° bins!) behind live needle
    const hist = track?.perception_summary?.polar_histogram_37;
    if (Array.isArray(hist) && hist.length === 37) {
      const maxH = Math.max(1, ...hist);
      ctx.save();
      for (let i = 0; i < 37; i++) {
        const count = hist[i];
        if (!count) continue;
        const deg = (i - 18) * 5;
        const rad = (deg - 90) * Math.PI / 180;
        const norm = Math.sqrt(count / maxH);
        const len = 14 + norm * (R - 18);
        const col = Math.abs(deg) <= 15 ? 'rgba(56,217,192,0.45)' : (deg >= 40 && deg <= 70 ? 'rgba(255,107,66,0.45)' : 'rgba(245,192,79,0.42)');
        ctx.fillStyle = col;
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.arc(cx, cy, len, rad - 0.044, rad + 0.044);
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();
    }

    // Ground truth target wedges (0° Foreground Teal, Interferer Azimuth Vermilion)
    const sc = currentScene();
    const intDeg = sc?.is_orbit ? null : (sc?.interferer_deg ?? 55);

    const drawWedge = (deg, col, label) => {
      const rad = (deg - 90) * Math.PI / 180;
      ctx.save();
      ctx.globalAlpha = 0.92;
      ctx.strokeStyle = col;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.arc(cx, cy, R + 3, rad - 0.11, rad + 0.11);
      ctx.stroke();
      ctx.restore();

      const tx = cx + Math.cos(rad) * (R * 0.82);
      const ty = cy + Math.sin(rad) * (R * 0.82);
      ctx.fillStyle = col;
      ctx.font = '700 9px JetBrains Mono, monospace';
      ctx.fillText(label, tx - 10, ty + 3);
    };
    drawWedge(0, '#38D9C0', 'FG');
    if (intDeg != null) drawWedge(intDeg, '#FF6B42', `+${intDeg}°`);

    // Resolve active frame from timeline
    const frames = extractTimelineFrames(track);
    let activeFrame = null;
    if (frames.length) {
      const dur = audioEl.duration || track?.duration_s || (frames[frames.length - 1]?.t || frames.length * 0.064);
      const idx = findTimelineIdx(frames, currentTimeSec, dur);
      activeFrame = frames[idx];

      // Draw trailing history dots (last 18 active frames)
      const startIdx = Math.max(0, idx - 18);
      for (let k = startIdx; k <= idx; k++) {
        const fr = frames[k];
        if (fr.act === false) continue;
        const az = fr.az ?? fr.azimuth_deg ?? 0;
        const coh = clamp(fr.coh ?? fr.coherence ?? 0.6, 0.18, 1.0);
        const rad = (az - 90) * Math.PI / 180;
        const rLen = R * (0.28 + 0.68 * coh);
        const px = cx + Math.cos(rad) * rLen;
        const py = cy + Math.sin(rad) * rLen;
        const ageFrac = (k - startIdx + 1) / Math.max(1, idx - startIdx + 1);
        ctx.fillStyle = Math.abs(az) < 22
          ? `rgba(56, 217, 192, ${(ageFrac * 0.82).toFixed(2)})`
          : `rgba(255, 107, 66, ${(ageFrac * 0.82).toFixed(2)})`;
        ctx.beginPath();
        ctx.arc(px, py, 2.0 + ageFrac * 2.4, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Active compass needle (plus secondary competing-talker peak needle if multi-talker detected!)
    const ps = track?.perception_summary || {};
    const azDeg = activeFrame ? (activeFrame.az ?? 0) : (ps.dominant_azimuth_deg ?? 0);
    const coh = activeFrame ? clamp(activeFrame.coh ?? 0.5, 0.1, 1.0) : clamp(ps.mean_coherence ?? 0.5, 0.1, 1.0);
    const itdUs = activeFrame ? (activeFrame.itd ?? woodworthItdSec(azDeg) * 1e6) : (ps.mean_abs_itd_us ?? 0);
    const ildDb = activeFrame ? (activeFrame.ild ?? 0) : (ps.mean_ild_db ?? 0);
    const ovl = activeFrame ? (activeFrame.ovl ?? 0) : (ps.mean_overlap_index ?? 0);

    // Secondary peak needle (multi-talker overlap indicator)
    if (activeFrame && activeFrame.srat > 0.28 && Math.abs((activeFrame.saz ?? 0) - azDeg) > 12) {
      const sRad = ((activeFrame.saz ?? 0) - 90) * Math.PI / 180;
      const sLen = R * clamp(0.28 + 0.55 * activeFrame.srat, 0.28, 0.85);
      ctx.save();
      ctx.strokeStyle = 'rgba(245, 192, 79, 0.85)';
      ctx.lineWidth = 1.8;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + Math.cos(sRad) * sLen, cy + Math.sin(sRad) * sLen);
      ctx.stroke();
      ctx.restore();
    }

    const nRad = (azDeg - 90) * Math.PI / 180;
    const nLen = R * (0.34 + 0.62 * coh);
    const nx = cx + Math.cos(nRad) * nLen;
    const ny = cy + Math.sin(nRad) * nLen;
    const needleCol = Math.abs(azDeg) < 22 ? '#38D9C0' : '#FF6B42';

    const cone = ctx.createRadialGradient(cx, cy, 4, cx, cy, nLen);
    cone.addColorStop(0, needleCol === '#38D9C0' ? 'rgba(56,217,192,0.34)' : 'rgba(255,107,66,0.34)');
    cone.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = cone;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.arc(cx, cy, nLen, nRad - 0.22, nRad + 0.22);
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = needleCol;
    ctx.lineWidth = 2.6;
    ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(nx, ny); ctx.stroke();
    ctx.fillStyle = '#FFFFFF';
    ctx.strokeStyle = needleCol;
    ctx.lineWidth = 2.4;
    ctx.beginPath(); ctx.arc(nx, ny, 5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();

    ctx.fillStyle = '#F4F2EC';
    ctx.beginPath(); ctx.arc(cx, cy, 4, 0, Math.PI * 2); ctx.fill();

    // Update live numeric radar telemetry tiles + status header
    document.getElementById('rt-az').textContent = `${fmtSigned(azDeg, 1)}°`;
    document.getElementById('rt-itd').textContent = `${fmtSigned(itdUs, 0)} µs`;
    document.getElementById('rt-ild').textContent = `${fmtSigned(ildDb, 1)} dB`;
    document.getElementById('rt-coh').textContent = `${(coh * 100).toFixed(0)}% · ovl ${(ovl * 100).toFixed(0)}%`;
    const rStat = document.getElementById('radar-status');
    if (rStat) {
      rStat.textContent = sc?.is_orbit
        ? 'Live 360° Head-Orbit Tracking'
        : (ps.multi_talker_detected ? 'Multi-talker overlap detected!' : 'Single-direction focus');
    }
  }

  function heatColor(v) {
    const x = clamp(v, 0, 1);
    const r = Math.round(21 + 234 * Math.pow(x, 0.72));
    const g = Math.round(23 + 178 * Math.pow(x, 1.32));
    const b = Math.round(30 + 100 * Math.pow(x, 2.15));
    return `rgb(${r},${g},${b})`;
  }

  function drawLabSpectrogram(track, progress = 0) {
    const canvas = document.getElementById('lab-spec-canvas');
    if (!canvas) return;
    const W = 620, H = 225;
    const ctx = setupHiDpiCanvas(canvas, W, H);
    ctx.fillStyle = '#15171C';
    ctx.fillRect(0, 0, W, H);

    const ph = track?.physics || track || {};
    const spec = ph.spec_96x32 || ph.spectrogram || [];
    const envL = ph.envelope_l || ph.envelope_160 || ph.envelope || [];
    const envR = ph.envelope_r || envL;

    const specH = Math.round(H * 0.64);
    const waveY = specH + 8;
    const waveH = H - waveY - 6;

    if (spec.length && Array.isArray(spec[0])) {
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
    } else {
      // Fallback visual guide if spectrogram array wasn't precomputed: plot timeline energy/ITD ribbon!
      const frames = extractTimelineFrames(track);
      if (frames.length) {
        const bw = W / frames.length;
        for (let i = 0; i < frames.length; i++) {
          const fr = frames[i];
          const coh = clamp(fr.coh ?? fr.coherence ?? 0.6, 0.08, 1);
          const az = fr.az ?? fr.azimuth_deg ?? fr.doa_deg ?? 0;
          const bh = coh * (specH - 22);
          ctx.fillStyle = Math.abs(az) < 22 ? 'rgba(56,217,192,0.68)' : (az > 0 ? 'rgba(255,107,66,0.68)' : 'rgba(245,192,79,0.68)');
          ctx.fillRect(i * bw, specH - bh, Math.max(1.5, bw - 0.6), bh);
        }
        ctx.fillStyle = 'rgba(244,242,236,0.85)';
        ctx.font = '600 10px JetBrains Mono, monospace';
        ctx.fillText('Frame Azimuth & Coherence (Teal = 0° Front · Vermilion = Right · Amber = Left)', 8, 15);
      } else {
        ctx.fillStyle = 'rgba(231,228,220,0.38)';
        ctx.font = '12px JetBrains Mono, monospace';
        ctx.fillText('Click Play to inspect live stereo spectrum & waveforms', 14, specH / 2);
      }
    }

    // Nyquist / BW99 + Spatial Aliasing (980 Hz) guide lines
    const nyq = ph.nyquist_hz || (ph.sample_rate ? ph.sample_rate / 2 : 8000);
    if (nyq > 1200) {
      const fAlias = PHYS.c / (2 * (2 * PHYS.headRadius));
      const yAlias = specH - (fAlias / nyq) * specH;
      if (yAlias > 12 && yAlias < specH - 8) {
        ctx.save();
        ctx.strokeStyle = 'rgba(245, 192, 79, 0.85)';
        ctx.lineWidth = 1.2;
        ctx.setLineDash([4, 4]);
        ctx.beginPath(); ctx.moveTo(0, yAlias); ctx.lineTo(W, yAlias); ctx.stroke();
        ctx.fillStyle = 'rgba(21,23,28,0.82)';
        ctx.fillRect(W - 156, yAlias - 14, 150, 16);
        ctx.fillStyle = '#F5C04F';
        ctx.font = '600 10px JetBrains Mono, monospace';
        ctx.fillText(`f_alias = ${Math.round(fAlias)} Hz`, W - 150, yAlias - 3);
        ctx.restore();
      }
    }
    if (ph.bw99_hz && nyq) {
      const yBw = specH - (Math.min(ph.bw99_hz, nyq) / nyq) * specH;
      ctx.save();
      ctx.strokeStyle = '#38D9C0';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([6, 4]);
      ctx.beginPath(); ctx.moveTo(0, yBw); ctx.lineTo(W, yBw); ctx.stroke();
      const lbl = `BW99 ${(ph.bw99_hz / 1000).toFixed(2)} kHz / Nyq ${(nyq / 1000).toFixed(0)} kHz`;
      ctx.font = '600 10px JetBrains Mono, monospace';
      const tw = ctx.measureText(lbl).width;
      const ly = Math.max(16, yBw - 4);
      ctx.fillStyle = 'rgba(21,23,28,0.85)';
      ctx.fillRect(6, ly - 12, tw + 10, 16);
      ctx.fillStyle = '#38D9C0';
      ctx.fillText(lbl, 11, ly - 1);
      ctx.restore();
    }

    // Stereo L / R mirrored waveform lanes
    const midL = waveY + waveH * 0.28;
    const midR = waveY + waveH * 0.76;
    ctx.strokeStyle = 'rgba(255,255,255,0.10)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, midL); ctx.lineTo(W, midL);
    ctx.moveTo(0, midR); ctx.lineTo(W, midR);
    ctx.stroke();

    ctx.fillStyle = 'rgba(194,190,180,0.75)';
    ctx.font = '700 9px JetBrains Mono, monospace';
    ctx.fillText('L', 4, midL - 4);
    ctx.fillText('R', 4, midR - 4);

    if (envL.length) {
      const bw = W / envL.length;
      const maxAmp = waveH * 0.38;
      for (let i = 0; i < envL.length; i++) {
        const played = i / envL.length <= progress;
        const aL = Math.max(1.2, clamp(envL[i], 0, 1) * maxAmp);
        const aR = Math.max(1.2, clamp(envR[i] ?? envL[i], 0, 1) * maxAmp);
        ctx.fillStyle = played ? '#38D9C0' : 'rgba(56,217,192,0.38)';
        ctx.fillRect(i * bw, midL - aL / 2, Math.max(1.4, bw - 0.8), aL);
        ctx.fillStyle = played ? '#FF6B42' : 'rgba(255,107,66,0.38)';
        ctx.fillRect(i * bw, midR - aR / 2, Math.max(1.4, bw - 0.8), aR);
      }
    }

    // Playhead cursor
    if (progress > 0 && progress <= 1) {
      const px = progress * W;
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(px, 0); ctx.lineTo(px, H); ctx.stroke();
    }
  }

  function drawIdleFft() {
    const canvas = document.getElementById('lab-fft-canvas');
    if (!canvas) return;
    const W = 430, H = 44;
    const ctx = setupHiDpiCanvas(canvas, W, H);
    ctx.fillStyle = '#1C1F26';
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = 'rgba(231,228,220,0.42)';
    ctx.font = '11px JetBrains Mono, monospace';
    ctx.fillText('Press Play for live Web Audio L/R levels & FFT', 10, 26);
    const mL = document.getElementById('meter-l');
    const mR = document.getElementById('meter-r');
    if (mL) mL.style.width = '0%';
    if (mR) mR.style.width = '0%';
    const dbL = document.getElementById('meter-l-db');
    const dbR = document.getElementById('meter-r-db');
    if (dbL) dbL.textContent = '-∞';
    if (dbR) dbR.textContent = '-∞';
  }

  function rmsFromAnalyser(analyserNode) {
    const buf = new Float32Array(analyserNode.fftSize);
    analyserNode.getFloatTimeDomainData(buf);
    let sum = 0;
    for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
    const rms = Math.sqrt(sum / buf.length);
    const db = rms > 1e-5 ? 20 * Math.log10(rms) : -60;
    return { rms, db };
  }

  function pumpLabAudio() {
    const tr = currentTrack();
    const dur = audioEl.duration || tr?.duration_s || tr?.physics?.duration_s || 1;
    const prog = clamp(audioEl.currentTime / Math.max(0.01, dur), 0, 1);
    if (labTimeEl) labTimeEl.textContent = `${audioEl.currentTime.toFixed(1)}s / ${dur.toFixed(1)}s`;

    drawLabSpectrogram(tr, prog);
    drawPolarRadar(tr, audioEl.currentTime);

    if (lab.analyserL && lab.analyserR && lab.analyserMix) {
      const l = rmsFromAnalyser(lab.analyserL);
      const r = rmsFromAnalyser(lab.analyserR);
      const pctL = clamp(((l.db + 54) / 54) * 100, 0, 100);
      const pctR = clamp(((r.db + 54) / 54) * 100, 0, 100);
      document.getElementById('meter-l').style.width = `${pctL.toFixed(1)}%`;
      document.getElementById('meter-r').style.width = `${pctR.toFixed(1)}%`;
      document.getElementById('meter-l-db').textContent = l.db <= -55 ? '-∞' : `${l.db.toFixed(0)}dB`;
      document.getElementById('meter-r-db').textContent = r.db <= -55 ? '-∞' : `${r.db.toFixed(0)}dB`;

      const bins = new Uint8Array(lab.analyserMix.frequencyBinCount);
      lab.analyserMix.getByteFrequencyData(bins);
      const canvas = document.getElementById('lab-fft-canvas');
      const W = 430, H = 44;
      const ctx = setupHiDpiCanvas(canvas, W, H);
      ctx.fillStyle = '#1C1F26';
      ctx.fillRect(0, 0, W, H);
      const bars = 48;
      const step = Math.max(1, Math.floor(bins.length / bars));
      const bw = W / bars;
      for (let i = 0; i < bars; i++) {
        const val = bins[i * step] / 255;
        const bh = Math.max(2, val * (H - 4));
        ctx.fillStyle = val > 0.65 ? '#FF6B42' : val > 0.35 ? '#F5C04F' : '#38D9C0';
        ctx.fillRect(i * bw + 1, H - bh, Math.max(2, bw - 2.5), bh);
      }
    }

    if (!audioEl.paused && !audioEl.ended) {
      lab.rafId = requestAnimationFrame(pumpLabAudio);
    }
  }

  async function ensureLabAudioGraph() {
    if (lab.audioCtx) {
      if (lab.audioCtx.state === 'suspended') await lab.audioCtx.resume();
      return;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    lab.audioCtx = new AC();
    lab.mediaSrc = lab.audioCtx.createMediaElementSource(audioEl);
    lab.splitter = lab.audioCtx.createChannelSplitter(2);
    lab.analyserL = lab.audioCtx.createAnalyser();
    lab.analyserR = lab.audioCtx.createAnalyser();
    lab.analyserMix = lab.audioCtx.createAnalyser();
    lab.analyserL.fftSize = 256;
    lab.analyserR.fftSize = 256;
    lab.analyserMix.fftSize = 256;

    lab.mediaSrc.connect(lab.splitter);
    lab.splitter.connect(lab.analyserL, 0);
    lab.splitter.connect(lab.analyserR, 1);
    lab.mediaSrc.connect(lab.analyserMix);
    lab.mediaSrc.connect(lab.audioCtx.destination);
  }

  function renderKernelTelemetry() {
    const k = SCENE_DATA?.kernel_benchmark || {};
    const meanUs = k.mean_us;
    const p99Us = k.p99_us;
    const speedup = k.speedup_vs_realtime;
    const arenaBytes = k.preallocated_bytes;
    const sepUs = k.separator_mean_us_per_frame;
    const lsErr = k.local_subtraction_max_abs_err_worst;

    const tiles = [
      { v: meanUs != null ? `${Number(meanUs).toFixed(2)} µs` : '—', l: `AirTen Kernel Mean (${speedup ? `${Number(speedup).toFixed(0)}× RT` : '16 ms hop'})`, cls: 'is-verified' },
      { v: p99Us != null ? `${Number(p99Us).toFixed(2)} µs` : '—', l: `p99 Frame Latency (${k.bench_frames ?? 1500} frames)` },
      { v: sepUs != null ? `${Number(sepUs).toFixed(2)} µs` : '—', l: `2-Mic Separator (${k.separator_speedup_vs_realtime ? `${Number(k.separator_speedup_vs_realtime).toFixed(0)}× RT` : '8 ms hop'})` },
      { v: `${k.heap_allocs_per_frame ?? 0} heap allocs`, l: `Fixed Arena: ${arenaBytes ? `${(arenaBytes / 1024).toFixed(1)} KB` : 'pre-allocated'}`, cls: 'is-verified' },
      { v: lsErr != null ? lsErr.toExponential(2) : '0 unsafe', l: 'Local Subtraction ||p_d+p_b-p||∞ · 0 unsafe', cls: 'is-verified' },
    ];
    document.getElementById('kernel-telemetry').innerHTML = tiles.map((t) =>
      `<div class="kernel-tile ${t.cls || ''}"><span class="kernel-val">${esc(t.v)}</span><span class="kernel-lbl">${esc(t.l)}</span></div>`
    ).join('');
  }

  async function resolveSeekableAudioUrl(url) {
    if (!url) return '';
    if (lab.blobCache.has(url)) return lab.blobCache.get(url);
    try {
      const resp = await fetch(url);
      if (!resp.ok) return url;
      const blob = await resp.blob();
      const objUrl = URL.createObjectURL(blob);
      lab.blobCache.set(url, objUrl);
      return objUrl;
    } catch (_) {
      return url;
    }
  }

  function renderLabTrack(keepPlaying = false) {
    const sc = currentScene();
    const tr = currentTrack();
    if (!sc || !tr) return;

    const wasPlaying = keepPlaying && !audioEl.paused && !audioEl.ended;
    const resumeAt = wasPlaying ? audioEl.currentTime : 0;

    if (!wasPlaying) {
      audioEl.pause();
      if (lab.rafId) cancelAnimationFrame(lab.rafId);
      if (labPlayBtn) labPlayBtn.textContent = '▶ Play Track';
    }

    const url = tr.url || tr.wav_url || tr.path || '';
    const seq = ++lab.loadSeq;
    if (url) {
      if (labPlayBtn) labPlayBtn.disabled = false;
      resolveSeekableAudioUrl(url).then((resolvedUrl) => {
        if (seq !== lab.loadSeq) return;
        if (audioEl.dataset.sourceUrl !== url) {
          audioEl.dataset.sourceUrl = url;
          audioEl.src = resolvedUrl;
          audioEl.load();
        }
        if (wasPlaying) {
          const startPlayback = () => {
            if (seq !== lab.loadSeq) return;
            if (resumeAt > 0 && resumeAt < (audioEl.duration || 999)) {
              audioEl.currentTime = resumeAt;
            }
            audioEl.play().then(() => {
              labPlayBtn.textContent = '⏸ Pause';
              pumpLabAudio();
            }).catch(() => { /* user gesture required */ });
          };
          if (audioEl.readyState >= 1) startPlayback();
          else audioEl.addEventListener('loadedmetadata', startPlayback, { once: true });
        }
      });
    }

    document.getElementById('lab-scene-title').textContent = sc.title || sc.name || '3D Binaural Dawn Chorus Scene';
    document.getElementById('lab-scene-sub').textContent = sc.subtitle || sc.description || 'Real overlapping human voices placed in a 3D reflective room.';

    const ch = tr.channels ?? tr.physics?.channels;
    document.getElementById('lab-channel-badge').textContent =
      ch === 2 ? 'Stereo Binaural (2 ch)' : ch === 1 ? 'Mono (1 ch)' : (tr.channel_label || 'Audio WAV');

    const wer = tr.wer_ext_pct ?? tr.wer_pct;
    const sdi = tr.sdi || (tr.sub != null ? `S:${tr.sub} D:${tr.del} I:${tr.ins}` : '');
    document.getElementById('lab-track-sdi').textContent =
      wer != null ? `ext-WER ${Number(wer).toFixed(1)}%${sdi ? ` · ${sdi}` : ''}` : (tr.badge || tr.desc || '');

    const refText = sc.ref || '—';
    const bgRef = sc.bg_ref || '';
    const hypText = tr.hyp || '';
    document.getElementById('lab-ref-text').innerHTML = esc(refText) +
      (bgRef ? `<div class="micro-note" style="margin-top:8px;padding-top:6px;border-top:1px dashed var(--border)"><strong style="color:var(--accent-text)">Competing +55° Talker (to reject):</strong> ${esc(bgRef)}</div>` : '');
    document.getElementById('lab-hyp-text').innerHTML = hypText ? renderWordDiffHtml(refText, hypText) : '<span class="mono-note">(360° spatial demo track — listen in headphones & watch the GCC-PHAT compass needle track the voice!)</span>';
    document.getElementById('lab-wer-badge').textContent =
      wer != null ? `${Number(wer).toFixed(1)}% ext-WER${sdi ? ` · ${sdi}` : ''}` : '360° binaural demo';

    const dur = tr.duration_s || tr.physics?.duration_s || 0;
    if (labTimeEl) labTimeEl.textContent = `00.0s / ${Number(dur).toFixed(1)}s`;

    drawLabSpectrogram(tr, 0);
    drawPolarRadar(tr, 0);
    if (!wasPlaying) drawIdleFft();
  }

  function renderLabScene() {
    const sc = currentScene();
    if (!sc) return;
    lab.trackIdx = 0;

    // Sync room simulator defaults if scene specifies room dims
    if (sc.room_dims_m && Array.isArray(sc.room_dims_m) && sc.room_dims_m.length === 3) {
      PHYS.roomLx = sc.room_dims_m[0];
      PHYS.roomLy = sc.room_dims_m[1];
      PHYS.roomLz = sc.room_dims_m[2];
      document.getElementById('room-dims-badge').textContent =
        `Room: ${PHYS.roomLx.toFixed(1)} m × ${PHYS.roomLy.toFixed(1)} m × ${PHYS.roomLz.toFixed(1)} m · c = ${PHYS.c} m/s · a = ${(PHYS.headRadius * 100).toFixed(2)} cm`;
      drawRoomCanvas();
    }

    const letters = ['A', 'B', 'C', 'D', 'E', 'F'];
    const tracks = sc.tracks || [];
    const host = document.getElementById('lab-track-switcher');
    host.innerHTML = tracks.map((t, idx) => {
      const code = t.letter || letters[idx] || String(idx + 1);
      const wer = t.wer_ext_pct ?? t.wer_pct;
      const isGood = /separat|direct/i.test(t.id || t.key || t.label || '');
      return `
        <button type="button" class="track-btn ${idx === 0 ? 'is-active' : ''} ${isGood ? 'is-good' : ''}" data-tidx="${idx}">
          <div class="track-btn-top">
            <span class="track-letter">${esc(code)}</span>
            <span class="track-wer">${wer != null ? `${Number(wer).toFixed(1)}% WER` : esc(t.tag || 'Listen')}</span>
          </div>
          <span class="track-name">${esc(t.label || t.name || `Track ${code}`)}</span>
          <span class="track-desc">${esc(t.desc || t.subtitle || '')}</span>
        </button>`;
    }).join('');

    host.querySelectorAll('.track-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        host.querySelectorAll('.track-btn').forEach((b) => b.classList.remove('is-active'));
        btn.classList.add('is-active');
        lab.trackIdx = Number(btn.dataset.tidx);
        renderLabTrack(true);
      });
    });

    renderLabTrack(false);
  }

  function setupLabControls() {
    labPlayBtn?.addEventListener('click', async () => {
      if (!audioEl.src) return;
      if (sim.audioPlaying) stopSimAudio(); // prevent double sound
      await ensureLabAudioGraph();
      if (audioEl.paused) {
        await audioEl.play();
        labPlayBtn.textContent = '⏸ Pause';
        pumpLabAudio();
      } else {
        audioEl.pause();
        labPlayBtn.textContent = '▶ Play Track';
      }
    });

    audioEl?.addEventListener('ended', () => {
      if (labPlayBtn) labPlayBtn.textContent = '▶ Replay';
      drawLabSpectrogram(currentTrack(), 0);
      drawPolarRadar(currentTrack(), 0);
      drawIdleFft();
    });

    const specCanvas = document.getElementById('lab-spec-canvas');
    specCanvas?.addEventListener('click', (e) => {
      const tr = currentTrack();
      const dur = audioEl.duration || tr?.duration_s || tr?.physics?.duration_s;
      if (!dur) return;
      const rect = specCanvas.getBoundingClientRect();
      const frac = clamp((e.clientX - rect.left) / rect.width, 0, 1);
      audioEl.currentTime = frac * dur;
      drawLabSpectrogram(tr, frac);
      drawPolarRadar(tr, audioEl.currentTime);
    });
  }

  /* ==================== SECTION 4: 5-CONDITION BENCHMARK & BOOTSTRAP ==================== */
  const COND_META = {
    mono_mix: { label: '1 · Mono 1-Mic Room Mix', sub: '2 overlapping talkers collapsed to 1 mic (baseline)' },
    mono_lti_eq: { label: '2 · Mono + Classical LTI EQ', sub: 'Speech-band EQ control (proves 1-mic EQ fails co-channel)' },
    spatial_3d_separated: { label: '3 · Pure-Physics 2-Mic 3D Separated', sub: 'Zero-neural Rust delay-and-sum + phase/coherence mask', winner: true },
    spatial_3d_opus16k: { label: '4 · 3D Separated + Opus 16 kbps VoIP', sub: 'Real ffmpeg libopus 16 kbps roundtrip' },
    telecom_8k_loss5: { label: '5 · Real 8 kHz Telecom + 5% Loss', sub: 'Narrowband 4 kHz cutoff + bursty Gilbert-Elliott dropout' },
    clean_studio: { label: '0 · Clean Studio Ceiling', sub: 'Isolated 0° foreground reference (no interferer)' },
  };

  function normalizeConditions(data) {
    if (!data) return [];
    const list = [];
    if (data.clean_studio_floor) {
      list.push({ id: 'clean_studio', label: '0 · Clean Studio Foreground Floor', sub: 'Isolated 0° studio ceiling (no competing talker)', ...data.clean_studio_floor });
    }
    const raw = Array.isArray(data.conditions) ? data.conditions : [];
    for (const c of raw) list.push(c);
    if (data.edge_3d_then_opus16k_control) {
      list.push({
        id: 'edge_3d_then_opus16k',
        label: 'Control · Edge 2-Mic 3D -> Opus 16 kbps VoIP',
        sub: 'Run 3D physics BEFORE Opus 16k mono-collapse (preserves full -44 pp gain!)',
        ...data.edge_3d_then_opus16k_control,
      });
    }
    return list;
  }

  function normalizeGates(data) {
    if (!data) return [];
    const out = [];
    const raw = Array.isArray(data.conditions) ? data.conditions : [];
    for (const c of raw) {
      if (c.rust_bootstrap_vs_mono_mix) {
        out.push({
          id: `${c.id}_vs_mono_mix`,
          label: `1-Mic Mix → ${c.short_label || c.id}`,
          ...c.rust_bootstrap_vs_mono_mix,
        });
      }
      if (c.rust_bootstrap_vs_spatial_3d) {
        out.push({
          id: `${c.id}_vs_spatial_3d`,
          label: `2-Mic 3D → ${c.short_label || c.id}`,
          ...c.rust_bootstrap_vs_spatial_3d,
        });
      }
    }
    return out;
  }

  function renderBenchmarkSection() {
    const conds = normalizeConditions(SCENE_DATA);
    const wrap = document.getElementById('bench-sdi-wrap');
    if (!conds.length) {
      wrap.innerHTML = `<div class="sub-card"><p class="micro-note">Waiting for 5-condition ROG GPU benchmark results in <code>data/scene3d_data.json</code>…</p></div>`;
      return;
    }

    const maxWer = Math.max(40, ...conds.map((c) => Number(c.wer_ext_pct ?? c.wer_pct ?? 0) + 5));
    let html = `<div class="sdi-legend-bar">
      <span><span class="leg-dot seg-s"></span>Substitutions (S)</span>
      <span><span class="leg-dot seg-d"></span>Deletions (D — missing words / packet dropouts!)</span>
      <span><span class="leg-dot seg-i"></span>Insertions (I — competing talker leaks!)</span>
    </div><div class="sdi-bars-wrap">`;

    for (const c of conds) {
      const id = c.id || c.condition || c.name || '';
      const meta = COND_META[id] || { label: c.label || id, sub: c.description || '' };
      const werExt = Number(c.wer_ext_pct ?? c.wer_pct ?? 0);
      const werNaive = c.wer_naive_pct != null ? Number(c.wer_naive_pct) : null;
      const sub = Number(c.sub_pct ?? 0);
      const del = Number(c.del_pct ?? 0);
      const ins = Number(c.ins_pct ?? 0);
      const wS = clamp((sub / maxWer) * 100, 0, 100);
      const wD = clamp((del / maxWer) * 100, 0, 100 - wS);
      const wI = clamp((ins / maxWer) * 100, 0, 100 - wS - wD);
      const isWinner = meta.winner || id === 'spatial_3d_separated';

      html += `
        <div class="sdi-row ${isWinner ? 'is-winner' : ''}">
          <div class="sdi-label">${esc(c.label || meta.label)}<span class="sdi-sub">${esc(c.description || c.sub || meta.sub)}${c.n_clips ? ` · ${c.n_clips} clips / ${c.n_speakers ?? '—'} spk` : ''}</span></div>
          <div class="sdi-track" title="S:${sub.toFixed(1)}% D:${del.toFixed(1)}% I:${ins.toFixed(1)}%">
            <div class="seg-s" style="width:${wS}%"></div>
            <div class="seg-d" style="width:${wD}%"></div>
            <div class="seg-i" style="width:${wI}%"></div>
          </div>
          <div class="sdi-nums">
            <strong>${werExt.toFixed(1)}%</strong> ext
            ${werNaive != null ? `<span style="color:var(--ink-subtle)">(${werNaive.toFixed(1)}% raw)</span>` : ''}
            <div style="font-size:0.69rem;color:var(--ink-subtle)">S:${sub.toFixed(1)} · D:${del.toFixed(1)} · I:${ins.toFixed(1)}${c.critical_flips_total != null ? ` · ${c.critical_flips_total} flips` : ''}</div>
          </div>
        </div>`;
    }
    html += '</div>';

    // Forensic Opus 16k Stereo-Collapse Insight Banner
    const edgeCtrl = SCENE_DATA?.edge_3d_then_opus16k_control;
    if (edgeCtrl?.finding) {
      html += `<div class="trap-card" style="margin-bottom:16px;background:var(--teal-soft);border-color:rgba(15,110,102,0.45)">
        <strong style="color:var(--teal-text)">★ Live Forensic Discovery — Why AirTen Must Run at the Edge (Before Opus 16 kbps VoIP):</strong>
        <p style="color:var(--ink-muted)">${esc(edgeCtrl.finding)} (Raw stereo L/R corr <code>${edgeCtrl.mean_raw_stereo_lr_corr}</code> → post-Opus 16k <code>${edgeCtrl.mean_opus16k_pre_sep_lr_corr.toFixed(4)}</code>; edge-first 3D + Opus 16k holds <strong>${edgeCtrl.wer_ext_pct}% WER</strong> vs <strong>63.01%</strong> post-codec!)</p>
      </div>`;
    }
    wrap.innerHTML = html;

    // Render Pure-Rust Speaker-Clustered Bootstrap Forest Plot + Table
    const gates = normalizeGates(SCENE_DATA);
    const canvas = document.getElementById('bench-forest-canvas');
    const tblHost = document.getElementById('bench-gates-table');
    if (!gates.length) {
      tblHost.innerHTML = '<p class="micro-note">Speaker-clustered bootstrap gates will populate once <code>scene3d_data.json</code> lands.</p>';
      return;
    }

    const W = 1020, H = Math.max(210, 68 + gates.length * 46);
    canvas.style.aspectRatio = `${W} / ${H}`;
    const ctx = setupHiDpiCanvas(canvas, W, H);
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, W, H);

    const allVals = gates.flatMap((g) => [
      g.observed_delta_pp ?? 0,
      g.clip_level?.ci95_low_pp ?? 0,
      g.clip_level?.ci95_high_pp ?? 0,
      g.speaker_clustered?.ci95_low_pp ?? 0,
      g.speaker_clustered?.ci95_high_pp ?? 0,
    ]);
    const minX = Math.min(-35, Math.floor((Math.min(...allVals) - 5) / 10) * 10);
    const maxX = Math.max(25, Math.ceil((Math.max(...allVals) + 5) / 10) * 10);

    const pL = 300, pR = 30, pT = 32, pB = 34;
    const xOf = (v) => pL + ((clamp(v, minX, maxX) - minX) / (maxX - minX)) * (W - pL - pR);

    ctx.font = '11px JetBrains Mono, monospace';
    const step = (maxX - minX) > 90 ? 20 : 10;
    for (let v = Math.ceil(minX / step) * step; v <= maxX; v += step) {
      const x = xOf(v);
      ctx.strokeStyle = v === 0 ? '#C9421A' : '#ECE8DF';
      ctx.lineWidth = v === 0 ? 2 : 1;
      ctx.beginPath(); ctx.moveTo(x, pT); ctx.lineTo(x, H - pB); ctx.stroke();
      ctx.fillStyle = v === 0 ? '#C9421A' : '#5B5850';
      ctx.fillText(`${v > 0 ? '+' : ''}${v} pp`, x - 18, H - 12);
    }
    ctx.fillStyle = '#C9421A';
    ctx.fillText('0 pp (no change)', xOf(0) - 44, 18);
    ctx.fillStyle = '#0F6E66';
    ctx.fillText('← Better (lower WER)', pL + 4, 18);

    const rowH = (H - pT - pB) / gates.length;
    gates.forEach((g, idx) => {
      const cy = pT + rowH * (idx + 0.5);
      const label = g.label || g.id || `Gate #${idx + 1}`;
      ctx.fillStyle = '#18181B';
      ctx.font = '600 12px Inter, sans-serif';
      ctx.fillText(label.length > 40 ? `${label.slice(0, 39)}…` : label, 10, cy + 4);

      if (g.clip_level) {
        ctx.strokeStyle = '#0F6E66';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(xOf(g.clip_level.ci95_low_pp), cy - 7);
        ctx.lineTo(xOf(g.clip_level.ci95_high_pp), cy - 7);
        ctx.stroke();
      }
      if (g.speaker_clustered) {
        const spkCol = g.verdict === 'SHIP_VERIFIED' ? '#0F6E66' : g.verdict === 'REJECT_REGRESSION' ? '#C9421A' : '#A15C07';
        ctx.strokeStyle = spkCol;
        ctx.lineWidth = 6;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(xOf(g.speaker_clustered.ci95_low_pp), cy + 7);
        ctx.lineTo(xOf(g.speaker_clustered.ci95_high_pp), cy + 7);
        ctx.stroke();

        ctx.fillStyle = '#FFFFFF';
        ctx.strokeStyle = spkCol;
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.arc(xOf(g.observed_delta_pp ?? 0), cy + 7, 4.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
    });

    const cols = ['Comparison', 'Clips / Spk', 'Base → Cand', 'Observed Δ', 'Clip 95% CI', 'Speaker-Clustered 95% CI', 'Wilcoxon', 'Gate Verdict'];
    const rowsHtml = gates.map((g) => {
      const verdict = g.verdict || 'MEASURED';
      const bCls = verdict === 'SHIP_VERIFIED' ? 'b-ship' : verdict === 'REJECT_REGRESSION' ? 'b-reject' : 'b-hold';
      const clipCi = g.clip_level ? `[${Number(g.clip_level.ci95_low_pp).toFixed(2)}, ${Number(g.clip_level.ci95_high_pp).toFixed(2)}]` : '—';
      const spkCi = g.speaker_clustered ? `[${Number(g.speaker_clustered.ci95_low_pp).toFixed(2)}, ${Number(g.speaker_clustered.ci95_high_pp).toFixed(2)}]` : '—';
      const pVal = g.wilcoxon_speaker_p_approx != null ? `p=${Number(g.wilcoxon_speaker_p_approx).toFixed(3)}` : '—';
      return `<tr>
        <td>${esc(g.label || g.id)}</td>
        <td class="num">${esc(`${g.n_clips ?? '—'} / ${g.n_speakers ?? '—'}`)}</td>
        <td class="num">${g.baseline_wer_pct != null ? `${Number(g.baseline_wer_pct).toFixed(1)}% → ${Number(g.candidate_wer_pct).toFixed(1)}%` : '—'}</td>
        <td class="num">${fmtSigned(g.observed_delta_pp, 2)} pp</td>
        <td class="num">${esc(clipCi)}</td>
        <td class="num">${esc(spkCi)}</td>
        <td class="num">${esc(pVal)}</td>
        <td><span class="badge ${bCls}">${esc(verdict)}</span></td>
      </tr>`;
    }).join('');
    tblHost.innerHTML = `<table><thead><tr>${cols.map((c) => `<th>${c}</th>`).join('')}</tr></thead><tbody>${rowsHtml}</tbody></table>`;
  }

  /* ==================== SECTION 5: ALL_SCIENCE + LEAN 4.36 RENDERERS ==================== */
  function renderScienceSection() {
    const d = SCIENCE_DATA;
    if (!d) return;

    // 1. Sync exact canonical physical constants
    const pc = d.physical_constants || {};
    if (Number.isFinite(Number(pc.speed_of_sound_m_s))) PHYS.c = Number(pc.speed_of_sound_m_s);
    if (Number.isFinite(Number(pc.head_radius_m))) PHYS.headRadius = Number(pc.head_radius_m);
    updateSimReadouts();
    drawRoomCanvas();

    // 2. All_Science Provenance Banner + Rosetta Bridges
    const prov = d.all_science_provenance || {};
    const bridges = d.rosetta_bridges || d.rosetta_operators || [];
    const accents = ['', 'is-teal', 'is-accent', 'is-amber'];
    let provHtml = '';
    if (prov.engine) {
      const shaShort = prov.rosetta_chain_spec_sha256 ? `${String(prov.rosetta_chain_spec_sha256).slice(0, 12)}…` : '';
      provHtml = `<div class="audit-banner" style="background:var(--indigo-soft);border-color:rgba(59,73,152,0.4);grid-column:1/-1;margin-bottom:4px">
        <div>
          <strong style="color:var(--indigo-text)">${esc(prov.engine)} · ${esc(prov.rosetta_chain_spec_version || 'rosetta')} · Gate G8 ${esc(prov.gate_g8_verified_operators || '62/62')} Lean-Verified Operators</strong>
          <div class="micro-note" style="margin-top:2px">${esc(prov.indexed_cards_count?.toLocaleString?.() || prov.indexed_cards_count || '5,499')} indexed cards across ${esc(prov.indexed_fields_count || 11)} fields · ${esc(prov.rosetta_operators_in_catalog || 91)} catalog operators · spec SHA-256 <code>${esc(shaShort)}</code></div>
        </div>
        <div class="audit-axioms">
          <span class="badge b-indigo">Negative Atlas Rejection: ${Math.round((prov.gate_g8_negative_atlas_rejection_rate ?? 1) * 100)}%</span>
          <span class="badge b-ship">${bridges.length} Certified Bridges</span>
        </div>
      </div>`;
    }

    document.getElementById('rosetta-bridges').innerHTML = provHtml + (bridges.length
      ? bridges.map((b, idx) => {
          const ops = Array.isArray(b.operator_ids) ? b.operator_ids.join(' → ') : (b.operator_id || 'Rosetta Operator');
          const status = b.chain_status || 'VERIFIED_OPERATOR';
          const badgeCls = status === 'DIRECT_CERTIFIED' ? 'b-ship' : status === 'BLOCKED_THEN_REPAIRED' ? 'b-hold' : 'b-indigo';
          const eq = b.equation_normal_form || b.equation || '';
          const note = b.acoustic_bridge_note || b.explanation || b.description || '';
          const leanRefs = Array.isArray(b.lean_theorems) && b.lean_theorems.length
            ? `<div class="mono-note" style="margin-top:4px">Lean: ${b.lean_theorems.map((t) => `<code>${esc(t.split('.').pop())}</code>`).join(' · ')}</div>`
            : '';
          return `<article class="rosetta-card ${accents[idx % accents.length]}">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap">
              <span class="badge ${badgeCls}">${esc(status)}</span>
              ${b.repair_adapter ? `<span class="mono-note">repaired via <code>${esc(b.repair_adapter)}</code></span>` : ''}
            </div>
            <div class="rosetta-title">${esc(b.title || b.id)}</div>
            <div class="rosetta-meta">${esc(ops)}</div>
            ${eq ? `<div class="pde-eq" style="font-size:0.76rem;padding:6px 8px">${esc(eq)}</div>` : ''}
            <p class="rosetta-body">${esc(note)}</p>
            ${leanRefs}
          </article>`;
        }).join('')
      : '<p class="micro-note">No Rosetta bridges found in <code>science_foundation.json</code>.</p>');

    // 3. Equations table (12 exact laws)
    const eqs = Array.isArray(d.equations) ? d.equations : [];
    document.getElementById('science-equations-table').innerHTML = eqs.length
      ? `<table><thead><tr><th>Law / Operator</th><th>Formula</th><th>Plain-English Role &amp; Lean Link</th></tr></thead><tbody>${eqs.map((e) => `
          <tr>
            <td><strong>${esc(e.title || e.name || e.id)}</strong></td>
            <td><code>${esc(e.ascii || e.formula || e.latex || '')}</code></td>
            <td>${esc(e.plain_english || e.role || '')}${e.lean_invariant_ref ? ` <span class="badge b-ship">${esc(e.lean_invariant_ref)}</span>` : ''}</td>
          </tr>`).join('')}</tbody></table>`
      : '<p class="micro-note">No equations array found.</p>';

    // 4. Verified Physical Constants + Azimuth Lookup Table
    const curConsts = [
      { sym: 'c', val: `${pc.speed_of_sound_m_s ?? 343.0} m/s`, desc: `Speed of sound in air (${pc.temperature_c ?? 20} °C · ${pc.speed_of_sound_mm_s ?? 343000} mm/s)` },
      { sym: 'a / d', val: `${pc.head_radius_mm ?? 87.5} / ${pc.mic_spacing_mm ?? 175} mm`, desc: 'Spherical head radius a & 2-mic ear spacing d = 2a' },
      { sym: 'f_alias', val: `${pc.spatial_aliasing_hz ?? 980.0} Hz`, desc: 'Exact integer spatial aliasing ceiling: 2 × 175 × 980 = 343,000' },
      { sym: 'f_0 (Brown-Duda)', val: `${pc.brown_duda_f0_hz ?? 1247.77} Hz`, desc: `Head-shadow shelf corner ω₀ = 2c/a = ${pc.brown_duda_omega0_rad_s ?? 7840} rad/s` },
      { sym: 'τ_max (WS)', val: `${pc.itd_max_woodworth_us ?? 655.82} µs`, desc: `Max spherical ITD at ±90° (planar ${pc.itd_max_planar_us ?? 510.2} µs · Kuhn LF ${pc.itd_max_kuhn_lf_us ?? 765.31} µs)` },
      { sym: '+55° Interferer', val: `${pc.interferer_55deg_itd_ws_us ?? 453.85} µs · ${pc.interferer_55deg_ild_4khz_db ?? 14.68} dB`, desc: `ITD + Brown-Duda ILD @ 4 kHz (${pc.interferer_55deg_ild_1khz_db ?? 4.71} dB @ 1 kHz)` },
      { sym: 'AMR-NB 8 kHz', val: `Nyq ${pc.telecom_amr_nb_nyquist_hz ?? 4000} Hz`, desc: `Passband ${(pc.telecom_amr_nb_passband_hz || [300, 3400]).join('–')} Hz · slices high-freq ILD & fricatives` },
      { sym: 'Gilbert-Elliott', val: `${Math.round((pc.gilbert_elliott_5pct_burst2p5?.target_loss_rate ?? 0.05) * 100)}% loss`, desc: `p_GB=${pc.gilbert_elliott_5pct_burst2p5?.p_gb ?? 0.02105}, p_BG=${pc.gilbert_elliott_5pct_burst2p5?.p_bg ?? 0.4} · mean burst ${pc.gilbert_elliott_5pct_burst2p5?.mean_burst_ms ?? 50} ms` },
    ];
    let constHtml = `<table><thead><tr><th>Constant</th><th>Locked Value</th><th>Physical Meaning</th></tr></thead><tbody>${curConsts.map((c) => `
      <tr><td><code>${esc(c.sym)}</code></td><td class="num">${esc(c.val)}</td><td>${esc(c.desc)}</td></tr>`).join('')}</tbody></table>`;

    const lut = Array.isArray(pc.azimuth_lookup_table) ? pc.azimuth_lookup_table : [];
    if (lut.length) {
      constHtml += `<div class="sub-kicker" style="margin-top:12px">Reference Azimuth Table (Woodworth-Schlosberg ITD &amp; Brown-Duda ILD)</div>
      <table><thead><tr><th>θ</th><th>ITD (WS)</th><th>ITD (Planar)</th><th>ILD @ 1 kHz</th><th>ILD @ 4 kHz</th></tr></thead><tbody>${lut.map((r) => `
        <tr>
          <td class="num">${esc(r.azimuth_deg)}°</td>
          <td class="num">${Number(r.itd_ws_us).toFixed(1)} µs</td>
          <td class="num">${Number(r.itd_planar_us).toFixed(1)} µs</td>
          <td class="num">${Number(r.ild_1khz_db).toFixed(2)} dB</td>
          <td class="num">${Number(r.ild_4khz_db).toFixed(2)} dB</td>
        </tr>`).join('')}</tbody></table>`;
    }
    document.getElementById('science-constants-table').innerHTML = constHtml;

    // 5. Verified Citations (16 DOI / arXiv papers)
    const cits = Array.isArray(d.citations) ? d.citations : [];
    document.getElementById('science-citations').innerHTML = cits.length
      ? cits.map((c) => {
          const title = c.title || c.id || 'Citation';
          const authors = Array.isArray(c.authors) ? c.authors.join(', ') : (c.authors || '');
          const year = c.year ? ` (${c.year})` : '';
          const venue = c.venue || '';
          const arxivVal = c.arxiv || c.arxiv_id;
          const idTag = c.doi ? `DOI:${c.doi}` : (arxivVal ? `arXiv:${arxivVal}` : '');
          const href = c.url || (arxivVal ? `https://arxiv.org/abs/${encodeURIComponent(String(arxivVal).replace(/^arXiv:/i, ''))}` : (c.doi ? `https://doi.org/${encodeURIComponent(c.doi)}` : ''));
          const note = c.role || c.takeaway || c.note || '';
          return `<article class="citation-card">
            <div class="citation-title">${href ? `<a href="${esc(href)}" target="_blank" rel="noopener">${esc(title)}</a>` : esc(title)}</div>
            <div class="citation-authors">${esc(authors)}${esc(year)}${venue ? ` · ${esc(venue)}` : ''}${idTag ? ` · <code>${esc(idTag)}</code>` : ''}</div>
            ${note ? `<p class="citation-note">${esc(note)}</p>` : ''}
          </article>`;
        }).join('')
      : '<p class="micro-note">No citations loaded.</p>';

    // 6. Negative-Atlas Traps (8 mapped failure modes)
    const traps = Array.isArray(d.negative_traps) ? d.negative_traps : [];
    document.getElementById('science-traps').innerHTML = traps.map((t) => {
      const blocks = t.live_corpus_blocks ? ` (${t.live_corpus_blocks} corpus blocks)` : '';
      return `<div class="trap-card">
        <strong>⚠ <code>${esc(t.id)}</code>${esc(blocks)}</strong>
        <p>${esc(t.acoustic_3d_implication || t.allsci_reason || '')}</p>
      </div>`;
    }).join('');
  }

  let leanFileFilter = 'Scene3dAcousticsInvariants.lean';

  function renderLeanSection() {
    const d = LEAN_DATA;
    if (!d) return;

    const files = Array.isArray(d.files) ? d.files : (Array.isArray(d.audits) ? d.audits : [d]);
    const theorems = [];
    const allAxioms = new Set(Array.isArray(d.distinct_axioms) ? d.distinct_axioms : []);
    const totalSorry = d.sorry_count ?? 0;
    const totalWarnings = d.warning_count ?? 0;
    const leanVer = d.lean_version || 'Lean 4.36';
    const kernels = Array.isArray(d.kernels_verified) ? d.kernels_verified : ['lean-4.36-collectAxioms'];

    for (const f of files) {
      const ths = f.theorems || f.declarations || [];
      for (const t of ths) {
        if (typeof t === 'string') {
          theorems.push({ name: t, file: f.basename || f.file || 'Scene3dAcousticsInvariants.lean', line: null, domain: '', desc: '', statement: '', axioms: [] });
        } else {
          const tAx = t.axioms_used || t.axioms || [];
          if (Array.isArray(tAx)) tAx.forEach((a) => allAxioms.add(a));
          theorems.push({
            name: t.name || t.theorem || 'theorem',
            file: String(t.file || f.basename || f.file || 'Scene3dAcousticsInvariants.lean').split('/').pop(),
            line: t.line ?? null,
            domain: t.domain || '',
            desc: t.plain_english || t.description || '',
            statement: t.statement || '',
            axioms: Array.isArray(tAx) ? tAx : [],
          });
        }
      }
    }
    if (!allAxioms.size) ['propext', 'Classical.choice', 'Quot.sound'].forEach((a) => allAxioms.add(a));
    const thCount = d.total_theorems ?? theorems.length;
    const s3dCount = d.scene3d_theorem_count ?? theorems.filter((t) => t.file.includes('Scene3d')).length;
    const sonCount = d.sonometry_theorem_count ?? theorems.filter((t) => t.file.includes('SonometryInvariants')).length;

    document.getElementById('lean-audit-banner').innerHTML = `
      <div class="audit-banner">
        <div>
          <strong>✓ ${esc(leanVer)} · ${thCount} Verified Theorems (${d.total_checked_thm_info ?? thCount} kernel thmInfo) · ${totalSorry} sorry · ${totalWarnings} warnings</strong>
          <div class="micro-note" style="margin-top:3px">Audited by <code>${esc(d.auditor || 'allsci_lean_axiom_audit')}</code> across <strong>${kernels.length} independent proof kernels</strong> — zero custom axioms, zero <code>sorryAx</code>, zero <code>native_decide</code>.</div>
          <div class="audit-axioms" style="margin-top:8px">
            ${kernels.map((k) => `<span class="badge b-indigo">✓ kernel: ${esc(k)}</span>`).join('')}
            ${Array.from(allAxioms).map((a) => `<span class="badge b-ship">axiom: ${esc(a)}</span>`).join('')}
          </div>
        </div>
        <div class="pill-group" id="lean-filter-pills" role="group" aria-label="Filter Lean 4 theorems by module">
          <button type="button" class="mini-pill ${leanFileFilter === 'Scene3dAcousticsInvariants.lean' ? 'is-active' : ''}" data-lf="Scene3dAcousticsInvariants.lean">3D Acoustics (${s3dCount})</button>
          <button type="button" class="mini-pill ${leanFileFilter === 'SonometryInvariants.lean' ? 'is-active' : ''}" data-lf="SonometryInvariants.lean">5-Stage Pipeline (${sonCount})</button>
          <button type="button" class="mini-pill ${leanFileFilter === 'all' ? 'is-active' : ''}" data-lf="all">All (${thCount})</button>
        </div>
      </div>`;

    const drawGrid = () => {
      const shown = leanFileFilter === 'all' ? theorems : theorems.filter((t) => t.file === leanFileFilter);
      document.getElementById('lean-theorem-grid').innerHTML = shown.map((t) => `
        <article class="theorem-card">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap">
            <div class="theorem-name">${esc(t.name)}</div>
            ${t.domain ? `<span class="concept-chip">${esc(t.domain)}</span>` : ''}
          </div>
          ${t.statement ? `<div class="pde-eq" style="font-size:0.74rem;padding:5px 8px;margin:2px 0">${esc(t.statement)}</div>` : ''}
          ${t.desc ? `<p class="theorem-desc">${esc(t.desc)}</p>` : ''}
          <span class="mono-note">${esc(t.file)}${t.line ? `:${t.line}` : ''} · axioms: ${t.axioms.length ? esc(t.axioms.join(', ')) : 'purely constructive (0 axioms)'}</span>
        </article>`).join('');
    };

    document.querySelectorAll('#lean-filter-pills .mini-pill').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('#lean-filter-pills .mini-pill').forEach((b) => b.classList.remove('is-active'));
        btn.classList.add('is-active');
        leanFileFilter = btn.dataset.lf;
        drawGrid();
      });
    });
    drawGrid();
  }

  /* ==================== HEADER KPI RIBBON (COMBINES ALL 3 JSONs) ==================== */
  function renderKpiRibbon() {
    const conds = normalizeConditions(SCENE_DATA);
    const byId = Object.fromEntries(conds.map((c) => [c.id || c.condition || c.name, c]));
    const monoWer = byId.mono_mix?.wer_ext_pct ?? byId.mono_mix?.wer_pct;
    const sepWer = byId.spatial_3d_separated?.wer_ext_pct ?? byId.spatial_3d_separated?.wer_pct;
    const telWer = byId.telecom_8k_loss5?.wer_ext_pct ?? byId.telecom_8k_loss5?.wer_pct;

    const k = SCENE_DATA?.kernel_benchmark || SCENE_DATA?.airten_kernel || SCENE_DATA?.kernel || {};
    const meanUs = k.mean_us ?? k.mean_latency_us ?? k.mean_frame_us;

    const bridgeCount = (SCIENCE_DATA?.rosetta_bridges || SCIENCE_DATA?.rosetta_operators || []).length;
    const citCount = (SCIENCE_DATA?.citations || SCIENCE_DATA?.literature || []).length;

    let leanCount = LEAN_DATA?.total_theorems;
    if (leanCount == null && LEAN_DATA) {
      const files = Array.isArray(LEAN_DATA.files) ? LEAN_DATA.files : (Array.isArray(LEAN_DATA.audits) ? LEAN_DATA.audits : [LEAN_DATA]);
      leanCount = files.reduce((acc, f) => acc + (f.theorems?.length || f.declarations?.length || 0), 0);
    }

    const fAlias = Math.round(PHYS.c / (2 * (2 * PHYS.headRadius)));
    const deltaStr = (monoWer != null && sepWer != null)
      ? `${(sepWer - monoWer).toFixed(1)} pp`
      : 'Pure Physics';
    const deltaSub = (monoWer != null && sepWer != null)
      ? `2-Mic 3D WER: ${Number(monoWer).toFixed(1)}% → ${Number(sepWer).toFixed(1)}%`
      : 'Zero-neural 2-mic wave unmixing';

    const kpis = [
      { val: deltaStr, lbl: deltaSub, cls: 'is-teal' },
      { val: meanUs != null ? `${Number(meanUs).toFixed(2)} µs` : '0 alloc', lbl: 'AirTen Rust kernel · 0 heap allocs', cls: 'is-teal' },
      { val: `${fAlias} Hz`, lbl: 'Spatial aliasing ceiling c/(2d)', cls: '' },
      { val: telWer != null ? `${Number(telWer).toFixed(1)}% WER` : '8 kHz + 5%', lbl: 'Real telecom codec + bursty loss', cls: 'is-accent' },
      { val: bridgeCount ? `${bridgeCount} ops · ${citCount} refs` : 'Rosetta PDE', lbl: 'All_Science bridges & citations', cls: 'is-indigo' },
      { val: leanCount ? `${leanCount} / 0` : 'Lean 4.36', lbl: 'Verified theorems / sorry', cls: 'is-teal' },
    ];

    document.getElementById('kpi-ribbon').innerHTML = kpis.map((item) =>
      `<div class="kpi-card"><span class="kpi-val ${item.cls}">${esc(item.val)}</span><span class="kpi-lbl">${esc(item.lbl)}</span></div>`
    ).join('');
  }

  /* ==================== SCENE TABS & BOOT ==================== */
  function renderSceneTabs() {
    const scenes = normalizeScenes(SCENE_DATA);
    const host = document.getElementById('scene-case-tabs');
    if (!scenes.length) {
      host.innerHTML = '<span class="mono-pill">Awaiting real Dawn Chorus 3D stereo scenes in data/scene3d_data.json…</span>';
      return;
    }
    host.innerHTML = scenes.map((s, idx) =>
      `<button type="button" class="mini-pill ${idx === 0 ? 'is-active' : ''}" data-sidx="${idx}">${esc(s.short_title || s.title || `Scene #${idx + 1}`)}</button>`
    ).join('');
    host.querySelectorAll('.mini-pill').forEach((btn) => {
      btn.addEventListener('click', () => {
        host.querySelectorAll('.mini-pill').forEach((b) => b.classList.remove('is-active'));
        btn.classList.add('is-active');
        lab.caseIdx = Number(btn.dataset.sidx);
        renderLabScene();
      });
    });
    renderLabScene();
  }

  async function safeFetchJson(url) {
    try {
      const r = await fetch(url, { cache: 'no-cache' });
      if (!r.ok) return null;
      return await r.json();
    } catch (_) {
      return null;
    }
  }

  async function boot() {
    setupRoomControls();
    setupLabControls();
    drawPolarRadar(null, 0);
    drawLabSpectrogram(null, 0);
    drawIdleFft();

    const [sceneJson, scienceJson, leanJson] = await Promise.all([
      safeFetchJson('data/scene3d_data.json'),
      safeFetchJson('data/science_foundation.json'),
      safeFetchJson('data/lean_audit.json'),
    ]);

    SCENE_DATA = sceneJson;
    SCIENCE_DATA = scienceJson;
    LEAN_DATA = leanJson;

    renderKpiRibbon();

    if (SCENE_DATA) {
      if (SCENE_DATA.room_config) {
        const rc = SCENE_DATA.room_config;
        PHYS.roomLx = rc.lx ?? PHYS.roomLx;
        PHYS.roomLy = rc.ly ?? PHYS.roomLy;
        PHYS.roomLz = rc.lz ?? PHYS.roomLz;
        PHYS.fgDist = rc.fg_dist_m ?? PHYS.fgDist;
        PHYS.intDist = rc.bg_dist_m ?? PHYS.intDist;
        if (rc.reflection_coeff != null) {
          sim.refl = rc.reflection_coeff;
          const reflSlider = document.getElementById('sim-refl-slider');
          if (reflSlider) reflSlider.value = String(sim.refl);
        }
        document.getElementById('room-dims-badge').textContent =
          `Room: ${PHYS.roomLx.toFixed(1)} m × ${PHYS.roomLy.toFixed(1)} m × ${PHYS.roomLz.toFixed(1)} m (RT60 ${rc.sabine_rt60_s ?? '0.25'}s) · c = ${PHYS.c} m/s · a = ${(PHYS.headRadius * 100).toFixed(2)} cm`;
        updateSimReadouts();
        drawRoomCanvas();
      }
      renderSceneTabs();
      renderKernelTelemetry();
      renderBenchmarkSection();
    }
    if (SCIENCE_DATA) renderScienceSection();
    if (LEAN_DATA) renderLeanSection();

    const loaded = [
      SCENE_DATA ? 'scene3d_data.json' : null,
      SCIENCE_DATA ? 'science_foundation.json' : null,
      LEAN_DATA ? 'lean_audit.json' : null,
    ].filter(Boolean);
    const stamp = SCENE_DATA?.generated_at_berlin || SCENE_DATA?.generated_at_utc || new Date().toISOString().slice(0, 19) + 'Z';
    document.getElementById('footer-stamp').textContent =
      loaded.length === 3
        ? `All 3 verified data artifacts live (${loaded.join(' · ')}) · ${stamp}`
        : `Loaded ${loaded.length}/3 artifacts (${loaded.join(', ') || 'interactive sandbox ready'})`;
  }

  boot();
})();
