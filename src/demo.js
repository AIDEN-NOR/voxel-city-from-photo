window.VoxelApp = window.VoxelApp || {};

(function (ns) {
  'use strict';

  /**
   * Генерирует синтетическое «уличное фото» здания с перспективным искажением,
   * небом, тенью на части фасада, окнами, дверью и веткой дерева для быстрой проверки конвейера.
   */
  function createDemoPhoto() {
    const W = 900, H = 680;
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');

    // 1. Небо с градиентом и облаком
    const sky = ctx.createLinearGradient(0, 0, 0, H * 0.8);
    sky.addColorStop(0, '#5a9be0');
    sky.addColorStop(0.65, '#a8cdf2');
    sky.addColorStop(1, '#dce9f5');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, W, H);

    ctx.fillStyle = 'rgba(255,255,255,0.55)';
    ctx.beginPath();
    ctx.ellipse(170, 120, 120, 34, 0, 0, Math.PI * 2);
    ctx.ellipse(730, 95, 110, 28, 0, 0, Math.PI * 2);
    ctx.fill();

    // 2. Асфальт/тротуар
    ctx.fillStyle = '#596068';
    ctx.fillRect(0, H * 0.82, W, H * 0.18);

    // 3. Соседнее здание слева (фон)
    ctx.fillStyle = '#8b939c';
    ctx.fillRect(0, 210, 175, 380);
    ctx.fillStyle = '#4f5861';
    for (let r = 0; r < 4; r++) {
      ctx.fillRect(28, 250 + r * 72, 42, 46);
      ctx.fillRect(92, 250 + r * 72, 42, 46);
    }

    // 4. Целевой фасад в перспективе (4 угла)
    // Специально делаем трапецию, как при съёмке с земли под углом
    const quad = [
      { x: 255, y: 120 }, // TL
      { x: 645, y: 78 },  // TR
      { x: 690, y: 585 }, // BR
      { x: 225, y: 560 }  // BL
    ];

    // Боковая грань дома справа (в тени)
    ctx.fillStyle = '#a37b5c';
    ctx.beginPath();
    ctx.moveTo(quad[1].x, quad[1].y);
    ctx.lineTo(785, 145);
    ctx.lineTo(800, 560);
    ctx.lineTo(quad[2].x, quad[2].y);
    ctx.closePath();
    ctx.fill();

    // Рисуем сам фасад на плоском холсте, затем переносим в перспективу через гомографию
    const fw = 420, fh = 540;
    const fc = document.createElement('canvas');
    fc.width = fw;
    fc.height = fh;
    const fx = fc.getContext('2d');

    // Штукатурка тёплого песочно-терракотового оттенка
    const wallGrad = fx.createLinearGradient(0, 0, fw, fh);
    wallGrad.addColorStop(0, '#dfb892');
    wallGrad.addColorStop(0.55, '#d4a67d');
    wallGrad.addColorStop(1, '#c8976d');
    fx.fillStyle = wallGrad;
    fx.fillRect(0, 0, fw, fh);

    // Лёгкая фактура и межэтажные карнизы
    fx.fillStyle = '#ebd0b3';
    fx.fillRect(0, 0, fw, 20);
    fx.fillRect(0, 145, fw, 8);
    fx.fillRect(0, 275, fw, 8);
    fx.fillRect(0, 405, fw, 10);

    // Цоколь
    fx.fillStyle = '#9c8a7b';
    fx.fillRect(0, fh - 30, fw, 30);

    // 4 этажа × 4 окна
    for (let row = 0; row < 4; row++) {
      const wy = 42 + row * 126;
      for (let col = 0; col < 4; col++) {
        // На первом этаже по центру — входная дверь
        if (row === 3 && (col === 1 || col === 2)) continue;
        const wx = 34 + col * 94;
        const ww = 56, wh = 78;

        // Наличник
        fx.fillStyle = '#f2e1ce';
        fx.fillRect(wx - 4, wy - 4, ww + 8, wh + 8);

        // Тёмное стекло с лёгким градиентом отражения
        const gWin = fx.createLinearGradient(wx, wy, wx + ww, wy + wh);
        gWin.addColorStop(0, '#1c2b3a');
        gWin.addColorStop(0.6, '#273c52');
        gWin.addColorStop(1, '#16222e');
        fx.fillStyle = gWin;
        fx.fillRect(wx, wy, ww, wh);

        // Рама
        fx.strokeStyle = '#d8d0c8';
        fx.lineWidth = 3;
        fx.strokeRect(wx + 2, wy + 2, ww - 4, wh - 4);
        fx.beginPath();
        fx.moveTo(wx + ww / 2, wy);
        fx.lineTo(wx + ww / 2, wy + wh);
        fx.moveTo(wx, wy + wh * 0.42);
        fx.lineTo(wx + ww, wy + wh * 0.42);
        fx.stroke();
      }
    }

    // Входная дверь (1 этаж, центр)
    fx.fillStyle = '#3b2416';
    fx.fillRect(166, 430, 88, 110);
    fx.strokeStyle = '#f0decb';
    fx.lineWidth = 5;
    fx.strokeRect(164, 428, 92, 112);

    // Диагональная тень от соседнего дома на левой нижней части фасада
    fx.fillStyle = 'rgba(20, 32, 52, 0.34)';
    fx.beginPath();
    fx.moveTo(0, 210);
    fx.lineTo(255, fh);
    fx.lineTo(0, fh);
    fx.closePath();
    fx.fill();

    // Проецируем плоский фасад в перспективную трапецию quad
    const srcPts = [
      { x: 0, y: 0 },
      { x: fw, y: 0 },
      { x: fw, y: fh },
      { x: 0, y: fh }
    ];
    const Hinv = ns.Homography.computeHomography(quad, srcPts);
    const fData = fx.getImageData(0, 0, fw, fh).data;
    const dstImg = ctx.getImageData(0, 0, W, H);
    const dData = dstImg.data;

    const minX = Math.floor(Math.min(...quad.map(p => p.x)));
    const maxX = Math.ceil(Math.max(...quad.map(p => p.x)));
    const minY = Math.floor(Math.min(...quad.map(p => p.y)));
    const maxY = Math.ceil(Math.max(...quad.map(p => p.y)));

    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        const denom = Hinv[6] * x + Hinv[7] * y + Hinv[8];
        const u = (Hinv[0] * x + Hinv[1] * y + Hinv[2]) / denom;
        const v = (Hinv[3] * x + Hinv[4] * y + Hinv[5]) / denom;
        if (u >= 0 && u < fw - 1 && v >= 0 && v < fh - 1) {
          const fi = ((v | 0) * fw + (u | 0)) * 4;
          const di = (y * W + x) * 4;
          dData[di] = fData[fi];
          dData[di + 1] = fData[fi + 1];
          dData[di + 2] = fData[fi + 2];
          dData[di + 3] = 255;
        }
      }
    }
    ctx.putImageData(dstImg, 0, 0);

    // 5. Небольшое дерево справа на переднем плане (типичный городской шум)
    ctx.fillStyle = '#3c2c20';
    ctx.fillRect(795, 420, 22, 180);
    ctx.fillStyle = '#3d6e3a';
    ctx.beginPath();
    ctx.arc(805, 390, 74, 0, Math.PI * 2);
    ctx.arc(755, 425, 52, 0, Math.PI * 2);
    ctx.arc(845, 430, 56, 0, Math.PI * 2);
    ctx.fill();

    // Стартовые углы ставим чуть неточно, чтобы пользователь мог потянуть или сразу оценить выпрямление
    const suggestedCorners = [
      { x: quad[0].x, y: quad[0].y },
      { x: quad[1].x, y: quad[1].y },
      { x: quad[2].x, y: quad[2].y },
      { x: quad[3].x, y: quad[3].y }
    ];

    return { canvas, suggestedCorners };
  }

  /**
   * Создаёт готовый типовой фасад (canvas) для быстрого наполнения библиотеки района
   * и проверки замены зданий: 'brick' (кирпичный дом), 'office' (стеклянная башня), 'classic' (классика).
   */
  function createPresetFacade(kind) {
    const fw = 320, fh = kind === 'office' ? 520 : (kind === 'classic' ? 360 : 400);
    const c = document.createElement('canvas');
    c.width = fw;
    c.height = fh;
    const ctx = c.getContext('2d');

    if (kind === 'office') {
      ctx.fillStyle = '#5c728a';
      ctx.fillRect(0, 0, fw, fh);
      for (let r = 0; r < 9; r++) {
        const y = 22 + r * 52;
        ctx.fillStyle = '#8aa1b8';
        ctx.fillRect(0, y - 8, fw, 6);
        for (let col = 0; col < 5; col++) {
          const x = 16 + col * 60;
          const g = ctx.createLinearGradient(x, y, x + 46, y + 34);
          g.addColorStop(0, '#182c42');
          g.addColorStop(1, '#294b6e');
          ctx.fillStyle = g;
          ctx.fillRect(x, y, 46, 34);
        }
      }
      ctx.fillStyle = '#14202b';
      ctx.fillRect(110, fh - 68, 100, 68);
      return { canvas: c, name: 'Стеклянная башня', roofType: 'flat', depth: 20 };
    }

    if (kind === 'classic') {
      ctx.fillStyle = '#d8ccb8';
      ctx.fillRect(0, 0, fw, fh);
      ctx.fillStyle = '#efe7da';
      ctx.fillRect(0, 0, fw, 18);
      ctx.fillRect(0, 120, fw, 8);
      ctx.fillRect(0, 240, fw, 8);
      for (let r = 0; r < 3; r++) {
        const y = 34 + r * 114;
        for (let col = 0; col < 4; col++) {
          if (r === 2 && (col === 1 || col === 2)) continue;
          const x = 24 + col * 72;
          ctx.fillStyle = '#f5efe4';
          ctx.fillRect(x - 4, y - 4, 48, 70);
          ctx.fillStyle = '#1f2d3a';
          ctx.fillRect(x, y, 40, 62);
        }
      }
      ctx.fillStyle = '#472c1c';
      ctx.fillRect(124, fh - 90, 72, 90);
      return { canvas: c, name: 'Классический особняк', roofType: 'hip', depth: 18 };
    }

    // 'brick' — кирпичная пятиэтажка
    ctx.fillStyle = '#a85a46';
    ctx.fillRect(0, 0, fw, fh);
    ctx.fillStyle = '#cfa995';
    ctx.fillRect(0, 0, fw, 14);
    for (let r = 0; r < 5; r++) {
      const y = 26 + r * 74;
      for (let col = 0; col < 4; col++) {
        if (r === 4 && col === 1) continue;
        const x = 22 + col * 74;
        ctx.fillStyle = '#e8d7cc';
        ctx.fillRect(x - 3, y - 3, 48, 48);
        ctx.fillStyle = '#1b2633';
        ctx.fillRect(x, y, 42, 42);
      }
    }
    ctx.fillStyle = '#33221a';
    ctx.fillRect(92, fh - 64, 52, 64);
    return { canvas: c, name: 'Кирпичная пятиэтажка', roofType: 'gable', depth: 18 };
  }

  ns.Demo = { createDemoPhoto, createPresetFacade };
})(window.VoxelApp);
