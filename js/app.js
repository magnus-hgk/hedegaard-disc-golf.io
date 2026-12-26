/* Hede Disc Golf — Mobile-Ready PWA Course Planner & Scorecard */
(function () {
  'use strict';

  const STORAGE_KEY = 'hede_disc_golf_simple_v2';
  const ROUND_KEY = 'hede_disc_golf_round_v1';
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const CURRENT_MAP_VERSION = 2;
  const MAP_W = 2160;
  const MAP_H = 2880;
  const METERS_PER_PX = 0.1865;
  const M_TO_FT = 3.28084;

  // Affine mapping from v1 (1728x2304) coordinates -> v2 (2160x2880) expanded map
  const V1_TO_V2 = { scale: 0.838, tx: 28, ty: 16 };

  // GPS anchor triangulated from Danish address data (Hedehusvej 3, As Hedegård 1, Pærgårdkolonien 2)
  const GPS_ANCHOR = {
    x0: 1475,
    y0: 740,
    lat0: 55.77497,
    lon0: 10.01099,
    pxPerDegLat: 111320 / METERS_PER_PX,
    pxPerDegLon: (111320 * Math.cos((55.7745 * Math.PI) / 180)) / METERS_PER_PX,
  };

  const DIFFS = [
    { id: 'easy', label: 'Easy' },
    { id: 'medium', label: 'Medium' },
    { id: 'hard', label: 'Hard' },
    { id: 'pro', label: 'Pro' },
  ];

  // Permanent course-wide OB baked in for every hole (house & patio)
  const BAKED_OB = [
    {
      id: 'baked-house-ob',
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

  function isDuplicateBakedHouseOB(ob) {
    if (!ob || !Array.isArray(ob.points) || ob.points.length < 5) return false;
    const xs = ob.points.map((p) => p.x);
    const ys = ob.points.map((p) => p.y);
    return Math.min(...xs) >= 945 && Math.max(...xs) <= 1140 && Math.min(...ys) >= 780 && Math.max(...ys) <= 970;
  }

  const state = {
    course: {
      mapVersion: CURRENT_MAP_VERSION,
      name: 'Hede Disc Golf',
      unit: 'm',
      baskets: [],
      holes: [],
    },
    round: {
      players: [
        { id: 'p1', name: 'Player 1', scores: {} },
        { id: 'p2', name: 'Player 2', scores: {} },
      ],
    },
    mode: 'edit', // 'edit' | 'play'
    selectedHoleId: null,
    showAll: true,
    tool: 'move',
    draft: null,
    hoverBasketId: null,
    view: { x: 0, y: 0, scale: 0.32 },
    drag: null,
    pointers: new Map(), // Multi-touch pinch-zoom tracking
    pinch: null,
    spaceDown: false,
    gps: {
      active: false,
      watchId: null,
      pos: null, // { x, y, accM, lat, lon, onMap }
    },
    deferredInstallPrompt: null,
    history: [],
    historyIdx: -1,
  };

  const els = {};
  const $ = (id) => document.getElementById(id);

  /* ================= GEOMETRY & FORMATTING ================= */

  const dist = (a, b) => Math.hypot(b.x - a.x, b.y - a.y);
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const angleDeg = (a, b) => (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
  const deg2rad = (d) => (d * Math.PI) / 180;
  const uid = (p) => `${p}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

  function normalizeAngle(deg) {
    let a = Math.round(deg);
    while (a > 180) a -= 360;
    while (a < -180) a += 360;
    return a;
  }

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

  function smoothPath(pts) {
    if (!pts || !pts.length) return '';
    if (pts.length === 1) return `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
    if (pts.length === 2) {
      return `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)} L ${pts[1].x.toFixed(1)} ${pts[1].y.toFixed(1)}`;
    }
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

  function polyPath(pts, closed) {
    if (!pts || !pts.length) return '';
    const d = pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ');
    return closed && pts.length >= 3 ? `${d} Z` : d;
  }

  function polyCenter(pts) {
    return {
      x: pts.reduce((s, p) => s + p.x, 0) / pts.length,
      y: pts.reduce((s, p) => s + p.y, 0) / pts.length,
    };
  }

  function fmtDist(meters, unit = state.course.unit) {
    if (!meters || meters <= 0) return '—';
    return unit === 'ft' ? `${Math.round(meters * M_TO_FT)} ft` : `${Math.round(meters)} m`;
  }

  function gpsToMap(lat, lon) {
    const x = GPS_ANCHOR.x0 + (lon - GPS_ANCHOR.lon0) * GPS_ANCHOR.pxPerDegLon;
    const y = GPS_ANCHOR.y0 - (lat - GPS_ANCHOR.lat0) * GPS_ANCHOR.pxPerDegLat;
    const onMap = x >= -80 && x <= MAP_W + 80 && y >= -80 && y <= MAP_H + 80;
    return { x, y, onMap };
  }

  /* ================= SHARED BASKETS & MIGRATION ================= */

  function mapV1Pt(p) {
    if (!p || typeof p.x !== 'number' || typeof p.y !== 'number') return;
    p.x = Math.round(p.x * V1_TO_V2.scale + V1_TO_V2.tx);
    p.y = Math.round(p.y * V1_TO_V2.scale + V1_TO_V2.ty);
  }

  function migrateCourse(course) {
    if (!Array.isArray(course.baskets)) course.baskets = [];
    if (!Array.isArray(course.holes)) course.holes = [];
    course.holes.forEach((h) => {
      if (h.basket && !h.basketId) {
        const existing = course.baskets.find((b) => dist(b, h.basket) < 10);
        if (existing) {
          h.basketId = existing.id;
        } else {
          const b = { id: uid('bsk'), label: `B${course.baskets.length + 1}`, x: Math.round(h.basket.x), y: Math.round(h.basket.y) };
          course.baskets.push(b);
          h.basketId = b.id;
        }
        delete h.basket;
      }
      if (!Array.isArray(h.lines)) h.lines = [];
      if (!Array.isArray(h.mandos)) h.mandos = [];
      if (!Array.isArray(h.obAreas)) h.obAreas = [];
      if (!Array.isArray(h.dropZones)) h.dropZones = [];
    });

    if ((course.mapVersion || 1) < CURRENT_MAP_VERSION) {
      course.baskets.forEach(mapV1Pt);
      course.holes.forEach((h) => {
        if (h.teepad) mapV1Pt(h.teepad);
        h.lines.forEach((l) => (l.points || []).forEach(mapV1Pt));
        h.mandos.forEach(mapV1Pt);
        h.obAreas.forEach((ob) => (ob.points || []).forEach(mapV1Pt));
        h.dropZones.forEach(mapV1Pt);
      });
      course.mapVersion = CURRENT_MAP_VERSION;
    }

    course.holes.forEach((h) => {
      h.obAreas = h.obAreas.filter((ob) => !isDuplicateBakedHouseOB(ob));
    });
    return course;
  }

  const getBasketById = (id) => (id ? state.course.baskets.find((b) => b.id === id) || null : null);
  const getHoleBasket = (hole) => (hole ? getBasketById(hole.basketId) : null);
  const holesUsingBasket = (bid) => state.course.holes.filter((h) => h.basketId === bid);

  function findBasketNear(pt, radius = 64) {
    let best = null;
    let bestD = radius;
    state.course.baskets.forEach((b) => {
      const d = dist(pt, b);
      if (d < bestD) {
        bestD = d;
        best = b;
      }
    });
    return best;
  }

  function nextBasketLabel() {
    const used = new Set(state.course.baskets.map((b) => b.label));
    let n = 1;
    while (used.has(`B${n}`)) n += 1;
    return `B${n}`;
  }

  function cleanupUnusedBaskets() {
    state.course.baskets = state.course.baskets.filter((b) => state.course.holes.some((h) => h.basketId === b.id));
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

  /* ================= SHARE LINK ENCODING ================= */

  function bytesToBase64Url(bytes) {
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function base64UrlToBytes(str) {
    const pad = str.length % 4 === 0 ? '' : '='.repeat(4 - (str.length % 4));
    const bin = atob(str.replace(/-/g, '+').replace(/_/g, '/') + pad);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  async function encodeCourseToHash(course) {
    const jsonBytes = new TextEncoder().encode(JSON.stringify(course));
    if (typeof CompressionStream !== 'undefined') {
      const cs = new CompressionStream('gzip');
      const writer = cs.writable.getWriter();
      writer.write(jsonBytes);
      writer.close();
      const buf = await new Response(cs.readable).arrayBuffer();
      return 'z_' + bytesToBase64Url(new Uint8Array(buf));
    }
    return 'u_' + bytesToBase64Url(jsonBytes);
  }

  async function decodeCourseFromHash(payload) {
    if (payload.startsWith('z_') && typeof DecompressionStream !== 'undefined') {
      const bytes = base64UrlToBytes(payload.slice(2));
      const ds = new DecompressionStream('gzip');
      const writer = ds.writable.getWriter();
      writer.write(bytes);
      writer.close();
      const text = await new Response(ds.readable).text();
      return JSON.parse(text);
    }
    const raw = payload.startsWith('u_') ? payload.slice(2) : payload;
    return JSON.parse(new TextDecoder().decode(base64UrlToBytes(raw)));
  }

  async function shareCourseLink() {
    if (!state.course.holes.length) {
      toast('Add at least 1 hole before sharing');
      return;
    }
    try {
      const hashData = await encodeCourseToHash(state.course);
      const base = location.href.split('#')[0];
      const url = `${base}#c=${hashData}`;
      if (navigator.share) {
        await navigator.share({
          title: state.course.name || 'Hede Disc Golf',
          text: `${state.course.name} (${state.course.holes.length} holes)`,
          url,
        });
        return;
      }
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(url);
        toast('Share link copied — send it to your friend!');
      } else {
        prompt('Copy this course link to share:', url);
      }
    } catch (e) {
      if (e && e.name !== 'AbortError') toast('Could not create share link');
    }
  }

  /* ================= STATE, STORAGE & ROUND ================= */

  let toastTimer = null;
  function toast(msg) {
    els.toast.textContent = msg;
    els.toast.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => els.toast.classList.add('hidden'), 2600);
  }

  function activeHole() {
    if (!state.course.holes.length) return null;
    let h = state.course.holes.find((x) => x.id === state.selectedHoleId);
    if (!h) {
      h = state.course.holes[0];
      state.selectedHoleId = h.id;
    }
    return h;
  }

  function ensureHole() {
    let h = activeHole();
    if (!h) h = createHole(false);
    return h;
  }

  function saveLocal() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state.course));
    } catch (e) {}
  }

  function saveRound() {
    try {
      localStorage.setItem(ROUND_KEY, JSON.stringify(state.round));
    } catch (e) {}
  }

  function loadRound() {
    try {
      const raw = localStorage.getItem(ROUND_KEY);
      if (raw) {
        const r = JSON.parse(raw);
        if (r && Array.isArray(r.players) && r.players.length) state.round = r;
      }
    } catch (e) {}
  }

  function pushHistory() {
    const snap = JSON.stringify(state.course);
    if (state.historyIdx >= 0 && state.history[state.historyIdx] === snap) return;
    state.history = state.history.slice(0, state.historyIdx + 1);
    state.history.push(snap);
    if (state.history.length > 40) state.history.shift();
    state.historyIdx = state.history.length - 1;
    els.btnUndo.disabled = state.historyIdx <= 0;
    saveLocal();
  }

  function undo() {
    if (state.historyIdx <= 0) return;
    state.historyIdx -= 1;
    state.course = migrateCourse(JSON.parse(state.history[state.historyIdx]));
    state.draft = null;
    if (state.course.holes.length && !state.course.holes.some((h) => h.id === state.selectedHoleId)) {
      state.selectedHoleId = state.course.holes[0].id;
    } else if (!state.course.holes.length) {
      state.selectedHoleId = null;
    }
    els.btnUndo.disabled = state.historyIdx <= 0;
    saveLocal();
    renderAll();
    toast('Undid last action');
  }

  async function loadInitialData() {
    loadRound();

    // 1. Check for shared course link (#c=...)
    if (location.hash && location.hash.startsWith('#c=')) {
      try {
        const shared = await decodeCourseFromHash(location.hash.slice(3));
        if (shared && Array.isArray(shared.holes)) {
          state.course = migrateCourse(shared);
          renumberHoles();
          state.selectedHoleId = state.course.holes[0]?.id || null;
          history.replaceState(null, '', location.pathname + location.search);
          pushHistory();
          toast(`Loaded shared course (${state.course.holes.length} holes)`);
          return;
        }
      } catch (e) {}
    }

    // 2. Load from browser localStorage
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.holes)) {
          state.course = migrateCourse(parsed);
          state.selectedHoleId = state.course.holes[0]?.id || null;
          pushHistory();
          return;
        }
      }
    } catch (e) {}

    // 3. When hosted via HTTP/HTTPS and no local save yet, load default autosave.json so friends see the course right away!
    if (location.protocol === 'http:' || location.protocol === 'https:') {
      try {
        const res = await fetch('./autosave.json', { cache: 'no-cache' });
        if (res.ok) {
          const data = await res.json();
          if (data && Array.isArray(data.holes) && data.holes.length) {
            state.course = migrateCourse(data);
            renumberHoles();
            state.selectedHoleId = state.course.holes[0]?.id || null;
            pushHistory();
            return;
          }
        }
      } catch (e) {}
    }

    pushHistory();
  }

  function renumberHoles() {
    state.course.holes.forEach((h, i) => {
      h.number = i + 1;
    });
  }

  function createHole(switchToTeepad = true) {
    const num = state.course.holes.length + 1;
    const h = {
      id: uid('hole'),
      number: num,
      name: `Hole ${num}`,
      par: 3,
      difficulty: 'medium',
      description: '',
      teepad: null,
      basketId: null,
      lines: [],
      mandos: [],
      obAreas: [],
      dropZones: [],
    };
    state.course.holes.push(h);
    state.selectedHoleId = h.id;
    pushHistory();
    if (switchToTeepad) setTool('teepad');
    renderAll();
    return h;
  }

  function deleteHole(id) {
    const idx = state.course.holes.findIndex((h) => h.id === id);
    if (idx < 0) return;
    state.course.holes.splice(idx, 1);
    cleanupUnusedBaskets();
    renumberHoles();
    state.selectedHoleId = state.course.holes[Math.max(0, idx - 1)]?.id || null;
    state.draft = null;
    pushHistory();
    renderAll();
    toast('Hole deleted');
  }

  /* ================= PAN, ZOOM & FRAME HOLE ================= */

  function applyView() {
    els.mapStage.style.transform = `translate(${state.view.x}px, ${state.view.y}px) scale(${state.view.scale})`;
    updateScaleBar();
    updateLabelScales();
  }

  function clientToMap(cx, cy) {
    const r = els.mapViewport.getBoundingClientRect();
    return {
      x: (cx - r.left - state.view.x) / state.view.scale,
      y: (cy - r.top - state.view.y) / state.view.scale,
    };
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
    const padX = 18;
    const padTop = state.mode === 'edit' ? 60 : 18;
    const padBot = 46;
    const aw = Math.max(100, r.width - padX * 2);
    const ah = Math.max(100, r.height - padTop - padBot);
    const s = clamp(Math.min(aw / MAP_W, ah / MAP_H), 0.14, 1.5);
    state.view.scale = s;
    state.view.x = (r.width - MAP_W * s) / 2;
    state.view.y = padTop + (ah - MAP_H * s) / 2;
    applyView();
  }

  function frameHole(hole) {
    if (!hole) {
      fitMap();
      return;
    }
    const pts = [];
    if (hole.teepad) pts.push(hole.teepad);
    const pin = getHoleBasket(hole);
    if (pin) pts.push(pin);
    hole.lines.forEach((l) => l.points.forEach((p) => pts.push(p)));
    hole.mandos.forEach((m) => pts.push(m));
    hole.dropZones.forEach((d) => pts.push(d));
    if (!pts.length) {
      fitMap();
      return;
    }
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    pts.forEach((p) => {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    });
    const pad = 180;
    const bw = Math.max(420, maxX - minX + pad * 2);
    const bh = Math.max(420, maxY - minY + pad * 2);
    const r = els.mapViewport.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const s = clamp(Math.min((r.width - 36) / bw, (r.height - 60) / bh), 0.22, 1.3);
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    state.view.scale = s;
    state.view.x = r.width / 2 - cx * s;
    state.view.y = r.height / 2 - cy * s;
    applyView();
  }

  function updateScaleBar() {
    const unit = state.course.unit;
    const targetPx = 88;
    const metersAtTarget = (targetPx / state.view.scale) * METERS_PER_PX;
    let val, meters;
    if (unit === 'ft') {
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
    const barPx = (meters / METERS_PER_PX) * state.view.scale;
    els.scaleBar.style.width = `${Math.max(24, Math.round(barPx))}px`;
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

  /* ================= LIVE GPS ================= */

  function toggleGps() {
    if (state.gps.active) {
      if (state.gps.watchId != null && navigator.geolocation) {
        navigator.geolocation.clearWatch(state.gps.watchId);
      }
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
        state.gps.pos = { x: mapped.x, y: mapped.y, onMap: mapped.onMap, accM: accuracy, lat: latitude, lon: longitude };
        renderGps();
      },
      (err) => {
        toast(err.code === 1 ? 'Location permission denied' : 'Waiting for GPS signal...');
      },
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

    const hole = activeHole();
    const pin = getHoleBasket(hole);

    if (p.onMap) {
      const accPx = clamp((p.accM || 6) / METERS_PER_PX, 18, 220);
      svgEl('circle', { cx: p.x, cy: p.y, r: accPx.toFixed(1), fill: 'rgba(2, 132, 199, 0.14)', stroke: 'rgba(2, 132, 199, 0.45)', 'stroke-width': 2.5 }, els.layerGps);
      svgEl('circle', { cx: p.x, cy: p.y, r: 18, fill: '#38bdf8', class: 'gps-pulse' }, els.layerGps);
      svgEl('circle', { cx: p.x, cy: p.y, r: 16, fill: '#0284c7', stroke: '#ffffff', 'stroke-width': 5, filter: 'url(#pin-shadow)' }, els.layerGps);
    }

    if (pin) {
      const dMeters = dist(p, pin) * METERS_PER_PX;
      if (dMeters < 2000) {
        els.gpsPill.textContent = `You → ${pin.label}: ${fmtDist(dMeters)}`;
      } else {
        els.gpsPill.textContent = `GPS active · ${(dMeters / 1000).toFixed(1)} km from course`;
      }
      els.gpsPill.classList.remove('hidden');
    } else {
      els.gpsPill.textContent = p.onMap ? 'GPS active on course' : 'GPS active (off map)';
      els.gpsPill.classList.remove('hidden');
    }
  }

  /* ================= MODE & TOOLS ================= */

  function setMode(mode) {
    state.mode = mode;
    if (mode === 'play') {
      state.draft = null;
      setTool('move');
    }
    els.btnModeEdit.classList.toggle('active', mode === 'edit');
    els.btnModeEdit.setAttribute('aria-selected', String(mode === 'edit'));
    els.btnModePlay.classList.toggle('active', mode === 'play');
    els.btnModePlay.setAttribute('aria-selected', String(mode === 'play'));
    els.toolbar.classList.toggle('hidden', mode === 'play');
    els.btnAddHole.classList.toggle('hidden', mode === 'play');
    renderAll();
    if (mode === 'play' && activeHole()) {
      frameHole(activeHole());
    }
  }

  function setTool(tool) {
    state.tool = tool;
    state.draft = null;
    state.hoverBasketId = null;
    els.toolbar.querySelectorAll('.tool[data-tool]').forEach((b) => {
      b.classList.toggle('active', b.dataset.tool === tool);
    });
    updateCursor();
    updateDraftButtons();
    updateHint();
    renderMap();
  }

  function updateCursor() {
    els.mapViewport.classList.remove('mode-pan', 'mode-panning', 'mode-draw');
    if (state.drag && state.drag.type === 'pan') {
      els.mapViewport.classList.add('mode-panning');
    } else if (state.spaceDown || state.tool === 'move' || state.mode === 'play') {
      els.mapViewport.classList.add('mode-pan');
    } else {
      els.mapViewport.classList.add('mode-draw');
    }
  }

  function updateDraftButtons() {
    const d = state.draft;
    const minPts = d && d.type === 'ob' ? 3 : 2;
    els.btnFinishDraft.classList.toggle('hidden', !(d && d.points.length >= minPts));
    els.btnCancelDraft.classList.toggle('hidden', !d);
  }

  function updateHint() {
    if (state.mode === 'play') {
      els.mapHint.textContent = 'Play Mode · Pinch or scroll to zoom · Tap GPS for live distance to basket';
      return;
    }
    const hints = {
      move: 'Drag map to pan · Drag markers to move · Drag blue knob on teepad to rotate',
      teepad: 'Click the map to place the Teepad (drag blue knob in Move mode to rotate)',
      basket:
        state.course.baskets.length > 0
          ? 'Tap an existing basket to share it, or tap empty ground to place a new basket'
          : 'Tap the map to place the Basket (Hole location)',
      line: state.draft
        ? 'Tap to add curve points · Tap Basket, double-tap, or press Finish'
        : 'Tap near Teepad (or anywhere) to start drawing an Intended Line',
      mando: 'Tap the map to place a Mandatory marker',
      ob: state.draft
        ? 'Tap corners to outline OB Area · Tap first dot, double-tap, or press Finish'
        : 'Tap corners on the map to draw an OB Area',
      dropzone: 'Tap the map to place a Drop Zone',
    };
    els.mapHint.textContent = hints[state.tool] || hints.move;
  }

  /* ================= RENDER UI ================= */

  function renderTopbar() {
    if (document.activeElement !== els.courseName) {
      els.courseName.value = state.course.name || 'Hede Disc Golf';
    }
    const holes = state.course.holes;
    const basketsCount = state.course.baskets.length;
    const totalPar = holes.reduce((s, h) => s + (Number(h.par) || 3), 0);
    const totalM = holes.reduce((s, h) => s + holeLengthMeters(h), 0);
    const lenTxt = totalM > 0 ? fmtDist(totalM) : `0 ${state.course.unit}`;
    const basketTxt =
      basketsCount > 0 && basketsCount < holes.length
        ? ` (${basketsCount} ${basketsCount === 1 ? 'basket' : 'baskets'})`
        : '';
    els.courseSummary.textContent = `${holes.length} ${holes.length === 1 ? 'hole' : 'holes'}${basketTxt} · Par ${totalPar} · ${lenTxt}`;
    els.btnUnit.textContent = state.course.unit;
  }

  function playerTotals(player) {
    let strokes = 0;
    let parPlayed = 0;
    let holesPlayed = 0;
    state.course.holes.forEach((h) => {
      const sc = player.scores[h.id];
      if (typeof sc === 'number' && sc > 0) {
        strokes += sc;
        parPlayed += Number(h.par) || 3;
        holesPlayed += 1;
      }
    });
    const rel = strokes - parPlayed;
    const relStr = holesPlayed === 0 ? 'No score yet' : rel === 0 ? 'E' : rel > 0 ? `+${rel}` : `${rel}`;
    return { strokes, rel, relStr, holesPlayed };
  }

  function renderPlayPanel(hole) {
    const idx = state.course.holes.findIndex((h) => h.id === hole.id);
    const total = state.course.holes.length;
    const lenM = holeLengthMeters(hole);
    const pin = getHoleBasket(hole);
    const diffObj = DIFFS.find((d) => d.id === hole.difficulty) || DIFFS[1];

    const playersHtml = state.round.players
      .map((pl) => {
        const sc = pl.scores[hole.id];
        const tot = playerTotals(pl);
        const relClass = tot.holesPlayed ? (tot.rel < 0 ? 'under' : tot.rel > 0 ? 'over' : '') : '';
        const scClass = sc ? (sc < hole.par ? 'birdie' : sc > hole.par ? 'bogey' : '') : '';
        return `
          <div class="player-row">
            <div class="player-info">
              <input class="player-name" value="${esc(pl.name)}" data-player-name="${esc(pl.id)}" aria-label="Player name" />
              <span class="player-total ${relClass}">
                ${tot.holesPlayed ? `${tot.relStr} (${tot.strokes} · ${tot.holesPlayed}H)` : 'Tap + to score'}
              </span>
            </div>
            <div class="stepper">
              <button class="step-btn" data-score-pid="${esc(pl.id)}" data-delta="-1" aria-label="Minus stroke">−</button>
              <span class="step-val ${scClass}">${sc || '–'}</span>
              <button class="step-btn" data-score-pid="${esc(pl.id)}" data-delta="1" aria-label="Plus stroke">+</button>
            </div>
          </div>
        `;
      })
      .join('');

    els.holeEditor.innerHTML = `
      <div class="play-card">
        <div class="play-head">
          <div class="play-title-wrap">
            <div class="hole-badge">${hole.number}</div>
            <div style="min-width:0;">
              <div class="play-title">${esc(hole.name || `Hole ${hole.number}`)}</div>
              <div class="play-meta">Par ${hole.par} · ${lenM > 0 ? fmtDist(lenM) : '—'}${pin ? ` · ${esc(pin.label)}` : ''}</div>
            </div>
          </div>
          <span class="diff-pill ${esc(diffObj.id)}">${esc(diffObj.label)}</span>
        </div>
        ${hole.description ? `<p class="play-desc">${esc(hole.description)}</p>` : ''}
        <div class="play-nav">
          <button id="btn-play-prev" class="btn-soft" ${idx <= 0 ? 'disabled' : ''}>← Prev Hole</button>
          <button id="btn-play-next" class="btn-primary" ${idx >= total - 1 ? 'disabled' : ''}>Next Hole →</button>
        </div>
      </div>

      <div class="scorecard">
        <div class="score-head">
          <span class="section-title">Scorecard</span>
          <div class="score-actions">
            <button id="btn-add-player" class="link-btn">+ Player</button>
            <button id="btn-reset-round" class="link-btn muted">New Round</button>
          </div>
        </div>
        ${playersHtml}
      </div>
    `;
  }

  function renderSidebar() {
    const holes = state.course.holes;
    const hole = activeHole();

    els.holePills.innerHTML = holes.length
      ? holes
          .map(
            (h) =>
              `<button class="hole-pill ${hole && h.id === hole.id ? 'active' : ''}" data-hole="${esc(h.id)}" title="${esc(h.name)} · Par ${h.par}">${h.number}</button>`
          )
          .join('')
      : '';

    if (!hole) {
      els.holeEditor.innerHTML = `
        <div class="empty-state">
          <h3>Ready to design your course</h3>
          <p>Tap <strong>+ Add Hole</strong> — or pick <strong>Teepad</strong> or <strong>Basket</strong> on the map to start Hole 1.</p>
        </div>
      `;
      return;
    }

    if (state.mode === 'play') {
      renderPlayPanel(hole);
      return;
    }

    const pin = getHoleBasket(hole);
    const lenM = holeLengthMeters(hole);
    const altUnit = state.course.unit === 'm' ? 'ft' : 'm';

    let basketSelectHtml = '';
    if (state.course.baskets.length > 0) {
      const opts = [
        `<option value="__new__" ${!pin ? 'selected' : ''}>${pin ? '+ Place new basket on map...' : 'Not assigned (tap map)'}</option>`,
      ];
      state.course.baskets.forEach((b) => {
        const users = holesUsingBasket(b.id).map((h) => h.number);
        const userTxt = users.length ? `Holes ${users.join(', ')}` : 'Unused';
        opts.push(
          `<option value="${esc(b.id)}" ${hole.basketId === b.id ? 'selected' : ''}>${esc(b.label)} · ${userTxt}</option>`
        );
      });
      basketSelectHtml = `
        <div class="compact-control">
          <label for="sel-basket">Basket</label>
          <select id="sel-basket">${opts.join('')}</select>
        </div>
      `;
    }

    const teepadAngleHtml = hole.teepad
      ? `
        <div class="compact-control">
          <label for="rng-tee-angle">Teepad angle</label>
          <input id="rng-tee-angle" type="range" min="-180" max="180" value="${normalizeAngle(hole.teepad.angle || 0)}" />
          <span id="lbl-tee-angle" class="angle-val">${normalizeAngle(hole.teepad.angle || 0)}°</span>
        </div>
      `
      : '';

    const items = [];
    hole.lines.forEach((l, i) => {
      const lm = curveLengthPx(l.points) * METERS_PER_PX;
      items.push(`
        <div class="item-row">
          <span class="item-tag line">LINE</span>
          <input class="item-input" value="${esc(l.label || `Line ${i + 1}`)}" data-edit="line" data-id="${esc(l.id)}" />
          <span class="item-meta">${fmtDist(lm)}</span>
          <button class="item-del" data-del="line" data-id="${esc(l.id)}" title="Remove">✕</button>
        </div>
      `);
    });
    hole.mandos.forEach((m, i) => {
      items.push(`
        <div class="item-row">
          <span class="item-tag mando">M</span>
          <input class="item-input" value="${esc(m.label || `Mando ${i + 1}`)}" data-edit="mando" data-id="${esc(m.id)}" />
          <button class="flip-btn" data-flip-mando="${esc(m.id)}" title="Switch Pass Left / Pass Right">${m.direction === 'left' ? '← Left' : 'Right →'}</button>
          <button class="item-del" data-del="mando" data-id="${esc(m.id)}" title="Remove">✕</button>
        </div>
      `);
    });
    hole.obAreas.forEach((ob, i) => {
      items.push(`
        <div class="item-row">
          <span class="item-tag ob">OB</span>
          <input class="item-input" value="${esc(ob.label || `OB Area ${i + 1}`)}" data-edit="ob" data-id="${esc(ob.id)}" />
          <button class="item-del" data-del="ob" data-id="${esc(ob.id)}" title="Remove">✕</button>
        </div>
      `);
    });
    hole.dropZones.forEach((dz, i) => {
      const dPin = pin ? dist(dz, pin) * METERS_PER_PX : 0;
      items.push(`
        <div class="item-row">
          <span class="item-tag dz">DZ</span>
          <input class="item-input" value="${esc(dz.label || `Drop Zone ${i + 1}`)}" data-edit="dz" data-id="${esc(dz.id)}" />
          ${dPin > 0 ? `<span class="item-meta">${fmtDist(dPin)}</span>` : ''}
          <button class="item-del" data-del="dz" data-id="${esc(dz.id)}" title="Remove">✕</button>
        </div>
      `);
    });

    const pinUsers = pin ? holesUsingBasket(pin.id) : [];
    const pinChipText = pin
      ? pinUsers.length > 1
        ? `${pin.label} (${pinUsers.length} holes)`
        : `${pin.label} ✓`
      : 'Basket';

    els.holeEditor.innerHTML = `
      <div class="editor-head">
        <div class="hole-badge">${hole.number}</div>
        <input id="inp-name" class="name-input" type="text" value="${esc(hole.name)}" placeholder="Hole name" />
        <button id="btn-del-hole" class="del-hole-btn" title="Delete this hole">✕</button>
      </div>

      <div class="field">
        <span class="field-label">Par</span>
        <div class="seg">
          ${[2, 3, 4, 5].map((p) => `<button class="${hole.par === p ? 'active' : ''}" data-par="${p}">Par ${p}</button>`).join('')}
        </div>
      </div>

      <div class="field">
        <span class="field-label">Difficulty</span>
        <div class="seg">
          ${DIFFS.map((d) => `<button class="diff-${d.id} ${hole.difficulty === d.id ? 'active' : ''}" data-diff="${d.id}">${d.label}</button>`).join('')}
        </div>
      </div>

      <div class="field">
        <span class="field-label">Hole Length</span>
        <div class="length-bar">
          <span class="length-val">${lenM > 0 ? fmtDist(lenM) : '—'}</span>
          <span class="length-sub">${lenM > 0 ? fmtDist(lenM, altUnit) : 'Place Teepad & Basket'}</span>
        </div>
      </div>

      <div class="field">
        <span class="field-label">Description</span>
        <textarea id="inp-desc" class="desc-input" placeholder="Short description, ideal shot, wind or OB notes...">${esc(hole.description || '')}</textarea>
      </div>

      <div class="status-row">
        <div class="status-chip ${hole.teepad ? 'placed' : ''}">
          <span>Teepad ${hole.teepad ? '✓' : ''}</span>
          <button class="chip-action" data-pick-tool="teepad">${hole.teepad ? 'Move' : 'Place'}</button>
        </div>
        <div class="status-chip ${pin ? 'placed' : ''}">
          <span>${esc(pinChipText)}</span>
          <button class="chip-action" data-pick-tool="basket">${pin ? 'Change' : 'Place'}</button>
        </div>
      </div>

      ${teepadAngleHtml}
      ${basketSelectHtml}

      ${
        items.length
          ? `<div class="field"><span class="field-label">Drawn on Hole ${hole.number}</span><div class="items-list">${items.join('')}</div></div>`
          : ''
      }
    `;
  }

  /* ================= RENDER SVG MAP ================= */

  function clearEl(el) {
    while (el.firstChild) el.removeChild(el.firstChild);
  }

  function drawPill(parent, x, y, text, borderColor, bg = 'rgba(20, 34, 26, 0.88)') {
    const sc = labelScaleFactor();
    const fs = 12;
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
    const t = svgEl('text', { x: 0, y: 4.2, 'text-anchor': 'middle', fill: '#ffffff', 'font-size': fs, 'font-weight': 700, 'font-family': 'Inter, Segoe UI, sans-serif' }, g);
    t.textContent = text;
  }

  function drawTeepad(parent, tee, num, dimmed = false) {
    if (!tee) return;
    const editable = !dimmed && state.mode === 'edit';
    const g = svgEl(
      'g',
      {
        class: editable ? 'svg-draggable' : 'svg-clickable',
        transform: `translate(${tee.x.toFixed(1)}, ${tee.y.toFixed(1)})`,
        opacity: dimmed ? '0.65' : '1',
        filter: 'url(#pin-shadow)',
        'data-hit': dimmed ? 'other-hole' : 'teepad',
        'data-num': num,
      },
      parent
    );
    const rot = svgEl('g', { transform: `rotate(${(tee.angle || 0).toFixed(1)})` }, g);
    svgEl('rect', { x: -26, y: -15, width: 52, height: 30, rx: 8, fill: '#0f172a', stroke: '#38bdf8', 'stroke-width': 3.5 }, rot);
    svgEl('polyline', { points: '14,-7 23,0 14,7', fill: 'none', stroke: '#38bdf8', 'stroke-width': 3.5, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }, rot);
    svgEl('circle', { cx: 0, cy: 0, r: 12, fill: '#38bdf8' }, g);
    const t = svgEl('text', { x: 0, y: 6, 'text-anchor': 'middle', fill: '#082f49', 'font-size': 17, 'font-weight': 900 }, g);
    t.textContent = String(num);

    if (editable && state.tool === 'move') {
      const rad = deg2rad(tee.angle || 0);
      const hx = tee.x + Math.cos(rad) * 66;
      const hy = tee.y + Math.sin(rad) * 66;
      svgEl('line', { x1: tee.x, y1: tee.y, x2: hx, y2: hy, stroke: '#0284c7', 'stroke-width': 3.5, 'stroke-dasharray': '7 5' }, els.layerHandles);
      svgEl('circle', { cx: hx, cy: hy, r: 12, fill: '#38bdf8', stroke: '#ffffff', 'stroke-width': 3.5, class: 'svg-draggable', 'data-handle': 'teepad-angle' }, els.layerHandles);
    }
  }

  function drawSharedBasket(parent, basket, isActive, isHoverReuse) {
    const users = holesUsingBasket(basket.id);
    const nums = users.map((h) => h.number);
    const badgeText = nums.length ? nums.join(',') : basket.label;

    if (isActive) {
      svgEl('circle', { cx: basket.x, cy: basket.y, r: (10 / METERS_PER_PX).toFixed(1), fill: 'rgba(30, 107, 72, 0.08)', stroke: 'rgba(30, 107, 72, 0.65)', 'stroke-width': 2.5, 'stroke-dasharray': '10 7' }, parent);
    }

    if (state.mode === 'edit' && (isHoverReuse || state.tool === 'basket')) {
      svgEl('circle', {
        cx: basket.x,
        cy: basket.y,
        r: isHoverReuse ? 42 : 34,
        fill: isHoverReuse ? 'rgba(30, 107, 72, 0.22)' : 'rgba(30, 107, 72, 0.08)',
        stroke: '#16a34a',
        'stroke-width': isHoverReuse ? 4 : 2.5,
        'stroke-dasharray': isHoverReuse ? null : '8 6',
      }, parent);
    }

    const g = svgEl(
      'g',
      {
        class: state.mode === 'edit' && state.tool === 'move' ? 'svg-draggable' : 'svg-clickable',
        transform: `translate(${basket.x.toFixed(1)}, ${basket.y.toFixed(1)})`,
        opacity: isActive || state.tool === 'basket' ? '1' : '0.78',
        filter: 'url(#pin-shadow)',
        'data-hit': 'basket',
        'data-id': basket.id,
      },
      parent
    );

    const r = isActive ? 26 : 22;
    svgEl('circle', { r, fill: '#1e6b48', stroke: isHoverReuse ? '#facc15' : '#ffffff', 'stroke-width': 4 }, g);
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

    if (isHoverReuse) {
      drawPill(parent, basket.x, basket.y + 44, `Use ${basket.label} (Holes ${nums.join(', ')})`, '#16a34a', 'rgba(20, 83, 45, 0.94)');
    } else if (isActive && nums.length > 1) {
      drawPill(parent, basket.x, basket.y + 42, `${basket.label} · Shared (Holes ${nums.join(', ')})`, '#1e6b48', 'rgba(20, 56, 38, 0.9)');
    }
  }

  function drawLine(parent, line, idx, dimmed = false) {
    if (!line.points || line.points.length < 2) return;
    const d = smoothPath(line.points);
    const isAlt = idx > 0;
    const color = isAlt ? '#f59e0b' : '#0284c7';
    const g = svgEl('g', { opacity: dimmed ? '0.52' : '1' }, parent);

    svgEl('path', { d, fill: 'none', stroke: '#ffffff', 'stroke-width': isAlt ? 10 : 12, 'stroke-linecap': 'round', opacity: 0.85 }, g);
    svgEl('path', { d, fill: 'none', stroke: color, 'stroke-width': isAlt ? 5.5 : 7, 'stroke-dasharray': isAlt ? '16 11' : null, 'stroke-linecap': 'round' }, g);

    const arrows = dimmed ? [0.55] : [0.38, 0.72];
    arrows.forEach((f) => {
      const pt = pointAlongCurve(line.points, f);
      if (!pt) return;
      svgEl('polygon', { points: '12,0 -9,-8 -4,0 -9,8', fill: color, stroke: '#ffffff', 'stroke-width': 1.8, transform: `translate(${pt.x.toFixed(1)}, ${pt.y.toFixed(1)}) rotate(${pt.angle.toFixed(1)})` }, g);
    });

    if (!dimmed) {
      const mid = pointAlongCurve(line.points, isAlt ? 0.58 : 0.48);
      if (mid) {
        const lenM = curveLengthPx(line.points) * METERS_PER_PX;
        drawPill(parent, mid.x, mid.y + (isAlt ? 22 : -22), `${line.label ? `${line.label} · ` : ''}${fmtDist(lenM)}`, color);
      }
    }
  }

  function drawMando(parent, m) {
    const editable = state.mode === 'edit';
    const g = svgEl('g', { filter: 'url(#pin-shadow)' }, parent);
    const rLen = 135;
    const rad = deg2rad(m.restrictedAngle || 0);
    const rx = m.x + Math.cos(rad) * rLen;
    const ry = m.y + Math.sin(rad) * rLen;

    svgEl('line', { x1: m.x, y1: m.y, x2: rx, y2: ry, stroke: '#dc2626', 'stroke-width': 5, 'stroke-dasharray': '12 8', 'stroke-linecap': 'round' }, g);

    const ar = rad + Math.PI;
    const ax = m.x + Math.cos(ar) * 52;
    const ay = m.y + Math.sin(ar) * 52;
    svgEl('line', { x1: m.x, y1: m.y, x2: ax, y2: ay, stroke: '#16a34a', 'stroke-width': 5.5, 'stroke-linecap': 'round' }, g);
    svgEl('polygon', { points: '12,0 -8,-8 -4,0 -8,8', fill: '#16a34a', transform: `translate(${ax.toFixed(1)}, ${ay.toFixed(1)}) rotate(${((ar * 180) / Math.PI).toFixed(1)})` }, g);

    const pg = svgEl('g', { class: editable ? 'svg-draggable' : '', transform: `translate(${m.x.toFixed(1)}, ${m.y.toFixed(1)})`, 'data-hit': editable ? 'mando' : null, 'data-id': m.id }, g);
    svgEl('circle', { r: 22, fill: '#ea580c', stroke: '#ffffff', 'stroke-width': 4 }, pg);
    const t = svgEl('text', { x: 0, y: 7, 'text-anchor': 'middle', fill: '#ffffff', 'font-size': 21, 'font-weight': 900 }, pg);
    t.textContent = 'M';

    drawPill(parent, m.x, m.y - 38, m.label || (m.direction === 'left' ? 'Mando Left' : 'Mando Right'), '#ea580c', 'rgba(154, 52, 18, 0.9)');

    if (editable && state.tool === 'move') {
      svgEl('circle', { cx: rx, cy: ry, r: 12, fill: '#dc2626', stroke: '#ffffff', 'stroke-width': 3, class: 'svg-draggable', 'data-handle': 'mando-angle', 'data-id': m.id }, els.layerHandles);
    }
  }

  function drawOB(parent, ob, editable = true) {
    if (!ob.points || ob.points.length < 3) return;
    const d = polyPath(ob.points, true);
    svgEl('path', { d, fill: 'url(#pat-ob)', stroke: '#dc2626', 'stroke-width': 4.5, 'stroke-dasharray': '14 8', 'stroke-linejoin': 'round' }, parent);
    const c = polyCenter(ob.points);
    drawPill(parent, c.x, c.y, ob.label || 'OB', '#dc2626', 'rgba(153, 27, 27, 0.9)');

    if (editable && state.mode === 'edit' && state.tool === 'move') {
      ob.points.forEach((pt, idx) => {
        svgEl('circle', { cx: pt.x, cy: pt.y, r: 11, fill: '#ffffff', stroke: '#dc2626', 'stroke-width': 3.5, class: 'svg-draggable', 'data-handle': 'ob-pt', 'data-id': ob.id, 'data-idx': idx }, els.layerHandles);
      });
    }
  }

  function drawDropZone(parent, dz, pin) {
    const editable = state.mode === 'edit';
    const g = svgEl('g', { class: editable ? 'svg-draggable' : '', transform: `translate(${dz.x.toFixed(1)}, ${dz.y.toFixed(1)})`, filter: 'url(#pin-shadow)', 'data-hit': editable ? 'dropzone' : null, 'data-id': dz.id }, parent);
    svgEl('rect', { x: -26, y: -18, width: 52, height: 36, rx: 10, fill: '#f59e0b', stroke: '#ffffff', 'stroke-width': 3.5 }, g);
    const t = svgEl('text', { x: 0, y: 6.5, 'text-anchor': 'middle', fill: '#1c1917', 'font-size': 18, 'font-weight': 900 }, g);
    t.textContent = 'DZ';
    const dPin = pin ? dist(dz, pin) * METERS_PER_PX : 0;
    const lbl = `${dz.label || 'Drop Zone'}${dPin > 0 ? ` · ${fmtDist(dPin)}` : ''}`;
    drawPill(parent, dz.x, dz.y + 36, lbl, '#f59e0b', 'rgba(146, 64, 14, 0.92)');
  }

  function renderDraft() {
    clearEl(els.layerDraft);
    const d = state.draft;
    if (!d || !d.points.length) return;
    const pts = d.hover ? [...d.points, d.hover] : d.points;

    if (d.type === 'line') {
      const p = smoothPath(pts);
      svgEl('path', { d: p, fill: 'none', stroke: '#ffffff', 'stroke-width': 11, opacity: 0.75 }, els.layerDraft);
      svgEl('path', { d: p, fill: 'none', stroke: '#0284c7', 'stroke-width': 6, 'stroke-dasharray': '14 10' }, els.layerDraft);
      d.points.forEach((pt) => svgEl('circle', { cx: pt.x, cy: pt.y, r: 9, fill: '#ffffff', stroke: '#0284c7', 'stroke-width': 3.5 }, els.layerDraft));
      if (pts.length >= 2) {
        const lenM = curveLengthPx(pts) * METERS_PER_PX;
        const last = pts[pts.length - 1];
        drawPill(els.layerDraft, last.x, last.y - 34, fmtDist(lenM), '#0284c7');
      }
    } else if (d.type === 'ob') {
      const p = polyPath(pts, pts.length >= 3);
      svgEl('path', { d: p, fill: 'rgba(220, 38, 38, 0.16)', stroke: '#dc2626', 'stroke-width': 4.5, 'stroke-dasharray': '12 8' }, els.layerDraft);
      d.points.forEach((pt, i) =>
        svgEl('circle', { cx: pt.x, cy: pt.y, r: i === 0 ? 13 : 9, fill: i === 0 ? '#16a34a' : '#ffffff', stroke: '#dc2626', 'stroke-width': 3.5 }, els.layerDraft)
      );
    }
  }

  function renderMap() {
    clearEl(els.layerOther);
    clearEl(els.layerOB);
    clearEl(els.layerLines);
    clearEl(els.layerMandos);
    clearEl(els.layerDropzones);
    clearEl(els.layerMarkers);
    clearEl(els.layerHandles);

    const hole = activeHole();
    const activePin = getHoleBasket(hole);

    if (state.showAll) {
      state.course.holes.forEach((h) => {
        if (hole && h.id === hole.id) return;
        const hPin = getHoleBasket(h);
        if (h.lines[0]) drawLine(els.layerOther, h.lines[0], 0, true);
        else if (h.teepad && hPin) {
          svgEl('line', { x1: h.teepad.x, y1: h.teepad.y, x2: hPin.x, y2: hPin.y, stroke: '#0284c7', 'stroke-width': 5, 'stroke-dasharray': '10 10', opacity: 0.5 }, els.layerOther);
        }
        drawTeepad(els.layerOther, h.teepad, h.number, true);
      });
    }

    BAKED_OB.forEach((ob) => drawOB(els.layerOB, ob, false));

    if (hole) {
      hole.obAreas.forEach((ob) => drawOB(els.layerOB, ob, true));
      hole.lines.forEach((line, idx) => {
        drawLine(els.layerLines, line, idx, false);
        if (state.mode === 'edit' && state.tool === 'move') {
          line.points.forEach((pt, pIdx) => {
            svgEl('circle', { cx: pt.x, cy: pt.y, r: 11, fill: '#ffffff', stroke: idx > 0 ? '#f59e0b' : '#0284c7', 'stroke-width': 3.5, class: 'svg-draggable', 'data-handle': 'line-pt', 'data-id': line.id, 'data-idx': pIdx }, els.layerHandles);
          });
        }
      });
      hole.mandos.forEach((m) => drawMando(els.layerMandos, m));
      hole.dropZones.forEach((dz) => drawDropZone(els.layerDropzones, dz, activePin));
      drawTeepad(els.layerMarkers, hole.teepad, hole.number, false);
    }

    state.course.baskets.forEach((b) => {
      const isAct = activePin && b.id === activePin.id;
      if (!isAct && !state.showAll && state.tool !== 'basket') return;
      const isHover = state.mode === 'edit' && state.tool === 'basket' && state.hoverBasketId === b.id;
      drawSharedBasket(isAct ? els.layerMarkers : els.layerOther, b, isAct, isHover);
    });

    renderDraft();
    renderGps();
  }

  function renderAll() {
    renderTopbar();
    renderSidebar();
    renderMap();
    updateScaleBar();
    updateHint();
  }

  /* ================= DRAWING ACTIONS ================= */

  function syncEndpoints(hole, oldPt, newPt) {
    if (!oldPt) return;
    hole.lines.forEach((l) => {
      if (!l.points.length) return;
      if (dist(l.points[0], oldPt) < 36) {
        l.points[0].x = newPt.x;
        l.points[0].y = newPt.y;
      }
      const last = l.points[l.points.length - 1];
      if (l.points.length > 1 && dist(last, oldPt) < 36) {
        last.x = newPt.x;
        last.y = newPt.y;
      }
    });
  }

  function finishDraft() {
    const d = state.draft;
    const hole = activeHole();
    if (!d || !hole) return;

    if (d.type === 'line' && d.points.length >= 2) {
      hole.lines.push({
        id: uid('line'),
        label: hole.lines.length === 0 ? 'Intended Line' : `Alt Line ${hole.lines.length}`,
        points: d.points.map((p) => ({ x: Math.round(p.x), y: Math.round(p.y) })),
      });
      state.draft = null;
      pushHistory();
      updateDraftButtons();
      renderAll();
      toast('Intended line added');
    } else if (d.type === 'ob' && d.points.length >= 3) {
      hole.obAreas.push({
        id: uid('ob'),
        label: 'OB',
        points: d.points.map((p) => ({ x: Math.round(p.x), y: Math.round(p.y) })),
      });
      state.draft = null;
      pushHistory();
      updateDraftButtons();
      renderAll();
      toast('OB area added');
    }
  }

  function assignBasketToHole(hole, basket) {
    const oldPin = getHoleBasket(hole);
    hole.basketId = basket.id;
    if (hole.teepad && !hole.teepad.customAngle) {
      hole.teepad.angle = normalizeAngle(angleDeg(hole.teepad, basket));
    }
    if (oldPin) syncEndpoints(hole, oldPin, basket);
    cleanupUnusedBaskets();
  }

  function onMapClick(pt) {
    if (state.mode !== 'edit') return;
    const p = { x: Math.round(clamp(pt.x, 0, MAP_W)), y: Math.round(clamp(pt.y, 0, MAP_H)) };
    const hole = ensureHole();
    const pin = getHoleBasket(hole);

    if (state.tool === 'teepad') {
      const old = hole.teepad ? { ...hole.teepad } : null;
      const keepAngle = old && old.customAngle;
      const ang = keepAngle ? old.angle : pin ? angleDeg(p, pin) : old ? old.angle : 0;
      hole.teepad = { x: p.x, y: p.y, angle: normalizeAngle(ang), customAngle: !!keepAngle };
      if (old) syncEndpoints(hole, old, hole.teepad);
      pushHistory();
      renderAll();
      toast(`Placed Teepad for Hole ${hole.number}`);
      return;
    }

    if (state.tool === 'basket') {
      const near = findBasketNear(p, 64);
      if (near) {
        assignBasketToHole(hole, near);
        pushHistory();
        renderAll();
        const others = holesUsingBasket(near.id).filter((h) => h.id !== hole.id).map((h) => `Hole ${h.number}`);
        toast(others.length ? `Hole ${hole.number} now shares ${near.label} with ${others.join(', ')}` : `Hole ${hole.number} linked to ${near.label}`);
        return;
      }

      const curUsers = pin ? holesUsingBasket(pin.id) : [];
      if (pin && curUsers.length === 1) {
        const old = { x: pin.x, y: pin.y };
        pin.x = p.x;
        pin.y = p.y;
        if (hole.teepad && !hole.teepad.customAngle) hole.teepad.angle = normalizeAngle(angleDeg(hole.teepad, pin));
        syncEndpoints(hole, old, pin);
        pushHistory();
        renderAll();
        toast(`Moved ${pin.label} for Hole ${hole.number}`);
      } else {
        const newB = { id: uid('bsk'), label: nextBasketLabel(), x: p.x, y: p.y };
        state.course.baskets.push(newB);
        assignBasketToHole(hole, newB);
        pushHistory();
        renderAll();
        toast(`Placed ${newB.label} for Hole ${hole.number}`);
      }
      return;
    }

    if (state.tool === 'dropzone') {
      hole.dropZones.push({ id: uid('dz'), x: p.x, y: p.y, label: 'Drop Zone' });
      pushHistory();
      renderAll();
      toast('Drop Zone placed');
      return;
    }

    if (state.tool === 'mando') {
      const ang = hole.teepad ? angleDeg(hole.teepad, p) - 90 : 180;
      hole.mandos.push({ id: uid('mando'), x: p.x, y: p.y, direction: 'right', restrictedAngle: normalizeAngle(ang), label: 'Mando' });
      pushHistory();
      renderAll();
      toast('Mandatory placed');
      return;
    }

    if (state.tool === 'line') {
      let ptUse = p;
      if (!state.draft && hole.teepad && dist(p, hole.teepad) < 54) ptUse = { x: hole.teepad.x, y: hole.teepad.y };
      if (state.draft && state.draft.points.length >= 1 && pin && dist(p, pin) < 54) {
        state.draft.points.push({ x: pin.x, y: pin.y });
        finishDraft();
        return;
      }
      if (!state.draft) state.draft = { type: 'line', points: [ptUse], hover: ptUse };
      else state.draft.points.push(ptUse);
      updateDraftButtons();
      updateHint();
      renderDraft();
      return;
    }

    if (state.tool === 'ob') {
      if (!state.draft) state.draft = { type: 'ob', points: [p], hover: p };
      else {
        if (state.draft.points.length >= 3 && dist(p, state.draft.points[0]) < 40) {
          finishDraft();
          return;
        }
        state.draft.points.push(p);
      }
      updateDraftButtons();
      updateHint();
      renderDraft();
    }
  }

  /* ================= POINTER & PINCH-TO-ZOOM EVENTS ================= */

  function onPointerDown(e) {
    if (e.target.closest('.toolbar, .zoom-hud, .scale-hud, .gps-pill')) return;

    state.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    // Start 2-finger pinch-zoom immediately when a second finger touches down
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

    if (e.button === 1 || e.button === 2 || (e.button === 0 && state.spaceDown)) {
      e.preventDefault();
      state.drag = { type: 'pan', sx: e.clientX, sy: e.clientY, ox: state.view.x, oy: state.view.y, moved: false };
      updateCursor();
      return;
    }
    if (e.button !== 0) return;

    if (state.mode === 'play' || state.tool === 'move') {
      if (state.mode === 'edit') {
        const handle = e.target.closest('[data-handle]');
        if (handle) {
          state.drag = { type: handle.dataset.handle, id: handle.dataset.id, idx: handle.dataset.idx != null ? Number(handle.dataset.idx) : null, moved: false };
          return;
        }
      }
      const hit = e.target.closest('[data-hit]');
      if (hit) {
        const type = hit.dataset.hit;
        if (type === 'other-hole') {
          const target = state.course.holes.find((h) => String(h.number) === hit.dataset.num);
          if (target) {
            state.selectedHoleId = target.id;
            renderAll();
          }
          return;
        }
        if (state.mode === 'edit') {
          state.drag = { type, id: hit.dataset.id, moved: false };
          return;
        }
      }
      state.drag = { type: 'pan', sx: e.clientX, sy: e.clientY, ox: state.view.x, oy: state.view.y, moved: false };
      updateCursor();
      return;
    }

    onMapClick(clientToMap(e.clientX, e.clientY));
  }

  function onPointerMove(e) {
    if (state.pointers.has(e.pointerId)) {
      state.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    }

    // Active 2-finger pinch-to-zoom + pan
    if (state.pinch && state.pointers.size >= 2) {
      const [p1, p2] = Array.from(state.pointers.values());
      const curDist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
      const curMidX = (p1.x + p2.x) / 2;
      const curMidY = (p1.y + p2.y) / 2;
      const r = els.mapViewport.getBoundingClientRect();
      const factor = state.pinch.dist > 4 ? curDist / state.pinch.dist : 1;
      const nextScale = clamp(state.pinch.origScale * factor, 0.14, 2.4);
      const ratio = nextScale / state.pinch.origScale;
      const sx0 = state.pinch.midX - r.left;
      const sy0 = state.pinch.midY - r.top;
      const sx1 = curMidX - r.left;
      const sy1 = curMidY - r.top;
      state.view.scale = nextScale;
      state.view.x = sx1 - (sx0 - state.pinch.origX) * ratio;
      state.view.y = sy1 - (sy0 - state.pinch.origY) * ratio;
      applyView();
      return;
    }

    const mp = clientToMap(e.clientX, e.clientY);

    if (state.mode === 'edit' && state.tool === 'basket' && !state.drag) {
      const near = findBasketNear(mp, 64);
      const nextId = near ? near.id : null;
      if (nextId !== state.hoverBasketId) {
        state.hoverBasketId = nextId;
        renderMap();
      }
    }

    if (state.draft && e.pointerType !== 'touch') {
      state.draft.hover = { x: clamp(mp.x, 0, MAP_W), y: clamp(mp.y, 0, MAP_H) };
      renderDraft();
    }

    const d = state.drag;
    if (!d) return;

    if (d.type === 'pan') {
      state.view.x = d.ox + (e.clientX - d.sx);
      state.view.y = d.oy + (e.clientY - d.sy);
      d.moved = true;
      applyView();
      return;
    }

    const hole = activeHole();
    const cx = Math.round(clamp(mp.x, 0, MAP_W));
    const cy = Math.round(clamp(mp.y, 0, MAP_H));
    d.moved = true;

    if (d.type === 'teepad' && hole && hole.teepad) {
      const old = { x: hole.teepad.x, y: hole.teepad.y };
      hole.teepad.x = cx;
      hole.teepad.y = cy;
      const pin = getHoleBasket(hole);
      if (pin && !hole.teepad.customAngle) hole.teepad.angle = normalizeAngle(angleDeg(hole.teepad, pin));
      syncEndpoints(hole, old, hole.teepad);
      renderMap();
      renderTopbar();
    } else if (d.type === 'teepad-angle' && hole && hole.teepad) {
      const ang = normalizeAngle(angleDeg(hole.teepad, { x: cx, y: cy }));
      hole.teepad.angle = ang;
      hole.teepad.customAngle = true;
      const rng = $('rng-tee-angle');
      const lbl = $('lbl-tee-angle');
      if (rng) rng.value = String(ang);
      if (lbl) lbl.textContent = `${ang}°`;
      renderMap();
    } else if (d.type === 'basket') {
      const b = getBasketById(d.id);
      if (b) {
        const old = { x: b.x, y: b.y };
        b.x = cx;
        b.y = cy;
        holesUsingBasket(b.id).forEach((h) => {
          if (h.teepad && !h.teepad.customAngle) h.teepad.angle = normalizeAngle(angleDeg(h.teepad, b));
          syncEndpoints(h, old, b);
        });
        renderMap();
        renderTopbar();
      }
    } else if (d.type === 'mando' && hole) {
      const m = hole.mandos.find((x) => x.id === d.id);
      if (m) { m.x = cx; m.y = cy; renderMap(); }
    } else if (d.type === 'mando-angle' && hole) {
      const m = hole.mandos.find((x) => x.id === d.id);
      if (m) { m.restrictedAngle = normalizeAngle(angleDeg(m, { x: cx, y: cy })); renderMap(); }
    } else if (d.type === 'dropzone' && hole) {
      const dz = hole.dropZones.find((x) => x.id === d.id);
      if (dz) { dz.x = cx; dz.y = cy; renderMap(); }
    } else if (d.type === 'line-pt' && hole) {
      const l = hole.lines.find((x) => x.id === d.id);
      if (l && l.points[d.idx]) { l.points[d.idx].x = cx; l.points[d.idx].y = cy; renderMap(); renderTopbar(); }
    } else if (d.type === 'ob-pt' && hole) {
      const ob = hole.obAreas.find((x) => x.id === d.id);
      if (ob && ob.points[d.idx]) { ob.points[d.idx].x = cx; ob.points[d.idx].y = cy; renderMap(); }
    }
  }

  function onPointerUp(e) {
    state.pointers.delete(e.pointerId);
    if (state.pointers.size < 2) state.pinch = null;

    const d = state.drag;
    if (!d) return;
    state.drag = null;
    updateCursor();
    if (d.type !== 'pan' && d.moved) {
      pushHistory();
      renderAll();
    }
  }

  function bindEvents() {
    els.courseName.addEventListener('input', (e) => {
      state.course.name = e.target.value;
      saveLocal();
    });
    els.courseName.addEventListener('blur', pushHistory);

    els.btnModeEdit.addEventListener('click', () => setMode('edit'));
    els.btnModePlay.addEventListener('click', () => setMode('play'));

    els.btnUnit.addEventListener('click', () => {
      state.course.unit = state.course.unit === 'm' ? 'ft' : 'm';
      pushHistory();
      renderAll();
    });

    els.btnShare.addEventListener('click', shareCourseLink);

    els.btnSave.addEventListener('click', () => {
      const slug = (state.course.name || 'hede-disc-golf').toLowerCase().replace(/[^a-z0-9]+/g, '-');
      const blob = new Blob([JSON.stringify(state.course, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${slug}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast('Course saved (.json)');
    });

    els.btnLoad.addEventListener('click', () => els.fileLoad.click());
    els.fileLoad.addEventListener('change', (e) => {
      const f = e.target.files?.[0];
      if (!f) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const data = JSON.parse(reader.result);
          if (!data || !Array.isArray(data.holes)) throw new Error();
          state.course = migrateCourse(data);
          renumberHoles();
          state.selectedHoleId = state.course.holes[0]?.id || null;
          state.draft = null;
          pushHistory();
          renderAll();
          toast('Course loaded');
        } catch {
          toast('Could not read course file');
        }
      };
      reader.readAsText(f);
      e.target.value = '';
    });

    // PWA Install prompt (Android / Chrome Desktop)
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      state.deferredInstallPrompt = e;
      els.btnInstall.classList.remove('hidden');
    });
    els.btnInstall.addEventListener('click', async () => {
      if (!state.deferredInstallPrompt) return;
      state.deferredInstallPrompt.prompt();
      await state.deferredInstallPrompt.userChoice;
      state.deferredInstallPrompt = null;
      els.btnInstall.classList.add('hidden');
    });

    els.chkShowAll.addEventListener('change', (e) => {
      state.showAll = e.target.checked;
      renderMap();
    });

    els.btnAddHole.addEventListener('click', () => {
      const h = createHole(true);
      toast(`Hole ${h.number} added — tap map to place Teepad`);
    });

    els.holePills.addEventListener('click', (e) => {
      const btn = e.target.closest('.hole-pill');
      if (!btn) return;
      state.selectedHoleId = btn.dataset.hole;
      state.draft = null;
      updateDraftButtons();
      renderAll();
      if (state.mode === 'play') frameHole(activeHole());
    });

    els.holeEditor.addEventListener('click', (e) => {
      const hole = activeHole();
      if (!hole) return;

      // Play Mode controls
      if (e.target.closest('#btn-play-prev')) {
        const idx = state.course.holes.findIndex((h) => h.id === hole.id);
        if (idx > 0) {
          state.selectedHoleId = state.course.holes[idx - 1].id;
          renderAll();
          frameHole(activeHole());
        }
        return;
      }
      if (e.target.closest('#btn-play-next')) {
        const idx = state.course.holes.findIndex((h) => h.id === hole.id);
        if (idx < state.course.holes.length - 1) {
          state.selectedHoleId = state.course.holes[idx + 1].id;
          renderAll();
          frameHole(activeHole());
        }
        return;
      }
      const stepBtn = e.target.closest('[data-score-pid]');
      if (stepBtn) {
        const pl = state.round.players.find((p) => p.id === stepBtn.dataset.scorePid);
        if (pl) {
          const delta = Number(stepBtn.dataset.delta);
          const cur = pl.scores[hole.id];
          if (!cur) {
            pl.scores[hole.id] = delta > 0 ? Number(hole.par) || 3 : Math.max(1, (Number(hole.par) || 3) - 1);
          } else {
            pl.scores[hole.id] = clamp(cur + delta, 1, 15);
          }
          saveRound();
          renderSidebar();
        }
        return;
      }
      if (e.target.closest('#btn-add-player')) {
        const n = state.round.players.length + 1;
        state.round.players.push({ id: uid('p'), name: `Player ${n}`, scores: {} });
        saveRound();
        renderSidebar();
        return;
      }
      if (e.target.closest('#btn-reset-round')) {
        state.round.players.forEach((p) => { p.scores = {}; });
        saveRound();
        renderSidebar();
        toast('Started a fresh round');
        return;
      }

      // Edit Mode controls
      if (e.target.closest('#btn-del-hole')) { deleteHole(hole.id); return; }
      const parBtn = e.target.closest('[data-par]');
      if (parBtn) { hole.par = Number(parBtn.dataset.par); pushHistory(); renderAll(); return; }
      const diffBtn = e.target.closest('[data-diff]');
      if (diffBtn) { hole.difficulty = diffBtn.dataset.diff; pushHistory(); renderAll(); return; }
      const pick = e.target.closest('[data-pick-tool]');
      if (pick) { setTool(pick.dataset.pickTool); return; }
      const flip = e.target.closest('[data-flip-mando]');
      if (flip) {
        const m = hole.mandos.find((x) => x.id === flip.dataset.flipMando);
        if (m) {
          m.direction = m.direction === 'left' ? 'right' : 'left';
          m.restrictedAngle = normalizeAngle((m.restrictedAngle || 0) + 180);
          pushHistory();
          renderAll();
        }
        return;
      }
      const del = e.target.closest('[data-del]');
      if (del) {
        const kind = del.dataset.del;
        const id = del.dataset.id;
        if (kind === 'line') hole.lines = hole.lines.filter((x) => x.id !== id);
        else if (kind === 'mando') hole.mandos = hole.mandos.filter((x) => x.id !== id);
        else if (kind === 'ob') hole.obAreas = hole.obAreas.filter((x) => x.id !== id);
        else if (kind === 'dz') hole.dropZones = hole.dropZones.filter((x) => x.id !== id);
        pushHistory();
        renderAll();
      }
    });

    els.holeEditor.addEventListener('input', (e) => {
      const t = e.target;
      if (t.dataset.playerName) {
        const pl = state.round.players.find((p) => p.id === t.dataset.playerName);
        if (pl) { pl.name = t.value; saveRound(); }
        return;
      }
      const hole = activeHole();
      if (!hole) return;
      if (t.id === 'inp-name') { hole.name = t.value; saveLocal(); }
      else if (t.id === 'inp-desc') { hole.description = t.value; saveLocal(); }
      else if (t.id === 'rng-tee-angle' && hole.teepad) {
        const ang = normalizeAngle(Number(t.value));
        hole.teepad.angle = ang;
        hole.teepad.customAngle = true;
        const lbl = $('lbl-tee-angle');
        if (lbl) lbl.textContent = `${ang}°`;
        saveLocal();
        renderMap();
      } else if (t.dataset.edit) {
        const list = t.dataset.edit === 'line' ? hole.lines : t.dataset.edit === 'mando' ? hole.mandos : t.dataset.edit === 'ob' ? hole.obAreas : hole.dropZones;
        const item = list.find((x) => x.id === t.dataset.id);
        if (item) { item.label = t.value; saveLocal(); renderMap(); }
      }
    });

    els.holeEditor.addEventListener('change', (e) => {
      if (e.target.dataset.playerName) return;
      const hole = activeHole();
      if (!hole) return;
      if (e.target.id === 'sel-basket') {
        const val = e.target.value;
        if (val === '__new__') {
          setTool('basket');
          toast('Tap empty ground on the map to place a new basket');
          return;
        }
        const b = getBasketById(val);
        if (b) {
          assignBasketToHole(hole, b);
          pushHistory();
          renderAll();
          toast(`Hole ${hole.number} now uses ${b.label}`);
        }
        return;
      }
      pushHistory();
    });

    els.toolbar.addEventListener('click', (e) => {
      const btn = e.target.closest('.tool[data-tool]');
      if (btn) setTool(btn.dataset.tool);
    });
    els.btnUndo.addEventListener('click', undo);
    els.btnFinishDraft.addEventListener('click', finishDraft);
    els.btnCancelDraft.addEventListener('click', () => {
      state.draft = null;
      updateDraftButtons();
      updateHint();
      renderDraft();
    });

    els.btnGps.addEventListener('click', toggleGps);
    els.btnZoomIn.addEventListener('click', () => {
      const r = els.mapViewport.getBoundingClientRect();
      zoomAt(r.left + r.width / 2, r.top + r.height / 2, 1.25);
    });
    els.btnZoomOut.addEventListener('click', () => {
      const r = els.mapViewport.getBoundingClientRect();
      zoomAt(r.left + r.width / 2, r.top + r.height / 2, 0.8);
    });
    els.btnResetView.addEventListener('click', fitMap);

    els.mapViewport.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
    els.mapViewport.addEventListener('contextmenu', (e) => e.preventDefault());
    els.mapViewport.addEventListener('dblclick', (e) => {
      if (e.target.closest('.toolbar, .zoom-hud')) return;
      if (state.draft) {
        const pts = state.draft.points;
        if (pts.length >= 2 && dist(pts[pts.length - 1], pts[pts.length - 2]) < 16) pts.pop();
        finishDraft();
      }
    });
    els.mapViewport.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        zoomAt(e.clientX, e.clientY, e.deltaY < 0 ? 1.14 : 1 / 1.14);
      },
      { passive: false }
    );

    window.addEventListener('keydown', (e) => {
      const typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName);
      if (e.code === 'Space' && !typing) {
        e.preventDefault();
        state.spaceDown = true;
        updateCursor();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !typing) {
        e.preventDefault();
        undo();
        return;
      }
      if (typing) return;
      if (e.key === 'Enter' && state.draft) {
        e.preventDefault();
        finishDraft();
      } else if (e.key === 'Escape') {
        if (state.draft) {
          state.draft = null;
          updateDraftButtons();
          updateHint();
          renderDraft();
        } else {
          setTool('move');
        }
      } else if (state.mode === 'edit') {
        const map = { v: 'move', t: 'teepad', b: 'basket', l: 'line', m: 'mando', o: 'ob', d: 'dropzone' };
        if (map[e.key.toLowerCase()]) setTool(map[e.key.toLowerCase()]);
      }
    });

    window.addEventListener('keyup', (e) => {
      if (e.code === 'Space') {
        state.spaceDown = false;
        updateCursor();
      }
    });

    window.addEventListener('resize', () => {
      updateScaleBar();
    });

    // Support opening a new #c= share link even if the app tab is already open
    window.addEventListener('hashchange', async () => {
      if (location.hash && location.hash.startsWith('#c=')) {
        try {
          const shared = await decodeCourseFromHash(location.hash.slice(3));
          if (shared && Array.isArray(shared.holes)) {
            state.course = migrateCourse(shared);
            renumberHoles();
            state.selectedHoleId = state.course.holes[0]?.id || null;
            history.replaceState(null, '', location.pathname + location.search);
            pushHistory();
            renderAll();
            toast(`Loaded shared course (${state.course.holes.length} holes)`);
          }
        } catch (e) {}
      }
    });
  }

  function registerServiceWorker() {
    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }
  }

  /* ================= INIT ================= */

  async function init() {
    Object.assign(els, {
      courseName: $('course-name'),
      courseSummary: $('course-summary'),
      btnModeEdit: $('btn-mode-edit'),
      btnModePlay: $('btn-mode-play'),
      btnUnit: $('btn-unit'),
      btnShare: $('btn-share'),
      btnSave: $('btn-save'),
      btnLoad: $('btn-load'),
      btnInstall: $('btn-install'),
      fileLoad: $('file-load'),
      chkShowAll: $('chk-show-all'),
      btnAddHole: $('btn-add-hole'),
      holePills: $('hole-pills'),
      holeEditor: $('hole-editor'),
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
      layerHandles: $('layer-handles'),
      layerDraft: $('layer-draft'),
      layerGps: $('layer-gps'),
      toolbar: $('toolbar'),
      btnUndo: $('btn-undo'),
      btnFinishDraft: $('btn-finish-draft'),
      btnCancelDraft: $('btn-cancel-draft'),
      gpsPill: $('gps-pill'),
      mapHint: $('map-hint'),
      scaleLabel: $('scale-label'),
      scaleBar: $('scale-bar'),
      btnGps: $('btn-gps'),
      btnZoomIn: $('btn-zoom-in'),
      btnZoomOut: $('btn-zoom-out'),
      btnResetView: $('btn-reset-view'),
      toast: $('toast'),
    });

    els.mapStage.style.width = `${MAP_W}px`;
    els.mapStage.style.height = `${MAP_H}px`;
    els.mapImg.width = MAP_W;
    els.mapImg.height = MAP_H;
    els.mapSvg.setAttribute('viewBox', `0 0 ${MAP_W} ${MAP_H}`);
    els.mapSvg.setAttribute('width', String(MAP_W));
    els.mapSvg.setAttribute('height', String(MAP_H));

    bindEvents();
    await loadInitialData();
    renderAll();
    updateCursor();
    registerServiceWorker();

    requestAnimationFrame(fitMap);
  }

  document.addEventListener('DOMContentLoaded', init);
})();
