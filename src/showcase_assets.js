window.VoxelApp = window.VoxelApp || {};

(function (ns) {
  'use strict';

  /**
   * Проецирует плоский фасад (srcCanvas) в перспективную трапецию quad на целевой ctx.
   */
  function warpFacadeOntoScene(ctx, W, H, srcCanvas, quad) {
    const fw = srcCanvas.width;
    const fh = srcCanvas.height;
    const srcPts = [
      { x: 0, y: 0 },
      { x: fw, y: 0 },
      { x: fw, y: fh },
      { x: 0, y: fh }
    ];
    const Hinv = ns.Homography.computeHomography(quad, srcPts);
    if (!Hinv) return;

    const fData = srcCanvas.getContext('2d').getImageData(0, 0, fw, fh).data;
    const dstImg = ctx.getImageData(0, 0, W, H);
    const dData = dstImg.data;

    const minX = Math.max(0, Math.floor(Math.min(...quad.map(p => p.x))));
    const maxX = Math.min(W - 1, Math.ceil(Math.max(...quad.map(p => p.x))));
    const minY = Math.max(0, Math.floor(Math.min(...quad.map(p => p.y))));
    const maxY = Math.min(H - 1, Math.ceil(Math.max(...quad.map(p => p.y))));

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
  }

  function drawSkyAndGround(ctx, W, H, horizonY) {
    const sky = ctx.createLinearGradient(0, 0, 0, horizonY);
    sky.addColorStop(0, '#4c8ed8');
    sky.addColorStop(0.6, '#96c4f0');
    sky.addColorStop(1, '#dcebf7');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, W, H);

    // Облака
    ctx.fillStyle = 'rgba(255,255,255,0.58)';
    ctx.beginPath();
    ctx.ellipse(W * 0.2, H * 0.16, 130, 32, 0, 0, Math.PI * 2);
    ctx.ellipse(W * 0.78, H * 0.12, 150, 36, 0, 0, Math.PI * 2);
    ctx.fill();

    // Асфальт
    ctx.fillStyle = '#535a63';
    ctx.fillRect(0, horizonY, W, H - horizonY);
    ctx.fillStyle = '#6c747f';
    ctx.fillRect(0, horizonY, W, 16);
  }

  /**
   * 1. Панельная 5-этажка (хрущёвка) с белыми швами, балконами, козырьком и зелёным деревом справа.
   */
  function createPanelBuildingPhoto() {
    const W = 960, H = 700;
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    drawSkyAndGround(ctx, W, H, H * 0.84);

    // Плоский фасад
    const fw = 580, fh = 460;
    const fc = document.createElement('canvas');
    fc.width = fw; fc.height = fh;
    const fx = fc.getContext('2d');

    // Серо-бежевая бетонная крошка
    fx.fillStyle = '#b4aba0';
    fx.fillRect(0, 0, fw, fh);
    for (let i = 0; i < 6500; i++) {
      const px = (i * 97) % fw, py = (i * 151) % fh;
      const d = ((i % 7) - 3) * 7;
      fx.fillStyle = `rgb(${178 + d},${168 + d},${156 + d})`;
      fx.fillRect(px, py, 3, 3);
    }

    // Цоколь
    fx.fillStyle = '#7b7874';
    fx.fillRect(0, fh - 26, fw, 26);

    // Светлые межпанельные швы (5 этажей × 6 секций)
    fx.strokeStyle = 'rgba(235, 232, 226, 0.72)';
    fx.lineWidth = 3;
    for (let r = 1; r <= 5; r++) {
      const y = Math.round((r * (fh - 26)) / 5);
      fx.beginPath(); fx.moveTo(0, y); fx.lineTo(fw, y); fx.stroke();
    }
    for (let col = 1; col < 6; col++) {
      const x = Math.round((col * fw) / 6);
      fx.beginPath(); fx.moveTo(x, 0); fx.lineTo(x, fh - 26); fx.stroke();
    }

    // Окна, балконы и подъезд
    const floorH = (fh - 26) / 5;
    const secW = fw / 6;
    for (let r = 0; r < 5; r++) {
      for (let col = 0; col < 6; col++) {
        const sx = col * secW;
        const sy = r * floorH;

        // Подъезд на 1 этаже в секции 2
        if (r === 4 && col === 2) {
          fx.fillStyle = '#382b24';
          fx.fillRect(sx + 24, sy + 20, secW - 48, floorH - 20);
          fx.fillStyle = '#60666d';
          fx.fillRect(sx + 14, sy + 12, secW - 28, 10);
          continue;
        }

        // Балконы на 2–5 этажах в секциях 1 и 4
        if (r < 4 && (col === 1 || col === 4)) {
          const bx = sx + 8, by = sy + 14, bw = secW - 16, bh = floorH - 18;
          // Верхнее остекление балкона
          fx.fillStyle = '#1e2f40';
          fx.fillRect(bx + 4, by, bw - 8, bh * 0.52);
          fx.strokeStyle = '#eceae4';
          fx.lineWidth = 2.5;
          fx.strokeRect(bx + 4, by, bw - 8, bh * 0.52);
          // Нижний экран балкона (светло-кремовый / серо-голубой)
          fx.fillStyle = (r + col) % 2 === 0 ? '#e8e2d5' : '#cdd6dc';
          fx.fillRect(bx, by + bh * 0.52, bw, bh * 0.48);
          fx.fillStyle = 'rgba(0,0,0,0.28)';
          fx.fillRect(bx, by + bh, bw, 5);
          continue;
        }

        // Обычное окно
        const wx = sx + 18, wy = sy + 18, ww = secW - 36, wh = floorH - 34;
        fx.fillStyle = '#1a2836';
        fx.fillRect(wx, wy, ww, wh);
        fx.strokeStyle = '#ece9e2';
        fx.lineWidth = 3;
        fx.strokeRect(wx + 1, wy + 1, ww - 2, wh - 2);
        fx.beginPath();
        fx.moveTo(wx + ww * 0.55, wy); fx.lineTo(wx + ww * 0.55, wy + wh);
        fx.stroke();
      }
    }

    // Диагональная тень на нижней левой части
    fx.fillStyle = 'rgba(20, 32, 48, 0.26)';
    fx.beginPath();
    fx.moveTo(0, fh * 0.45);
    fx.lineTo(fw * 0.42, fh);
    fx.lineTo(0, fh);
    fx.closePath();
    fx.fill();

    const quad = [
      { x: 155, y: 125 },
      { x: 765, y: 95 },
      { x: 795, y: 590 },
      { x: 130, y: 565 }
    ];

    // Боковой торец справа
    ctx.fillStyle = '#8b8378';
    ctx.beginPath();
    ctx.moveTo(quad[1].x, quad[1].y);
    ctx.lineTo(860, 145);
    ctx.lineTo(875, 570);
    ctx.lineTo(quad[2].x, quad[2].y);
    ctx.closePath();
    ctx.fill();

    warpFacadeOntoScene(ctx, W, H, fc, quad);

    // Пышное зелёное дерево перед правым краем дома (для демонстрации отделения в 3D!)
    ctx.fillStyle = '#473628';
    ctx.fillRect(725, 420, 22, 185);
    const leafColors = ['#2f6b32', '#3c7d3b', '#4b8f44', '#27592a'];
    const blobs = [
      [735, 340, 68], [690, 385, 52], [775, 380, 56],
      [715, 290, 54], [760, 310, 48], [680, 435, 40], [770, 440, 44]
    ];
    blobs.forEach(([bx, by, br], idx) => {
      ctx.fillStyle = leafColors[idx % leafColors.length];
      ctx.beginPath();
      ctx.arc(bx, by, br, 0, Math.PI * 2);
      ctx.fill();
    });

    return {
      name: 'Панельная 5-этажка',
      archStyle: 'panel',
      bodyForm: 'section',
      roofType: 'parapet',
      canvas: c,
      corners: quad
    };
  }

  /**
   * 2. Классическая сталинка (кремово-охристая штукатурка, карнизы, наличники, арка).
   */
  function createStalinkaBuildingPhoto() {
    const W = 960, H = 700;
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    drawSkyAndGround(ctx, W, H, H * 0.84);

    const fw = 520, fh = 480;
    const fc = document.createElement('canvas');
    fc.width = fw; fc.height = fh;
    const fx = fc.getContext('2d');

    // Тёплая кремово-охристая штукатурка
    const wg = fx.createLinearGradient(0, 0, fw, fh);
    wg.addColorStop(0, '#e8cfa6');
    wg.addColorStop(0.5, '#dfbe8f');
    wg.addColorStop(1, '#d3af7e');
    fx.fillStyle = wg;
    fx.fillRect(0, 0, fw, fh);

    // Каменный рустованный 1-й этаж
    fx.fillStyle = '#b9a993';
    fx.fillRect(0, fh - 110, fw, 110);
    fx.strokeStyle = 'rgba(70,60,50,0.28)';
    fx.lineWidth = 2;
    for (let y = fh - 110; y < fh; y += 18) {
      fx.beginPath(); fx.moveTo(0, y); fx.lineTo(fw, y); fx.stroke();
    }

    // Богатый верхний карниз и межэтажный пояс
    fx.fillStyle = '#f8f2e6';
    fx.fillRect(0, 0, fw, 22);
    fx.fillStyle = 'rgba(80,60,40,0.25)';
    fx.fillRect(0, 22, fw, 6);
    fx.fillStyle = '#f5eee0';
    fx.fillRect(0, fh - 118, fw, 10);

    // 4 жилых этажа × 5 высоких окон с белыми наличниками и сандриками
    for (let r = 0; r < 3; r++) {
      const wy = 46 + r * 106;
      for (let col = 0; col < 5; col++) {
        const wx = 30 + col * 96;
        const ww = 54, wh = 76;
        // Белый наличник + верхний сандрик
        fx.fillStyle = '#f7f1e5';
        fx.fillRect(wx - 6, wy - 6, ww + 12, wh + 12);
        fx.fillRect(wx - 10, wy - 12, ww + 20, 7);
        // Тёмное стекло
        fx.fillStyle = '#1b2938';
        fx.fillRect(wx, wy, ww, wh);
        fx.strokeStyle = '#efe9de';
        fx.lineWidth = 2.5;
        fx.strokeRect(wx + 2, wy + 2, ww - 4, wh - 4);
        fx.beginPath();
        fx.moveTo(wx + ww * 0.5, wy); fx.lineTo(wx + ww * 0.5, wy + wh);
        fx.moveTo(wx, wy + wh * 0.32); fx.lineTo(wx + ww, wy + wh * 0.32);
        fx.stroke();
      }
    }

    // Первый этаж: окна и центральная арочная парадная дверь
    for (let col = 0; col < 5; col++) {
      const wx = 30 + col * 96;
      if (col === 2) {
        fx.fillStyle = '#382214';
        fx.fillRect(wx - 8, fh - 96, 70, 96);
        fx.strokeStyle = '#f5eee0';
        fx.lineWidth = 6;
        fx.strokeRect(wx - 10, fh - 98, 74, 98);
      } else {
        fx.fillStyle = '#1a2735';
        fx.fillRect(wx, fh - 86, 54, 64);
        fx.strokeStyle = '#f2ece0';
        fx.lineWidth = 3;
        fx.strokeRect(wx, fh - 86, 54, 64);
      }
    }

    const quad = [
      { x: 210, y: 105 },
      { x: 745, y: 128 },
      { x: 765, y: 585 },
      { x: 185, y: 598 }
    ];

    // Боковая грань слева
    ctx.fillStyle = '#b8986e';
    ctx.beginPath();
    ctx.moveTo(115, 160);
    ctx.lineTo(quad[0].x, quad[0].y);
    ctx.lineTo(quad[3].x, quad[3].y);
    ctx.lineTo(100, 570);
    ctx.closePath();
    ctx.fill();

    warpFacadeOntoScene(ctx, W, H, fc, quad);

    return {
      name: 'Классическая сталинка',
      archStyle: 'stalinka',
      bodyForm: 'section',
      roofType: 'hip',
      canvas: c,
      corners: quad
    };
  }

  /**
   * 3. Современная стеклянная башня (стиль Москва-Сити).
   */
  function createTowerBuildingPhoto() {
    const W = 900, H = 740;
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    drawSkyAndGround(ctx, W, H, H * 0.88);

    const fw = 360, fh = 620;
    const fc = document.createElement('canvas');
    fc.width = fw; fc.height = fh;
    const fx = fc.getContext('2d');

    // Стеклянный зеркальный фасад с градиентом неба
    const g = fx.createLinearGradient(0, 0, fw, fh);
    g.addColorStop(0, '#5a88b5');
    g.addColorStop(0.35, '#2b4d70');
    g.addColorStop(0.65, '#4776a3');
    g.addColorStop(1, '#1d344d');
    fx.fillStyle = g;
    fx.fillRect(0, 0, fw, fh);

    // Диагональный блик неба на стекле
    fx.fillStyle = 'rgba(210, 235, 255, 0.22)';
    fx.beginPath();
    fx.moveTo(0, 120);
    fx.lineTo(fw, 40);
    fx.lineTo(fw, 210);
    fx.lineTo(0, 310);
    fx.closePath();
    fx.fill();

    // Горизонтальные металлические межэтажные пояса (12 этажей)
    for (let r = 0; r < 12; r++) {
      const y = Math.round((r * (fh - 64)) / 12);
      fx.fillStyle = '#9cb2c7';
      fx.fillRect(0, y, fw, 9);
      fx.fillStyle = '#182b3f';
      fx.fillRect(10, y + 12, fw - 20, 32);
    }

    // Вертикальные алюминиевые стойки витража
    fx.fillStyle = '#8aa2ba';
    for (let col = 0; col <= 6; col++) {
      const x = Math.round((col * fw) / 6);
      fx.fillRect(x - 3, 0, 6, fh - 64);
    }

    // Лобби 1 этажа
    fx.fillStyle = '#111e2b';
    fx.fillRect(90, fh - 64, 180, 64);
    fx.strokeStyle = '#b4c6d8';
    fx.lineWidth = 4;
    fx.strokeRect(90, fh - 64, 180, 64);

    const quad = [
      { x: 300, y: 42 },
      { x: 610, y: 60 },
      { x: 640, y: 655 },
      { x: 265, y: 650 }
    ];

    // Боковая стеклянная грань справа
    ctx.fillStyle = '#243c54';
    ctx.beginPath();
    ctx.moveTo(quad[1].x, quad[1].y);
    ctx.lineTo(705, 115);
    ctx.lineTo(720, 640);
    ctx.lineTo(quad[2].x, quad[2].y);
    ctx.closePath();
    ctx.fill();

    warpFacadeOntoScene(ctx, W, H, fc, quad);

    return {
      name: 'Башня «Сити»',
      archStyle: 'modern',
      bodyForm: 'tower',
      roofType: 'flat',
      canvas: c,
      corners: quad
    };
  }

  function createAllShowcaseBuildings() {
    return [
      createPanelBuildingPhoto(),
      createStalinkaBuildingPhoto(),
      createTowerBuildingPhoto()
    ];
  }

  ns.ShowcaseAssets = {
    createPanelBuildingPhoto,
    createStalinkaBuildingPhoto,
    createTowerBuildingPhoto,
    createAllShowcaseBuildings
  };
})(window.VoxelApp);
