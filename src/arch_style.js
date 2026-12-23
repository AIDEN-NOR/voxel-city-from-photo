window.VoxelApp = window.VoxelApp || {};

(function (ns) {
  'use strict';

  const { TYPE_EMPTY, TYPE_WALL, TYPE_WINDOW, TYPE_TREE } = ns.Discretize;

  function clampByte(v) {
    return v < 0 ? 0 : (v > 255 ? 255 : Math.round(v));
  }

  function rgb(r, g, b, a) {
    return a !== undefined
      ? `rgba(${clampByte(r)},${clampByte(g)},${clampByte(b)},${a})`
      : `rgb(${clampByte(r)},${clampByte(g)},${clampByte(b)})`;
  }

  function detectFloorRows(grid) {
    const W = grid.width;
    const H = grid.height;
    const rowWins = new Float32Array(H);

    for (let gy = 0; gy < H; gy++) {
      let cnt = 0;
      for (let gx = 0; gx < W; gx++) {
        if (grid.types[gy * W + gx] === TYPE_WINDOW) cnt++;
      }
      rowWins[gy] = cnt / Math.max(1, W);
    }

    const floors = [];
    let inBand = false;
    let startY = 0;
    const thr = 0.06;

    for (let gy = 0; gy < H; gy++) {
      if (rowWins[gy] >= thr && !inBand) {
        inBand = true;
        startY = gy;
      } else if ((rowWins[gy] < thr || gy === H - 1) && inBand) {
        inBand = false;
        const endY = gy;
        if (endY - startY >= Math.max(2, Math.floor(H * 0.025))) {
          floors.push({
            yTop: startY / H,
            yBot: endY / H,
            yMid: ((startY + endY) * 0.5) / H
          });
        }
      }
    }

    if (floors.length < 2) {
      const estFloors = Math.max(3, Math.min(12, Math.round((H / Math.max(1, W)) * 4.5)));
      const fallback = [];
      for (let i = 0; i < estFloors; i++) {
        const y0 = 0.08 + (i / estFloors) * 0.82;
        const h = (0.82 / estFloors) * 0.52;
        fallback.push({ yTop: y0, yBot: y0 + h, yMid: y0 + h * 0.5 });
      }
      return fallback;
    }
    return floors;
  }

  /**
   * Автоматически определяет стиль и рекомендуемую 3D-форму корпуса по фото.
   */
  function detectArchStyle(grid) {
    const wc = grid.wallColor;
    const W = grid.width;
    const H = grid.height;
    const ratioHW = H / Math.max(1, W);

    let winCells = 0, totalSolid = 0;
    for (let i = 0; i < grid.types.length; i++) {
      if (grid.types[i] !== 0) totalSolid++;
      if (grid.types[i] === TYPE_WINDOW) winCells++;
    }
    const winRatio = winCells / Math.max(1, totalSolid);
    const floors = detectFloorRows(grid);

    const warmth = wc.r - wc.b;
    const redness = wc.r - wc.g;
    const luma = 0.299 * wc.r + 0.587 * wc.g + 0.114 * wc.b;

    let style = 'panel';
    let label = 'Панельный дом';
    let bodyForm = 'section';

    if ((winRatio > 0.32 && warmth < 14) || (wc.b > wc.r + 6 && luma < 165) || (ratioHW > 1.75 && warmth < 16)) {
      style = 'modern';
      label = 'Современная башня (стекло-бетон)';
      bodyForm = ratioHW >= 1.5 ? 'tower' : 'section';
    } else if (ratioHW >= 1.75) {
      style = 'stalinka';
      label = 'Высотка / небоскрёб';
      bodyForm = 'setback';
    } else if (redness > 24 && warmth > 36 && luma < 175) {
      style = 'brick';
      label = 'Кирпичный дом';
      bodyForm = 'section';
    } else if (warmth > 22 && luma > 165 && floors.length <= 6) {
      style = 'stalinka';
      label = 'Сталинка / классика';
      bodyForm = 'section';
    }

    return { style, label, bodyForm, floors };
  }

  function getStyleDefaults(style) {
    switch (style) {
      case 'stalinka':
        return { depthRatio: 0.58, roofType: 'hip', label: 'Сталинка / классика' };
      case 'brick':
        return { depthRatio: 0.54, roofType: 'gable', label: 'Кирпичный дом' };
      case 'modern':
        return { depthRatio: 0.68, roofType: 'flat', label: 'Стекло-бетон (башня)' };
      case 'panel':
      default:
        return { depthRatio: 0.52, roofType: 'parapet', label: 'Панельный дом' };
    }
  }

  /**
   * Синтезирует текстуру ТОРЦЕВОЙ стены (±X) непосредственно из реальных патчей загруженного 2K-фото!
   * Находит на фото:
   *  - реальные чистые полосы стены (фактура, швы плит, кирпич, цоколь, карниз)
   *  - реальные вертикальные полосы с окнами (настоящие рамы, откосы, остекление, точная высота этажей)
   * и собирает из них цельный, фотореалистичный торец под ЛЮБОЕ здание (от хрущёвки до Москва-Сити).
   */
  function createSideWallCanvas(grid, style, floors, cleanedFacadeCanvas) {
    // Если есть очищенное 2K-фото фасада — синтезируем торец из реальных патчей фото
    if (cleanedFacadeCanvas && cleanedFacadeCanvas.width >= 64 && cleanedFacadeCanvas.height >= 64) {
      const fw = cleanedFacadeCanvas.width;
      const fh = cleanedFacadeCanvas.height;
      const sw = Math.min(768, Math.max(384, Math.round(fw * 0.65)));
      const sh = Math.min(1024, fh);

      const c = document.createElement('canvas');
      c.width = sw;
      c.height = sh;
      const ctx = c.getContext('2d');

      const W = grid.width;
      const H = grid.height;

      // Считаем по каждому столбцу сетки: сколько там стены, окон и деревьев
      const colWall = new Float32Array(W);
      const colWin = new Float32Array(W);
      const colClean = new Float32Array(W);

      for (let gx = 0; gx < W; gx++) {
        let wCnt = 0, winCnt = 0, badCnt = 0;
        for (let gy = 0; gy < H; gy++) {
          const t = grid.types[gy * W + gx];
          if (t === TYPE_WALL) wCnt++;
          else if (t === TYPE_WINDOW) winCnt++;
          else if (t === TYPE_EMPTY || t === TYPE_TREE) badCnt++;
        }
        colWall[gx] = wCnt / H;
        colWin[gx] = winCnt / H;
        colClean[gx] = 1 - badCnt / H;
      }

      // Для стеклянных башен / небоскрёбов: берём лучшую чистую центральную секцию витража с фото
      if (style === 'modern') {
        const sliceW = Math.max(32, Math.round(fw * 0.55));
        let bestX0 = Math.round((fw - sliceW) * 0.5);
        // Выбираем самый чистый диапазон (без деревьев)
        let bestScore = -1;
        for (let step = 0; step <= 6; step++) {
          const gx0 = Math.floor((step / 10) * W);
          const gx1 = Math.min(W, gx0 + Math.floor(W * 0.55));
          let sc = 0;
          for (let x = gx0; x < gx1; x++) sc += colClean[x] + colWin[x] * 0.5;
          if (sc > bestScore) {
            bestScore = sc;
            bestX0 = Math.round((gx0 / W) * fw);
          }
        }
        const safeW = Math.min(sliceW, fw - bestX0);
        ctx.drawImage(cleanedFacadeCanvas, bestX0, 0, safeW, fh, 0, 0, sw, sh);
        // Лёгкое боковое затенение для объёма
        ctx.fillStyle = 'rgba(14, 22, 34, 0.09)';
        ctx.fillRect(0, 0, sw, sh);
        return c;
      }

      // Для жилых/исторических зданий (панелька, сталинка, кирпич):
      // 1. Находим самую чистую вертикальную полосу СТЕНЫ (для фона и углов торца)
      const wallStripCols = Math.max(3, Math.round(W * 0.08));
      let bestWallGx = 0, bestWallScore = -1;
      for (let gx = 1; gx <= W - wallStripCols - 1; gx++) {
        let sc = 0;
        for (let k = 0; k < wallStripCols; k++) {
          sc += colWall[gx + k] * 2.0 + colClean[gx + k] - colWin[gx + k] * 3.0;
        }
        if (sc > bestWallScore) {
          bestWallScore = sc;
          bestWallGx = gx;
        }
      }

      // 2. Находим самую чистую вертикальную полосу ОКОННОГО ПРОЛЁТА (реальные окна этого дома!)
      const winBayCols = Math.max(6, Math.round(W * 0.16));
      let bestWinGx = Math.floor(W * 0.25), bestWinScore = -1;
      for (let gx = 2; gx <= W - winBayCols - 2; gx++) {
        let sc = 0;
        for (let k = 0; k < winBayCols; k++) {
          sc += colWin[gx + k] * 2.5 + colClean[gx + k] * 1.5;
        }
        if (sc > bestWinScore) {
          bestWinScore = sc;
          bestWinGx = gx;
        }
      }

      // Заполняем весь торец реальной вертикальной текстурой стены с фото (зеркаля чередующиеся полосы, чтобы не было швов!)
      const wx0 = Math.round((bestWallGx / W) * fw);
      const ww = Math.max(12, Math.round((wallStripCols / W) * fw));
      const tileW = Math.max(24, Math.round(sw / 5));
      for (let tx = 0; tx < sw; tx += tileW) {
        const flip = ((tx / tileW) | 0) % 2 === 1;
        ctx.save();
        if (flip) {
          ctx.translate(tx + tileW, 0);
          ctx.scale(-1, 1);
          ctx.drawImage(cleanedFacadeCanvas, wx0, 0, ww, fh, 0, 0, tileW + 1, sh);
        } else {
          ctx.drawImage(cleanedFacadeCanvas, wx0, 0, ww, fh, tx, 0, tileW + 1, sh);
        }
        ctx.restore();
      }

      // Вставляем 2 реальных оконных пролёта с фото на торец (с мягкими краями),
      // чтобы окна, рамы и уровни этажей на торце на 100% совпадали с передним фасадом!
      const bx0 = Math.round((bestWinGx / W) * fw);
      const bw = Math.max(24, Math.round((winBayCols / W) * fw));
      const dstBayW = Math.round(sw * 0.26);
      const bayPositions = [Math.round(sw * 0.16), Math.round(sw * 0.58)];

      bayPositions.forEach((dstX) => {
        ctx.drawImage(cleanedFacadeCanvas, bx0, 0, bw, fh, dstX, 0, dstBayW, sh);
      });

      // Для панельного дома добавляем характерные тонкие светлые швы торцевых панелей (как на референсе хрущёвки)
      if (style === 'panel') {
        ctx.strokeStyle = 'rgba(230, 226, 218, 0.35)';
        ctx.lineWidth = 2;
        [0.02, 0.5, 0.98].forEach((fx) => {
          const x = Math.round(sw * fx);
          ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, sh); ctx.stroke();
        });
      }

      // Лёгкое боковое освещение + затемнение у углов
      const edgeGrad = ctx.createLinearGradient(0, 0, sw, 0);
      edgeGrad.addColorStop(0, 'rgba(15, 20, 28, 0.16)');
      edgeGrad.addColorStop(0.12, 'rgba(15, 20, 28, 0.04)');
      edgeGrad.addColorStop(0.88, 'rgba(15, 20, 28, 0.04)');
      edgeGrad.addColorStop(1, 'rgba(15, 20, 28, 0.16)');
      ctx.fillStyle = edgeGrad;
      ctx.fillRect(0, 0, sw, sh);

      return c;
    }

    // Запасной вариант (если нет 2K-холста)
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 256;
    const ctx = c.getContext('2d');
    const wc = grid.wallColor;
    ctx.fillStyle = rgb(wc.r * 0.92, wc.g * 0.92, wc.b * 0.92);
    ctx.fillRect(0, 0, 256, 256);
    return c;
  }

  /**
   * Создаёт текстуру ЗАДНЕГО фасада (-Z) на основе очищенного переднего 2K-фасада.
   */
  function createBackFacadeCanvas(cleanedFacadeCanvas) {
    const cw = cleanedFacadeCanvas.width;
    const ch = cleanedFacadeCanvas.height;
    const c = document.createElement('canvas');
    c.width = cw;
    c.height = ch;
    const ctx = c.getContext('2d');

    ctx.translate(cw, 0);
    ctx.scale(-1, 1);
    ctx.drawImage(cleanedFacadeCanvas, 0, 0);
    ctx.setTransform(1, 0, 0, 1, 0, 0);

    ctx.fillStyle = 'rgba(18, 26, 36, 0.08)';
    ctx.fillRect(0, 0, cw, ch);
    return c;
  }

  /**
   * Генерирует текстуру крыши в зависимости от стиля здания.
   */
  function createRoofCanvas(grid, style) {
    const cw = 256, ch = 256;
    const c = document.createElement('canvas');
    c.width = cw;
    c.height = ch;
    const ctx = c.getContext('2d');
    const wc = grid.wallColor;

    if (style === 'stalinka' || style === 'brick') {
      const r = style === 'brick' ? 124 : 98;
      const g = style === 'brick' ? 66 : 104;
      const b = style === 'brick' ? 54 : 102;
      ctx.fillStyle = rgb(r, g, b);
      ctx.fillRect(0, 0, cw, ch);
      ctx.strokeStyle = 'rgba(0,0,0,0.22)';
      ctx.lineWidth = 2;
      for (let x = 0; x < cw; x += 16) {
        ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, ch); ctx.stroke();
      }
    } else {
      ctx.fillStyle = '#4c5259';
      ctx.fillRect(0, 0, cw, ch);
      ctx.strokeStyle = 'rgba(255,255,255,0.06)';
      ctx.lineWidth = 2;
      for (let y = 16; y < ch - 16; y += 24) {
        ctx.beginPath(); ctx.moveTo(12, y); ctx.lineTo(cw - 12, y); ctx.stroke();
      }
      ctx.strokeStyle = rgb(wc.r * 0.88, wc.g * 0.88, wc.b * 0.88);
      ctx.lineWidth = 14;
      ctx.strokeRect(7, 7, cw - 14, ch - 14);
    }
    return c;
  }

  ns.ArchStyle = {
    detectFloorRows,
    detectArchStyle,
    getStyleDefaults,
    createSideWallCanvas,
    createBackFacadeCanvas,
    createRoofCanvas
  };
})(window.VoxelApp);
