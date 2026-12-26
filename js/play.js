/* Hede Disc Golf — Dedicated Play PWA (Map, GPS, Hazards, Scorecard, DNF & Leaderboard) */
(function () {
  'use strict';

  const COURSE_CACHE_KEY = 'hede_dg_course_cache_v3';
  const ROUND_KEY = 'hede_dg_active_round_v2';
  const LEADERBOARD_KEY = 'hede_dg_leaderboard_v1';
  const UNIT_KEY = 'hede_dg_unit_v1';
  const SVG_NS = 'http://www.w3.org/2000/svg';

  const MAP_W = 2160;
  const MAP_H = 2880;
  const METERS_PER_PX = 0.1865;
  const M_TO_FT = 3.28084;

  const GPS_ANCHOR = {
    x0: 1475,
    y0: 740,
    lat0: 55.77497,
    lon0: 10.01099,
    pxPerDegLat: 111320 / METERS_PER_PX,
    pxPerDegLon: (111320 * Math.cos((55.7745 * Math.PI) / 180)) / METERS_PER_PX,
  };

  const DIFFS = {
    easy: 'Easy',
    medium: 'Medium',
    hard: 'Hard',
    pro: 'Pro',
  };

  const BAKED_OB = [
    {
      id: 'baked-house-ob',
      kind: 'ob',
      label: 'House OB',
      points: [
        { x: 970, y: 839 },
        { x: 986, y: 800 },
        { x: 1040, y: 820 },
        { x: 1050, y: 803 },
        { x: 1117, y: 829 },
        { x: 1084, y: 945 },
        { x: 975, y: 904 },
      ],
    },
  ];

  const state = {
    course: { name: 'Hede Disc Golf', unit: 'm', baskets: [], holes: [] },
    unit: 'm',
    tab: 'play', // 'play' | 'board'
    selectedHoleId: null,
    showAll: true,
    round: {
      players: [
        { id: 'p1', name: 'Player 1', scores: {}, penalties: {} },
        { id: 'p2', name: 'Player 2', scores: {}, penalties: {} },
      ],
    },
    leaderboard: [], // Saved finished & DNF rounds
    deletedRoundIds: [], // Queued cloud deletes when offline
    sync: {
      status: 'local', // 'local' | 'syncing' | 'synced' | 'offline'
      lastError: null,
    },
    expandedRoundId: null,
    finishDraft: null, // { dnfMap: { pid: bool }, note: '' }
    view: { x: 0, y: 0, scale: 0.35 },
    drag: null,
    pointers: new Map(),
    pinch: null,
    gps: { active: false, watchId: null, pos: null },
    deferredInstallPrompt: null,
  };

  const els = {};
  const $ = (id) => document.getElementById(id);

  /* ================= PWA INSTALL CAPTURE ================= */

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    state.deferredInstallPrompt = e;
    if (els.btnInstall) updateInstallButton();
  });

  window.addEventListener('appinstalled', () => {
    state.deferredInstallPrompt = null;
    if (els.btnInstall) els.btnInstall.classList.add('hidden');
    if (els.toast) toast('App installed on your home screen!');
  });

  function isStandaloneMode() {
    return window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
  }

  function isMobileDevice() {
    return /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  }

  function updateInstallButton() {
    if (!els.btnInstall) return;
    if (isStandaloneMode()) {
      els.btnInstall.classList.add('hidden');
      return;
    }
    els.btnInstall.classList.toggle('hidden', !(state.deferredInstallPrompt || isMobileDevice()));
  }

  function showInstallGuide() {
    const ua = navigator.userAgent || '';
    const isIOS = /iPhone|iPad|iPod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const isInApp = /FBAN|FBAV|Instagram|Messenger|Snapchat|Line\/|TikTok/i.test(ua);
    const isSafari = isIOS && /Safari/i.test(ua) && !/CriOS|FxiOS|EdgiOS/i.test(ua);

    let html = '';
    if (isInApp) {
      html = `
        <ol>
          <li>You are inside an in-app browser, which blocks app installs.</li>
          <li>Tap the <strong>⋯</strong> or <strong>⋮</strong> menu and choose <strong>Open in ${isIOS ? 'Safari' : 'Chrome'}</strong>.</li>
          <li>Tap <strong>Install</strong> again to add Hede DG to your Home Screen.</li>
        </ol>
      `;
    } else if (isIOS && isSafari) {
      html = `
        <ol>
          <li>Tap the <strong>Share</strong> button (<strong>□↑</strong>) at the bottom of Safari.</li>
          <li>Scroll down and tap <strong>Add to Home Screen</strong>.</li>
          <li>Tap <strong>Add</strong> in the top-right corner.</li>
        </ol>
        <div class="install-note">It opens full-screen with the Hede DG icon and works offline on the course.</div>
      `;
    } else if (isIOS) {
      html = `
        <ol>
          <li>Tap the <strong>Share</strong> icon (<strong>□↑</strong>) or open this link in <strong>Safari</strong>.</li>
          <li>Choose <strong>Add to Home Screen</strong> and tap <strong>Add</strong>.</li>
        </ol>
      `;
    } else {
      html = `
        <ol>
          <li>Tap the <strong>⋮</strong> menu in the top-right corner of Chrome.</li>
          <li>Tap <strong>Install app</strong> (or <strong>Add to Home screen</strong>).</li>
          <li>Tap <strong>Install</strong> to add Hede DG to your home screen.</li>
        </ol>
        <div class="install-note">Works full-screen and offline on the course.</div>
      `;
    }
    els.installSteps.innerHTML = html;
    els.installModal.classList.remove('hidden');
  }

  /* ================= GEOMETRY & HELPERS ================= */

  const dist = (a, b) => Math.hypot(b.x - a.x, b.y - a.y);
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const angleDeg = (a, b) => (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
  const deg2rad = (d) => (d * Math.PI) / 180;
  const uid = (p) => `${p}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function svgEl(tag, attrs, parent) {
    const el = document.createElementNS(SVG_NS, tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v !== undefined && v !== null) el.setAttribute(k, String(v));
      }
    }
    if (parent) parent.appendChild(el);
    return el;
  }

  function clearEl(el) {
    while (el.firstChild) el.removeChild(el.firstChild);
  }

  function smoothPath(pts) {
    if (!pts || !pts.length) return '';
    if (pts.length === 1) return `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
    if (pts.length === 2) return `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)} L ${pts[1].x.toFixed(1)} ${pts[1].y.toFixed(1)}`;
    const d = [`M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`];
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[Math.max(0, i - 1)];
      const p1 = pts[i];
      const p2 = pts[i + 1];
      const p3 = pts[Math.min(pts.length - 1, i + 2)];
      const c1x = p1.x + (p2.x - p0.x) / 6;
      const c1y = p1.y + (p2.y - p0.y) / 6;
      const c2x = p2.x - (p3.x - p1.x) / 6;
      const c2y = p2.y - (p3.y - p1.y) / 6;
      d.push(`C ${c1x.toFixed(1)} ${c1y.toFixed(1)}, ${c2x.toFixed(1)} ${c2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`);
    }
    return d.join(' ');
  }

  function sampleCurve(pts) {
    if (!pts || pts.length < 2) return pts || [];
    if (pts.length === 2) return pts;
    const out = [pts[0]];
    const steps = 14;
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[Math.max(0, i - 1)];
      const p1 = pts[i];
      const p2 = pts[i + 1];
      const p3 = pts[Math.min(pts.length - 1, i + 2)];
      const c1x = p1.x + (p2.x - p0.x) / 6;
      const c1y = p1.y + (p2.y - p0.y) / 6;
      const c2x = p2.x - (p3.x - p1.x) / 6;
      const c2y = p2.y - (p3.y - p1.y) / 6;
      for (let s = 1; s <= steps; s++) {
        const t = s / steps;
        const m = 1 - t;
        out.push({
          x: m * m * m * p1.x + 3 * m * m * t * c1x + 3 * m * t * t * c2x + t * t * t * p2.x,
          y: m * m * m * p1.y + 3 * m * m * t * c1y + 3 * m * t * t * c2y + t * t * t * p2.y,
        });
      }
    }
    return out;
  }

  function curveLengthPx(pts) {
    const s = sampleCurve(pts);
    let total = 0;
    for (let i = 1; i < s.length; i++) total += dist(s[i - 1], s[i]);
    return total;
  }

  function pointAlongCurve(pts, frac) {
    const s = sampleCurve(pts);
    if (s.length < 2) return null;
    let total = 0;
    for (let i = 1; i < s.length; i++) total += dist(s[i - 1], s[i]);
    if (total < 1) return null;
    const target = clamp(frac, 0, 1) * total;
    let acc = 0;
    for (let i = 1; i < s.length; i++) {
      const seg = dist(s[i - 1], s[i]);
      if (acc + seg >= target || i === s.length - 1) {
        const k = seg > 0.001 ? (target - acc) / seg : 0;
        return {
          x: s[i - 1].x + (s[i].x - s[i - 1].x) * k,
          y: s[i - 1].y + (s[i].y - s[i - 1].y) * k,
          angle: angleDeg(s[i - 1], s[i]),
        };
      }
      acc += seg;
    }
    return null;
  }

  function polyPath(pts) {
    if (!pts || pts.length < 3) return '';
    return pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ') + ' Z';
  }

  function polyCenter(pts) {
    return {
      x: pts.reduce((s, p) => s + p.x, 0) / pts.length,
      y: pts.reduce((s, p) => s + p.y, 0) / pts.length,
    };
  }

  function fmtDist(meters, unit = state.unit) {
    if (!meters || meters <= 0) return '—';
    return unit === 'ft' ? `${Math.round(meters * M_TO_FT)} ft` : `${Math.round(meters)} m`;
  }

  function fmtRelPar(rel) {
    if (rel === 0) return 'E';
    return rel > 0 ? `+${rel}` : `${rel}`;
  }

  function fmtDate(iso) {
    try {
      const d = new Date(iso);
      return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
    } catch {
      return '';
    }
  }

  function gpsToMap(lat, lon) {
    const x = GPS_ANCHOR.x0 + (lon - GPS_ANCHOR.lon0) * GPS_ANCHOR.pxPerDegLon;
    const y = GPS_ANCHOR.y0 - (lat - GPS_ANCHOR.lat0) * GPS_ANCHOR.pxPerDegLat;
    const onMap = x >= -80 && x <= MAP_W + 80 && y >= -80 && y <= MAP_H + 80;
    return { x, y, onMap };
  }

  let toastTimer = null;
  function toast(msg) {
    els.toast.textContent = msg;
    els.toast.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => els.toast.classList.add('hidden'), 2500);
  }

  /* ================= COURSE & SCORING DATA ================= */

  const getBasketById = (id) => (id ? state.course.baskets.find((b) => b.id === id) || null : null);
  const getHoleBasket = (hole) => (hole ? getBasketById(hole.basketId) : null);
  const holesUsingBasket = (bid) => state.course.holes.filter((h) => h.basketId === bid);

  function activeHole() {
    if (!state.course.holes.length) return null;
    let h = state.course.holes.find((x) => x.id === state.selectedHoleId);
    if (!h) {
      h = state.course.holes[0];
      state.selectedHoleId = h.id;
    }
    return h;
  }

  function holeLengthMeters(hole) {
    if (!hole) return 0;
    if (hole.lines && hole.lines.length && hole.lines[0].points.length >= 2) {
      return curveLengthPx(hole.lines[0].points) * METERS_PER_PX;
    }
    const pin = getHoleBasket(hole);
    if (hole.teepad && pin) return dist(hole.teepad, pin) * METERS_PER_PX;
    return 0;
  }

  function normalizeZoneKind(ob) {
    const k = ob.kind || ob.type || 'ob';
    return k === 'hazard' ? 'hazard' : 'ob';
  }

  function saveRound() {
    try { localStorage.setItem(ROUND_KEY, JSON.stringify(state.round)); } catch {}
  }

  function saveLeaderboard() {
    try { localStorage.setItem(LEADERBOARD_KEY, JSON.stringify(state.leaderboard)); } catch {}
  }

  /* ================= SUPABASE CLOUD SYNC ================= */

  function getSupaCfg() {
    const cfg = window.HEDE_SUPABASE;
    if (!cfg || !cfg.url || !cfg.anonKey) return null;
    const url = String(cfg.url).trim().replace(/\/+$/, '');
    const anonKey = String(cfg.anonKey).trim();
    if (!url || !anonKey) return null;
    return { url, anonKey };
  }

  function supaHeaders(cfg, extra = {}) {
    const headers = {
      apikey: cfg.anonKey,
      'Content-Type': 'application/json',
      ...extra,
    };
    // Legacy JWT anon keys require Bearer; new sb_publishable_ keys work with apikey alone
    if (cfg.anonKey.startsWith('eyJ')) {
      headers.Authorization = `Bearer ${cfg.anonKey}`;
    }
    return headers;
  }

  function roundToSupaRow(r) {
    const clean = { ...r };
    delete clean.pendingSync;
    return {
      id: clean.id,
      played_at: clean.date || new Date().toISOString(),
      course_name: clean.courseName || 'Hede Disc Golf',
      total_holes: Number(clean.totalHoles) || 7,
      course_par: Number(clean.coursePar) || 27,
      note: clean.note || '',
      payload: clean,
    };
  }

  async function pushRoundToCloud(roundRecord) {
    const cfg = getSupaCfg();
    if (!cfg) return false;
    try {
      const res = await fetch(`${cfg.url}/rest/v1/rounds`, {
        method: 'POST',
        headers: supaHeaders(cfg, { Prefer: 'resolution=merge-duplicates,return=minimal' }),
        body: JSON.stringify(roundToSupaRow(roundRecord)),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      delete roundRecord.pendingSync;
      saveLeaderboard();
      state.sync.status = 'synced';
      state.sync.lastError = null;
      return true;
    } catch (e) {
      roundRecord.pendingSync = true;
      saveLeaderboard();
      state.sync.status = 'offline';
      state.sync.lastError = e.message;
      return false;
    }
  }

  async function deleteRoundFromCloud(roundId) {
    const cfg = getSupaCfg();
    if (!cfg) return false;
    try {
      const res = await fetch(`${cfg.url}/rest/v1/rounds?id=eq.${encodeURIComponent(roundId)}`, {
        method: 'DELETE',
        headers: supaHeaders(cfg, { Prefer: 'return=minimal' }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      state.deletedRoundIds = state.deletedRoundIds.filter((id) => id !== roundId);
      return true;
    } catch {
      if (!state.deletedRoundIds.includes(roundId)) state.deletedRoundIds.push(roundId);
      state.sync.status = 'offline';
      return false;
    }
  }

  async function syncLeaderboard(showFeedback = false) {
    const cfg = getSupaCfg();
    if (!cfg) {
      state.sync.status = 'local';
      if (state.tab === 'board') renderLeaderboard();
      return;
    }

    state.sync.status = 'syncing';
    if (state.tab === 'board') renderLeaderboard();

    try {
      // 1. Flush any queued offline deletes
      for (const delId of state.deletedRoundIds.slice()) {
        await deleteRoundFromCloud(delId);
      }

      // 2. Push any rounds saved while offline
      const pending = state.leaderboard.filter((r) => r.pendingSync);
      for (const r of pending) {
        const ok = await pushRoundToCloud(r);
        if (!ok) throw new Error('Could not push pending round');
      }

      // 3. Pull latest shared leaderboard from Supabase
      const res = await fetch(`${cfg.url}/rest/v1/rounds?select=id,played_at,payload&order=played_at.desc&limit=200`, {
        headers: supaHeaders(cfg),
        cache: 'no-cache',
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const rows = await res.json();

      // Merge cloud rows + any local pending rounds cleanly by round ID
      const byId = new Map();
      (rows || []).forEach((row) => {
        if (row && row.payload && row.payload.id) {
          byId.set(row.payload.id, row.payload);
        }
      });
      // Preserve any local-only rounds that haven't been pushed yet
      state.leaderboard.forEach((localR) => {
        if (localR && localR.id && !byId.has(localR.id)) {
          byId.set(localR.id, localR);
          // Push older local rounds created before cloud sync was turned on
          pushRoundToCloud(localR);
        }
      });

      state.leaderboard = Array.from(byId.values()).sort((a, b) =>
        String(b.date || '').localeCompare(String(a.date || ''))
      );
      saveLeaderboard();
      state.sync.status = 'synced';
      state.sync.lastError = null;
      if (state.tab === 'board') renderLeaderboard();
      if (showFeedback) toast('Leaderboard synced!');
    } catch (e) {
      state.sync.status = 'offline';
      state.sync.lastError = e.message;
      if (state.tab === 'board') renderLeaderboard();
      if (showFeedback) toast('Offline — using saved leaderboard');
    }
  }

  function loadStorage() {
    try {
      const u = localStorage.getItem(UNIT_KEY);
      if (u === 'm' || u === 'ft') state.unit = u;
    } catch {}
    try {
      const r = JSON.parse(localStorage.getItem(ROUND_KEY));
      if (r && Array.isArray(r.players) && r.players.length) {
        r.players.forEach((p) => {
          if (!p.scores) p.scores = {};
          if (!p.penalties) p.penalties = {};
        });
        state.round = r;
      }
    } catch {}
    try {
      const lb = JSON.parse(localStorage.getItem(LEADERBOARD_KEY));
      if (Array.isArray(lb)) state.leaderboard = lb;
    } catch {}
  }

  async function loadCourse() {
    // Always try fetching fresh autosave.json first (network-first via sw.js, falls back offline)
    try {
      const res = await fetch('./autosave.json', { cache: 'no-cache' });
      if (res.ok) {
        const data = await res.json();
        if (data && Array.isArray(data.holes) && data.holes.length) {
          state.course = data;
          try { localStorage.setItem(COURSE_CACHE_KEY, JSON.stringify(data)); } catch {}
          state.selectedHoleId = state.course.holes[0].id;
          return;
        }
      }
    } catch {}

    // Offline / file:// fallback from cache
    try {
      const cached = JSON.parse(localStorage.getItem(COURSE_CACHE_KEY));
      if (cached && Array.isArray(cached.holes) && cached.holes.length) {
        state.course = cached;
        state.selectedHoleId = cached.holes[0].id;
        return;
      }
    } catch {}

    toast('Could not load autosave.json');
  }

  function computePlayerStats(player) {
    const holes = state.course.holes;
    let strokes = 0;
    let parPlayed = 0;
    let holesCompleted = 0;
    let dnfHoles = 0;
    let obCount = 0;
    let hzCount = 0;

    holes.forEach((h) => {
      const sc = player.scores[h.id];
      const pen = (player.penalties && player.penalties[h.id]) || { ob: 0, hazard: 0 };
      obCount += pen.ob || 0;
      hzCount += pen.hazard || 0;
      if (sc === 'DNF') {
        dnfHoles += 1;
      } else if (typeof sc === 'number' && sc > 0) {
        strokes += sc;
        parPlayed += Number(h.par) || 3;
        holesCompleted += 1;
      }
    });

    const totalHoles = holes.length;
    const isComplete = totalHoles > 0 && holesCompleted === totalHoles && dnfHoles === 0;
    const hasAnyInput = holesCompleted > 0 || dnfHoles > 0;
    const rel = strokes - parPlayed;

    return {
      strokes,
      parPlayed,
      rel,
      holesCompleted,
      dnfHoles,
      totalHoles,
      isComplete,
      hasAnyInput,
      obCount,
      hzCount,
    };
  }

  function scoreCellClass(score, par) {
    if (score === 'DNF' || !score) return 'sc-dnf';
    const d = score - par;
    if (d <= -2) return 'sc-eagle';
    if (d === -1) return 'sc-birdie';
    if (d === 0) return 'sc-par';
    if (d === 1) return 'sc-bogey';
    return 'sc-double';
  }

  function buildHoleByHoleTable(roundObj) {
    const holes = roundObj.holeMeta || state.course.holes.map((h) => ({ id: h.id, number: h.number, par: h.par }));
    const headCols = holes.map((h) => `<th>#${h.number}<div style="font-size:9.5px;font-weight:600;">P${h.par}</div></th>`).join('');
    const rows = roundObj.players
      .map((pl) => {
        const cells = holes
          .map((h) => {
            const sc = pl.holeScores ? pl.holeScores[h.id] : null;
            const txt = sc === 'DNF' ? 'DNF' : sc || '–';
            const cls = sc ? scoreCellClass(sc, h.par) : '';
            return `<td><span class="sc-cell ${cls}">${txt}</span></td>`;
          })
          .join('');
        const totTxt =
          pl.status === 'dnf'
            ? `DNF (${pl.holesCompleted}/${roundObj.totalHoles})`
            : `${fmtRelPar(pl.relPar)} (${pl.strokes})`;
        return `<tr><td>${esc(pl.name)}</td>${cells}<td><strong>${totTxt}</strong></td></tr>`;
      })
      .join('');

    return `
      <div class="grid-scroll">
        <table class="score-table">
          <thead><tr><th>Player</th>${headCols}<th>Total</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    `;
  }

  function buildRoundTextSummary(roundObj) {
    const lines = [
      `${roundObj.courseName} — ${fmtDate(roundObj.date)} (Par ${roundObj.coursePar})`,
    ];
    roundObj.players.forEach((p, idx) => {
      const pen = [];
      if (p.penalties?.ob) pen.push(`${p.penalties.ob} OB`);
      if (p.penalties?.hazard) pen.push(`${p.penalties.hazard} HZ`);
      const penStr = pen.length ? ` [${pen.join(', ')}]` : '';
      if (p.status === 'dnf') {
        lines.push(`• ${p.name}: DNF (${p.holesCompleted}/${roundObj.totalHoles} holes${p.holesCompleted ? `, ${fmtRelPar(p.relPar)} thru ${p.holesCompleted}` : ''})${penStr}`);
      } else {
        lines.push(`${idx + 1}. ${p.name}: ${fmtRelPar(p.relPar)} (${p.strokes})${penStr}`);
      }
    });
    if (roundObj.note) lines.push(`Note: ${roundObj.note}`);
    return lines.join('\n');
  }

  /* ================= FINISH ROUND & DNF FLOW ================= */

  function openFinishModal(forceDnf = false) {
    const activePlayers = state.round.players.filter((p) => {
      const st = computePlayerStats(p);
      return forceDnf || st.hasAnyInput;
    });
    const list = activePlayers.length ? activePlayers : state.round.players;

    const dnfMap = {};
    list.forEach((p) => {
      const st = computePlayerStats(p);
      dnfMap[p.id] = forceDnf || !st.isComplete;
    });
    state.finishDraft = { playerIds: list.map((p) => p.id), dnfMap, note: '' };
    renderFinishModal();
    els.finishModal.classList.remove('hidden');
  }

  function renderFinishModal() {
    const fd = state.finishDraft;
    if (!fd) return;
    const rows = fd.playerIds
      .map((pid) => {
        const p = state.round.players.find((x) => x.id === pid);
        if (!p) return '';
        const st = computePlayerStats(p);
        const isDnf = !!fd.dnfMap[pid];
        const statusDesc = st.isComplete
          ? `${st.holesCompleted}/${st.totalHoles} holes · ${fmtRelPar(st.rel)} (${st.strokes})`
          : `${st.holesCompleted}/${st.totalHoles} holes completed${st.dnfHoles ? ` · ${st.dnfHoles} DNF` : ' · unfinished'}`;
        const penParts = [];
        if (st.obCount) penParts.push(`${st.obCount} OB`);
        if (st.hzCount) penParts.push(`${st.hzCount} Hazard`);
        return `
          <div class="finish-player-row ${isDnf ? 'is-dnf' : ''}">
            <div>
              <div class="finish-p-name">${esc(p.name)}</div>
              <div class="finish-p-meta">${statusDesc}${penParts.length ? ` · ${penParts.join(', ')}` : ''}</div>
            </div>
            <button class="dnf-toggle-chip ${isDnf ? 'active' : ''}" data-toggle-finish-dnf="${esc(pid)}" ${!st.isComplete ? 'title="Incomplete rounds are automatically marked DNF"' : ''}>
              ${isDnf ? 'DNF' : 'Finished ✓'}
            </button>
          </div>
        `;
      })
      .join('');

    els.finishModalBody.innerHTML = `
      <div style="font-size:12.5px;color:var(--text-soft);">
        Review player results before saving to the Leaderboard. Anyone with unfinished holes is marked <strong>DNF</strong> (Did Not Finish).
      </div>
      ${rows}
      <div class="field">
        <span class="field-label">Round Note (optional)</span>
        <input id="inp-round-note" class="name-input" type="text" value="${esc(fd.note)}" placeholder="e.g. Windy evening, testing Hole 7 Par 5" />
      </div>
      <div class="modal-btn-row">
        <button id="btn-cancel-finish" class="btn-soft">Keep Playing</button>
        <button id="btn-confirm-finish" class="btn-primary">Save to Leaderboard</button>
      </div>
    `;
  }

  function commitFinishedRound() {
    const fd = state.finishDraft;
    if (!fd) return;
    const holes = state.course.holes;
    const coursePar = holes.reduce((s, h) => s + (Number(h.par) || 3), 0);

    const savedPlayers = fd.playerIds
      .map((pid) => {
        const p = state.round.players.find((x) => x.id === pid);
        if (!p) return null;
        const st = computePlayerStats(p);
        const isDnf = !!fd.dnfMap[pid] || !st.isComplete;
        const holeScores = {};
        const holePenalties = {};
        holes.forEach((h) => {
          const sc = p.scores[h.id];
          holeScores[h.id] = sc === 'DNF' ? 'DNF' : typeof sc === 'number' ? sc : isDnf ? 'DNF' : null;
          if (p.penalties && p.penalties[h.id]) {
            holePenalties[h.id] = { ...p.penalties[h.id] };
          }
        });
        return {
          name: (p.name || 'Player').trim(),
          status: isDnf ? 'dnf' : 'finished',
          holesCompleted: st.holesCompleted,
          strokes: st.strokes,
          parPlayed: st.parPlayed,
          relPar: st.rel,
          penalties: { ob: st.obCount, hazard: st.hzCount },
          holeScores,
          holePenalties,
        };
      })
      .filter(Boolean);

    // Sort players inside the round: finished first by lowest relPar, then DNF
    savedPlayers.sort((a, b) => {
      if (a.status !== b.status) return a.status === 'finished' ? -1 : 1;
      if (a.status === 'finished') return a.relPar - b.relPar || a.strokes - b.strokes;
      return b.holesCompleted - a.holesCompleted;
    });

    const roundRecord = {
      id: uid('rnd'),
      date: new Date().toISOString(),
      courseName: state.course.name || 'Hede Disc Golf',
      totalHoles: holes.length,
      coursePar,
      note: (fd.note || '').trim(),
      holeMeta: holes.map((h) => ({ id: h.id, number: h.number, name: h.name, par: h.par })),
      players: savedPlayers,
    };

    roundRecord.pendingSync = !!getSupaCfg();
    state.leaderboard.unshift(roundRecord);
    saveLeaderboard();

    // Push immediately to Supabase in the background (auto-retries when back online if offline)
    if (getSupaCfg()) {
      pushRoundToCloud(roundRecord).then((ok) => {
        if (state.tab === 'board') renderLeaderboard();
        if (ok) toast('Round synced to shared leaderboard!');
      });
    }

    // Reset current active round scores while keeping player names ready for next round
    state.round.players.forEach((p) => {
      p.scores = {};
      p.penalties = {};
    });
    saveRound();
    state.selectedHoleId = holes[0]?.id || null;
    state.finishDraft = null;
    els.finishModal.classList.add('hidden');

    renderAll();
    openSummaryModal(roundRecord);
  }

  function openSummaryModal(roundRecord) {
    const winner = roundRecord.players.find((p) => p.status === 'finished');
    els.summaryModalTitle.textContent = winner
      ? `${winner.name} wins (${fmtRelPar(winner.relPar)})!`
      : 'Round Logged (DNF)';

    els.summaryModalBody.innerHTML = `
      <div style="font-size:12.5px;color:var(--text-soft);">
        ${esc(roundRecord.courseName)} · ${fmtDate(roundRecord.date)} · Par ${roundRecord.coursePar}
        ${roundRecord.note ? `<div style="margin-top:4px;color:var(--text);">"${esc(roundRecord.note)}"</div>` : ''}
      </div>
      ${buildHoleByHoleTable(roundRecord)}
      <div class="modal-btn-row">
        <button id="btn-copy-summary" class="btn-soft">Copy Results</button>
        <button id="btn-go-board" class="btn-primary">View Leaderboard</button>
      </div>
    `;
    els.summaryModal.dataset.roundId = roundRecord.id;
    els.summaryModal.classList.remove('hidden');
  }

  /* ================= PAN, ZOOM & GPS ================= */

  function applyView() {
    els.mapStage.style.transform = `translate(${state.view.x}px, ${state.view.y}px) scale(${state.view.scale})`;
    updateScaleBar();
    updateLabelScales();
  }

  function zoomAt(cx, cy, factor) {
    const r = els.mapViewport.getBoundingClientRect();
    const sx = cx - r.left;
    const sy = cy - r.top;
    const next = clamp(state.view.scale * factor, 0.14, 2.4);
    const ratio = next / state.view.scale;
    state.view.x = sx - (sx - state.view.x) * ratio;
    state.view.y = sy - (sy - state.view.y) * ratio;
    state.view.scale = next;
    applyView();
  }

  function fitMap() {
    const r = els.mapViewport.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const pad = 18;
    const s = clamp(Math.min((r.width - pad * 2) / MAP_W, (r.height - pad * 2) / MAP_H), 0.14, 1.5);
    state.view.scale = s;
    state.view.x = (r.width - MAP_W * s) / 2;
    state.view.y = (r.height - MAP_H * s) / 2;
    applyView();
  }

  function frameHole(hole) {
    if (!hole) { fitMap(); return; }
    const pts = [];
    if (hole.teepad) pts.push(hole.teepad);
    const pin = getHoleBasket(hole);
    if (pin) pts.push(pin);
    (hole.lines || []).forEach((l) => l.points.forEach((p) => pts.push(p)));
    (hole.mandos || []).forEach((m) => pts.push(m));
    (hole.dropZones || []).forEach((d) => pts.push(d));
    if (!pts.length) { fitMap(); return; }

    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    pts.forEach((p) => {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    });
    const pad = 190;
    const bw = Math.max(440, maxX - minX + pad * 2);
    const bh = Math.max(440, maxY - minY + pad * 2);
    const r = els.mapViewport.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const s = clamp(Math.min((r.width - 30) / bw, (r.height - 50) / bh), 0.22, 1.25);
    state.view.scale = s;
    state.view.x = r.width / 2 - ((minX + maxX) / 2) * s;
    state.view.y = r.height / 2 - ((minY + maxY) / 2) * s;
    applyView();
  }

  function updateScaleBar() {
    const targetPx = 86;
    const metersAtTarget = (targetPx / state.view.scale) * METERS_PER_PX;
    let val, meters;
    if (state.unit === 'ft') {
      const ft = metersAtTarget * M_TO_FT;
      const nice = [20, 50, 100, 150, 200, 300, 500];
      val = nice.reduce((b, n) => (Math.abs(n - ft) < Math.abs(b - ft) ? n : b));
      meters = val / M_TO_FT;
      els.scaleLabel.textContent = `${val} ft`;
    } else {
      const nice = [5, 10, 20, 25, 50, 75, 100, 150];
      val = nice.reduce((b, n) => (Math.abs(n - metersAtTarget) < Math.abs(b - metersAtTarget) ? n : b));
      meters = val;
      els.scaleLabel.textContent = `${val} m`;
    }
    els.scaleBar.style.width = `${Math.max(24, Math.round((meters / METERS_PER_PX) * state.view.scale))}px`;
  }

  function labelScaleFactor() {
    return clamp(0.85 / Math.pow(state.view.scale || 0.35, 0.72), 0.75, 2.35);
  }

  function updateLabelScales() {
    const s = labelScaleFactor().toFixed(3);
    els.mapSvg.querySelectorAll('.pill-lbl').forEach((g) => {
      g.setAttribute('transform', `translate(${g.dataset.x}, ${g.dataset.y}) scale(${s})`);
    });
  }

  function toggleGps() {
    if (state.gps.active) {
      if (state.gps.watchId != null && navigator.geolocation) navigator.geolocation.clearWatch(state.gps.watchId);
      state.gps = { active: false, watchId: null, pos: null };
      els.btnGps.classList.remove('active');
      els.gpsPill.classList.add('hidden');
      renderGps();
      toast('GPS turned off');
      return;
    }
    if (!navigator.geolocation) {
      toast('GPS is not supported on this device');
      return;
    }
    state.gps.active = true;
    els.btnGps.classList.add('active');
    toast('Locating you via GPS...');
    state.gps.watchId = navigator.geolocation.watchPosition(
      (pos) => {
        const { latitude, longitude, accuracy } = pos.coords;
        const mapped = gpsToMap(latitude, longitude);
        state.gps.pos = { x: mapped.x, y: mapped.y, onMap: mapped.onMap, accM: accuracy };
        renderGps();
      },
      (err) => toast(err.code === 1 ? 'Location permission denied' : 'Waiting for GPS signal...'),
      { enableHighAccuracy: true, maximumAge: 2000, timeout: 15000 }
    );
  }

  function renderGps() {
    clearEl(els.layerGps);
    const p = state.gps.pos;
    if (!state.gps.active || !p) {
      els.gpsPill.classList.add('hidden');
      return;
    }
    const pin = getHoleBasket(activeHole());
    if (p.onMap) {
      const accPx = clamp((p.accM || 6) / METERS_PER_PX, 18, 220);
      svgEl('circle', { cx: p.x, cy: p.y, r: accPx.toFixed(1), fill: 'rgba(2, 132, 199, 0.14)', stroke: 'rgba(2, 132, 199, 0.45)', 'stroke-width': 2.5 }, els.layerGps);
      svgEl('circle', { cx: p.x, cy: p.y, r: 18, fill: '#38bdf8', class: 'gps-pulse' }, els.layerGps);
      svgEl('circle', { cx: p.x, cy: p.y, r: 16, fill: '#0284c7', stroke: '#ffffff', 'stroke-width': 5, filter: 'url(#pin-shadow)' }, els.layerGps);
    }
    if (pin) {
      const dm = dist(p, pin) * METERS_PER_PX;
      els.gpsPill.textContent = dm < 2000 ? `You → ${pin.label}: ${fmtDist(dm)}` : `GPS active · ${(dm / 1000).toFixed(1)} km from course`;
      els.gpsPill.classList.remove('hidden');
    } else {
      els.gpsPill.textContent = p.onMap ? 'GPS active on course' : 'GPS active (off map)';
      els.gpsPill.classList.remove('hidden');
    }
  }

  /* ================= RENDER TOPBAR, PLAY PANEL & LEADERBOARD ================= */

  function setTab(tab) {
    state.tab = tab;
    els.btnTabPlay.classList.toggle('active', tab === 'play');
    els.btnTabPlay.setAttribute('aria-selected', String(tab === 'play'));
    els.btnTabBoard.classList.toggle('active', tab === 'board');
    els.btnTabBoard.setAttribute('aria-selected', String(tab === 'board'));
    els.viewPlay.classList.toggle('hidden', tab !== 'play');
    els.viewBoard.classList.toggle('hidden', tab !== 'board');
    if (tab === 'board') {
      renderLeaderboard();
      syncLeaderboard(false);
    } else {
      requestAnimationFrame(() => frameHole(activeHole()));
    }
  }

  function renderTopbar() {
    els.courseTitle.textContent = state.course.name || 'Hede Disc Golf';
    const holes = state.course.holes;
    const par = holes.reduce((s, h) => s + (Number(h.par) || 3), 0);
    const len = holes.reduce((s, h) => s + holeLengthMeters(h), 0);
    const bCnt = state.course.baskets.length;
    const bTxt = bCnt > 0 && bCnt < holes.length ? ` (${bCnt} baskets)` : '';
    els.courseSummary.textContent = `${holes.length} holes${bTxt} · Par ${par} · ${fmtDist(len)}`;
    els.btnUnit.textContent = state.unit;
  }

  function renderPlayPanel() {
    const holes = state.course.holes;
    const hole = activeHole();

    els.holePills.innerHTML = holes
      .map((h) => {
        const anyScored = state.round.players.some((p) => typeof p.scores[h.id] === 'number');
        const anyDnf = state.round.players.some((p) => p.scores[h.id] === 'DNF');
        const cls = [
          'hole-pill',
          hole && h.id === hole.id ? 'active' : '',
          anyScored ? 'scored' : anyDnf ? 'has-dnf' : '',
        ].join(' ');
        return `<button class="${cls}" data-hole="${esc(h.id)}">${h.number}</button>`;
      })
      .join('');

    if (!hole) {
      els.playPanel.innerHTML = `<div class="empty-state"><h3>No course loaded</h3><p>Make sure <strong>autosave.json</strong> is present.</p></div>`;
      return;
    }

    const idx = holes.findIndex((h) => h.id === hole.id);
    const isLast = idx === holes.length - 1;
    const lenM = holeLengthMeters(hole);
    const pin = getHoleBasket(hole);
    const diffLabel = DIFFS[hole.difficulty] || 'Medium';

    // Hole rules & hazards chips
    const ruleChips = [];
    const obs = (hole.obAreas || []).filter((o) => normalizeZoneKind(o) === 'ob');
    const hazards = (hole.obAreas || []).filter((o) => normalizeZoneKind(o) === 'hazard');
    ruleChips.push(`<span class="rule-chip ob">OB: House OB (+1)</span>`);
    obs.forEach((o) => ruleChips.push(`<span class="rule-chip ob">OB: ${esc(o.label || 'OB')} (+1)</span>`));
    hazards.forEach((hz) => ruleChips.push(`<span class="rule-chip hazard">Hazard: ${esc(hz.label || 'Hazard')} (+1, play as lies)</span>`));
    if (hole.mandos && hole.mandos.length) {
      ruleChips.push(`<span class="rule-chip mando">Mando ×${hole.mandos.length}</span>`);
    }
    (hole.dropZones || []).forEach((dz) => {
      const dm = pin ? dist(dz, pin) * METERS_PER_PX : 0;
      ruleChips.push(`<span class="rule-chip dz">${esc(dz.label || 'DZ')}${dm > 0 ? ` · ${fmtDist(dm)}` : ''}</span>`);
    });

    // Players scorecard rows
    const playersHtml = state.round.players
      .map((pl) => {
        const sc = pl.scores[hole.id];
        const isDnfHole = sc === 'DNF';
        const pen = (pl.penalties && pl.penalties[hole.id]) || { ob: 0, hazard: 0 };
        const st = computePlayerStats(pl);
        const relClass = st.holesCompleted ? (st.rel < 0 ? 'under' : st.rel > 0 ? 'over' : '') : '';
        const scClass = isDnfHole ? 'dnf' : typeof sc === 'number' ? (sc < hole.par ? 'birdie' : sc > hole.par ? 'bogey' : '') : '';

        const totalSummary = st.hasAnyInput
          ? `${st.holesCompleted ? `${fmtRelPar(st.rel)} (${st.strokes})` : '0'} · ${st.holesCompleted}/${st.totalHoles}H${st.dnfHoles ? ` · ${st.dnfHoles} DNF` : ''}`
          : 'Tap + to score';

        return `
          <div class="player-row">
            <div class="player-top">
              <div class="player-info">
                <input class="player-name" value="${esc(pl.name)}" data-player-name="${esc(pl.id)}" aria-label="Player name" />
                <span class="player-total ${relClass}">${totalSummary}</span>
              </div>
              <div class="stepper">
                <button class="step-btn" data-score-pid="${esc(pl.id)}" data-delta="-1" aria-label="Minus stroke">−</button>
                <span class="step-val ${scClass}">${isDnfHole ? 'DNF' : sc || '–'}</span>
                <button class="step-btn" data-score-pid="${esc(pl.id)}" data-delta="1" aria-label="Plus stroke">+</button>
              </div>
            </div>
            <div class="player-extras">
              <div class="pen-group">
                <button class="pen-btn ob-btn ${pen.ob ? 'has-pen' : ''}" data-pen-pid="${esc(pl.id)}" data-pen-kind="ob" title="Add +1 OB penalty stroke">
                  +OB${pen.ob ? ` (${pen.ob})` : ''}
                </button>
                <button class="pen-btn hz-btn ${pen.hazard ? 'has-pen' : ''}" data-pen-pid="${esc(pl.id)}" data-pen-kind="hazard" title="Add +1 Hazard penalty stroke (play from where disc lies)">
                  +Hazard${pen.hazard ? ` (${pen.hazard})` : ''}
                </button>
                <button class="pen-btn dnf-btn ${isDnfHole ? 'active' : ''}" data-dnf-hole-pid="${esc(pl.id)}" title="Mark Did Not Finish on this hole">
                  DNF
                </button>
              </div>
              ${
                state.round.players.length > 1
                  ? `<button class="item-del" data-del-player="${esc(pl.id)}" title="Remove player">✕</button>`
                  : ''
              }
            </div>
          </div>
        `;
      })
      .join('');

    const allDone = state.round.players.some((p) => computePlayerStats(p).isComplete);

    els.playPanel.innerHTML = `
      <div class="play-card">
        <div class="play-head">
          <div class="play-title-wrap">
            <div class="hole-badge">${hole.number}</div>
            <div style="min-width:0;">
              <div class="play-title">${esc(hole.name || `Hole ${hole.number}`)}</div>
              <div class="play-meta">Par ${hole.par} · ${fmtDist(lenM)}${pin ? ` · ${esc(pin.label)}` : ''}</div>
            </div>
          </div>
          <span class="diff-pill ${esc(hole.difficulty || 'medium')}">${esc(diffLabel)}</span>
        </div>
        ${hole.description ? `<p class="play-desc">${esc(hole.description)}</p>` : ''}
        <div class="rules-strip">${ruleChips.join('')}</div>
        <div class="play-nav">
          <button id="btn-play-prev" class="btn-soft" ${idx <= 0 ? 'disabled' : ''}>← Prev Hole</button>
          ${
            isLast
              ? `<button id="btn-play-finish-nav" class="btn-primary">Finish Round ✓</button>`
              : `<button id="btn-play-next" class="btn-primary">Next Hole →</button>`
          }
        </div>
      </div>

      <div class="scorecard">
        <div class="score-head">
          <span class="section-title">Scorecard</span>
          <div class="score-actions">
            <button id="btn-add-player" class="link-btn">+ Player</button>
            <button id="btn-reset-round" class="link-btn muted">Clear</button>
          </div>
        </div>
        ${playersHtml}
      </div>

      <div class="round-actions">
        <button id="btn-finish-round" class="btn-primary" style="padding: 9px 12px;">
          ${allDone ? 'Finish & Save Round ✓' : 'Finish Round'}
        </button>
        <button id="btn-dnf-round" class="btn-dnf-round" title="End round early and record as DNF">
          End (DNF)
        </button>
      </div>
    `;
  }

  function renderLeaderboard() {
    const rounds = state.leaderboard;
    const coursePar = state.course.holes.reduce((s, h) => s + (Number(h.par) || 3), 0);

    // Flatten individual finished player entries for the All-Time Best Rounds ranking
    const finishedEntries = [];
    const dnfEntries = [];
    const playerMap = new Map();

    rounds.forEach((r) => {
      (r.players || []).forEach((p) => {
        const key = (p.name || 'Player').trim().toLowerCase();
        if (!playerMap.has(key)) {
          playerMap.set(key, { name: p.name, bestRel: Infinity, bestStrokes: Infinity, totalRel: 0, finished: 0, dnf: 0, ob: 0, hz: 0 });
        }
        const rec = playerMap.get(key);
        rec.ob += p.penalties?.ob || 0;
        rec.hz += p.penalties?.hazard || 0;

        const entry = { round: r, player: p };
        if (p.status === 'finished') {
          finishedEntries.push(entry);
          rec.finished += 1;
          rec.totalRel += p.relPar;
          if (p.relPar < rec.bestRel || (p.relPar === rec.bestRel && p.strokes < rec.bestStrokes)) {
            rec.bestRel = p.relPar;
            rec.bestStrokes = p.strokes;
          }
        } else {
          dnfEntries.push(entry);
          rec.dnf += 1;
        }
      });
    });

    finishedEntries.sort((a, b) => a.player.relPar - b.player.relPar || a.player.strokes - b.player.strokes || b.round.date.localeCompare(a.round.date));

    const bestEntry = finishedEntries[0];
    const avgRel = finishedEntries.length
      ? finishedEntries.reduce((s, e) => s + e.player.relPar, 0) / finishedEntries.length
      : null;

    const statsHtml = `
      <div class="board-stats">
        <div class="board-stat">
          <div class="board-stat-label">Course Record</div>
          <div class="board-stat-val">${bestEntry ? fmtRelPar(bestEntry.player.relPar) : '—'}</div>
        </div>
        <div class="board-stat">
          <div class="board-stat-label">Finished Rounds</div>
          <div class="board-stat-val">${finishedEntries.length}</div>
        </div>
        <div class="board-stat">
          <div class="board-stat-label">Course Par</div>
          <div class="board-stat-val">${coursePar || '—'}</div>
        </div>
        <div class="board-stat">
          <div class="board-stat-label">Avg Score</div>
          <div class="board-stat-val">${avgRel != null ? fmtRelPar(Math.round(avgRel * 10) / 10) : '—'}</div>
        </div>
      </div>
    `;

    const pendingCnt = state.leaderboard.filter((r) => r.pendingSync).length;
    const hasCfg = !!getSupaCfg();
    const syncDotCls = !hasCfg ? '' : state.sync.status === 'synced' ? 'synced' : state.sync.status === 'syncing' ? 'syncing' : 'offline';
    const syncText = !hasCfg
      ? 'Local leaderboard (add Supabase keys in js/supabase-config.js to sync)'
      : state.sync.status === 'syncing'
      ? 'Syncing shared leaderboard...'
      : state.sync.status === 'synced'
      ? 'Shared Leaderboard · Synced'
      : `Offline${pendingCnt ? ` · ${pendingCnt} round${pendingCnt > 1 ? 's' : ''} queued` : ' · showing cached scores'}`;

    const syncBarHtml = `
      <div class="sync-bar">
        <span class="sync-status"><span class="sync-dot ${syncDotCls}"></span><span>${syncText}</span></span>
        ${hasCfg ? `<button id="btn-sync-now" class="btn-soft" style="padding:4px 10px;font-size:11.5px;">Sync</button>` : ''}
      </div>
    `;

    if (!rounds.length) {
      els.boardContent.innerHTML = `
        ${syncBarHtml}
        ${statsHtml}
        <div class="empty-state" style="padding: 34px 20px;">
          <h3>No finished rounds yet</h3>
          <p>Score a round in the <strong>Play</strong> tab and tap <strong>Finish Round</strong> to post scores to your course leaderboard.</p>
          <button id="btn-board-back" class="btn-primary" style="margin-top:6px;">Start Playing</button>
        </div>
      `;
      return;
    }

    // Player Records Table
    const playersSorted = Array.from(playerMap.values()).sort((a, b) => {
      if (a.finished && !b.finished) return -1;
      if (!a.finished && b.finished) return 1;
      return a.bestRel - b.bestRel;
    });

    const playerRowsHtml = playersSorted
      .map((pl) => {
        const avg = pl.finished ? fmtRelPar(Math.round((pl.totalRel / pl.finished) * 10) / 10) : '—';
        const best = pl.finished ? `${fmtRelPar(pl.bestRel)} (${pl.bestStrokes})` : '—';
        return `
          <tr>
            <td>${esc(pl.name)}</td>
            <td><strong>${best}</strong></td>
            <td>${avg}</td>
            <td>${pl.finished}</td>
            <td>${pl.dnf}</td>
            <td>${pl.ob} OB · ${pl.hz} HZ</td>
          </tr>
        `;
      })
      .join('');

    const renderEntryRow = (entry, rankIdx, isDnf) => {
      const { round: r, player: p } = entry;
      const rowKey = `${r.id}:${p.name}`;
      const isOpen = state.expandedRoundId === rowKey;
      const rankCls = isDnf ? 'rank-dnf' : rankIdx === 0 ? 'rank-1' : rankIdx === 1 ? 'rank-2' : rankIdx === 2 ? 'rank-3' : '';
      const penParts = [];
      if (p.penalties?.ob) penParts.push(`${p.penalties.ob} OB`);
      if (p.penalties?.hazard) penParts.push(`${p.penalties.hazard} HZ`);

      return `
        <div class="lb-row">
          <div class="lb-row-top" data-toggle-round="${esc(rowKey)}">
            <div class="rank-badge ${rankCls}">${isDnf ? 'DNF' : rankIdx + 1}</div>
            <div class="lb-main">
              <div class="lb-name">${esc(p.name)}</div>
              <div class="lb-sub">
                ${fmtDate(r.date)}${penParts.length ? ` · ${penParts.join(', ')}` : ''}${r.note ? ` · "${esc(r.note)}"` : ''}
              </div>
            </div>
            <div class="lb-score-col">
              ${
                isDnf
                  ? `<div class="lb-rel dnf">DNF</div><div class="lb-strokes">${p.holesCompleted}/${r.totalHoles} holes${p.holesCompleted ? ` · ${fmtRelPar(p.relPar)}` : ''}</div>`
                  : `<div class="lb-rel ${p.relPar < 0 ? 'under' : p.relPar > 0 ? 'over' : ''}">${fmtRelPar(p.relPar)}</div><div class="lb-strokes">${p.strokes} strokes</div>`
              }
            </div>
          </div>
          ${
            isOpen
              ? `
                <div class="lb-detail">
                  ${buildHoleByHoleTable(r)}
                  <div class="lb-detail-actions">
                    <button class="btn-soft" data-copy-round="${esc(r.id)}">Copy Summary</button>
                    <button class="btn-soft" style="color:var(--red);" data-del-round="${esc(r.id)}">Delete Round</button>
                  </div>
                </div>
              `
              : ''
          }
        </div>
      `;
    };

    els.boardContent.innerHTML = `
      ${syncBarHtml}
      ${statsHtml}

      <div class="board-section">
        <div class="board-sec-head">
          <span class="board-sec-title">Player Records</span>
        </div>
        <div class="grid-scroll">
          <table class="score-table">
            <thead>
              <tr><th>Player</th><th>Best</th><th>Avg</th><th>Finished</th><th>DNF</th><th>Penalties</th></tr>
            </thead>
            <tbody>${playerRowsHtml}</tbody>
          </table>
        </div>
      </div>

      <div class="board-section">
        <div class="board-sec-head">
          <span class="board-sec-title">All-Time Leaderboard</span>
          <span style="font-size:11.5px;color:var(--text-muted);">Tap a round for hole-by-hole scores</span>
        </div>
        ${
          finishedEntries.length
            ? finishedEntries.map((e, i) => renderEntryRow(e, i, false)).join('')
            : `<div style="font-size:12.5px;color:var(--text-muted);">No completed full rounds yet.</div>`
        }
      </div>

      ${
        dnfEntries.length
          ? `
            <div class="board-section">
              <div class="board-sec-head">
                <span class="board-sec-title">Did Not Finish (DNF)</span>
                <span style="font-size:11.5px;color:var(--text-muted);">${dnfEntries.length} ${dnfEntries.length === 1 ? 'entry' : 'entries'}</span>
              </div>
              ${dnfEntries.map((e, i) => renderEntryRow(e, i, true)).join('')}
            </div>
          `
          : ''
      }
    `;
  }

  /* ================= RENDER SVG MAP ================= */

  function drawPill(parent, x, y, text, borderColor, bg = 'rgba(20, 34, 26, 0.88)') {
    const sc = labelScaleFactor();
    const w = Math.max(36, text.length * 7.2 + 16);
    const h = 22;
    const g = svgEl(
      'g',
      {
        class: 'pill-lbl',
        'data-x': x.toFixed(1),
        'data-y': y.toFixed(1),
        transform: `translate(${x.toFixed(1)}, ${y.toFixed(1)}) scale(${sc.toFixed(3)})`,
        style: 'pointer-events:none;',
      },
      parent
    );
    svgEl('rect', { x: (-w / 2).toFixed(1), y: (-h / 2).toFixed(1), width: w.toFixed(1), height: h, rx: 6, fill: bg, stroke: borderColor, 'stroke-width': 1.4 }, g);
    const t = svgEl('text', { x: 0, y: 4.2, 'text-anchor': 'middle', fill: '#ffffff', 'font-size': 12, 'font-weight': 700, 'font-family': 'Inter, Segoe UI, sans-serif' }, g);
    t.textContent = text;
  }

  function drawZone(parent, ob) {
    if (!ob.points || ob.points.length < 3) return;
    const isHazard = normalizeZoneKind(ob) === 'hazard';
    const d = polyPath(ob.points);
    const stroke = isHazard ? '#d97706' : '#dc2626';
    const fill = isHazard ? 'url(#pat-hazard)' : 'url(#pat-ob)';
    const bg = isHazard ? 'rgba(146, 64, 14, 0.92)' : 'rgba(153, 27, 27, 0.9)';
    svgEl('path', { d, fill, stroke, 'stroke-width': 4.5, 'stroke-dasharray': '14 8', 'stroke-linejoin': 'round' }, parent);
    const c = polyCenter(ob.points);
    drawPill(parent, c.x, c.y, ob.label || (isHazard ? 'HAZARD' : 'OB'), stroke, bg);
  }

  function drawLine(parent, line, idx, dimmed) {
    if (!line.points || line.points.length < 2) return;
    const d = smoothPath(line.points);
    const isAlt = idx > 0;
    const color = isAlt ? '#f59e0b' : '#0284c7';
    const g = svgEl('g', { opacity: dimmed ? '0.5' : '1' }, parent);
    svgEl('path', { d, fill: 'none', stroke: '#ffffff', 'stroke-width': isAlt ? 10 : 12, 'stroke-linecap': 'round', opacity: 0.85 }, g);
    svgEl('path', { d, fill: 'none', stroke: color, 'stroke-width': isAlt ? 5.5 : 7, 'stroke-dasharray': isAlt ? '16 11' : null, 'stroke-linecap': 'round' }, g);

    (dimmed ? [0.55] : [0.38, 0.72]).forEach((f) => {
      const pt = pointAlongCurve(line.points, f);
      if (!pt) return;
      svgEl('polygon', { points: '12,0 -9,-8 -4,0 -9,8', fill: color, stroke: '#ffffff', 'stroke-width': 1.8, transform: `translate(${pt.x.toFixed(1)}, ${pt.y.toFixed(1)}) rotate(${pt.angle.toFixed(1)})` }, g);
    });

    if (!dimmed) {
      const mid = pointAlongCurve(line.points, isAlt ? 0.58 : 0.48);
      if (mid) {
        const lm = curveLengthPx(line.points) * METERS_PER_PX;
        drawPill(parent, mid.x, mid.y + (isAlt ? 22 : -22), `${line.label ? `${line.label} · ` : ''}${fmtDist(lm)}`, color);
      }
    }
  }

  function drawMando(parent, m) {
    const g = svgEl('g', { filter: 'url(#pin-shadow)' }, parent);
    const rad = deg2rad(m.restrictedAngle || 0);
    const rx = m.x + Math.cos(rad) * 135;
    const ry = m.y + Math.sin(rad) * 135;
    svgEl('line', { x1: m.x, y1: m.y, x2: rx, y2: ry, stroke: '#dc2626', 'stroke-width': 5, 'stroke-dasharray': '12 8', 'stroke-linecap': 'round' }, g);

    const ar = rad + Math.PI;
    const ax = m.x + Math.cos(ar) * 52;
    const ay = m.y + Math.sin(ar) * 52;
    svgEl('line', { x1: m.x, y1: m.y, x2: ax, y2: ay, stroke: '#16a34a', 'stroke-width': 5.5, 'stroke-linecap': 'round' }, g);
    svgEl('polygon', { points: '12,0 -8,-8 -4,0 -8,8', fill: '#16a34a', transform: `translate(${ax.toFixed(1)}, ${ay.toFixed(1)}) rotate(${((ar * 180) / Math.PI).toFixed(1)})` }, g);

    const pg = svgEl('g', { transform: `translate(${m.x.toFixed(1)}, ${m.y.toFixed(1)})` }, g);
    svgEl('circle', { r: 22, fill: '#ea580c', stroke: '#ffffff', 'stroke-width': 4 }, pg);
    const t = svgEl('text', { x: 0, y: 7, 'text-anchor': 'middle', fill: '#ffffff', 'font-size': 21, 'font-weight': 900 }, pg);
    t.textContent = 'M';
    drawPill(parent, m.x, m.y - 38, m.label || (m.direction === 'left' ? 'Mando Left' : 'Mando Right'), '#ea580c', 'rgba(154, 52, 18, 0.9)');
  }

  function drawDropZone(parent, dz, pin) {
    const g = svgEl('g', { transform: `translate(${dz.x.toFixed(1)}, ${dz.y.toFixed(1)})`, filter: 'url(#pin-shadow)' }, parent);
    svgEl('rect', { x: -26, y: -18, width: 52, height: 36, rx: 10, fill: '#f59e0b', stroke: '#ffffff', 'stroke-width': 3.5 }, g);
    const t = svgEl('text', { x: 0, y: 6.5, 'text-anchor': 'middle', fill: '#1c1917', 'font-size': 18, 'font-weight': 900 }, g);
    t.textContent = 'DZ';
    const dm = pin ? dist(dz, pin) * METERS_PER_PX : 0;
    drawPill(parent, dz.x, dz.y + 36, `${dz.label || 'Drop Zone'}${dm > 0 ? ` · ${fmtDist(dm)}` : ''}`, '#f59e0b', 'rgba(146, 64, 14, 0.92)');
  }

  function drawTeepad(parent, tee, num, dimmed) {
    if (!tee) return;
    const g = svgEl('g', { class: 'svg-clickable', transform: `translate(${tee.x.toFixed(1)}, ${tee.y.toFixed(1)})`, opacity: dimmed ? '0.65' : '1', filter: 'url(#pin-shadow)', 'data-select-hole-num': num }, parent);
    const rot = svgEl('g', { transform: `rotate(${(tee.angle || 0).toFixed(1)})` }, g);
    svgEl('rect', { x: -26, y: -15, width: 52, height: 30, rx: 8, fill: '#0f172a', stroke: '#38bdf8', 'stroke-width': 3.5 }, rot);
    svgEl('polyline', { points: '14,-7 23,0 14,7', fill: 'none', stroke: '#38bdf8', 'stroke-width': 3.5, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }, rot);
    svgEl('circle', { cx: 0, cy: 0, r: 12, fill: '#38bdf8' }, g);
    const t = svgEl('text', { x: 0, y: 6, 'text-anchor': 'middle', fill: '#082f49', 'font-size': 17, 'font-weight': 900 }, g);
    t.textContent = String(num);
  }

  function drawBasket(parent, basket, isActive) {
    const nums = holesUsingBasket(basket.id).map((h) => h.number);
    const badgeText = nums.length ? nums.join(',') : basket.label;
    if (isActive) {
      svgEl('circle', { cx: basket.x, cy: basket.y, r: (10 / METERS_PER_PX).toFixed(1), fill: 'rgba(30, 107, 72, 0.08)', stroke: 'rgba(30, 107, 72, 0.65)', 'stroke-width': 2.5, 'stroke-dasharray': '10 7' }, parent);
    }
    const g = svgEl('g', { transform: `translate(${basket.x.toFixed(1)}, ${basket.y.toFixed(1)})`, opacity: isActive ? '1' : '0.78', filter: 'url(#pin-shadow)' }, parent);
    svgEl('circle', { r: isActive ? 26 : 22, fill: '#1e6b48', stroke: '#ffffff', 'stroke-width': 4 }, g);
    svgEl('path', {
      d: isActive
        ? 'M-11,-9 H11 M-9,-9 L-6,2 H6 L9,-9 M0,-9 V13 M-7,2 H7 L5.5,7.5 H-5.5 Z M-5.5,13 H5.5'
        : 'M-9,-7 H9 M-7,-7 L-4.5,1.5 H4.5 L7,-7 M0,-7 V10 M-5.5,1.5 H5.5 L4.5,6 H-4.5 Z M-4.5,10 H4.5',
      fill: 'none',
      stroke: '#ffffff',
      'stroke-width': isActive ? 2.8 : 2.4,
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
    }, g);
    const bw = Math.max(26, badgeText.length * 10 + 12);
    svgEl('rect', { x: 10, y: -33, width: bw, height: 24, rx: 12, fill: nums.length > 1 ? '#0284c7' : '#0f172a', stroke: '#ffffff', 'stroke-width': 2.5 }, g);
    const t = svgEl('text', { x: 10 + bw / 2, y: -16, 'text-anchor': 'middle', fill: '#ffffff', 'font-size': 14, 'font-weight': 800 }, g);
    t.textContent = badgeText;
    if (isActive && nums.length > 1) {
      drawPill(parent, basket.x, basket.y + 42, `${basket.label} · Shared (Holes ${nums.join(', ')})`, '#1e6b48', 'rgba(20, 56, 38, 0.9)');
    }
  }

  function renderMap() {
    clearEl(els.layerOther);
    clearEl(els.layerOB);
    clearEl(els.layerLines);
    clearEl(els.layerMandos);
    clearEl(els.layerDropzones);
    clearEl(els.layerMarkers);

    const hole = activeHole();
    const activePin = getHoleBasket(hole);

    if (state.showAll) {
      state.course.holes.forEach((h) => {
        if (hole && h.id === hole.id) return;
        const hPin = getHoleBasket(h);
        if (h.lines && h.lines[0]) drawLine(els.layerOther, h.lines[0], 0, true);
        else if (h.teepad && hPin) {
          svgEl('line', { x1: h.teepad.x, y1: h.teepad.y, x2: hPin.x, y2: hPin.y, stroke: '#0284c7', 'stroke-width': 5, 'stroke-dasharray': '10 10', opacity: 0.5 }, els.layerOther);
        }
        drawTeepad(els.layerOther, h.teepad, h.number, true);
      });
    }

    BAKED_OB.forEach((ob) => drawZone(els.layerOB, ob));

    if (hole) {
      (hole.obAreas || []).forEach((ob) => drawZone(els.layerOB, ob));
      (hole.lines || []).forEach((l, i) => drawLine(els.layerLines, l, i, false));
      (hole.mandos || []).forEach((m) => drawMando(els.layerMandos, m));
      (hole.dropZones || []).forEach((dz) => drawDropZone(els.layerDropzones, dz, activePin));
      drawTeepad(els.layerMarkers, hole.teepad, hole.number, false);
    }

    state.course.baskets.forEach((b) => {
      const isAct = activePin && b.id === activePin.id;
      if (!isAct && !state.showAll) return;
      drawBasket(isAct ? els.layerMarkers : els.layerOther, b, isAct);
    });

    renderGps();
  }

  function renderAll() {
    renderTopbar();
    renderPlayPanel();
    renderMap();
    if (state.tab === 'board') renderLeaderboard();
    updateScaleBar();
  }

  /* ================= POINTER / PINCH & UI EVENTS ================= */

  function onPointerDown(e) {
    if (e.target.closest('.zoom-hud, .scale-hud, .gps-pill')) return;
    state.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (state.pointers.size === 2) {
      const [p1, p2] = Array.from(state.pointers.values());
      state.drag = null;
      state.pinch = {
        dist: Math.hypot(p2.x - p1.x, p2.y - p1.y),
        midX: (p1.x + p2.x) / 2,
        midY: (p1.y + p2.y) / 2,
        origScale: state.view.scale,
        origX: state.view.x,
        origY: state.view.y,
      };
      return;
    }

    const hitHole = e.target.closest('[data-select-hole-num]');
    if (hitHole) {
      const target = state.course.holes.find((h) => String(h.number) === hitHole.dataset.selectHoleNum);
      if (target && target.id !== state.selectedHoleId) {
        state.selectedHoleId = target.id;
        renderAll();
        frameHole(target);
        return;
      }
    }

    if (e.button !== 0 && e.button !== 1) return;
    state.drag = { sx: e.clientX, sy: e.clientY, ox: state.view.x, oy: state.view.y };
    els.mapViewport.classList.add('mode-panning');
  }

  function onPointerMove(e) {
    if (state.pointers.has(e.pointerId)) {
      state.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    }
    if (state.pinch && state.pointers.size >= 2) {
      const [p1, p2] = Array.from(state.pointers.values());
      const curDist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
      const curMidX = (p1.x + p2.x) / 2;
      const curMidY = (p1.y + p2.y) / 2;
      const r = els.mapViewport.getBoundingClientRect();
      const factor = state.pinch.dist > 4 ? curDist / state.pinch.dist : 1;
      const nextScale = clamp(state.pinch.origScale * factor, 0.14, 2.4);
      const ratio = nextScale / state.pinch.origScale;
      state.view.scale = nextScale;
      state.view.x = (curMidX - r.left) - ((state.pinch.midX - r.left) - state.pinch.origX) * ratio;
      state.view.y = (curMidY - r.top) - ((state.pinch.midY - r.top) - state.pinch.origY) * ratio;
      applyView();
      return;
    }
    if (!state.drag) return;
    state.view.x = state.drag.ox + (e.clientX - state.drag.sx);
    state.view.y = state.drag.oy + (e.clientY - state.drag.sy);
    applyView();
  }

  function onPointerUp(e) {
    state.pointers.delete(e.pointerId);
    if (state.pointers.size < 2) state.pinch = null;
    state.drag = null;
    els.mapViewport.classList.remove('mode-panning');
  }

  function bindEvents() {
    els.btnTabPlay.addEventListener('click', () => setTab('play'));
    els.btnTabBoard.addEventListener('click', () => setTab('board'));

    els.btnUnit.addEventListener('click', () => {
      state.unit = state.unit === 'm' ? 'ft' : 'm';
      try { localStorage.setItem(UNIT_KEY, state.unit); } catch {}
      renderAll();
    });

    els.btnInstall.addEventListener('click', async () => {
      if (state.deferredInstallPrompt) {
        try {
          await state.deferredInstallPrompt.prompt();
          const choice = await state.deferredInstallPrompt.userChoice;
          if (choice && choice.outcome === 'accepted') {
            state.deferredInstallPrompt = null;
            updateInstallButton();
          }
          return;
        } catch {}
      }
      showInstallGuide();
    });
    els.btnCloseInstall.addEventListener('click', () => els.installModal.classList.add('hidden'));
    els.installModal.addEventListener('click', (e) => { if (e.target === els.installModal) els.installModal.classList.add('hidden'); });

    els.chkShowAll.addEventListener('change', (e) => {
      state.showAll = e.target.checked;
      renderMap();
    });

    els.holePills.addEventListener('click', (e) => {
      const btn = e.target.closest('.hole-pill');
      if (!btn) return;
      state.selectedHoleId = btn.dataset.hole;
      renderAll();
      frameHole(activeHole());
    });

    // Play panel & scorecard controls
    els.playPanel.addEventListener('click', (e) => {
      const hole = activeHole();
      if (!hole) return;
      const idx = state.course.holes.findIndex((h) => h.id === hole.id);

      if (e.target.closest('#btn-play-prev') && idx > 0) {
        state.selectedHoleId = state.course.holes[idx - 1].id;
        renderAll();
        frameHole(activeHole());
        return;
      }
      if (e.target.closest('#btn-play-next') && idx < state.course.holes.length - 1) {
        state.selectedHoleId = state.course.holes[idx + 1].id;
        renderAll();
        frameHole(activeHole());
        return;
      }
      if (e.target.closest('#btn-play-finish-nav') || e.target.closest('#btn-finish-round')) {
        openFinishModal(false);
        return;
      }
      if (e.target.closest('#btn-dnf-round')) {
        openFinishModal(true);
        return;
      }

      const stepBtn = e.target.closest('[data-score-pid]');
      if (stepBtn) {
        const pl = state.round.players.find((p) => p.id === stepBtn.dataset.scorePid);
        if (pl) {
          const delta = Number(stepBtn.dataset.delta);
          const cur = pl.scores[hole.id];
          if (cur === 'DNF' || !cur) {
            pl.scores[hole.id] = delta > 0 ? Number(hole.par) || 3 : Math.max(1, (Number(hole.par) || 3) - 1);
          } else {
            pl.scores[hole.id] = clamp(cur + delta, 1, 15);
          }
          saveRound();
          renderPlayPanel();
        }
        return;
      }

      const penBtn = e.target.closest('[data-pen-pid]');
      if (penBtn) {
        const pl = state.round.players.find((p) => p.id === penBtn.dataset.penPid);
        const kind = penBtn.dataset.penKind; // 'ob' | 'hazard'
        if (pl) {
          if (!pl.penalties) pl.penalties = {};
          if (!pl.penalties[hole.id]) pl.penalties[hole.id] = { ob: 0, hazard: 0 };
          pl.penalties[hole.id][kind] = (pl.penalties[hole.id][kind] || 0) + 1;
          // Also add +1 stroke (starting from Par + 1 if hole wasn't scored yet)
          const cur = pl.scores[hole.id];
          if (cur === 'DNF' || !cur) {
            pl.scores[hole.id] = (Number(hole.par) || 3) + 1;
          } else {
            pl.scores[hole.id] = clamp(cur + 1, 1, 15);
          }
          saveRound();
          renderPlayPanel();
          toast(kind === 'hazard' ? '+1 Hazard stroke (play from where disc lies)' : '+1 OB penalty stroke');
        }
        return;
      }

      const dnfBtn = e.target.closest('[data-dnf-hole-pid]');
      if (dnfBtn) {
        const pl = state.round.players.find((p) => p.id === dnfBtn.dataset.dnfHolePid);
        if (pl) {
          if (pl.scores[hole.id] === 'DNF') {
            delete pl.scores[hole.id];
          } else {
            pl.scores[hole.id] = 'DNF';
          }
          saveRound();
          renderPlayPanel();
        }
        return;
      }

      const delP = e.target.closest('[data-del-player]');
      if (delP && state.round.players.length > 1) {
        state.round.players = state.round.players.filter((p) => p.id !== delP.dataset.delPlayer);
        saveRound();
        renderPlayPanel();
        return;
      }

      if (e.target.closest('#btn-add-player')) {
        const n = state.round.players.length + 1;
        state.round.players.push({ id: uid('p'), name: `Player ${n}`, scores: {}, penalties: {} });
        saveRound();
        renderPlayPanel();
        return;
      }

      if (e.target.closest('#btn-reset-round')) {
        state.round.players.forEach((p) => { p.scores = {}; p.penalties = {}; });
        saveRound();
        renderPlayPanel();
        toast('Scorecard cleared');
      }
    });

    els.playPanel.addEventListener('input', (e) => {
      if (e.target.dataset.playerName) {
        const pl = state.round.players.find((p) => p.id === e.target.dataset.playerName);
        if (pl) { pl.name = e.target.value; saveRound(); }
      }
    });

    // Finish Modal events
    els.btnCloseFinish.addEventListener('click', () => els.finishModal.classList.add('hidden'));
    els.finishModal.addEventListener('click', (e) => { if (e.target === els.finishModal) els.finishModal.classList.add('hidden'); });
    els.finishModalBody.addEventListener('click', (e) => {
      const tog = e.target.closest('[data-toggle-finish-dnf]');
      if (tog && state.finishDraft) {
        const pid = tog.dataset.toggleFinishDnf;
        const p = state.round.players.find((x) => x.id === pid);
        if (p && !computePlayerStats(p).isComplete) {
          toast('Incomplete rounds are recorded as DNF');
          return;
        }
        state.finishDraft.dnfMap[pid] = !state.finishDraft.dnfMap[pid];
        renderFinishModal();
        return;
      }
      if (e.target.closest('#btn-cancel-finish')) {
        els.finishModal.classList.add('hidden');
        return;
      }
      if (e.target.closest('#btn-confirm-finish')) {
        commitFinishedRound();
      }
    });
    els.finishModalBody.addEventListener('input', (e) => {
      if (e.target.id === 'inp-round-note' && state.finishDraft) {
        state.finishDraft.note = e.target.value;
      }
    });

    // Summary Modal events
    els.btnCloseSummary.addEventListener('click', () => els.summaryModal.classList.add('hidden'));
    els.summaryModal.addEventListener('click', (e) => { if (e.target === els.summaryModal) els.summaryModal.classList.add('hidden'); });
    els.summaryModalBody.addEventListener('click', async (e) => {
      if (e.target.closest('#btn-go-board')) {
        els.summaryModal.classList.add('hidden');
        setTab('board');
        return;
      }
      if (e.target.closest('#btn-copy-summary')) {
        const rid = els.summaryModal.dataset.roundId;
        const r = state.leaderboard.find((x) => x.id === rid);
        if (r) {
          const txt = buildRoundTextSummary(r);
          try {
            if (navigator.share) await navigator.share({ title: r.courseName, text: txt });
            else if (navigator.clipboard) { await navigator.clipboard.writeText(txt); toast('Round summary copied!'); }
          } catch {}
        }
      }
    });

    // Leaderboard events
    els.boardContent.addEventListener('click', async (e) => {
      if (e.target.closest('#btn-board-back')) { setTab('play'); return; }
      if (e.target.closest('#btn-sync-now')) { syncLeaderboard(true); return; }
      const tog = e.target.closest('[data-toggle-round]');
      if (tog) {
        const key = tog.dataset.toggleRound;
        state.expandedRoundId = state.expandedRoundId === key ? null : key;
        renderLeaderboard();
        return;
      }
      const copyBtn = e.target.closest('[data-copy-round]');
      if (copyBtn) {
        const r = state.leaderboard.find((x) => x.id === copyBtn.dataset.copyRound);
        if (r) {
          const txt = buildRoundTextSummary(r);
          try {
            if (navigator.share) await navigator.share({ title: r.courseName, text: txt });
            else if (navigator.clipboard) { await navigator.clipboard.writeText(txt); toast('Copied round summary!'); }
          } catch {}
        }
        return;
      }
      const delBtn = e.target.closest('[data-del-round]');
      if (delBtn) {
        const rid = delBtn.dataset.delRound;
        state.leaderboard = state.leaderboard.filter((x) => x.id !== rid);
        saveLeaderboard();
        renderLeaderboard();
        deleteRoundFromCloud(rid);
        toast('Removed round from leaderboard');
      }
    });

    window.addEventListener('online', () => {
      if (getSupaCfg()) syncLeaderboard(false);
    });

    // Map HUD & Pointer events
    els.btnGps.addEventListener('click', toggleGps);
    els.btnZoomIn.addEventListener('click', () => {
      const r = els.mapViewport.getBoundingClientRect();
      zoomAt(r.left + r.width / 2, r.top + r.height / 2, 1.25);
    });
    els.btnZoomOut.addEventListener('click', () => {
      const r = els.mapViewport.getBoundingClientRect();
      zoomAt(r.left + r.width / 2, r.top + r.height / 2, 0.8);
    });
    els.btnFrameHole.addEventListener('click', () => frameHole(activeHole()));
    els.btnResetView.addEventListener('click', fitMap);

    els.mapViewport.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
    els.mapViewport.addEventListener('wheel', (e) => {
      e.preventDefault();
      zoomAt(e.clientX, e.clientY, e.deltaY < 0 ? 1.14 : 1 / 1.14);
    }, { passive: false });
    window.addEventListener('resize', updateScaleBar);
  }

  function registerServiceWorker() {
    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
      navigator.serviceWorker.register('./sw.js', { scope: './' }).catch(() => {});
    }
  }

  async function init() {
    Object.assign(els, {
      courseTitle: $('course-title'),
      courseSummary: $('course-summary'),
      btnTabPlay: $('btn-tab-play'),
      btnTabBoard: $('btn-tab-board'),
      btnUnit: $('btn-unit'),
      btnInstall: $('btn-install'),
      viewPlay: $('view-play'),
      viewBoard: $('view-board'),
      boardContent: $('board-content'),
      chkShowAll: $('chk-show-all'),
      holePills: $('hole-pills'),
      playPanel: $('play-panel'),
      mapViewport: $('map-viewport'),
      mapStage: $('map-stage'),
      mapImg: $('map-img'),
      mapSvg: $('map-svg'),
      layerOther: $('layer-other-holes'),
      layerOB: $('layer-ob'),
      layerLines: $('layer-lines'),
      layerMandos: $('layer-mandos'),
      layerDropzones: $('layer-dropzones'),
      layerMarkers: $('layer-markers'),
      layerGps: $('layer-gps'),
      gpsPill: $('gps-pill'),
      scaleLabel: $('scale-label'),
      scaleBar: $('scale-bar'),
      btnGps: $('btn-gps'),
      btnZoomIn: $('btn-zoom-in'),
      btnZoomOut: $('btn-zoom-out'),
      btnFrameHole: $('btn-frame-hole'),
      btnResetView: $('btn-reset-view'),
      finishModal: $('finish-modal'),
      finishModalBody: $('finish-modal-body'),
      btnCloseFinish: $('btn-close-finish'),
      summaryModal: $('summary-modal'),
      summaryModalTitle: $('summary-modal-title'),
      summaryModalBody: $('summary-modal-body'),
      btnCloseSummary: $('btn-close-summary'),
      installModal: $('install-modal'),
      installSteps: $('install-steps'),
      btnCloseInstall: $('btn-close-install'),
      toast: $('toast'),
    });

    els.mapStage.style.width = `${MAP_W}px`;
    els.mapStage.style.height = `${MAP_H}px`;
    els.mapImg.width = MAP_W;
    els.mapImg.height = MAP_H;
    els.mapSvg.setAttribute('viewBox', `0 0 ${MAP_W} ${MAP_H}`);
    els.mapSvg.setAttribute('width', String(MAP_W));
    els.mapSvg.setAttribute('height', String(MAP_H));

    loadStorage();
    bindEvents();
    updateInstallButton();
    await loadCourse();
    renderAll();
    registerServiceWorker();
    syncLeaderboard(false);

    requestAnimationFrame(() => frameHole(activeHole()));
  }

  document.addEventListener('DOMContentLoaded', init);
})();
