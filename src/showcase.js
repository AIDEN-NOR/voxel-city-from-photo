(function (ns) {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const { Homography, Discretize, ArchStyle, Voxel3D, City, ShowcaseAssets } = ns;

  const DURATION = 180; // 3 минуты
  const CW = 1280;
  const CH = 720;

  const CHAPTERS = [
    {
      start: 0, end: 20,
      title: 'Фото → Воксельный город',
      sub: 'Из обычных фотографий реальных зданий в 3D-район прямо в браузере',
      voice: 'Привет! Сегодня покажу веб-инструмент, который превращает обычные уличные фотографии зданий в объёмные 3D-модели и собирает из них целые городские районы — прямо в браузере, без серверов и установки программ. Возьмём три совершенно разных здания: панельную пятиэтажку с деревом, классическую сталинку и современную стеклянную башню.'
    },
    {
      start: 20, end: 45,
      title: 'Шаг 1 · Выпрямление перспективы (4 угла)',
      sub: 'Матрица гомографии 3×3 и 2×2 суперсэмплинг в 2K',
      voice: 'Реальные фото всегда сняты под углом, с небом, тенями и соседними домами. На первом шаге мы просто ставим четыре маркера по углам фасада. Внутренняя перспективная сетка помогает точно попасть в ряды окон, а встроенная гомография 3 на 3 выпрямляет трапецию в ровный чёткий 2K-фасад.'
    },
    {
      start: 45, end: 70,
      title: 'Шаг 2 · Дискретизация, тени и отделение деревьев',
      sub: 'Цветная сетка клеток, автоочистка стены за листвой (inpainting)',
      voice: 'Дальше фасад разбивается на цветную сетку клеток: стены, окна, двери и крыша. Локальная компенсация теней не даёт тени от соседнего дома сломать определение окон. А зелёное дерево справа алгоритм автоматически отделяет в самостоятельный слой и аккуратно восстанавливает стену прямо за его кроной.'
    },
    {
      start: 70, end: 100,
      title: 'Шаг 3 · Объёмное 3D-здание и независимые блоки',
      sub: 'Глубокие откосы, глянцевые стёкла, 3D-дерево и 5 модульных блоков',
      voice: 'Теперь из сетки вырастает полноценное 3D-здание. Окна и двери глубоко утоплены в стену с затенёнными откосами и глянцевым стеклом, балконы и подоконники выступают вперёд, над подъездом появляется козырёк, а на крыше — ряд вентшахт. Дерево превращается в отдельную 3D-модель перед домом. Любой блок — деревья, крышу или окна — можно включать и выключать независимо.'
    },
    {
      start: 100, end: 125,
      title: 'Шаг 4 · Универсальное додумывание под любой стиль',
      sub: 'Синтез торцов из реальных патчей фото: Панелька · Сталинка · Башня',
      voice: 'Чтобы здания выглядели живо со всех 360 градусов, торцы и задний фасад синтезируются из реальных фрагментов вашего же фото — с настоящими окнами и фактурой. Панелька получает швы плит и вентшахты, сталинка — вальмовую кровлю и дымоходы, а стеклянная башня — витражи по кругу и шпили.'
    },
    {
      start: 125, end: 165,
      title: 'Шаг 5 · Тестовый район из 3 зданий и 3-уровневый LOD',
      sub: 'Плавное упрощение деталей по расстоянию: воксели → 3D-блоки → кварталы',
      voice: 'А теперь соберём из всех трёх наших зданий целый тестовый район с улицами, разметкой, дворами и парками. Посмотрите на счётчик вверху: вблизи здания отрисованы с полным 3D-рельефом и вокселями, на средней дистанции плавно переключаются в лёгкие 3D-блоки с текстурами со всех сторон, а вдали превращаются в компактные цветные силуэты. В районе можно кликнуть на любой дом, повернуть его, поменять высоту или заменить на другую модель.'
    },
    {
      start: 165, end: 180,
      title: 'Готово к работе прямо в браузере',
      sub: 'Статический проект · Three.js · JSON-экспорт · github.com/AIDEN-NOR/voxel-city-from-photo',
      voice: 'Весь проект работает полностью в браузере, без собственного бэкенда, поддерживает экспорт сетки в JSON и открыт на GitHub. Загружайте свои фотографии зданий и собирайте собственный 3D-город!'
    }
  ];

  const stage = $('stageCanvas');
  const ctx = stage.getContext('2d');

  let playing = false;
  let currentTime = 0;
  let lastFrameTs = 0;
  let showSubs = true;

  // Запись видео
  let recorder = null;
  let recordedChunks = [];
  let isRecording = false;

  // Данные 3 зданий и 3D-движки
  let buildings = []; // [{ meta, rectified, cleaned, grid, item }]
  let singleRenderer = null;
  let singleScene = null;
  let singleCamera = null;
  let singleGroup = null;
  let activeSingleIndex = -1;
  let activeSingleBuilt = null;

  let cityRenderer = null;
  let citySceneObj = null;
  let cityLodText = '';

  function fmtTime(sec) {
    const s = Math.max(0, Math.floor(sec));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${m}:${r < 10 ? '0' : ''}${r}`;
  }

  function getChapterAt(t) {
    for (let i = 0; i < CHAPTERS.length; i++) {
      if (t >= CHAPTERS[i].start && t < CHAPTERS[i].end) return { idx: i, ch: CHAPTERS[i] };
    }
    return { idx: CHAPTERS.length - 1, ch: CHAPTERS[CHAPTERS.length - 1] };
  }

  // --- Инициализация всех 3 зданий и 3D-сцен ---
  function prepareShowcaseData() {
    const rawList = ShowcaseAssets.createAllShowcaseBuildings();

    buildings = rawList.map((meta, idx) => {
      const srcCtx = meta.canvas.getContext('2d', { willReadFrequently: true });
      const srcImgData = srcCtx.getImageData(0, 0, meta.canvas.width, meta.canvas.height);
      const aspect = Homography.estimateAspectRatio(meta.corners);

      const maxRect = 768;
      const rw = aspect >= 1 ? maxRect : Math.round(maxRect * aspect);
      const rh = aspect >= 1 ? Math.round(maxRect / aspect) : maxRect;
      const rectRes = Homography.rectifyImage(srcImgData, meta.corners, rw, rh);
      const enhanced = Discretize.enhanceImageData(rectRes.imageData, 1.0, 1.06);

      const rectCanvas = document.createElement('canvas');
      rectCanvas.width = rw;
      rectCanvas.height = rh;
      rectCanvas.getContext('2d').putImageData(enhanced, 0, 0);

      const N = 84;
      const gw = aspect >= 1 ? N : Math.max(24, Math.round(N * aspect));
      const gh = aspect >= 1 ? Math.max(24, Math.round(N / aspect)) : N;

      const grid = Discretize.discretizeFacade(enhanced, gw, gh, {
        winSens: 26,
        shadowComp: 0.75,
        cleanNoise: true,
        ignoreFoliage: true,
        cutSky: false,
        skyTol: 42,
        quantize: false
      }, null);

      const cleanedCanvas = Discretize.createInpaintedFacadeCanvas(rectCanvas, grid);
      const styleDef = ArchStyle.getStyleDefaults(meta.archStyle);
      const depth = Math.max(28, Math.round(gw * styleDef.depthRatio));

      const item = {
        id: 'show_' + idx,
        name: meta.name,
        grid,
        depth,
        roofType: meta.roofType,
        archStyle: meta.archStyle,
        bodyForm: meta.bodyForm,
        sideWindows: true,
        recessDepth: 3,
        archProtrusion: 2,
        treeOffset: 9,
        ultraSharp: true,
        facadeCanvas: cleanedCanvas
      };

      return { meta, aspect, rectCanvas, cleanedCanvas, grid, item };
    });

    // Оффскрин Three.js для одиночных зданий
    singleRenderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    singleRenderer.setSize(CW, CH);
    singleRenderer.shadowMap.enabled = true;
    singleRenderer.shadowMap.type = THREE.PCFSoftShadowMap;
    singleRenderer.outputEncoding = THREE.sRGBEncoding;
    singleRenderer.toneMapping = THREE.ACESFilmicToneMapping;
    singleRenderer.toneMappingExposure = 1.06;

    singleScene = new THREE.Scene();
    singleScene.background = new THREE.Color(0x131d28);
    singleCamera = new THREE.PerspectiveCamera(40, CW / CH, 1, 2000);

    const hemi = new THREE.HemisphereLight(0xe4f1ff, 0x3b444f, 0.78);
    singleScene.add(hemi);
    const sun = new THREE.DirectionalLight(0xfff4e0, 1.25);
    sun.position.set(140, 180, 120);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    const sc = 180;
    sun.shadow.camera.left = -sc; sun.shadow.camera.right = sc;
    sun.shadow.camera.top = sc; sun.shadow.camera.bottom = -sc;
    sun.shadow.camera.far = 650;
    sun.shadow.normalBias = 0.06;
    singleScene.add(sun);

    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(900, 900),
      new THREE.MeshStandardMaterial({ color: 0x202a36, roughness: 0.95 })
    );
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    singleScene.add(ground);

    const gHelper = new THREE.GridHelper(420, 56, 0x3b4d63, 0x263342);
    gHelper.position.y = 0.03;
    singleScene.add(gHelper);

    singleGroup = new THREE.Group();
    singleScene.add(singleGroup);

    // Оффскрин Three.js для тестового района из 3 домов
    const dummyDiv = document.createElement('div');
    dummyDiv.style.width = CW + 'px';
    dummyDiv.style.height = CH + 'px';
    dummyDiv.style.position = 'fixed';
    dummyDiv.style.left = '-9999px';
    document.body.appendChild(dummyDiv);

    citySceneObj = new City.CityScene(dummyDiv);
    citySceneObj.init();
    // Включаем preserveDrawingBuffer нельзя после создания, но рендер идёт синхронно перед drawImage!
    citySceneObj.renderer.setSize(CW, CH);
    citySceneObj.camera.aspect = CW / CH;
    citySceneObj.camera.updateProjectionMatrix();
    citySceneObj.onLodStats = (st) => {
      cityLodText = `Домов: ${st.total}  |  LOD 0 (воксели): ${st.lod0}  ·  LOD 1 (360° блоки): ${st.lod1}  ·  LOD 2 (пятна): ${st.lod2}`;
    };
    citySceneObj.buildDistrict(buildings.map(b => b.item), { blocks: 5, seed: 777 });
  }

  function loadSingleBuilding(idx) {
    if (activeSingleIndex === idx && activeSingleBuilt) return;
    activeSingleIndex = idx;
    while (singleGroup.children.length > 0) {
      const ch = singleGroup.children.pop();
      Voxel3D.disposeGroup(ch);
    }
    const b = buildings[idx];
    const maxAniso = singleRenderer.capabilities.getMaxAnisotropy();
    const makeTex = (cv) => {
      if (!cv) return null;
      const t = new THREE.CanvasTexture(cv);
      t.encoding = THREE.sRGBEncoding;
      t.anisotropy = maxAniso;
      return t;
    };
    const detected = ArchStyle.detectArchStyle(b.grid);
    const facadeTex = makeTex(b.cleanedCanvas);
    const sideTex = makeTex(ArchStyle.createSideWallCanvas(b.grid, b.item.archStyle, detected.floors, b.cleanedCanvas));
    const backTex = makeTex(ArchStyle.createBackFacadeCanvas(b.cleanedCanvas));

    activeSingleBuilt = Voxel3D.buildVoxelBuildingGroup(b.grid, {
      depth: b.item.depth,
      roofType: b.item.roofType,
      archStyle: b.item.archStyle,
      bodyForm: b.item.bodyForm,
      sideWindows: true,
      recessDepth: 3,
      archProtrusion: 2,
      treeOffset: 9,
      ultraSharp: true,
      facadeTexture: facadeTex,
      sideTexture: sideTex,
      backTexture: backTex,
      castShadows: true
    });
    singleGroup.add(activeSingleBuilt.group);
  }

  // --- Вспомогательные функции отрисовки 2D-сцен ---
  function drawFitImage(img, x, y, w, h, radius) {
    const scale = Math.min(w / img.width, h / img.height);
    const dw = img.width * scale;
    const dh = img.height * scale;
    const dx = x + (w - dw) * 0.5;
    const dy = y + (h - dh) * 0.5;

    ctx.save();
    if (radius) {
      ctx.beginPath();
      ctx.roundRect(dx, dy, dw, dh, radius);
      ctx.clip();
    }
    ctx.drawImage(img, dx, dy, dw, dh);
    ctx.restore();
    return { dx, dy, dw, dh, scale };
  }

  function drawGridVisual(grid, x, y, w, h, showTreeHighlight) {
    const { width: gw, height: gh, types, colors } = grid;
    const cell = Math.min(w / gw, h / gh);
    const dw = gw * cell, dh = gh * cell;
    const ox = x + (w - dw) * 0.5;
    const oy = y + (h - dh) * 0.5;

    const overlay = {
      2: 'rgba(45, 130, 216, 0.38)',
      3: 'rgba(155, 84, 34, 0.45)',
      5: showTreeHighlight ? 'rgba(46, 184, 72, 0.65)' : null
    };

    for (let gy = 0; gy < gh; gy++) {
      for (let gx = 0; gx < gw; gx++) {
        const i = gy * gw + gx;
        const t = types[i];
        if (t === 0) continue;
        ctx.fillStyle = `rgb(${colors[i * 3]},${colors[i * 3 + 1]},${colors[i * 3 + 2]})`;
        ctx.fillRect(ox + gx * cell, oy + gy * cell, Math.ceil(cell), Math.ceil(cell));
        if (overlay[t]) {
          ctx.fillStyle = overlay[t];
          ctx.fillRect(ox + gx * cell, oy + gy * cell, Math.ceil(cell), Math.ceil(cell));
        }
      }
    }
  }

  // --- Рендер кадра по времени t (0..180 сек) ---
  function renderFrame(t) {
    ctx.fillStyle = '#0e1620';
    ctx.fillRect(0, 0, CW, CH);

    const { idx: chapIdx, ch } = getChapterAt(t);

    if (t < 20) {
      // Сцена 1: Вступление — 3 фото зданий с плавным выездом
      const p = Math.min(1, t / 3);
      const grad = ctx.createLinearGradient(0, 0, CW, CH);
      grad.addColorStop(0, '#0c1522');
      grad.addColorStop(1, '#1a2c42');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, CW, CH);

      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 42px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('Фото → Воксельный город', CW / 2, 86);
      ctx.fillStyle = '#9ec4eb';
      ctx.font = '20px system-ui, sans-serif';
      ctx.fillText('Три реальных типа зданий — один браузерный 3D-конвейер', CW / 2, 122);

      const cardW = 360, cardH = 380, gap = 36;
      const startX = (CW - (cardW * 3 + gap * 2)) / 2;
      buildings.forEach((b, i) => {
        const appear = Math.max(0, Math.min(1, (t - 1.5 - i * 1.4) / 1.2));
        const lift = (1 - appear) * 35;
        ctx.save();
        ctx.globalAlpha = appear;
        const cx = startX + i * (cardW + gap);
        const cy = 165 + lift;
        ctx.fillStyle = '#162230';
        ctx.strokeStyle = 'rgba(120, 175, 235, 0.35)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.roundRect(cx, cy, cardW, cardH, 12);
        ctx.fill();
        ctx.stroke();

        drawFitImage(b.meta.canvas, cx + 14, cy + 14, cardW - 28, cardH - 72, 8);
        ctx.fillStyle = '#f1f5f9';
        ctx.font = 'bold 18px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(b.meta.name, cx + cardW / 2, cy + cardH - 22);
        ctx.restore();
      });
    } else if (t < 45) {
      // Сцена 2: Шаг 1 — 4 угла + перспективная сетка + выпрямленный 2K-фасад
      const local = (t - 20) / 25;
      const b = buildings[0];
      const box = drawFitImage(b.meta.canvas, 34, 40, 740, 520, 10);

      // Анимация подгонки 4 углов с 0 до 0.35
      const snap = Math.min(1, local / 0.32);
      const ease = 1 - Math.pow(1 - snap, 3);
      const startCorners = [
        { x: b.meta.canvas.width * 0.1, y: b.meta.canvas.height * 0.1 },
        { x: b.meta.canvas.width * 0.9, y: b.meta.canvas.height * 0.1 },
        { x: b.meta.canvas.width * 0.9, y: b.meta.canvas.height * 0.9 },
        { x: b.meta.canvas.width * 0.1, y: b.meta.canvas.height * 0.9 }
      ];
      const curCorners = b.meta.corners.map((p, i) => ({
        x: box.dx + (startCorners[i].x + (p.x - startCorners[i].x) * ease) * box.scale,
        y: box.dy + (startCorners[i].y + (p.y - startCorners[i].y) * ease) * box.scale
      }));

      // Перспективная сетка 6×6
      const unitPts = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }];
      const H = Homography.computeHomography(unitPts, curCorners);
      if (H) {
        ctx.strokeStyle = 'rgba(255,255,255,0.52)';
        ctx.lineWidth = 1.2;
        for (let i = 1; i < 6; i++) {
          const f = i / 6;
          const a = Homography.projectPoint(H, f, 0), d = Homography.projectPoint(H, f, 1);
          ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(d.x, d.y); ctx.stroke();
          const c1 = Homography.projectPoint(H, 0, f), c2 = Homography.projectPoint(H, 1, f);
          ctx.beginPath(); ctx.moveTo(c1.x, c1.y); ctx.lineTo(c2.x, c2.y); ctx.stroke();
        }
      }

      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(curCorners[0].x, curCorners[0].y);
      for (let i = 1; i < 4; i++) ctx.lineTo(curCorners[i].x, curCorners[i].y);
      ctx.closePath();
      ctx.stroke();

      const cols = ['#ef4444', '#f59e0b', '#10b981', '#3b82f6'];
      curCorners.forEach((p, i) => {
        ctx.fillStyle = cols[i];
        ctx.beginPath(); ctx.arc(p.x, p.y, 12, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = '#fff'; ctx.lineWidth = 2.5; ctx.stroke();
        ctx.fillStyle = '#fff'; ctx.font = 'bold 13px system-ui'; ctx.textAlign = 'center';
        ctx.fillText(String(i + 1), p.x, p.y + 4.5);
      });

      // Справа — выпрямленный 2K-фасад
      const rev = Math.max(0, Math.min(1, (local - 0.3) / 0.25));
      ctx.save();
      ctx.globalAlpha = rev;
      ctx.fillStyle = '#162230';
      ctx.beginPath(); ctx.roundRect(806, 56, 440, 490, 12); ctx.fill();
      ctx.fillStyle = '#9ec4eb';
      ctx.font = 'bold 16px system-ui';
      ctx.textAlign = 'center';
      ctx.fillText('Выпрямленный 2K-фасад (гомография 3×3)', 1026, 90);
      drawFitImage(b.rectCanvas, 826, 108, 400, 418, 8);
      ctx.restore();
    } else if (t < 70) {
      // Сцена 3: Шаг 2 — Дискретная сетка + отделение дерева + очистка стены за деревом
      const local = (t - 45) / 25;
      const b = buildings[0];

      // Слева: цветная дискретная сетка с подсветкой окон и дерева
      ctx.fillStyle = '#162230';
      ctx.beginPath(); ctx.roundRect(40, 44, 575, 515, 12); ctx.fill();
      ctx.fillStyle = '#9ec4eb';
      ctx.font = 'bold 16px system-ui';
      ctx.textAlign = 'center';
      ctx.fillText('Дискретная сетка (синий = окна, зелёный = дерево)', 327, 76);
      drawGridVisual(b.grid, 62, 92, 530, 448, true);

      // Справа: до / после очистки стены за деревом (inpainting)
      ctx.fillStyle = '#162230';
      ctx.beginPath(); ctx.roundRect(660, 44, 575, 515, 12); ctx.fill();
      const showClean = local > 0.48;
      ctx.fillStyle = showClean ? '#4ade80' : '#9ec4eb';
      ctx.fillText(
        showClean ? 'После автоочистки (inpainting) стены за деревом' : 'Исходный выпрямленный фасад с деревом',
        947, 76
      );
      drawFitImage(showClean ? b.cleanedCanvas : b.rectCanvas, 682, 92, 530, 448, 8);
    } else if (t < 100) {
      // Сцена 4: Шаг 3 — 3D-облёт панельки + демонстрация переключения блоков
      const local = t - 70; // 0..30s
      loadSingleBuilding(0);
      const dims = activeSingleBuilt.dimensions;
      const maxDim = Math.max(dims.w, dims.h, dims.d);
      const angle = -0.55 + (local / 30) * Math.PI * 2.1;
      const r = maxDim * 1.48;
      singleCamera.position.set(Math.sin(angle) * r, dims.h * 0.65, Math.cos(angle) * r);
      singleCamera.lookAt(0, dims.h * 0.48, 0);

      // Демонстрация отключения/включения блоков во второй половине сцены
      const bks = activeSingleBuilt.blocks;
      bks.walls.visible = true;
      bks.protrusions.visible = true;
      bks.trees.visible = !(local > 14 && local < 18);
      bks.roof.visible = !(local > 18 && local < 21.5);
      bks.windows.visible = !(local > 21.5 && local < 24.5);

      singleRenderer.render(singleScene, singleCamera);
      ctx.drawImage(singleRenderer.domElement, 0, 0, CW, CH);

      // Бейдж активной демонстрации блока
      let badge = '3D-облёт 360° · Все блоки активны';
      if (local > 14 && local < 18) badge = 'Блок «Деревья (отдельная 3D-модель)»: скрыт → чистый фасад';
      else if (local > 18 && local < 21.5) badge = 'Блок «Крыша и вентшахты»: скрыт';
      else if (local > 21.5 && local < 24.5) badge = 'Блок «Окна (глянцевое стекло)»: скрыт';

      ctx.fillStyle = 'rgba(12, 18, 28, 0.78)';
      ctx.beginPath(); ctx.roundRect(24, 24, 520, 38, 8); ctx.fill();
      ctx.fillStyle = '#e2e8f0';
      ctx.font = 'bold 15px system-ui';
      ctx.textAlign = 'left';
      ctx.fillText(badge, 40, 48);
    } else if (t < 125) {
      // Сцена 5: 3 разных стиля подряд (Панелька → Сталинка → Башня «Сити»)
      const local = t - 100; // 0..25s
      const idx = local < 8 ? 0 : (local < 16.5 ? 1 : 2);
      const subT = local < 8 ? local / 8 : (local < 16.5 ? (local - 8) / 8.5 : (local - 16.5) / 8.5);
      loadSingleBuilding(idx);

      Object.values(activeSingleBuilt.blocks).forEach(g => { if (g) g.visible = true; });
      const dims = activeSingleBuilt.dimensions;
      const maxDim = Math.max(dims.w, dims.h, dims.d);
      const angle = -0.6 + subT * Math.PI * 1.45;
      const r = maxDim * 1.52;
      singleCamera.position.set(Math.sin(angle) * r, dims.h * 0.62, Math.cos(angle) * r);
      singleCamera.lookAt(0, dims.h * 0.48, 0);

      singleRenderer.render(singleScene, singleCamera);
      ctx.drawImage(singleRenderer.domElement, 0, 0, CW, CH);

      const labels = [
        '1 / 3 · Панельная 5-этажка (швы плит, вентшахты, козырёк, 3D-дерево)',
        '2 / 3 · Классическая сталинка (вальмовая крыша, дымоходы, 360° торцы)',
        '3 / 3 · Башня «Сити» (стеклянная корона, шпили, витражи по кругу)'
      ];
      ctx.fillStyle = 'rgba(12, 18, 28, 0.80)';
      ctx.beginPath(); ctx.roundRect(24, 24, 620, 40, 8); ctx.fill();
      ctx.fillStyle = '#7dd3fc';
      ctx.font = 'bold 16px system-ui';
      ctx.textAlign = 'left';
      ctx.fillText(labels[idx], 40, 50);
    } else {
      // Сцены 6 и 7 (125..180s): Тестовый район из всех 3 домов + пролёт через LOD 0 → LOD 1 → LOD 2
      const local = t - 125; // 0..55s
      let dist, height, angle;
      if (local < 16) {
        // Низкий уличный пролёт (LOD 0)
        const p = local / 16;
        dist = 95 + p * 45;
        height = 42 + p * 28;
        angle = 0.2 + p * 0.9;
      } else if (local < 30) {
        // Подъём на среднюю дистанцию (LOD 1)
        const p = (local - 16) / 14;
        dist = 140 + p * 170;
        height = 70 + p * 120;
        angle = 1.1 + p * 0.85;
      } else if (local < 42) {
        // Высота птичьего полёта (LOD 2)
        const p = (local - 30) / 12;
        dist = 310 + p * 210;
        height = 190 + p * 160;
        angle = 1.95 + p * 0.7;
      } else {
        // Финальный панорамный спуск
        const p = (local - 42) / 13;
        dist = 520 - p * 250;
        height = 350 - p * 190;
        angle = 2.65 + p * 0.75;
      }

      citySceneObj.camera.position.set(Math.sin(angle) * dist, height, Math.cos(angle) * dist);
      citySceneObj.camera.lookAt(0, 14, 0);
      citySceneObj._lastHudTime = 0;
      citySceneObj._updateLod();
      citySceneObj.renderer.render(citySceneObj.scene, citySceneObj.camera);
      ctx.drawImage(citySceneObj.renderer.domElement, 0, 0, CW, CH);

      // Живой HUD LOD в левом верхнем углу
      if (cityLodText) {
        ctx.fillStyle = 'rgba(12, 18, 28, 0.82)';
        ctx.beginPath(); ctx.roundRect(24, 24, 670, 38, 8); ctx.fill();
        ctx.fillStyle = '#f8fafc';
        ctx.font = 'bold 14.5px system-ui';
        ctx.textAlign = 'left';
        ctx.fillText(cityLodText, 40, 48);
      }

      // Финальная карточка в последние 8 секунд
      if (t >= 172) {
        const a = Math.min(1, (t - 172) / 2.2);
        ctx.save();
        ctx.globalAlpha = a * 0.88;
        ctx.fillStyle = '#0c141f';
        ctx.beginPath(); ctx.roundRect(CW / 2 - 360, CH / 2 - 115, 720, 200, 16); ctx.fill();
        ctx.globalAlpha = a;
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 2;
        ctx.stroke();

        ctx.fillStyle = '#ffffff';
        ctx.font = 'bold 34px system-ui';
        ctx.textAlign = 'center';
        ctx.fillText('Фото → Воксельный город', CW / 2, CH / 2 - 48);
        ctx.fillStyle = '#bae6fd';
        ctx.font = '18px system-ui';
        ctx.fillText('100% в браузере · 3D-рельеф · Типовое додумывание · Район с LOD', CW / 2, CH / 2 - 8);
        ctx.fillStyle = '#94a3b8';
        ctx.font = '16px ui-monospace, monospace';
        ctx.fillText('github.com/AIDEN-NOR/voxel-city-from-photo', CW / 2, CH / 2 + 40);
        ctx.restore();
      }
    }

    // Нижний титр и субтитры (если включены)
    if (showSubs) {
      const barH = 104;
      const gBar = ctx.createLinearGradient(0, CH - barH - 20, 0, CH);
      gBar.addColorStop(0, 'rgba(10, 16, 24, 0)');
      gBar.addColorStop(0.28, 'rgba(10, 16, 24, 0.82)');
      gBar.addColorStop(1, 'rgba(10, 16, 24, 0.94)');
      ctx.fillStyle = gBar;
      ctx.fillRect(0, CH - barH - 20, CW, barH + 20);

      ctx.fillStyle = '#38bdf8';
      ctx.font = 'bold 17px system-ui, sans-serif';
      ctx.textAlign = 'left';
      ctx.fillText(ch.title, 32, CH - 64);

      ctx.fillStyle = '#e2e8f0';
      ctx.font = '15px system-ui, sans-serif';
      ctx.fillText(ch.sub, 32, CH - 38);
    }

    // Тонкая полоса прогресса в самом низу
    ctx.fillStyle = 'rgba(255,255,255,0.18)';
    ctx.fillRect(0, CH - 5, CW, 5);
    ctx.fillStyle = '#38bdf8';
    ctx.fillRect(0, CH - 5, CW * (t / DURATION), 5);

    // Обновляем UI
    $('timeReadout').textContent = `${fmtTime(t)} / 3:00`;
    $('seekBar').value = t.toFixed(1);
    $('prompterText').textContent = ch.voice;
    document.querySelectorAll('.chap-btn').forEach((b, i) => {
      b.classList.toggle('active', i === chapIdx);
    });
  }

  function loop(ts) {
    requestAnimationFrame(loop);
    if (!lastFrameTs) lastFrameTs = ts;
    const dt = Math.min(0.1, (ts - lastFrameTs) / 1000);
    lastFrameTs = ts;

    if (playing) {
      currentTime += dt;
      if (currentTime >= DURATION) {
        currentTime = DURATION;
        playing = false;
        $('playBtn').textContent = '▶ Старт';
        if (isRecording) stopRecording();
      }
    }
    renderFrame(currentTime);
  }

  // --- Запись видео в .webm ---
  function startRecording() {
    if (typeof MediaRecorder === 'undefined') {
      $('recStatus').textContent = 'Ваш браузер не поддерживает MediaRecorder для записи видео.';
      return;
    }
    recordedChunks = [];
    const stream = stage.captureStream(30);
    const mime = MediaRecorder.isTypeSupported('video/webm;codecs=vp9')
      ? 'video/webm;codecs=vp9'
      : 'video/webm';
    recorder = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 6000000 });
    recorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) recordedChunks.push(e.data);
    };
    recorder.onstop = () => {
      const blob = new Blob(recordedChunks, { type: mime });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'voxel-city-showcase-3min.webm';
      a.click();
      URL.revokeObjectURL(url);
      $('recStatus').textContent = 'Видеофайл voxel-city-showcase-3min.webm сохранён!';
    };

    currentTime = 0;
    playing = true;
    isRecording = true;
    $('playBtn').textContent = '⏸ Пауза';
    $('recordBtn').textContent = '⏹ Остановить и скачать';
    $('recordBtn').classList.add('recording');
    $('recStatus').textContent = 'Идёт запись 3-минутного ролика (1280×720, 30 fps)… Не сворачивайте вкладку.';
    recorder.start(500);
  }

  function stopRecording() {
    if (!isRecording) return;
    isRecording = false;
    $('recordBtn').textContent = '● Записать видео (.webm)';
    $('recordBtn').classList.remove('recording');
    if (recorder && recorder.state !== 'inactive') {
      recorder.stop();
    }
  }

  // --- Привязка UI ---
  function initUI() {
    const bar = $('chaptersBar');
    CHAPTERS.forEach((ch, idx) => {
      const btn = document.createElement('button');
      btn.className = 'chap-btn';
      btn.textContent = `${fmtTime(ch.start)} · ${ch.title.replace(/^Шаг \d+ · /, '')}`;
      btn.addEventListener('click', () => {
        currentTime = ch.start;
        renderFrame(currentTime);
      });
      bar.appendChild(btn);
    });

    $('playBtn').addEventListener('click', () => {
      if (currentTime >= DURATION) currentTime = 0;
      playing = !playing;
      $('playBtn').textContent = playing ? '⏸ Пауза' : '▶ Старт';
    });

    $('restartBtn').addEventListener('click', () => {
      currentTime = 0;
      playing = true;
      $('playBtn').textContent = '⏸ Пауза';
    });

    $('seekBar').addEventListener('input', (e) => {
      currentTime = parseFloat(e.target.value);
      renderFrame(currentTime);
    });

    $('subsCheck').addEventListener('change', (e) => {
      showSubs = e.target.checked;
      renderFrame(currentTime);
    });

    $('recordBtn').addEventListener('click', () => {
      if (isRecording) stopRecording();
      else startRecording();
    });
  }

  initUI();
  prepareShowcaseData();
  renderFrame(0);
  requestAnimationFrame(loop);
})(window.VoxelApp);
