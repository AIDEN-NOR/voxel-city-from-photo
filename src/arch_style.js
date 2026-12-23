window.VoxelApp = window.VoxelApp || {};

(function (ns) {
  'use strict';

  const { TYPE_WINDOW } = ns.Discretize;

  function clampByte(v) {
    return v < 0 ? 0 : (v > 255 ? 255 : Math.round(v));
  }

  function rgb(r, g, b, a) {
    return a !== undefined
      ? `rgba(${clampByte(r)},${clampByte(g)},${clampByte(b)},${a})`
      : `rgb(${clampByte(r)},${clampByte(g)},${clampByte(b)})`;
  }

  /**
   * Находит вертикальные интервалы этажей (где идут ряды окон) на основе дискретной сетки.
   * Возвращает нормализованные позиции [0..1] (0 = верх, 1 = низ) центров этажей.
   */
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

    // Ищем полосы (пики) оконных рядов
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

    // Если явных рядов мало (например, сложный фасад), строим равномерную сетку 5 этажей
    if (floors.length < 2) {
      const estFloors = Math.max(3, Math.min(9, Math.round((H / Math.max(1, W)) * 4.5)));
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
   * Автоматически определяет наиболее подходящий архитектурный тип здания по фото.
   * Возвращает: 'panel' | 'stalinka' | 'brick' | 'modern'
   */
  function detectArchStyle(grid) {
    const wc = grid.wallColor;
    const W = grid.width;
    const H = grid.height;
    let winCells = 0, totalSolid = 0;
    for (let i = 0; i < grid.types.length; i++) {
      if (grid.types[i] !== 0) totalSolid++;
      if (grid.types[i] === TYPE_WINDOW) winCells++;
    }
    const winRatio = winCells / Math.max(1, totalSolid);
    const floors = detectFloorRows(grid);

    const warmth = wc.r - wc.b; // положительный = тёплый (кирпич/охра), отрицательный = холодный (стекло/бетон)
    const redness = wc.r - wc.g;
    const luma = 0.299 * wc.r + 0.587 * wc.g + 0.114 * wc.b;

    // 1. Стеклянная / современная башня: много остекления или холодный сине-серый тон + высокая
    if ((winRatio > 0.34 && warmth < 10) || (wc.b > wc.r + 8 && luma < 155)) {
      return { style: 'modern', label: 'Стекло-бетон (современный)', floors };
    }
    // 2. Кирпичный дом: выраженный терракотовый/красно-коричневый оттенок
    if (redness > 24 && warmth > 36 && luma < 175) {
      return { style: 'brick', label: 'Кирпичный дом', floors };
    }
    // 3. Сталинка: светлая тёплая штукатурка (песочный/кремовый), обычно 3–6 этажей
    if (warmth > 22 && luma > 165 && floors.length <= 6) {
      return { style: 'stalinka', label: 'Сталинка / классика', floors };
    }
    // 4. По умолчанию — панельный дом / хрущёвка
    return { style: 'panel', label: 'Панельный дом (хрущёвка/брежневка)', floors };
  }

  /**
   * Возвращает рекомендуемые архитектурные параметры (глубина относительно ширины, крыша и т.д.).
   */
  function getStyleDefaults(style) {
    switch (style) {
      case 'stalinka':
        return { depthRatio: 0.58, roofType: 'hip', label: 'Сталинка / классика' };
      case 'brick':
        return { depthRatio: 0.54, roofType: 'gable', label: 'Кирпичный дом' };
      case 'modern':
        return { depthRatio: 0.66, roofType: 'flat', label: 'Стекло-бетон (башня)' };
      case 'panel':
      default:
        return { depthRatio: 0.52, roofType: 'parapet', label: 'Панельный дом' };
    }
  }

  /**
   * Генерирует чёткую процедурную текстуру ТОРЦЕВОЙ стены (±X) в стиле здания,
   * точно согласованную по цвету стен и уровням этажей с исходным фото.
   */
  function createSideWallCanvas(grid, style, floors) {
    const cw = 384;
    const ch = 512;
    const c = document.createElement('canvas');
    c.width = cw;
    c.height = ch;
    const ctx = c.getContext('2d');

    const wc = grid.wallColor;
    // Базовый цвет стены чуть приглушён (боковое освещение)
    const baseR = wc.r * 0.96, baseG = wc.g * 0.96, baseB = wc.b * 0.96;

    // Вертикальный градиент (внизу чуть темнее у земли)
    const grad = ctx.createLinearGradient(0, 0, 0, ch);
    grad.addColorStop(0, rgb(baseR * 1.04, baseG * 1.04, baseB * 1.04));
    grad.addColorStop(0.85, rgb(baseR * 0.95, baseG * 0.95, baseB * 0.95));
    grad.addColorStop(1, rgb(baseR * 0.72, baseG * 0.72, baseB * 0.72));
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, cw, ch);

    // Лёгкая фактура материала
    for (let i = 0; i < 1600; i++) {
      const px = (i * 73) % cw;
      const py = (i * 137) % ch;
      const d = ((i % 7) - 3) * 4;
      ctx.fillStyle = rgb(baseR + d, baseG + d, baseB + d, 0.28);
      ctx.fillRect(px, py, 3, 2);
    }

    // Цоколь
    const plinthH = Math.round(ch * 0.085);
    ctx.fillStyle = rgb(baseR * 0.62, baseG * 0.62, baseB * 0.64);
    ctx.fillRect(0, ch - plinthH, cw, plinthH);
    ctx.fillStyle = 'rgba(0,0,0,0.22)';
    ctx.fillRect(0, ch - plinthH, cw, 3);

    const fList = floors && floors.length ? floors : detectFloorRows(grid);

    if (style === 'panel') {
      // Швы железобетонных панелей (3 вертикальных секции + горизонтальные межэтажные швы)
      ctx.strokeStyle = 'rgba(25, 30, 38, 0.30)';
      ctx.lineWidth = 2;
      const cols = 3;
      for (let k = 1; k < cols; k++) {
        const x = Math.round((k / cols) * cw);
        ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, ch - plinthH); ctx.stroke();
      }
      fList.forEach((f) => {
        const ySeam = Math.round(Math.max(8, (f.yTop - 0.02) * ch));
        ctx.beginPath(); ctx.moveTo(0, ySeam); ctx.lineTo(cw, ySeam); ctx.stroke();
      });
      // На торце панельки обычно 1–2 аккуратных окна (или глухой торец с узким окном)
      fList.forEach((f) => {
        const wy = Math.round(f.yTop * ch);
        const wh = Math.max(18, Math.round((f.yBot - f.yTop) * ch * 0.85));
        const ww = Math.round(cw * 0.14);
        const xs = [Math.round(cw * 0.19), Math.round(cw * 0.67)];
        xs.forEach((wx) => {
          ctx.fillStyle = 'rgba(0,0,0,0.28)';
          ctx.fillRect(wx - 2, wy - 2, ww + 4, wh + 4);
          ctx.fillStyle = '#243547';
          ctx.fillRect(wx, wy, ww, wh);
          ctx.strokeStyle = '#d6dce2';
          ctx.lineWidth = 2;
          ctx.strokeRect(wx + 2, wy + 2, ww - 4, wh - 4);
          ctx.beginPath();
          ctx.moveTo(wx + ww * 0.5, wy); ctx.lineTo(wx + ww * 0.5, wy + wh);
          ctx.stroke();
        });
      });
    } else if (style === 'stalinka') {
      // Выраженный верхний карниз и межэтажные тяги + руст цоколя
      ctx.fillStyle = rgb(baseR + 28, baseG + 26, baseB + 22);
      ctx.fillRect(0, 0, cw, 14);
      ctx.fillStyle = 'rgba(0,0,0,0.25)';
      ctx.fillRect(0, 14, cw, 4);

      // Пилястры по краям
      ctx.fillStyle = rgb(baseR + 14, baseG + 12, baseB + 10);
      ctx.fillRect(0, 14, 18, ch - plinthH - 14);
      ctx.fillRect(cw - 18, 14, 18, ch - plinthH - 14);

      // Высокие классические окна с белыми наличниками
      fList.forEach((f, idx) => {
        const wy = Math.round(f.yTop * ch);
        const wh = Math.max(22, Math.round((f.yBot - f.yTop) * ch * 0.92));
        if (idx === 1 || idx === fList.length - 1) {
          ctx.fillStyle = rgb(baseR + 22, baseG + 20, baseB + 16);
          ctx.fillRect(0, wy + wh + 6, cw, 6);
        }
        const ww = Math.round(cw * 0.16);
        const xs = [Math.round(cw * 0.16), Math.round(cw * 0.42), Math.round(cw * 0.68)];
        xs.forEach((wx) => {
          ctx.fillStyle = rgb(baseR + 34, baseG + 32, baseB + 28);
          ctx.fillRect(wx - 5, wy - 5, ww + 10, wh + 10);
          ctx.fillStyle = '#1b2836';
          ctx.fillRect(wx, wy, ww, wh);
          ctx.strokeStyle = '#ece6dc';
          ctx.lineWidth = 2.5;
          ctx.strokeRect(wx + 2, wy + 2, ww - 4, wh - 4);
          ctx.beginPath();
          ctx.moveTo(wx + ww * 0.5, wy); ctx.lineTo(wx + ww * 0.5, wy + wh);
          ctx.moveTo(wx, wy + wh * 0.35); ctx.lineTo(wx + ww, wy + wh * 0.35);
          ctx.stroke();
        });
      });
    } else if (style === 'brick') {
      // Кирпичная кладка
      ctx.strokeStyle = 'rgba(40, 22, 16, 0.18)';
      ctx.lineWidth = 1;
      for (let y = 0; y < ch - plinthH; y += 8) {
        ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(cw, y); ctx.stroke();
      }
      fList.forEach((f) => {
        const wy = Math.round(f.yTop * ch);
        const wh = Math.max(20, Math.round((f.yBot - f.yTop) * ch * 0.85));
        const ww = Math.round(cw * 0.16);
        const xs = [Math.round(cw * 0.22), Math.round(cw * 0.62)];
        xs.forEach((wx) => {
          // Бетонная перемычка над окном
          ctx.fillStyle = rgb(baseR + 38, baseG + 36, baseB + 34);
          ctx.fillRect(wx - 4, wy - 7, ww + 8, 6);
          ctx.fillStyle = '#1d2a38';
          ctx.fillRect(wx, wy, ww, wh);
          ctx.strokeStyle = '#d4d8dc';
          ctx.lineWidth = 2;
          ctx.strokeRect(wx + 2, wy + 2, ww - 4, wh - 4);
        });
      });
    } else {
      // 'modern' — ленточное витражное остекление
      fList.forEach((f) => {
        const wy = Math.round(f.yTop * ch);
        const wh = Math.max(20, Math.round((f.yBot - f.yTop) * ch * 0.9));
        const glassGrad = ctx.createLinearGradient(0, wy, 0, wy + wh);
        glassGrad.addColorStop(0, '#1e354d');
        glassGrad.addColorStop(0.5, '#2d4d6e');
        glassGrad.addColorStop(1, '#162738');
        ctx.fillStyle = glassGrad;
        ctx.fillRect(14, wy, cw - 28, wh);
        // Вертикальные импосты
        ctx.strokeStyle = rgb(baseR * 0.8, baseG * 0.85, baseB * 0.9);
        ctx.lineWidth = 3;
        for (let k = 1; k <= 5; k++) {
          const x = 14 + ((cw - 28) * k) / 6;
          ctx.beginPath(); ctx.moveTo(x, wy); ctx.lineTo(x, wy + wh); ctx.stroke();
        }
      });
    }

    return c;
  }

  /**
   * Создаёт текстуру ЗАДНЕГО фасада (-Z) на основе очищенного переднего 2K-фасада
   * (зеркалирует для разнообразия и слегка приглушает, чтобы задняя сторона выглядела естественно).
   */
  function createBackFacadeCanvas(cleanedFacadeCanvas) {
    const cw = cleanedFacadeCanvas.width;
    const ch = cleanedFacadeCanvas.height;
    const c = document.createElement('canvas');
    c.width = cw;
    c.height = ch;
    const ctx = c.getContext('2d');

    // Зеркалим по горизонтали, чтобы задний фасад не выглядел механической копией
    ctx.translate(cw, 0);
    ctx.scale(-1, 1);
    ctx.drawImage(cleanedFacadeCanvas, 0, 0);
    ctx.setTransform(1, 0, 0, 1, 0, 0);

    // Лёгкая дворово-теневая тонировка (8%)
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
      // Фальцевая / черепичная кровля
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
      // Плоская битумно-гравийная кровля с парапетом
      ctx.fillStyle = '#4c5259';
      ctx.fillRect(0, 0, cw, ch);
      ctx.strokeStyle = 'rgba(255,255,255,0.06)';
      ctx.lineWidth = 2;
      for (let y = 16; y < ch - 16; y += 24) {
        ctx.beginPath(); ctx.moveTo(12, y); ctx.lineTo(cw - 12, y); ctx.stroke();
      }
      // Светлый бортик парапета по периметру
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
