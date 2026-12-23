(function (ns) {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const { Homography, Discretize, ArchStyle, Voxel3D, City, Demo } = ns;

  const CORNER_COLORS = ['#ef4444', '#f59e0b', '#10b981', '#3b82f6'];
  const TYPE_OVERLAY_COLORS = {
    0: null,
    1: null,
    2: 'rgba(45, 130, 216, 0.35)',
    3: 'rgba(146, 78, 34, 0.45)',
    4: 'rgba(194, 65, 50, 0.38)',
    5: 'rgba(52, 168, 72, 0.48)'
  };

  const state = {
    step: 'corners', // 'corners' | 'grid' | 'view3d' | 'city'
    srcCanvas: null,
    srcImageData: null,
    srcW: 0,
    srcH: 0,
    srcName: 'Тестовое здание',
    corners: [],
    aspect: 0.78,

    // Параметры шага 2
    resolution: 120,
    sharpness: 1.1,
    winSens: 28,
    shadowComp: 0.75,
    cleanNoise: true,
    ignoreFoliage: true,
    cutSky: true,
    skyTol: 42,
    quantize: false,
    brushType: 0,
    brushSize: 1,
    showPhotoUnderlay: false,
    showTypeOverlay: true,

    rectDirty: true,
    sharpDirty: true,
    rawRectifiedImageData: null,
    rectifiedCanvas: null,
    rectifiedImageData: null,
    grid: null,
    manualOverrides: null,
    overrideW: 0,
    overrideH: 0,

    // Параметры шага 3
    archStyleMode: 'auto',
    bodyFormMode: 'auto',
    depth: 54,
    roofType: 'parapet',
    ultraSharp: true,
    recessDepth: 4,
    archProtrusion: 2,
    treeOffset: 10,
    sideWindows: true,
    autoRotate: false,
    blockVis: { walls: true, windows: true, protrusions: true, roof: true, trees: true },
    cleanedFacadeCanvas: null,
    scene3d: null,
    cameraInitialized: false,

    // Параметры шага 4 (Район / Город)
    library: [], // [{ id, name, thumbUrl, grid, depth, roofType, sideWindows, facadeCanvas }]
    cityBlocks: 5,
    citySeed: 101,
    cityLodPreset: 'balanced',
    cityScene: null,
    cityCameraInitialized: false,

    // Интерактив
    draggingCorner: -1,
    photoViewport: { x: 0, y: 0, w: 1, h: 1, scale: 1 },
    gridViewport: { x: 0, y: 0, cell: 10, w: 1, h: 1 },
    isPainting: false,
    paintErase: false
  };

  function getDiscretizeOpts() {
    return {
      sharpness: state.sharpness,
      winSens: state.winSens,
      shadowComp: state.shadowComp,
      cleanNoise: state.cleanNoise,
      ignoreFoliage: state.ignoreFoliage,
      cutSky: state.cutSky,
      skyTol: state.skyTol,
      quantize: state.quantize
    };
  }

  // --- Загрузка исходного изображения ---
  function loadSourceImage(imgOrCanvas, customCorners, name) {
    const maxDim = 2560;
    const iw = imgOrCanvas.width;
    const ih = imgOrCanvas.height;
    const scale = Math.min(1, maxDim / Math.max(iw, ih));
    const sw = Math.max(16, Math.round(iw * scale));
    const sh = Math.max(16, Math.round(ih * scale));

    const c = document.createElement('canvas');
    c.width = sw;
    c.height = sh;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(imgOrCanvas, 0, 0, sw, sh);

    state.srcCanvas = c;
    state.srcImageData = ctx.getImageData(0, 0, sw, sh);
    state.srcW = sw;
    state.srcH = sh;
    state.srcName = name || 'Здание';

    if (customCorners && customCorners.length === 4) {
      state.corners = customCorners.map(p => ({ x: p.x * scale, y: p.y * scale }));
    } else {
      resetCornersToDefault();
    }

    state.manualOverrides = null;
    state.cameraInitialized = false;
    state.rectDirty = true;
    state.sharpDirty = true;
    state.blockVis = { walls: true, windows: true, protrusions: true, roof: true, trees: true };
    ['blkWalls', 'blkWindows', 'blkProt', 'blkRoof', 'blkTrees'].forEach((id) => {
      const el = $(id);
      if (el) el.checked = true;
    });
    autoSetAspect();
    renderPhotoCanvas();
    updateRectifiedPreview();

    if (state.step === 'grid') {
      recomputeGrid();
      renderGridCanvas();
    } else if (state.step === 'view3d') {
      recomputeGrid();
      rebuild3D(true);
    } else if (state.step === 'city') {
      recomputeGrid();
      rebuildCity(false);
    }
  }

  function resetCornersToDefault() {
    const padX = state.srcW * 0.16;
    const padY = state.srcH * 0.12;
    state.corners = [
      { x: padX, y: padY },
      { x: state.srcW - padX, y: padY },
      { x: state.srcW - padX, y: state.srcH - padY },
      { x: padX, y: state.srcH - padY }
    ];
  }

  function autoSetAspect() {
    const est = Homography.estimateAspectRatio(state.corners);
    state.aspect = Math.round(est * 50) / 50;
    $('aspectSlider').value = state.aspect;
    $('aspectVal').textContent = state.aspect.toFixed(2);
  }

  // --- Переключение шагов ---
  function setStep(nextStep) {
    state.step = nextStep;
    document.querySelectorAll('.step-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.step === nextStep);
    });
    document.querySelectorAll('.stage-view').forEach(v => {
      v.classList.toggle('active', v.id === 'view-' + nextStep);
    });
    document.querySelectorAll('.ctrl-section[data-for]').forEach(sec => {
      sec.classList.toggle('hidden', sec.dataset.for !== nextStep);
    });

    if (nextStep === 'corners') {
      renderPhotoCanvas();
      updateRectifiedPreview();
    } else if (nextStep === 'grid') {
      recomputeGrid();
      renderGridCanvas();
    } else if (nextStep === 'view3d') {
      recomputeGrid();
      rebuild3D(!state.cameraInitialized);
      state.cameraInitialized = true;
      setTimeout(() => state.scene3d && state.scene3d.resize(), 0);
    } else if (nextStep === 'city') {
      recomputeGrid();
      rebuildCity(!state.cityCameraInitialized);
      state.cityCameraInitialized = true;
      renderLibraryList();
      setTimeout(() => state.cityScene && state.cityScene.resize(), 0);
    }
  }

  // --- Шаг 1: Фото, 4 угла, перспективная сетка и лупа ---
  function renderPhotoCanvas() {
    const cv = $('photoCanvas');
    const dpr = window.devicePixelRatio || 1;
    const cw = cv.clientWidth || 600;
    const ch = cv.clientHeight || 400;
    if (cv.width !== Math.round(cw * dpr) || cv.height !== Math.round(ch * dpr)) {
      cv.width = Math.round(cw * dpr);
      cv.height = Math.round(ch * dpr);
    }
    const ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cw, ch);

    if (!state.srcCanvas) return;

    const pad = 20;
    const scale = Math.min((cw - pad * 2) / state.srcW, (ch - pad * 2) / state.srcH);
    const dw = state.srcW * scale;
    const dh = state.srcH * scale;
    const ox = (cw - dw) * 0.5;
    const oy = (ch - dh) * 0.5;
    state.photoViewport = { x: ox, y: oy, w: dw, h: dh, scale };

    ctx.drawImage(state.srcCanvas, ox, oy, dw, dh);

    const toScreen = (p) => ({ x: ox + p.x * scale, y: oy + p.y * scale });
    const pts = state.corners.map(toScreen);

    ctx.save();
    ctx.fillStyle = 'rgba(0, 0, 0, 0.36)';
    ctx.beginPath();
    ctx.rect(ox, oy, dw, dh);
    ctx.moveTo(pts[0].x, pts[0].y);
    ctx.lineTo(pts[3].x, pts[3].y);
    ctx.lineTo(pts[2].x, pts[2].y);
    ctx.lineTo(pts[1].x, pts[1].y);
    ctx.closePath();
    ctx.fill('evenodd');
    ctx.restore();

    const unitPts = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }];
    const H = Homography.computeHomography(unitPts, pts);
    if (H) {
      ctx.save();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.45)';
      ctx.lineWidth = 1;
      const divs = 6;
      for (let i = 1; i < divs; i++) {
        const t = i / divs;
        const a = Homography.projectPoint(H, t, 0);
        const b = Homography.projectPoint(H, t, 1);
        ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();

        const c = Homography.projectPoint(H, 0, t);
        const d = Homography.projectPoint(H, 1, t);
        ctx.beginPath(); ctx.moveTo(c.x, c.y); ctx.lineTo(d.x, d.y); ctx.stroke();
      }
      ctx.restore();
    }

    ctx.save();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < 4; i++) ctx.lineTo(pts[i].x, pts[i].y);
    ctx.closePath();
    ctx.stroke();
    ctx.restore();

    pts.forEach((p, idx) => {
      ctx.save();
      ctx.beginPath();
      ctx.arc(p.x, p.y, 11, 0, Math.PI * 2);
      ctx.fillStyle = CORNER_COLORS[idx];
      ctx.fill();
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();

      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 12px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(idx + 1), p.x, p.y + 0.5);
      ctx.restore();
    });

    if (state.draggingCorner >= 0) {
      const cp = state.corners[state.draggingCorner];
      const r = 56;
      const lx = r + 16;
      const ly = r + 16;
      const zoom = 2.6;

      ctx.save();
      ctx.beginPath();
      ctx.arc(lx, ly, r, 0, Math.PI * 2);
      ctx.clip();
      ctx.fillStyle = '#111';
      ctx.fillRect(lx - r, ly - r, r * 2, r * 2);
      const srcBox = (r * 2) / zoom;
      ctx.drawImage(
        state.srcCanvas,
        cp.x - srcBox / 2, cp.y - srcBox / 2, srcBox, srcBox,
        lx - r, ly - r, r * 2, r * 2
      );
      ctx.strokeStyle = CORNER_COLORS[state.draggingCorner];
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(lx - 14, ly); ctx.lineTo(lx + 14, ly);
      ctx.moveTo(lx, ly - 14); ctx.lineTo(lx, ly + 14);
      ctx.stroke();
      ctx.restore();

      ctx.beginPath();
      ctx.arc(lx, ly, r, 0, Math.PI * 2);
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();
    }
  }

  function updateRectifiedPreview() {
    if (!state.srcImageData) return;
    const maxPreview = 260;
    const pw = state.aspect >= 1 ? maxPreview : Math.max(32, Math.round(maxPreview * state.aspect));
    const ph = state.aspect >= 1 ? Math.max(32, Math.round(maxPreview / state.aspect)) : maxPreview;

    const res = Homography.rectifyImage(state.srcImageData, state.corners, pw, ph);
    if (!res) return;

    const prev = $('rectifiedPreview');
    prev.width = pw;
    prev.height = ph;
    prev.getContext('2d').putImageData(res.imageData, 0, 0);
  }

  // --- Шаг 2: Дискретизация ---
  function computeGridDims() {
    const N = state.resolution;
    if (state.aspect >= 1) {
      return { w: N, h: Math.max(8, Math.round(N / state.aspect)) };
    }
    return { w: Math.max(8, Math.round(N * state.aspect)), h: N };
  }

  function recomputeGrid() {
    if (!state.srcImageData) return;
    const { w: gw, h: gh } = computeGridDims();

    // 1. Выпрямляем в высоком разрешении (до 1600px по длинной стороне) только при изменении углов/пропорций
    if (state.rectDirty || !state.rawRectifiedImageData) {
      const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
      const quadMax = Math.max(
        dist(state.corners[0], state.corners[1]),
        dist(state.corners[3], state.corners[2]),
        dist(state.corners[0], state.corners[3]),
        dist(state.corners[1], state.corners[2])
      );
      const targetMax = Math.min(1600, Math.max(768, Math.round(quadMax)));
      const rw = state.aspect >= 1 ? targetMax : Math.max(128, Math.round(targetMax * state.aspect));
      const rh = state.aspect >= 1 ? Math.max(128, Math.round(targetMax / state.aspect)) : targetMax;

      const rectRes = Homography.rectifyImage(state.srcImageData, state.corners, rw, rh);
      if (!rectRes) return;
      state.rawRectifiedImageData = rectRes.imageData;
      state.rectDirty = false;
      state.sharpDirty = true;
    }

    // 2. Повышение резкости и микроконтраста (пересчитывается при изменении резкости)
    if (state.sharpDirty || !state.rectifiedImageData) {
      const enhanced = Discretize.enhanceImageData(state.rawRectifiedImageData, state.sharpness, 1.06);
      state.rectifiedImageData = enhanced;
      const rc = document.createElement('canvas');
      rc.width = enhanced.width;
      rc.height = enhanced.height;
      rc.getContext('2d').putImageData(enhanced, 0, 0);
      state.rectifiedCanvas = rc;
      state.sharpDirty = false;
    }

    if (!state.manualOverrides || state.overrideW !== gw || state.overrideH !== gh) {
      state.manualOverrides = new Int8Array(gw * gh).fill(-1);
      state.overrideW = gw;
      state.overrideH = gh;
    }

    state.grid = Discretize.discretizeFacade(
      state.rectifiedImageData,
      gw,
      gh,
      getDiscretizeOpts(),
      state.manualOverrides
    );

    updateGridStats();
  }

  function updateGridStats() {
    if (!state.grid) return;
    const counts = [0, 0, 0, 0, 0, 0];
    for (let i = 0; i < state.grid.types.length; i++) counts[state.grid.types[i]]++;
    const tc = state.grid.treeClusters ? state.grid.treeClusters.length : 0;
    $('gridStats').innerHTML =
      `Сетка: <strong>${state.grid.width} × ${state.grid.height}</strong><br>` +
      `Стена: <strong>${counts[1]}</strong> · Окна: <strong>${counts[2]}</strong> · ` +
      `Двери: <strong>${counts[3]}</strong> · Крыша: <strong>${counts[4]}</strong><br>` +
      `Деревья: <strong>${counts[5]}</strong> кл. (отдельных моделей: <strong>${tc}</strong>) · Пусто: <strong>${counts[0]}</strong>`;
  }

  function renderGridCanvas() {
    const cv = $('gridCanvas');
    const dpr = window.devicePixelRatio || 1;
    const cw = cv.clientWidth || 600;
    const ch = cv.clientHeight || 400;
    if (cv.width !== Math.round(cw * dpr) || cv.height !== Math.round(ch * dpr)) {
      cv.width = Math.round(cw * dpr);
      cv.height = Math.round(ch * dpr);
    }
    const ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cw, ch);

    if (!state.grid) return;
    const { width: gw, height: gh, types, colors } = state.grid;

    const pad = 20;
    const cell = Math.max(2, Math.floor(Math.min((cw - pad * 2) / gw, (ch - pad * 2) / gh)));
    const dw = gw * cell;
    const dh = gh * cell;
    const ox = Math.floor((cw - dw) * 0.5);
    const oy = Math.floor((ch - dh) * 0.5);
    state.gridViewport = { x: ox, y: oy, cell, w: dw, h: dh };

    ctx.fillStyle = '#2b333d';
    ctx.fillRect(ox, oy, dw, dh);
    ctx.fillStyle = '#36404d';
    const chk = Math.max(6, Math.floor(cell / 2));
    for (let y = 0; y < dh; y += chk) {
      for (let x = 0; x < dw; x += chk) {
        if (((x / chk + y / chk) | 0) % 2 === 0) {
          ctx.fillRect(ox + x, oy + y, Math.min(chk, dw - x), Math.min(chk, dh - y));
        }
      }
    }

    if (state.showPhotoUnderlay && state.rectifiedCanvas) {
      ctx.drawImage(state.rectifiedCanvas, ox, oy, dw, dh);
    }

    for (let gy = 0; gy < gh; gy++) {
      for (let gx = 0; gx < gw; gx++) {
        const i = gy * gw + gx;
        const t = types[i];
        const px = ox + gx * cell;
        const py = oy + gy * cell;

        if (t !== 0 && !state.showPhotoUnderlay) {
          const r = colors[i * 3];
          const g = colors[i * 3 + 1];
          const b = colors[i * 3 + 2];
          ctx.fillStyle = `rgb(${r},${g},${b})`;
          ctx.fillRect(px, py, cell, cell);
        }

        if (state.showTypeOverlay) {
          if (t === 0 && state.showPhotoUnderlay) {
            ctx.fillStyle = 'rgba(0, 0, 0, 0.58)';
            ctx.fillRect(px, py, cell, cell);
          } else if (TYPE_OVERLAY_COLORS[t]) {
            ctx.fillStyle = TYPE_OVERLAY_COLORS[t];
            ctx.fillRect(px, py, cell, cell);
          }
        }
      }
    }

    if (cell >= 6) {
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.12)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let x = 0; x <= gw; x++) {
        ctx.moveTo(ox + x * cell + 0.5, oy);
        ctx.lineTo(ox + x * cell + 0.5, oy + dh);
      }
      for (let y = 0; y <= gh; y++) {
        ctx.moveTo(ox, oy + y * cell + 0.5);
        ctx.lineTo(ox + dw, oy + y * cell + 0.5);
      }
      ctx.stroke();
    }
  }

  function applyBrushAtClient(clientX, clientY, isErase) {
    if (!state.grid || !state.manualOverrides) return;
    const cv = $('gridCanvas');
    const rect = cv.getBoundingClientRect();
    const { x: ox, y: oy, cell } = state.gridViewport;
    const gx = Math.floor((clientX - rect.left - ox) / cell);
    const gy = Math.floor((clientY - rect.top - oy) / cell);
    const gw = state.grid.width;
    const gh = state.grid.height;
    if (gx < 0 || gx >= gw || gy < 0 || gy >= gh) return;

    const half = Math.floor((state.brushSize - 1) / 2);
    const val = isErase ? -1 : state.brushType;
    let changed = false;

    for (let dy = 0; dy < state.brushSize; dy++) {
      for (let dx = 0; dx < state.brushSize; dx++) {
        const tx = gx - half + dx;
        const ty = gy - half + dy;
        if (tx >= 0 && tx < gw && ty >= 0 && ty < gh) {
          const i = ty * gw + tx;
          if (state.manualOverrides[i] !== val) {
            state.manualOverrides[i] = val;
            changed = true;
          }
        }
      }
    }

    if (changed) {
      state.grid = Discretize.discretizeFacade(
        state.rectifiedImageData,
        gw,
        gh,
        getDiscretizeOpts(),
        state.manualOverrides
      );
      updateGridStats();
      renderGridCanvas();
    }
  }

  // --- Шаг 3: 3D-здание ---
  function rebuild3D(resetCam) {
    if (!state.grid) return;
    if (!state.scene3d) {
      state.scene3d = new Voxel3D.VoxelScene($('threeContainer'));
    }

    // Очищаем 2K-фасад от деревьев (inpainting стены за кронами)
    state.cleanedFacadeCanvas = state.rectifiedCanvas
      ? Discretize.createInpaintedFacadeCanvas(state.rectifiedCanvas, state.grid)
      : null;

    // Типовое додумывание стиля и формы корпуса (панелька / сталинка / небоскрёб)
    const detected = ArchStyle.detectArchStyle(state.grid);
    const activeStyle = state.archStyleMode === 'auto' ? detected.style : state.archStyleMode;
    const activeForm = state.bodyFormMode === 'auto' ? detected.bodyForm : state.bodyFormMode;
    const styleDef = ArchStyle.getStyleDefaults(activeStyle);

    const makeTex = (cv) => {
      if (!cv || !window.THREE) return null;
      const t = new THREE.CanvasTexture(cv);
      t.encoding = THREE.sRGBEncoding;
      t.anisotropy = state.scene3d.getMaxAnisotropy();
      return t;
    };

    const facadeTex = state.ultraSharp ? makeTex(state.cleanedFacadeCanvas) : null;
    const sideTex = state.ultraSharp
      ? makeTex(ArchStyle.createSideWallCanvas(state.grid, activeStyle, detected.floors, state.cleanedFacadeCanvas))
      : null;
    const backTex = (state.ultraSharp && state.cleanedFacadeCanvas)
      ? makeTex(ArchStyle.createBackFacadeCanvas(state.cleanedFacadeCanvas))
      : null;

    const res = state.scene3d.buildBuilding(state.grid, {
      depth: state.depth,
      roofType: state.roofType,
      archStyle: activeStyle,
      bodyForm: activeForm,
      sideWindows: state.sideWindows,
      recessDepth: state.recessDepth,
      archProtrusion: state.archProtrusion,
      treeOffset: state.treeOffset,
      ultraSharp: state.ultraSharp,
      facadeTexture: facadeTex,
      sideTexture: sideTex,
      backTexture: backTex
    });

    const errEl = $('threeError');
    if (!res.ok) {
      errEl.textContent = res.error;
      errEl.classList.remove('hidden');
      return;
    }
    errEl.classList.add('hidden');
    state.scene3d.setAutoRotate(state.autoRotate);

    // Восстанавливаем видимость блоков
    Object.keys(state.blockVis).forEach((k) => {
      state.scene3d.setBlockVisibility(k, state.blockVis[k]);
    });

    if (resetCam) state.scene3d.resetCamera();

    const styleTitle = state.archStyleMode === 'auto'
      ? `${styleDef.label} (авто, ~${detected.floors.length} эт.)`
      : styleDef.label;

    $('voxelStats').innerHTML =
      `Стиль: <strong>${styleTitle}</strong><br>` +
      `Габариты 3D: <strong>${res.dimensions.w} × ${res.dimensions.h} × ${res.dimensions.d}</strong><br>` +
      `Отдельных 3D-деревьев: <strong>${res.treeCount}</strong>`;
  }

  // --- Шаг 4: Библиотека зданий и Район с LOD ---
  function snapshotCurrentBuilding() {
    if (!state.grid) recomputeGrid();
    if (!state.grid) return null;

    // Клонируем сетку и очищенный от деревьев canvas фасада
    const srcFac = state.cleanedFacadeCanvas || state.rectifiedCanvas;
    const fc = document.createElement('canvas');
    fc.width = srcFac.width;
    fc.height = srcFac.height;
    fc.getContext('2d').drawImage(srcFac, 0, 0);

    return {
      id: 'b_' + Date.now() + '_' + Math.floor(Math.random() * 1000),
      name: state.srcName + ` (${state.grid.width}×${state.grid.height})`,
      thumbUrl: fc.toDataURL('image/jpeg', 0.7),
      grid: {
        width: state.grid.width,
        height: state.grid.height,
        types: new Uint8Array(state.grid.types),
        colors: new Uint8Array(state.grid.colors),
        wallColor: { ...state.grid.wallColor },
        treeClusters: state.grid.treeClusters || []
      },
      depth: state.depth,
      roofType: state.roofType,
      archStyle: state.archStyleMode,
      bodyForm: state.bodyFormMode,
      sideWindows: state.sideWindows,
      recessDepth: state.recessDepth,
      archProtrusion: state.archProtrusion,
      ultraSharp: state.ultraSharp,
      facadeCanvas: fc
    };
  }

  function renderLibraryList() {
    const list = $('libraryList');
    $('libCount').textContent = state.library.length;
    if (state.library.length === 0) {
      list.innerHTML = '<div class="muted">Пока пусто — район строится из текущего здания.</div>';
      return;
    }
    list.innerHTML = '';
    state.library.forEach((item, idx) => {
      const el = document.createElement('div');
      el.className = 'lib-item';
      el.innerHTML =
        `<img class="lib-thumb" src="${item.thumbUrl}" alt="">` +
        `<div class="lib-meta"><strong>${item.name}</strong><span>глубина ${item.depth}, крыша: ${item.roofType}</span></div>` +
        `<button class="lib-del" title="Удалить из района" data-idx="${idx}">×</button>`;
      list.appendChild(el);
    });
    list.querySelectorAll('.lib-del').forEach(btn => {
      btn.addEventListener('click', () => {
        const i = parseInt(btn.dataset.idx, 10);
        state.library.splice(i, 1);
        renderLibraryList();
        if (state.step === 'city') rebuildCity(false);
      });
    });
  }

  function refreshReplaceDropdown(selectedTplId) {
    const sel = $('replaceModelSelect');
    if (!sel) return;
    sel.innerHTML = '';

    const curOpt = document.createElement('option');
    curOpt.value = '__current__';
    curOpt.textContent = `Текущее из редактора (${state.srcName})`;
    sel.appendChild(curOpt);

    state.library.forEach((item) => {
      const opt = document.createElement('option');
      opt.value = item.id;
      opt.textContent = item.name;
      if (item.id === selectedTplId) opt.selected = true;
      sel.appendChild(opt);
    });
  }

  function updateSelectedBuildingUI(info) {
    const card = $('selectedBuildingCard');
    const hint = $('noSelectionHint');
    if (!info) {
      card.classList.add('hidden');
      hint.classList.remove('hidden');
      return;
    }
    card.classList.remove('hidden');
    hint.classList.add('hidden');
    $('selBldId').textContent = '#' + info.id;
    $('selBldName').textContent = `Модель: ${info.templateName} · поворот ${info.rotDeg}°`;
    $('selHeightSlider').value = info.heightVar.toFixed(2);
    $('selHeightVal').textContent = info.heightVar.toFixed(2) + '×';
    refreshReplaceDropdown(info.templateId);
  }

  function addPresetBuildingsToLibrary() {
    const kinds = ['brick', 'office', 'classic'];
    kinds.forEach((kind) => {
      const preset = Demo.createPresetFacade(kind);
      const imgData = preset.canvas.getContext('2d').getImageData(0, 0, preset.canvas.width, preset.canvas.height);
      const aspect = preset.canvas.width / preset.canvas.height;
      const gw = aspect >= 1 ? 64 : Math.max(16, Math.round(64 * aspect));
      const gh = aspect >= 1 ? Math.max(16, Math.round(64 / aspect)) : 64;
      const grid = Discretize.discretizeFacade(imgData, gw, gh, {
        winSens: 26,
        shadowComp: 0.5,
        cleanNoise: true,
        ignoreFoliage: false,
        cutSky: false,
        skyTol: 42,
        quantize: false
      }, null);

      state.library.push({
        id: 'preset_' + kind + '_' + Date.now() + '_' + Math.floor(Math.random() * 100),
        name: preset.name,
        thumbUrl: preset.canvas.toDataURL('image/jpeg', 0.75),
        grid,
        depth: Math.max(preset.depth, Math.round(gw * 0.55)),
        roofType: preset.roofType,
        archStyle: kind === 'office' ? 'modern' : (kind === 'classic' ? 'stalinka' : 'brick'),
        sideWindows: true,
        recessDepth: 3,
        archProtrusion: 1,
        treeOffset: 8,
        ultraSharp: true,
        facadeCanvas: preset.canvas
      });
    });
    renderLibraryList();
    refreshReplaceDropdown();
  }

  function rebuildCity(resetCam) {
    if (!state.cityScene) {
      state.cityScene = new City.CityScene($('cityContainer'));
      state.cityScene.onLodStats = (st) => {
        $('cityLodHud').textContent =
          `Домов: ${st.total} | Вблизи (воксели): ${st.lod0} · Средне (фасад-блок): ${st.lod1} · Вдали (пятна): ${st.lod2}`;
      };
      state.cityScene.onSelectBuilding = (info) => updateSelectedBuildingUI(info);
    }

    const items = state.library.length > 0 ? state.library : [snapshotCurrentBuilding()].filter(Boolean);
    state.cityScene.setLodPreset(state.cityLodPreset);
    const res = state.cityScene.buildDistrict(items, {
      blocks: state.cityBlocks,
      seed: state.citySeed
    });

    const errEl = $('cityError');
    if (!res.ok) {
      errEl.textContent = res.error;
      errEl.classList.remove('hidden');
      return;
    }
    errEl.classList.add('hidden');
    if (resetCam) state.cityScene.resetCamera(state.cityBlocks);

    $('cityStats').innerHTML =
      `Кварталов: <strong>${res.blocks} × ${res.blocks}</strong> · Зданий: <strong>${res.buildingCount}</strong><br>` +
      `Уникальных прототипов: <strong>${items.length}</strong>`;
  }

  // --- Экспорт JSON ---
  function buildExportPayload() {
    if (!state.grid) recomputeGrid();
    if (!state.grid) return null;
    const { width, height, types, colors, wallColor } = state.grid;
    const typeRows = [];
    const colorRows = [];
    const toHex = (r, g, b) =>
      '#' + ((1 << 24) + (r << 16) + (g << 8) + b).toString(16).slice(1);

    for (let y = 0; y < height; y++) {
      let tRow = '';
      const cRow = [];
      for (let x = 0; x < width; x++) {
        const i = y * width + x;
        const t = types[i];
        tRow += String(t);
        cRow.push(t === 0 ? null : toHex(colors[i * 3], colors[i * 3 + 1], colors[i * 3 + 2]));
      }
      typeRows.push(tRow);
      colorRows.push(cRow);
    }

    return {
      version: 3,
      format: 'voxel-building-facade',
      name: state.srcName,
      width,
      height,
      depth: state.depth,
      roofType: state.roofType,
      legend: { '0': 'empty', '1': 'wall', '2': 'window', '3': 'door', '4': 'roof', '5': 'tree' },
      wallColor: [wallColor.r, wallColor.g, wallColor.b],
      trees: (state.grid.treeClusters || []).map(c => ({
        minX: c.minX, maxX: c.maxX, minY: c.minY, maxY: c.maxY,
        avgColor: [c.avgColor.r, c.avgColor.g, c.avgColor.b],
        cells: c.count
      })),
      types: typeRows,
      colors: colorRows
    };
  }

  // --- События UI ---
  function bindEvents() {
    document.querySelectorAll('.step-btn').forEach(btn => {
      btn.addEventListener('click', () => setStep(btn.dataset.step));
    });
    document.querySelectorAll('.next-step-btn').forEach(btn => {
      btn.addEventListener('click', () => setStep(btn.dataset.goto));
    });

    const handleFile = (file) => {
      if (!file || !file.type.startsWith('image/')) return;
      const baseName = file.name.replace(/\.[^.]+$/, '');
      const reader = new FileReader();
      reader.onload = () => {
        const img = new Image();
        img.onload = () => {
          loadSourceImage(img, null, baseName);
          setStep('corners');
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    };

    $('fileInput').addEventListener('change', (e) => {
      handleFile(e.target.files[0]);
      e.target.value = '';
    });

    const dz = $('dropZone');
    dz.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('dragover'); });
    dz.addEventListener('dragleave', () => dz.classList.remove('dragover'));
    dz.addEventListener('drop', (e) => {
      e.preventDefault();
      dz.classList.remove('dragover');
      if (e.dataTransfer.files[0]) handleFile(e.dataTransfer.files[0]);
    });

    $('demoBtn').addEventListener('click', () => {
      const demo = Demo.createDemoPhoto();
      loadSourceImage(demo.canvas, demo.suggestedCorners, 'Тестовое здание');
      setStep('corners');
    });

    // Шаг 1
    const photoCv = $('photoCanvas');
    photoCv.addEventListener('pointerdown', (e) => {
      const rect = photoCv.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      const { x: ox, y: oy, scale } = state.photoViewport;

      let best = -1, bestDist = 26;
      state.corners.forEach((p, idx) => {
        const sx = ox + p.x * scale;
        const sy = oy + p.y * scale;
        const d = Math.hypot(mx - sx, my - sy);
        if (d < bestDist) { bestDist = d; best = idx; }
      });

      if (best >= 0) {
        state.draggingCorner = best;
        photoCv.setPointerCapture(e.pointerId);
        renderPhotoCanvas();
      }
    });

    photoCv.addEventListener('pointermove', (e) => {
      if (state.draggingCorner < 0) return;
      const rect = photoCv.getBoundingClientRect();
      const { x: ox, y: oy, scale } = state.photoViewport;
      const ix = (e.clientX - rect.left - ox) / scale;
      const iy = (e.clientY - rect.top - oy) / scale;
      state.corners[state.draggingCorner] = {
        x: Math.max(0, Math.min(state.srcW, ix)),
        y: Math.max(0, Math.min(state.srcH, iy))
      };
      state.rectDirty = true;
      renderPhotoCanvas();
      updateRectifiedPreview();
    });

    const stopCornerDrag = () => {
      if (state.draggingCorner >= 0) {
        state.draggingCorner = -1;
        renderPhotoCanvas();
        updateRectifiedPreview();
      }
    };
    photoCv.addEventListener('pointerup', stopCornerDrag);
    photoCv.addEventListener('pointercancel', stopCornerDrag);

    $('resetCornersBtn').addEventListener('click', () => {
      resetCornersToDefault();
      autoSetAspect();
      state.rectDirty = true;
      renderPhotoCanvas();
      updateRectifiedPreview();
    });

    $('autoAspectBtn').addEventListener('click', () => {
      autoSetAspect();
      state.rectDirty = true;
      updateRectifiedPreview();
    });

    $('aspectSlider').addEventListener('input', (e) => {
      state.aspect = parseFloat(e.target.value);
      $('aspectVal').textContent = state.aspect.toFixed(2);
      state.rectDirty = true;
      updateRectifiedPreview();
    });

    // Шаг 2
    const refreshGrid = () => { recomputeGrid(); renderGridCanvas(); };

    $('resSlider').addEventListener('input', (e) => {
      state.resolution = parseInt(e.target.value, 10);
      $('resVal').textContent = state.resolution;
      refreshGrid();
    });

    $('sharpSlider').addEventListener('input', (e) => {
      const pct = parseInt(e.target.value, 10);
      state.sharpness = pct / 100;
      $('sharpVal').textContent = pct + '%';
      state.sharpDirty = true;
      refreshGrid();
    });

    $('winSensSlider').addEventListener('input', (e) => {
      state.winSens = parseInt(e.target.value, 10);
      $('winSensVal').textContent = state.winSens;
      refreshGrid();
    });

    $('shadowCompSlider').addEventListener('input', (e) => {
      const pct = parseInt(e.target.value, 10);
      state.shadowComp = pct / 100;
      $('shadowCompVal').textContent = pct + '%';
      refreshGrid();
    });

    $('cleanNoiseCheck').addEventListener('change', (e) => {
      state.cleanNoise = e.target.checked;
      refreshGrid();
    });

    $('ignoreFoliageCheck').addEventListener('change', (e) => {
      state.ignoreFoliage = e.target.checked;
      refreshGrid();
    });

    $('cutSkyCheck').addEventListener('change', (e) => {
      state.cutSky = e.target.checked;
      $('skyTolWrap').classList.toggle('hidden', !state.cutSky);
      refreshGrid();
    });

    $('skyTolSlider').addEventListener('input', (e) => {
      state.skyTol = parseInt(e.target.value, 10);
      $('skyTolVal').textContent = state.skyTol;
      refreshGrid();
    });

    $('quantizeCheck').addEventListener('change', (e) => {
      state.quantize = e.target.checked;
      refreshGrid();
    });

    document.querySelectorAll('.brush-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        state.brushType = parseInt(btn.dataset.brush, 10);
        document.querySelectorAll('.brush-btn').forEach(b => b.classList.toggle('active', b === btn));
      });
    });

    $('brushSize').addEventListener('change', (e) => {
      state.brushSize = parseInt(e.target.value, 10);
    });

    $('showPhotoUnderlay').addEventListener('change', (e) => {
      state.showPhotoUnderlay = e.target.checked;
      renderGridCanvas();
    });

    $('showTypeOverlay').addEventListener('change', (e) => {
      state.showTypeOverlay = e.target.checked;
      renderGridCanvas();
    });

    $('clearEditsBtn').addEventListener('click', () => {
      if (state.manualOverrides) state.manualOverrides.fill(-1);
      refreshGrid();
    });

    const gridCv = $('gridCanvas');
    gridCv.addEventListener('contextmenu', (e) => e.preventDefault());
    gridCv.addEventListener('pointerdown', (e) => {
      state.isPainting = true;
      state.paintErase = (e.button === 2);
      gridCv.setPointerCapture(e.pointerId);
      applyBrushAtClient(e.clientX, e.clientY, state.paintErase);
    });
    gridCv.addEventListener('pointermove', (e) => {
      if (!state.isPainting) return;
      applyBrushAtClient(e.clientX, e.clientY, state.paintErase);
    });
    const stopPaint = () => { state.isPainting = false; };
    gridCv.addEventListener('pointerup', stopPaint);
    gridCv.addEventListener('pointercancel', stopPaint);

    // Шаг 3
    $('archStyleSelect').addEventListener('change', (e) => {
      state.archStyleMode = e.target.value;
      if (state.archStyleMode !== 'auto') {
        const def = ArchStyle.getStyleDefaults(state.archStyleMode);
        state.roofType = def.roofType;
        $('roofTypeSelect').value = state.roofType;
        if (state.grid) {
          const recD = Math.min(96, Math.max(16, Math.round(state.grid.width * def.depthRatio)));
          state.depth = recD;
          $('depthSlider').value = recD;
          $('depthVal').textContent = recD;
        }
      }
      rebuild3D(false);
    });

    $('bodyFormSelect').addEventListener('change', (e) => {
      state.bodyFormMode = e.target.value;
      rebuild3D(false);
    });

    $('depthSlider').addEventListener('input', (e) => {
      state.depth = parseInt(e.target.value, 10);
      $('depthVal').textContent = state.depth;
      rebuild3D(false);
    });

    $('roofTypeSelect').addEventListener('change', (e) => {
      state.roofType = e.target.value;
      rebuild3D(false);
    });

    $('ultraSharpCheck').addEventListener('change', (e) => {
      state.ultraSharp = e.target.checked;
      rebuild3D(false);
    });

    $('recessSlider').addEventListener('input', (e) => {
      state.recessDepth = parseInt(e.target.value, 10);
      $('recessVal').textContent = state.recessDepth;
      rebuild3D(false);
    });

    $('protrudeSlider').addEventListener('input', (e) => {
      state.archProtrusion = parseInt(e.target.value, 10);
      $('protrudeVal').textContent = state.archProtrusion;
      rebuild3D(false);
    });

    $('sideWindowsCheck').addEventListener('change', (e) => {
      state.sideWindows = e.target.checked;
      rebuild3D(false);
    });

    $('autoRotateCheck').addEventListener('change', (e) => {
      state.autoRotate = e.target.checked;
      if (state.scene3d) state.scene3d.setAutoRotate(state.autoRotate);
    });

    $('resetCamBtn').addEventListener('click', () => {
      if (state.scene3d) state.scene3d.resetCamera();
    });

    // Переключатели отдельных блоков 3D-модели
    const bindBlockToggle = (id, key) => {
      $(id).addEventListener('change', (e) => {
        state.blockVis[key] = e.target.checked;
        if (state.scene3d) state.scene3d.setBlockVisibility(key, state.blockVis[key]);
      });
    };
    bindBlockToggle('blkWalls', 'walls');
    bindBlockToggle('blkWindows', 'windows');
    bindBlockToggle('blkProt', 'protrusions');
    bindBlockToggle('blkRoof', 'roof');
    bindBlockToggle('blkTrees', 'trees');

    $('treeOffSlider').addEventListener('input', (e) => {
      state.treeOffset = parseInt(e.target.value, 10);
      $('treeOffVal').textContent = state.treeOffset;
      if (state.scene3d) state.scene3d.setTreesOffset(state.treeOffset);
    });

    $('addToDistrictBtn').addEventListener('click', () => {
      const snap = snapshotCurrentBuilding();
      if (!snap) return;
      state.library.push(snap);
      renderLibraryList();
      const btn = $('addToDistrictBtn');
      const prev = btn.textContent;
      btn.textContent = `Добавлено (в библиотеке: ${state.library.length})`;
      setTimeout(() => { btn.textContent = prev; }, 1600);
    });

    // Шаг 4: Район
    $('cityBlocksSelect').addEventListener('change', (e) => {
      state.cityBlocks = parseInt(e.target.value, 10);
      rebuildCity(true);
    });

    $('cityLodPreset').addEventListener('change', (e) => {
      state.cityLodPreset = e.target.value;
      if (state.cityScene) state.cityScene.setLodPreset(state.cityLodPreset);
    });

    $('regenCityBtn').addEventListener('click', () => {
      state.citySeed = Math.floor(Math.random() * 100000);
      rebuildCity(false);
    });

    $('resetCityCamBtn').addEventListener('click', () => {
      if (state.cityScene) state.cityScene.resetCamera(state.cityBlocks);
    });

    $('addPresetsBtn').addEventListener('click', () => {
      addPresetBuildingsToLibrary();
      const btn = $('addPresetsBtn');
      btn.textContent = 'Добавлено 3 дома!';
      setTimeout(() => { btn.textContent = '+ 3 типовых дома'; }, 1500);
    });

    const applyReplacement = () => {
      if (!state.cityScene) return;
      const val = $('replaceModelSelect').value;
      let item = null;
      if (val === '__current__') {
        item = snapshotCurrentBuilding();
      } else {
        item = state.library.find(b => b.id === val);
      }
      if (item) state.cityScene.replaceSelectedWithItem(item);
    };

    $('replaceSelectedBtn').addEventListener('click', applyReplacement);
    $('replaceModelSelect').addEventListener('change', applyReplacement);

    $('rotateSelectedBtn').addEventListener('click', () => {
      if (state.cityScene) state.cityScene.rotateSelected90();
    });

    $('selHeightSlider').addEventListener('input', (e) => {
      const hv = parseFloat(e.target.value);
      $('selHeightVal').textContent = hv.toFixed(2) + '×';
      if (state.cityScene) state.cityScene.setSelectedHeightScale(hv);
    });

    $('deleteSelectedBtn').addEventListener('click', () => {
      if (state.cityScene) state.cityScene.deleteSelected();
    });

    // Экспорт
    $('downloadJsonBtn').addEventListener('click', () => {
      const payload = buildExportPayload();
      if (!payload) return;
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `voxel-building-${payload.width}x${payload.height}.json`;
      a.click();
      URL.revokeObjectURL(url);
      $('exportStatus').textContent = 'Файл JSON сохранён.';
    });

    $('copyJsonBtn').addEventListener('click', async () => {
      const payload = buildExportPayload();
      if (!payload) return;
      try {
        await navigator.clipboard.writeText(JSON.stringify(payload));
        $('exportStatus').textContent = 'JSON скопирован в буфер обмена.';
      } catch (_) {
        $('exportStatus').textContent = 'Нет доступа к буферу — используйте «Скачать JSON».';
      }
    });

    window.addEventListener('resize', () => {
      if (state.step === 'corners') renderPhotoCanvas();
      else if (state.step === 'grid') renderGridCanvas();
      else if (state.step === 'view3d' && state.scene3d) state.scene3d.resize();
      else if (state.step === 'city' && state.cityScene) state.cityScene.resize();
    });
  }

  // --- Старт ---
  bindEvents();
  const demo = Demo.createDemoPhoto();
  loadSourceImage(demo.canvas, demo.suggestedCorners, 'Тестовое здание');
})(window.VoxelApp);
