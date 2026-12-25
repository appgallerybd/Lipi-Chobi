(() => {
  'use strict';

  const $ = (s) => document.querySelector(s);
  const uid = () => 'l_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const clone = (o) => JSON.parse(JSON.stringify(o));
  const haptic = (ms = 10) => { try { navigator.vibrate?.(ms); } catch {} };

  const FALLBACK_THUMB = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 192 192'%3E%3Crect width='192' height='192' fill='%230f766e'/%3E%3C/svg%3E";

  const BUILTIN_FONTS = [
    { label: 'সুলাইমান লিপি (SolaimanLipi)', value: "'SolaimanLipi', 'Hind Siliguri', sans-serif" },
    { label: 'Hind Siliguri', value: "'Hind Siliguri', sans-serif" },
    { label: 'Noto Sans Bengali', value: "'Noto Sans Bengali', sans-serif" },
    { label: 'Noto Serif Bengali', value: "'Noto Serif Bengali', serif" },
    { label: 'Amiri (আরবি RTL)', value: "'Amiri', serif" },
    { label: 'সিস্টেম সান্স', value: 'system-ui, -apple-system, sans-serif' }
  ];

  const SWATCHES = [
    '#ffffff', '#0f172a', '#0f766e', '#0284c7', '#4f46e5',
    '#be123c', '#ea580c', '#eab308', '#16a34a', '#64748b'
  ];

  /* ---------------- IndexedDB ---------------- */
  const DB_NAME = 'lipichobi_m3_db';
  const DB_VER = 1;
  let dbRef = null;

  function openDB() {
    if (dbRef) return Promise.resolve(dbRef);
    return new Promise((res, rej) => {
      const r = indexedDB.open(DB_NAME, DB_VER);
      r.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains('projects')) db.createObjectStore('projects', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('fonts')) db.createObjectStore('fonts', { keyPath: 'name' });
        if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'key' });
      };
      r.onsuccess = () => { dbRef = r.result; res(dbRef); };
      r.onerror = () => rej(r.error);
    });
  }

  const dbPut = async (store, val) => {
    const db = await openDB();
    return new Promise((res, rej) => {
      const tx = db.transaction(store, 'readwrite');
      tx.objectStore(store).put(val);
      tx.oncomplete = () => res(true);
      tx.onerror = () => rej(tx.error);
    });
  };
  const dbGetAll = async (store) => {
    const db = await openDB();
    return new Promise((res, rej) => {
      const tx = db.transaction(store, 'readonly');
      const req = tx.objectStore(store).getAll();
      req.onsuccess = () => res(req.result || []);
      req.onerror = () => rej(req.error);
    });
  };
  const dbDelete = async (store, key) => {
    const db = await openDB();
    return new Promise((res, rej) => {
      const tx = db.transaction(store, 'readwrite');
      tx.objectStore(store).delete(key);
      tx.oncomplete = () => res(true);
      tx.onerror = () => rej(tx.error);
    });
  };
  const dbGet = async (store, key) => {
    const db = await openDB();
    return new Promise((res, rej) => {
      const tx = db.transaction(store, 'readonly');
      const req = tx.objectStore(store).get(key);
      req.onsuccess = () => res(req.result ? req.result.value : null);
      req.onerror = () => rej(req.error);
    });
  };

  /* ---------------- State ---------------- */
  const state = {
    screen: 'home',
    sheet: null,
    theme: 'light',
    project: null,
    selectedId: null,
    customFonts: [],
    imgCache: new Map(),
    history: [],
    hIdx: -1,
    viewScale: 1,
    baseScale: 1,
    panX: 0,
    panY: 0,
    snapX: false,
    snapY: false,
    saveTimer: null,
    installPrompt: null,
    waitingWorker: null
  };

  const canvas = $('#mainCanvas');
  const ctx = canvas.getContext('2d');
  const viewport = $('#canvasViewport');
  const wrapper = $('#canvasWrapper');

  let toastT = null;
  function toast(msg) {
    const el = $('#toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toastT);
    toastT = setTimeout(() => el.classList.add('hidden'), 2400);
  }

  function confirmDialog(title, msg) {
    return new Promise((resolve) => {
      $('#confirmTitle').textContent = title;
      $('#confirmMessage').textContent = msg;
      $('#confirmOverlay').classList.remove('hidden');
      const done = (v) => {
        $('#confirmOverlay').classList.add('hidden');
        resolve(v);
      };
      $('#btnConfirmOk').onclick = () => done(true);
      $('#btnConfirmCancel').onclick = () => done(false);
    });
  }

  function escapeHtml(str) {
    return String(str || '').replace(/[&<>"']/g, (m) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[m]));
  }

  function applyTheme(t) {
    state.theme = t;
    document.documentElement.setAttribute('data-theme', t);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', t === 'dark' ? '#0b1120' : '#0f766e');
    dbPut('meta', { key: 'theme', value: t }).catch(() => {});
  }

  function getAllFonts() {
    return [
      ...BUILTIN_FONTS,
      ...state.customFonts.map((f) => ({ label: `★ ${f.name}`, value: `'${f.name}', sans-serif` }))
    ];
  }

  async function registerFontBuffer(name, buffer) {
    try {
      const face = new FontFace(name, buffer);
      await face.load();
      document.fonts.add(face);
    } catch {}
  }

  function getImageObj(src) {
    if (state.imgCache.has(src)) return state.imgCache.get(src);
    const img = new Image();
    img.onload = () => renderCanvas();
    img.src = src;
    state.imgCache.set(src, img);
    return img;
  }

  /* ---------------- Navigation & History API ---------------- */
  function navigate(scr) {
    state.screen = scr;
    $('#homeScreen').classList.toggle('active', scr === 'home');
    $('#editorScreen').classList.toggle('active', scr === 'editor');
    if (scr === 'home') {
      closeSheet(true);
      renderRecentProjects();
    } else {
      history.pushState({ view: 'editor' }, '', '#editor');
      requestAnimationFrame(() => { fitCanvas(); renderCanvas(); });
    }
  }

  window.addEventListener('popstate', () => {
    if (state.sheet) { closeSheet(true); return; }
    if (state.screen === 'editor') {
      state.screen = 'home';
      $('#editorScreen').classList.remove('active');
      $('#homeScreen').classList.add('active');
      renderRecentProjects();
    }
  });

  /* ---------------- Project & Layers ---------------- */
  function makeTextLayer(x, y, text = 'নতুন বাংলা লেখা') {
    return {
      id: uid(),
      type: 'text',
      name: text.slice(0, 18),
      text,
      x, y,
      fontSize: 82,
      fontFamily: "'SolaimanLipi', 'Hind Siliguri', sans-serif",
      fontWeight: '700',
      color: '#0f172a',
      align: 'center',
      lineHeight: 1.25,
      opacity: 1,
      rotation: 0,
      scale: 1,
      strokeColor: '#ffffff',
      strokeWidth: 0,
      shadowColor: 'rgba(15,23,42,0.45)',
      shadowBlur: 0,
      locked: false,
      visible: true
    };
  }

  function createProject(w = 1080, h = 1080, title = 'নতুন ডিজাইন') {
    haptic(12);
    const proj = {
      id: 'p_' + Date.now().toString(36),
      title,
      width: w,
      height: h,
      updatedAt: Date.now(),
      thumbnail: '',
      bg: { type: 'gradient', color: '#ffffff', gradStart: '#ccfbf1', gradEnd: '#f8fafc', gradAngle: 135 },
      layers: [makeTextLayer(w / 2, h / 2, 'লিপিছবিতে স্বাগতম')]
    };
    loadProject(proj);
    navigate('editor');
    pushHistory();
    scheduleSave();
  }

  function loadProject(proj) {
    state.project = clone(proj);
    state.selectedId = state.project.layers.at(-1)?.id || null;
    state.history = [];
    state.hIdx = -1;
    state.viewScale = 1;
    state.panX = 0;
    state.panY = 0;
    canvas.width = state.project.width;
    canvas.height = state.project.height;
    $('#projectTitleInput').value = state.project.title || 'নতুন ডিজাইন';
    pushHistory();
    fitCanvas();
    renderCanvas();
  }

  function selectedLayer() {
    return state.project?.layers.find((l) => l.id === state.selectedId) || null;
  }

  /* ---------------- Undo / Redo ---------------- */
  function pushHistory() {
    if (!state.project) return;
    const snap = JSON.stringify({
      w: state.project.width, h: state.project.height,
      bg: state.project.bg, layers: state.project.layers
    });
    if (state.history[state.hIdx] === snap) return;
    state.history = state.history.slice(0, state.hIdx + 1);
    state.history.push(snap);
    if (state.history.length > 40) state.history.shift();
    state.hIdx = state.history.length - 1;
    $('#btnUndo').disabled = state.hIdx <= 0;
    $('#btnRedo').disabled = state.hIdx >= state.history.length - 1;
  }

  function restoreSnap(idx) {
    const data = JSON.parse(state.history[idx]);
    state.hIdx = idx;
    state.project.width = data.w;
    state.project.height = data.h;
    state.project.bg = data.bg;
    state.project.layers = data.layers;
    canvas.width = data.w;
    canvas.height = data.h;
    if (!selectedLayer()) state.selectedId = state.project.layers.at(-1)?.id || null;
    $('#btnUndo').disabled = state.hIdx <= 0;
    $('#btnRedo').disabled = state.hIdx >= state.history.length - 1;
    fitCanvas();
    renderCanvas();
    scheduleSave();
    if (state.sheet === 'layers') renderSheet('layers');
  }

  /* ---------------- Auto-Save ---------------- */
  function scheduleSave() {
    if (!state.project) return;
    $('#saveStatus').textContent = 'সংরক্ষণ হচ্ছে...';
    clearTimeout(state.saveTimer);
    state.saveTimer = setTimeout(async () => {
      try {
        state.project.updatedAt = Date.now();
        const t = document.createElement('canvas');
        const max = 260;
        const r = state.project.width / state.project.height;
        t.width = r >= 1 ? max : Math.round(max * r);
        t.height = r >= 1 ? Math.round(max / r) : max;
        drawProject(t.getContext('2d'), state.project, t.width / state.project.width, false);
        state.project.thumbnail = t.toDataURL('image/jpeg', 0.72);
        await dbPut('projects', state.project);
        $('#saveStatus').textContent = 'সংরক্ষিত';
      } catch {
        $('#saveStatus').textContent = 'সংরক্ষণ ব্যর্থ';
      }
    }, 550);
  }

  /* ---------------- Canvas Engine ---------------- */
  function fitCanvas() {
    if (!state.project) return;
    const vw = viewport.clientWidth - 28;
    const vh = viewport.clientHeight - 28;
    if (vw <= 0 || vh <= 0) return;
    state.baseScale = Math.min(vw / state.project.width, vh / state.project.height);
    updateTransform();
  }

  function updateTransform() {
    const total = state.baseScale * state.viewScale;
    wrapper.style.transform = `translate(${state.panX}px, ${state.panY}px) scale(${total})`;
    $('#zoomPill').textContent = `${Math.round(state.viewScale * 100)}%`;
  }

  function measureText(c, l) {
    c.save();
    c.font = `${l.fontWeight || '700'} ${l.fontSize}px ${l.fontFamily}`;
    const lines = String(l.text || '').split('\n');
    let maxW = 60;
    for (const ln of lines) maxW = Math.max(maxW, c.measureText(ln).width);
    const lineH = l.fontSize * (l.lineHeight || 1.25);
    c.restore();
    return { w: maxW, h: Math.max(l.fontSize, lines.length * lineH), lines, lineH };
  }

  function drawProject(c, proj, sc = 1, showUI = true) {
    c.save();
    c.clearRect(0, 0, proj.width * sc, proj.height * sc);
    c.scale(sc, sc);

    if (proj.bg.type === 'color') {
      c.fillStyle = proj.bg.color || '#ffffff';
      c.fillRect(0, 0, proj.width, proj.height);
    } else if (proj.bg.type === 'gradient') {
      const rad = ((proj.bg.gradAngle ?? 135) * Math.PI) / 180;
      const cx = proj.width / 2, cy = proj.height / 2;
      const r = Math.hypot(proj.width, proj.height) / 2;
      const g = c.createLinearGradient(cx - Math.cos(rad) * r, cy - Math.sin(rad) * r, cx + Math.cos(rad) * r, cy + Math.sin(rad) * r);
      g.addColorStop(0, proj.bg.gradStart || '#ccfbf1');
      g.addColorStop(1, proj.bg.gradEnd || '#f8fafc');
      c.fillStyle = g;
      c.fillRect(0, 0, proj.width, proj.height);
    }

    for (const l of proj.layers) {
      if (!l.visible) continue;
      c.save();
      c.translate(l.x, l.y);
      c.rotate(((l.rotation || 0) * Math.PI) / 180);
      c.scale(l.scale || 1, l.scale || 1);
      c.globalAlpha = clamp(l.opacity ?? 1, 0, 1);

      let bw = 0, bh = 0;

      if (l.type === 'text') {
        const m = measureText(c, l);
        bw = m.w; bh = m.h;
        c.font = `${l.fontWeight || '700'} ${l.fontSize}px ${l.fontFamily}`;
        c.textAlign = l.align || 'center';
        c.textBaseline = 'middle';
        const startY = -((m.lines.length - 1) * m.lineH) / 2;
        const tx = l.align === 'left' ? -m.w / 2 : l.align === 'right' ? m.w / 2 : 0;

        if (l.shadowBlur > 0) {
          c.shadowColor = l.shadowColor || 'rgba(0,0,0,0.45)';
          c.shadowBlur = l.shadowBlur;
          c.shadowOffsetY = Math.round(l.shadowBlur / 3);
        }
        if (l.strokeWidth > 0) {
          c.strokeStyle = l.strokeColor || '#ffffff';
          c.lineWidth = l.strokeWidth;
          c.lineJoin = 'round';
          m.lines.forEach((ln, i) => c.strokeText(ln, tx, startY + i * m.lineH));
        }
        c.fillStyle = l.color || '#0f172a';
        m.lines.forEach((ln, i) => c.fillText(ln, tx, startY + i * m.lineH));
      } else if (l.type === 'image') {
        const img = getImageObj(l.src);
        bw = l.w; bh = l.h;
        if (img.complete && img.naturalWidth > 0) {
          c.drawImage(img, -bw / 2, -bh / 2, bw, bh);
        }
      }

      if (showUI && l.id === state.selectedId) {
        const pad = 16;
        c.shadowBlur = 0; c.shadowOffsetY = 0; c.globalAlpha = 1;
        c.strokeStyle = l.locked ? '#f59e0b' : '#0f766e';
        c.lineWidth = Math.max(2, 3 / (state.baseScale * state.viewScale));
        c.setLineDash([10, 6]);
        c.strokeRect(-bw / 2 - pad, -bh / 2 - pad, bw + pad * 2, bh + pad * 2);
        c.setLineDash([]);
      }
      c.restore();
    }

    if (showUI && (state.snapX || state.snapY)) {
      c.save();
      c.strokeStyle = '#ef4444';
      c.lineWidth = Math.max(2, 2 / (state.baseScale * state.viewScale));
      c.setLineDash([8, 6]);
      if (state.snapX) { c.beginPath(); c.moveTo(proj.width / 2, 0); c.lineTo(proj.width / 2, proj.height); c.stroke(); }
      if (state.snapY) { c.beginPath(); c.moveTo(0, proj.height / 2); c.lineTo(proj.width, proj.height / 2); c.stroke(); }
      c.restore();
    }
    c.restore();
  }

  function renderCanvas() { if (state.project) drawProject(ctx, state.project, 1, true); }

  /* ---------------- Touch / Pointer Gestures ---------------- */
  const ptrs = new Map();
  let mode = null, dStart = null, lastDist = 0;

  function toCanvas(cx, cy) {
    const r = canvas.getBoundingClientRect();
    return { x: ((cx - r.left) / r.width) * canvas.width, y: ((cy - r.top) / r.height) * canvas.height };
  }

  function hitTest(px, py) {
    for (let i = state.project.layers.length - 1; i >= 0; i--) {
      const l = state.project.layers[i];
      if (!l.visible) continue;
      let w = 100, h = 100;
      if (l.type === 'text') { const m = measureText(ctx, l); w = m.w; h = m.h; }
      else if (l.type === 'image') { w = l.w; h = l.h; }
      const dx = px - l.x, dy = py - l.y;
      const ang = -((l.rotation || 0) * Math.PI) / 180;
      const rx = (dx * Math.cos(ang) - dy * Math.sin(ang)) / (l.scale || 1);
      const ry = (dx * Math.sin(ang) + dy * Math.cos(ang)) / (l.scale || 1);
      if (Math.abs(rx) <= w / 2 + 28 && Math.abs(ry) <= h / 2 + 28) return l;
    }
    return null;
  }

  viewport.addEventListener('pointerdown', (e) => {
    if (!state.project) return;
    viewport.setPointerCapture(e.pointerId);
    ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (ptrs.size === 2) {
      mode = 'pinch';
      const [a, b] = Array.from(ptrs.values());
      lastDist = Math.hypot(b.x - a.x, b.y - a.y);
      return;
    }
    const p = toCanvas(e.clientX, e.clientY);
    const hit = hitTest(p.x, p.y);
    if (hit && !hit.locked) {
      state.selectedId = hit.id;
      mode = 'layer';
      dStart = { px: p.x, py: p.y, lx: hit.x, ly: hit.y };
      renderCanvas();
    } else {
      state.selectedId = hit ? hit.id : null;
      if (hit) toast('লেয়ারটি লক করা আছে');
      mode = 'pan';
      dStart = { cx: e.clientX, cy: e.clientY, panX: state.panX, panY: state.panY };
      renderCanvas();
    }
  });

  viewport.addEventListener('pointermove', (e) => {
    if (!ptrs.has(e.pointerId)) return;
    ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (mode === 'pinch' && ptrs.size === 2) {
      const [a, b] = Array.from(ptrs.values());
      const dist = Math.hypot(b.x - a.x, b.y - a.y);
      if (lastDist > 0) {
        state.viewScale = clamp(state.viewScale * (dist / lastDist), 0.35, 4);
        updateTransform();
      }
      lastDist = dist;
      return;
    }
    if (mode === 'layer' && dStart) {
      const l = selectedLayer();
      if (!l || l.locked) return;
      const p = toCanvas(e.clientX, e.clientY);
      let nx = dStart.lx + (p.x - dStart.px), ny = dStart.ly + (p.y - dStart.py);
      const cx = state.project.width / 2, cy = state.project.height / 2;
      state.snapX = Math.abs(nx - cx) < 18;
      state.snapY = Math.abs(ny - cy) < 18;
      if (state.snapX) nx = cx;
      if (state.snapY) ny = cy;
      l.x = nx; l.y = ny;
      renderCanvas();
      return;
    }
    if (mode === 'pan' && dStart) {
      state.panX = dStart.panX + (e.clientX - dStart.cx);
      state.panY = dStart.panY + (e.clientY - dStart.cy);
      updateTransform();
    }
  });

  const endPtr = (e) => {
    ptrs.delete(e.pointerId);
    if (mode === 'layer') {
      state.snapX = false; state.snapY = false;
      renderCanvas(); pushHistory(); scheduleSave();
    }
    if (ptrs.size === 0) { mode = null; dStart = null; }
  };
  viewport.addEventListener('pointerup', endPtr);
  viewport.addEventListener('pointercancel', endPtr);

  /* ---------------- Draggable Bottom Sheet ---------------- */
  const sheet = $('#bottomSheet'), backdrop = $('#sheetBackdrop'), dragZone = $('#sheetHandle');

  function openSheet(tool) {
    haptic(8);
    state.sheet = tool;
    sheet.classList.remove('hidden');
    backdrop.classList.remove('hidden');
    sheet.style.transform = 'translateY(0)';
    document.querySelectorAll('.dock-btn').forEach((b) => b.classList.toggle('active', b.dataset.tool === tool));
    renderSheet(tool);
    history.pushState({ view: 'sheet', tool }, '', `#${tool}`);
  }

  function closeSheet(fromPop = false) {
    if (!state.sheet) return;
    state.sheet = null;
    sheet.classList.add('hidden');
    backdrop.classList.add('hidden');
    sheet.style.transform = 'translateY(0)';
    document.querySelectorAll('.dock-btn').forEach((b) => b.classList.remove('active'));
    if (!fromPop && history.state?.view === 'sheet') history.back();
  }

  let sy = 0, dy = 0;
  dragZone.addEventListener('pointerdown', (e) => { sy = e.clientY; dy = 0; sheet.classList.add('dragging'); dragZone.setPointerCapture(e.pointerId); });
  dragZone.addEventListener('pointermove', (e) => { if (!sy) return; dy = Math.max(0, e.clientY - sy); sheet.style.transform = `translateY(${dy}px)`; });
  dragZone.addEventListener('pointerup', () => {
    sheet.classList.remove('dragging');
    if (dy > 90) closeSheet(); else sheet.style.transform = 'translateY(0)';
    sy = 0; dy = 0;
  });

  function renderSheet(tool) {
    const title = $('#sheetTitle'), body = $('#sheetContent');
    body.innerHTML = '';

    if (tool === 'text') {
      title.textContent = 'টেক্সট ও ফন্ট';
      const l = selectedLayer();
      const isT = l?.type === 'text';
      body.innerHTML = `
        <div class="grid-2">
          <button id="btnAddText" class="m3-btn m3-btn-filled m3-btn-sm">+ নতুন লেখা</button>
          <button id="btnUploadFont" class="m3-btn m3-btn-tonal m3-btn-sm">+ TTF/OTF ফন্ট</button>
        </div>
        ${isT ? `
          <div class="field"><label>লেখা সম্পাদনা</label><textarea id="txtVal" class="textarea">${escapeHtml(l.text)}</textarea></div>
          <div class="field">
            <label>ফন্ট নির্বাচন</label>
            <select id="txtFont" class="select">
              ${getAllFonts().map((f) => `<option value="${f.value}" ${l.fontFamily === f.value ? 'selected' : ''}>${f.label}</option>`).join('')}
            </select>
          </div>
          <div class="grid-3">
            <button class="m3-btn m3-btn-outlined m3-btn-sm" data-al="left">বামে</button>
            <button class="m3-btn m3-btn-outlined m3-btn-sm" data-al="center">মাঝে</button>
            <button class="m3-btn m3-btn-outlined m3-btn-sm" data-al="right">ডানে</button>
          </div>
        ` : `<p style="color:var(--text-muted);margin:0;">সম্পাদনা করতে ক্যানভাসে একটি লেখা সিলেক্ট করুন।</p>`}
      `;
      $('#btnAddText').onclick = () => {
        const nl = makeTextLayer(state.project.width / 2, state.project.height / 2, 'নতুন বাংলা লেখা');
        state.project.layers.push(nl); state.selectedId = nl.id;
        renderCanvas(); pushHistory(); scheduleSave(); renderSheet('text');
      };
      $('#btnUploadFont').onclick = () => $('#fontFileInput').click();
      if (isT) {
        $('#txtVal').oninput = (e) => { l.text = e.target.value; l.name = (l.text || 'লেখা').split('\n')[0].slice(0, 18); renderCanvas(); scheduleSave(); };
        $('#txtVal').onchange = () => pushHistory();
        $('#txtFont').onchange = (e) => { l.fontFamily = e.target.value; renderCanvas(); pushHistory(); scheduleSave(); };
        body.querySelectorAll('[data-al]').forEach((b) => b.onclick = () => { l.align = b.dataset.al; renderCanvas(); pushHistory(); scheduleSave(); });
      }
      return;
    }

    if (tool === 'style') {
      title.textContent = 'রং, সাইজ ও রূপান্তর';
      const l = selectedLayer();
      if (!l) { body.innerHTML = `<p style="color:var(--text-muted);margin:0;">প্রথমে একটি লেয়ার নির্বাচন করুন।</p>`; return; }
      body.innerHTML = `
        ${l.type === 'text' ? `<div class="field"><label><span>ফন্ট সাইজ</span><strong>${l.fontSize}px</strong></label><input id="rFS" type="range" class="range" min="18" max="240" value="${l.fontSize}" /></div>` : `<div class="field"><label><span>স্কেল</span><strong>${Math.round((l.scale || 1) * 100)}%</strong></label><input id="rSC" type="range" class="range" min="0.2" max="3" step="0.05" value="${l.scale || 1}" /></div>`}
        <div class="field"><label><span>স্বচ্ছতা</span><strong>${Math.round((l.opacity ?? 1) * 100)}%</strong></label><input id="rOP" type="range" class="range" min="0.1" max="1" step="0.05" value="${l.opacity ?? 1}" /></div>
        <div class="field"><label><span>ঘোরানো</span><strong>${l.rotation || 0}°</strong></label><input id="rRT" type="range" class="range" min="-180" max="180" value="${l.rotation || 0}" /></div>
        ${l.type === 'text' ? `<div class="field"><label>রং</label><div class="swatch-row">${SWATCHES.map((c) => `<button class="swatch" data-c="${c}" style="background:${c}"></button>`).join('')}<input id="iCol" type="color" value="${l.color || '#0f172a'}" /></div></div>` : ''}
      `;
      if ($('#rFS')) { $('#rFS').oninput = (e) => { l.fontSize = +e.target.value; e.target.previousElementSibling.querySelector('strong').textContent = `${l.fontSize}px`; renderCanvas(); scheduleSave(); }; $('#rFS').onchange = pushHistory; }
      if ($('#rSC')) { $('#rSC').oninput = (e) => { l.scale = +e.target.value; e.target.previousElementSibling.querySelector('strong').textContent = `${Math.round(l.scale * 100)}%`; renderCanvas(); scheduleSave(); }; $('#rSC').onchange = pushHistory; }
      $('#rOP').oninput = (e) => { l.opacity = +e.target.value; e.target.previousElementSibling.querySelector('strong').textContent = `${Math.round(l.opacity * 100)}%`; renderCanvas(); scheduleSave(); };
      $('#rOP').onchange = pushHistory;
      $('#rRT').oninput = (e) => { l.rotation = +e.target.value; e.target.previousElementSibling.querySelector('strong').textContent = `${l.rotation}°`; renderCanvas(); scheduleSave(); };
      $('#rRT').onchange = pushHistory;
      body.querySelectorAll('[data-c]').forEach((sw) => sw.onclick = () => { l.color = sw.dataset.c; renderCanvas(); pushHistory(); scheduleSave(); });
      if ($('#iCol')) { $('#iCol').oninput = (e) => { l.color = e.target.value; renderCanvas(); scheduleSave(); }; $('#iCol').onchange = pushHistory; }
      return;
    }

    if (tool === 'effects') {
      title.textContent = 'শ্যাডো ও স্ট্রোক ইফেক্ট';
      const l = selectedLayer();
      if (!l || l.type !== 'text') { body.innerHTML = `<p style="color:var(--text-muted);margin:0;">প্রথমে একটি টেক্সট লেয়ার নির্বাচন করুন।</p>`; return; }
      body.innerHTML = `
        <div class="field"><label><span>স্ট্রোক প্রস্থ</span><strong>${l.strokeWidth || 0}px</strong></label><input id="rSW" type="range" class="range" min="0" max="24" value="${l.strokeWidth || 0}" /></div>
        <div class="field"><label>স্ট্রোক রং</label><input id="iSC" type="color" class="input" style="height:42px;padding:4px;" value="${l.strokeColor || '#ffffff'}" /></div>
        <div class="field"><label><span>শ্যাডো ব্লার</span><strong>${l.shadowBlur || 0}px</strong></label><input id="rSB" type="range" class="range" min="0" max="40" value="${l.shadowBlur || 0}" /></div>
      `;
      $('#rSW').oninput = (e) => { l.strokeWidth = +e.target.value; e.target.previousElementSibling.querySelector('strong').textContent = `${l.strokeWidth}px`; renderCanvas(); scheduleSave(); };
      $('#rSW').onchange = pushHistory;
      $('#iSC').oninput = (e) => { l.strokeColor = e.target.value; renderCanvas(); scheduleSave(); };
      $('#iSC').onchange = pushHistory;
      $('#rSB').oninput = (e) => { l.shadowBlur = +e.target.value; e.target.previousElementSibling.querySelector('strong').textContent = `${l.shadowBlur}px`; renderCanvas(); scheduleSave(); };
      $('#rSB').onchange = pushHistory;
      return;
    }

    if (tool === 'image') {
      title.textContent = 'ছবি যুক্ত করুন';
      body.innerHTML = `<button id="btnPickImg" class="m3-btn m3-btn-filled">গ্যালারি থেকে ছবি নিন</button><p style="color:var(--text-muted);margin:0;font-size:0.86rem;">ইম্পোর্ট করা ছবি আলাদা লেয়ার হিসেবে যুক্ত হবে এবং ইচ্ছামতো সরানো ও রিসাইজ করা যাবে।</p>`;
      $('#btnPickImg').onclick = () => $('#imageFileInput').click();
      return;
    }

    if (tool === 'layers') {
      title.textContent = `লেয়ারসমূহ (${state.project.layers.length})`;
      const rev = [...state.project.layers].reverse();
      body.innerHTML = rev.length ? rev.map((l) => `
        <div class="layer-item ${l.id === state.selectedId ? 'selected' : ''}" data-id="${l.id}">
          <span class="layer-name">${escapeHtml(l.name || 'লেয়ার')}</span>
          <div class="layer-actions">
            <button class="m3-icon-btn" data-act="up">▲</button>
            <button class="m3-icon-btn" data-act="down">▼</button>
            <button class="m3-icon-btn" data-act="eye">${l.visible ? '👁' : '🚫'}</button>
            <button class="m3-icon-btn" data-act="lock">${l.locked ? '🔒' : '🔓'}</button>
            <button class="m3-icon-btn" data-act="del">🗑</button>
          </div>
        </div>
      `).join('') : `<p style="color:var(--text-muted);margin:0;">কোনো লেয়ার নেই।</p>`;
      body.querySelectorAll('.layer-item').forEach((el) => {
        const id = el.dataset.id;
        el.querySelector('.layer-name').onclick = () => { state.selectedId = id; renderCanvas(); renderSheet('layers'); };
        el.querySelectorAll('[data-act]').forEach((b) => b.onclick = async () => {
          const i = state.project.layers.findIndex((x) => x.id === id);
          if (i < 0) return;
          const act = b.dataset.act;
          if (act === 'up' && i < state.project.layers.length - 1) [state.project.layers[i], state.project.layers[i + 1]] = [state.project.layers[i + 1], state.project.layers[i]];
          else if (act === 'down' && i > 0) [state.project.layers[i], state.project.layers[i - 1]] = [state.project.layers[i - 1], state.project.layers[i]];
          else if (act === 'eye') state.project.layers[i].visible = !state.project.layers[i].visible;
          else if (act === 'lock') state.project.layers[i].locked = !state.project.layers[i].locked;
          else if (act === 'del') {
            if (!(await confirmDialog('লেয়ার মুছুন', 'এই লেয়ারটি মুছে ফেলতে চান?'))) return;
            state.project.layers.splice(i, 1);
            if (state.selectedId === id) state.selectedId = state.project.layers.at(-1)?.id || null;
          }
          renderCanvas(); pushHistory(); scheduleSave(); renderSheet('layers');
        });
      });
      return;
    }

    if (tool === 'bg') {
      title.textContent = 'ব্যাকগ্রাউন্ড';
      const bg = state.project.bg;
      body.innerHTML = `
        <div class="grid-3">
          <button class="m3-btn ${bg.type === 'color' ? 'm3-btn-filled' : 'm3-btn-outlined'} m3-btn-sm" data-bt="color">এক রং</button>
          <button class="m3-btn ${bg.type === 'gradient' ? 'm3-btn-filled' : 'm3-btn-outlined'} m3-btn-sm" data-bt="gradient">গ্রেডিয়েন্ট</button>
          <button class="m3-btn ${bg.type === 'transparent' ? 'm3-btn-filled' : 'm3-btn-outlined'} m3-btn-sm" data-bt="transparent">স্বচ্ছ</button>
        </div>
        ${bg.type === 'color' ? `<div class="swatch-row">${SWATCHES.map((c) => `<button class="swatch" data-bc="${c}" style="background:${c}"></button>`).join('')}<input id="iBGC" type="color" value="${bg.color}" /></div>` :
          bg.type === 'gradient' ? `<div class="grid-2"><input id="iG1" type="color" class="input" style="height:42px;padding:4px;" value="${bg.gradStart}" /><input id="iG2" type="color" class="input" style="height:42px;padding:4px;" value="${bg.gradEnd}" /></div><div class="field"><label><span>কোণ</span><strong>${bg.gradAngle}°</strong></label><input id="rGA" type="range" class="range" min="0" max="360" value="${bg.gradAngle}" /></div>` :
          `<p style="color:var(--text-muted);margin:0;">স্বচ্ছ PNG/WebP এক্সপোর্টের জন্য উপযোগী।</p>`}
      `;
      body.querySelectorAll('[data-bt]').forEach((b) => b.onclick = () => { bg.type = b.dataset.bt; renderCanvas(); pushHistory(); scheduleSave(); renderSheet('bg'); });
      body.querySelectorAll('[data-bc]').forEach((s) => s.onclick = () => { bg.color = s.dataset.bc; renderCanvas(); pushHistory(); scheduleSave(); });
      if ($('#iBGC')) { $('#iBGC').oninput = (e) => { bg.color = e.target.value; renderCanvas(); scheduleSave(); }; $('#iBGC').onchange = pushHistory; }
      if ($('#iG1')) {
        $('#iG1').oninput = (e) => { bg.gradStart = e.target.value; renderCanvas(); scheduleSave(); };
        $('#iG2').oninput = (e) => { bg.gradEnd = e.target.value; renderCanvas(); scheduleSave(); };
        $('#rGA').oninput = (e) => { bg.gradAngle = +e.target.value; e.target.previousElementSibling.querySelector('strong').textContent = `${bg.gradAngle}°`; renderCanvas(); scheduleSave(); };
        $('#iG1').onchange = $('#iG2').onchange = $('#rGA').onchange = pushHistory;
      }
      return;
    }

    if (tool === 'size') {
      title.textContent = 'ক্যানভাস সাইজ';
      body.innerHTML = `
        <div class="grid-3">
          <button class="m3-btn m3-btn-outlined m3-btn-sm" data-sz="1080x1080">1:1</button>
          <button class="m3-btn m3-btn-outlined m3-btn-sm" data-sz="1080x1350">4:5</button>
          <button class="m3-btn m3-btn-outlined m3-btn-sm" data-sz="1080x1920">9:16</button>
          <button class="m3-btn m3-btn-outlined m3-btn-sm" data-sz="1280x720">16:9</button>
          <button class="m3-btn m3-btn-outlined m3-btn-sm" data-sz="1240x1754">A4</button>
        </div>
        <div class="grid-2">
          <div class="field"><label>প্রস্থ</label><input id="iCW" type="number" class="input" value="${state.project.width}" /></div>
          <div class="field"><label>উচ্চতা</label><input id="iCH" type="number" class="input" value="${state.project.height}" /></div>
        </div>
        <button id="btnSzApply" class="m3-btn m3-btn-filled">প্রয়োগ করুন</button>
      `;
      const setSz = (w, h) => {
        w = clamp(+w || 1080, 200, 4096); h = clamp(+h || 1080, 200, 4096);
        state.project.width = w; state.project.height = h;
        canvas.width = w; canvas.height = h;
        fitCanvas(); renderCanvas(); pushHistory(); scheduleSave(); toast(`সাইজ: ${w}×${h}`);
      };
      body.querySelectorAll('[data-sz]').forEach((b) => b.onclick = () => { const [w, h] = b.dataset.sz.split('x'); $('#iCW').value = w; $('#iCH').value = h; setSz(w, h); });
      $('#btnSzApply').onclick = () => setSz($('#iCW').value, $('#iCH').value);
      return;
    }

    if (tool === 'export') {
      title.textContent = 'এক্সপোর্ট ও শেয়ার';
      body.innerHTML = `
        <div class="field"><label>ফরম্যাট</label><select id="exF" class="select"><option value="image/png">PNG (স্বচ্ছ)</option><option value="image/jpeg">JPG</option><option value="image/webp">WebP</option></select></div>
        <div class="field"><label>মান (সর্বোচ্চ 4096px)</label><select id="exS" class="select"><option value="1">মূল সাইজ</option><option value="2">উচ্চ মান (2×)</option><option value="4">সর্বোচ্চ (4096px)</option></select></div>
        <div class="grid-2">
          <button id="btnDL" class="m3-btn m3-btn-filled">ডাউনলোড</button>
          <button id="btnSH" class="m3-btn m3-btn-tonal">শেয়ার করুন</button>
        </div>
      `;
      const makeBlob = () => new Promise((res) => {
        const mime = $('#exF').value, mult = +$('#exS').value;
        const sc = Math.min(mult, 4096 / Math.max(state.project.width, state.project.height));
        const out = document.createElement('canvas');
        out.width = Math.round(state.project.width * sc); out.height = Math.round(state.project.height * sc);
        const oc = out.getContext('2d');
        if (mime === 'image/jpeg' && state.project.bg.type === 'transparent') { oc.fillStyle = '#fff'; oc.fillRect(0, 0, out.width, out.height); }
        drawProject(oc, state.project, sc, false);
        out.toBlob((blob) => res({ blob, mime }), mime, 0.94);
      });
      $('#btnDL').onclick = async () => {
        const { blob, mime } = await makeBlob();
        const ext = mime.split('/')[1] === 'jpeg' ? 'jpg' : mime.split('/')[1];
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `${(state.project.title || 'lipichobi').replace(/\s+/g, '-')}.${ext}`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
        toast('ডাউনলোড শুরু হয়েছে');
      };
      $('#btnSH').onclick = async () => {
        const { blob, mime } = await makeBlob();
        const ext = mime.split('/')[1] === 'jpeg' ? 'jpg' : mime.split('/')[1];
        const file = new File([blob], `lipichobi.${ext}`, { type: mime });
        if (navigator.canShare?.({ files: [file] })) {
          try { await navigator.share({ files: [file], title: state.project.title }); } catch {}
        } else { $('#btnDL').click(); }
      };
      return;
    }

    if (tool === 'settings') {
      title.textContent = 'সেটিংস';
      body.innerHTML = `
        <div class="field"><label>অ্যাপ থিম</label><div class="grid-2"><button id="tLight" class="m3-btn ${state.theme === 'light' ? 'm3-btn-filled' : 'm3-btn-outlined'}">লাইট</button><button id="tDark" class="m3-btn ${state.theme === 'dark' ? 'm3-btn-filled' : 'm3-btn-outlined'}">ডার্ক</button></div></div>
        <p style="font-size:0.86rem;color:var(--text-muted);margin:0;">সব প্রজেক্ট ও আপলোড করা ফন্ট ফোনের IndexedDB-তে অফলাইনে সংরক্ষিত থাকে।</p>
      `;
      $('#tLight').onclick = () => { applyTheme('light'); renderSheet('settings'); };
      $('#tDark').onclick = () => { applyTheme('dark'); renderSheet('settings'); };
    }
  }

  /* ---------------- File Imports ---------------- */
  $('#imageFileInput').onchange = (e) => {
    const file = e.target.files?.[0];
    if (!file || !state.project) return;
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const max = Math.min(state.project.width, state.project.height) * 0.7;
        const r = img.naturalWidth / img.naturalHeight;
        const w = r >= 1 ? max : max * r;
        const h = r >= 1 ? max / r : max;
        const layer = {
          id: uid(), type: 'image', name: file.name.slice(0, 18),
          src: reader.result, x: state.project.width / 2, y: state.project.height / 2,
          w, h, scale: 1, rotation: 0, opacity: 1, locked: false, visible: true
        };
        state.imgCache.set(reader.result, img);
        state.project.layers.push(layer);
        state.selectedId = layer.id;
        renderCanvas(); pushHistory(); scheduleSave(); closeSheet();
        toast('ছবি যুক্ত হয়েছে');
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  $('#fontFileInput').onchange = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const name = file.name.replace(/\.(ttf|otf|woff2?)$/i, '').slice(0, 24);
    const buffer = await file.arrayBuffer();
    await registerFontBuffer(name, buffer);
    await dbPut('fonts', { name, buffer });
    state.customFonts = state.customFonts.filter((f) => f.name !== name);
    state.customFonts.push({ name, buffer });
    const l = selectedLayer();
    if (l?.type === 'text') { l.fontFamily = `'${name}', sans-serif`; renderCanvas(); pushHistory(); scheduleSave(); }
    renderSheet('text');
    toast(`ফন্ট যুক্ত হয়েছে: ${name}`);
    e.target.value = '';
  };

  /* ---------------- Recent Projects ---------------- */
  async function renderRecentProjects() {
    const list = $('#recentProjectsList');
    const projs = (await dbGetAll('projects')).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    $('#projectCount').textContent = projs.length;
    if (!projs.length) {
      list.innerHTML = `<div class="empty-state">কোনো প্রজেক্ট নেই। নিচের <b>+</b> বা <b>নতুন ডিজাইন</b> বোতামে ট্যাপ করুন।</div>`;
      return;
    }
    list.innerHTML = projs.map((p) => `
      <article class="project-card">
        <img class="project-thumb" src="${p.thumbnail || FALLBACK_THUMB}" alt="${escapeHtml(p.title)}" data-open="${p.id}" />
        <div class="project-meta">
          <div class="project-meta-text" data-open="${p.id}">
            <strong>${escapeHtml(p.title)}</strong>
            <small>${p.width}×${p.height}</small>
          </div>
          <button class="m3-icon-btn" data-del="${p.id}" aria-label="মুছুন">🗑</button>
        </div>
      </article>
    `).join('');
    list.querySelectorAll('[data-open]').forEach((el) => el.onclick = () => {
      const p = projs.find((x) => x.id === el.dataset.open);
      if (p) { loadProject(p); navigate('editor'); }
    });
    list.querySelectorAll('[data-del]').forEach((el) => el.onclick = async () => {
      if (!(await confirmDialog('প্রজেক্ট মুছুন', 'এটি স্থায়ীভাবে মুছে ফেলতে চান?'))) return;
      await dbDelete('projects', el.dataset.del);
      renderRecentProjects();
      toast('প্রজেক্ট মুছে ফেলা হয়েছে');
    });
  }

  /* ---------------- Bindings ---------------- */
  $('#btnNewDesign').onclick = () => createProject(1080, 1080, 'নতুন ডিজাইন');
  $('#fabNew').onclick = () => createProject(1080, 1080, 'নতুন ডিজাইন');
  document.querySelectorAll('.size-chip-card').forEach((c) => c.onclick = () => createProject(+c.dataset.w, +c.dataset.h, c.dataset.label));
  $('#btnThemeHome').onclick = () => applyTheme(state.theme === 'dark' ? 'light' : 'dark');
  $('#btnSettings').onclick = () => openSheet('settings');
  $('#btnBackHome').onclick = () => history.back();
  $('#btnUndo').onclick = () => { if (state.hIdx > 0) restoreSnap(state.hIdx - 1); };
  $('#btnRedo').onclick = () => { if (state.hIdx < state.history.length - 1) restoreSnap(state.hIdx + 1); };
  $('#btnResetZoom').onclick = () => { state.viewScale = 1; state.panX = 0; state.panY = 0; updateTransform(); };
  $('#btnOpenExport').onclick = () => openSheet('export');
  $('#btnCloseSheet').onclick = () => closeSheet();
  backdrop.onclick = () => closeSheet();
  $('#projectTitleInput').oninput = (e) => { if (state.project) { state.project.title = e.target.value; scheduleSave(); } };
  document.querySelectorAll('.dock-btn').forEach((b) => b.onclick = () => openSheet(b.dataset.tool));
  window.addEventListener('resize', () => { if (state.screen === 'editor') fitCanvas(); });

  /* ---------------- PWA Install & SW ---------------- */
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    state.installPrompt = e;
    $('#btnInstallApp').classList.remove('hidden');
  });
  $('#btnInstallApp').onclick = async () => {
    if (!state.installPrompt) return;
    state.installPrompt.prompt();
    await state.installPrompt.userChoice;
    state.installPrompt = null;
    $('#btnInstallApp').classList.add('hidden');
  };

  const isIos = /iphone|ipad|ipod/i.test(navigator.userAgent);
  const isStand = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  if (isIos && !isStand && !localStorage.getItem('ios_hint_off')) $('#iosInstallCard').classList.remove('hidden');
  $('#btnDismissIos').onclick = () => { localStorage.setItem('ios_hint_off', '1'); $('#iosInstallCard').classList.add('hidden'); };

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', async () => {
      try {
        const reg = await navigator.serviceWorker.register('./sw.js');
        if (reg.waiting) { state.waitingWorker = reg.waiting; $('#updateBanner').classList.remove('hidden'); }
        reg.addEventListener('updatefound', () => {
          const nw = reg.installing;
          nw?.addEventListener('statechange', () => {
            if (nw.state === 'installed' && navigator.serviceWorker.controller) {
              state.waitingWorker = nw;
              $('#updateBanner').classList.remove('hidden');
            }
          });
        });
      } catch {}
    });
    let refreshed = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!refreshed) { refreshed = true; location.reload(); }
    });
  }
  $('#btnApplyUpdate').onclick = () => state.waitingWorker?.postMessage({ type: 'SKIP_WAITING' });

  /* ---------------- Boot ---------------- */
  (async () => {
    const savedTheme = await dbGet('meta', 'theme').catch(() => null);
    if (savedTheme) applyTheme(savedTheme);
    const savedFonts = await dbGetAll('fonts').catch(() => []);
    for (const f of savedFonts) {
      await registerFontBuffer(f.name, f.buffer);
      state.customFonts.push(f);
    }
    await renderRecentProjects();
    setTimeout(() => {
      $('#splashScreen').classList.add('fade-out');
      setTimeout(() => $('#splashScreen').remove(), 400);
    }, 520);
  })();
})();
