window.VoxelApp = window.VoxelApp || {};

(function (ns) {
  'use strict';

  // Типы клеток:
  // 0 = пусто, 1 = стена, 2 = окно, 3 = дверь, 4 = крыша
  const TYPE_EMPTY = 0;
  const TYPE_WALL = 1;
  const TYPE_WINDOW = 2;
  const TYPE_DOOR = 3;
  const TYPE_ROOF = 4;

  function luma(r, g, b) {
    return 0.299 * r + 0.587 * g + 0.114 * b;
  }

  function colorDist(r1, g1, b1, r2, g2, b2) {
    const dr = r1 - r2, dg = g1 - g2, db = b1 - b2;
    return Math.sqrt(0.3 * dr * dr + 0.59 * dg * dg + 0.11 * db * db);
  }

  /**
   * Вычисляет локальную среднюю яркость (разделимое размытие) только по непустым клеткам,
   * чтобы тень от соседнего дома не превращала полфасада в окна.
   */
  function maskedBoxBlur(values, mask, W, H, radius) {
    const tmp = new Float32Array(W * H);
    const tmpW = new Float32Array(W * H);
    const out = new Float32Array(W * H);

    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        let sum = 0, cnt = 0;
        const x0 = Math.max(0, x - radius);
        const x1 = Math.min(W - 1, x + radius);
        for (let k = x0; k <= x1; k++) {
          const i = y * W + k;
          if (mask[i]) { sum += values[i]; cnt++; }
        }
        tmp[y * W + x] = cnt > 0 ? sum / cnt : values[y * W + x];
        tmpW[y * W + x] = cnt > 0 ? 1 : 0;
      }
    }

    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        let sum = 0, cnt = 0;
        const y0 = Math.max(0, y - radius);
        const y1 = Math.min(H - 1, y + radius);
        for (let k = y0; k <= y1; k++) {
          const i = k * W + x;
          if (tmpW[i]) { sum += tmp[i]; cnt++; }
        }
        out[y * W + x] = cnt > 0 ? sum / cnt : values[y * W + x];
      }
    }
    return out;
  }

  /**
   * Оценивает доминирующий цвет стены по центральной части фасада (верхне-средние тона).
   */
  function estimateWallColor(colors, lumas, W, H) {
    const samples = [];
    const x0 = Math.floor(W * 0.12), x1 = Math.ceil(W * 0.88);
    const y0 = Math.floor(H * 0.2), y1 = Math.ceil(H * 0.88);

    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const i = y * W + x;
        samples.push({
          l: lumas[i],
          r: colors[i * 3],
          g: colors[i * 3 + 1],
          b: colors[i * 3 + 2]
        });
      }
    }
    if (samples.length === 0) return { r: 190, g: 175, b: 155, l: 178 };

    samples.sort((a, b) => a.l - b.l);
    // Берём 45–82 перцентиль: отсекаем тёмные окна и яркие блики
    const lo = Math.floor(samples.length * 0.45);
    const hi = Math.max(lo + 1, Math.floor(samples.length * 0.82));
    let sr = 0, sg = 0, sb = 0, sl = 0, n = 0;
    for (let i = lo; i < hi; i++) {
      sr += samples[i].r;
      sg += samples[i].g;
      sb += samples[i].b;
      sl += samples[i].l;
      n++;
    }
    return {
      r: Math.round(sr / n),
      g: Math.round(sg / n),
      b: Math.round(sb / n),
      l: sl / n
    };
  }

  function quantizeChannel(v, step) {
    return Math.min(255, Math.max(0, Math.round(v / step) * step));
  }

  /**
   * Дискретизирует выпрямленное изображение ImageData в сетку W x H с типами и цветами.
   */
  function discretizeFacade(rectifiedImageData, gridW, gridH, opts, manualOverrides) {
    const rw = rectifiedImageData.width;
    const rh = rectifiedImageData.height;
    const data = rectifiedImageData.data;

    const total = gridW * gridH;
    const colors = new Uint8Array(total * 3);
    const rawColors = new Uint8Array(total * 3);
    const lumas = new Float32Array(total);
    const types = new Uint8Array(total);

    // 1. Усреднение пикселей внутри каждой клетки
    for (let gy = 0; gy < gridH; gy++) {
      const y0 = Math.floor((gy * rh) / gridH);
      const y1 = Math.max(y0 + 1, Math.floor(((gy + 1) * rh) / gridH));
      for (let gx = 0; gx < gridW; gx++) {
        const x0 = Math.floor((gx * rw) / gridW);
        const x1 = Math.max(x0 + 1, Math.floor(((gx + 1) * rw) / gridW));
        let sr = 0, sg = 0, sb = 0, cnt = 0;
        for (let y = y0; y < y1; y++) {
          for (let x = x0; x < x1; x++) {
            const p = (y * rw + x) * 4;
            sr += data[p];
            sg += data[p + 1];
            sb += data[p + 2];
            cnt++;
          }
        }
        const i = gy * gridW + gx;
        const r = Math.round(sr / cnt);
        const g = Math.round(sg / cnt);
        const b = Math.round(sb / cnt);
        rawColors[i * 3] = r;
        rawColors[i * 3 + 1] = g;
        rawColors[i * 3 + 2] = b;
        lumas[i] = luma(r, g, b);
        types[i] = TYPE_WALL;
      }
    }

    // 2. Оценка доминирующего цвета стены
    const wallColor = estimateWallColor(rawColors, lumas, gridW, gridH);

    // 3. Опциональное отсечение неба/фона по верхнему краю (flood fill)
    if (opts.cutSky) {
      const visited = new Uint8Array(total);
      const queue = [];
      const tol = opts.skyTol;

      const isSkyLike = (idx) => {
        const r = rawColors[idx * 3];
        const g = rawColors[idx * 3 + 1];
        const b = rawColors[idx * 3 + 2];
        const dist = colorDist(r, g, b, wallColor.r, wallColor.g, wallColor.b);
        const blueExcess = b - Math.max(r, g);
        const brightEnough = lumas[idx] > wallColor.l - 22 || blueExcess > 16;
        return dist > tol && brightEnough;
      };

      const tryPush = (idx) => {
        if (visited[idx]) return;
        visited[idx] = 1;
        if (isSkyLike(idx)) {
          types[idx] = TYPE_EMPTY;
          queue.push(idx);
        }
      };

      for (let x = 0; x < gridW; x++) tryPush(x);
      const maxSideY = Math.floor(gridH * 0.35);
      for (let y = 1; y < maxSideY; y++) {
        tryPush(y * gridW);
        tryPush(y * gridW + (gridW - 1));
      }

      while (queue.length > 0) {
        const cur = queue.pop();
        const cx = cur % gridW;
        const cy = (cur / gridW) | 0;
        if (cx > 0) tryPush(cur - 1);
        if (cx < gridW - 1) tryPush(cur + 1);
        if (cy > 0) tryPush(cur - gridW);
        if (cy < gridH - 1 && cy < Math.floor(gridH * 0.55)) tryPush(cur + gridW);
      }
    }

    // 4. Компенсация теней (локальное поле освещённости)
    const solidMask = new Uint8Array(total);
    for (let i = 0; i < total; i++) solidMask[i] = types[i] !== TYPE_EMPTY ? 1 : 0;

    const blurRadius = Math.max(3, Math.round(Math.max(gridW, gridH) / 7));
    const localBg = maskedBoxBlur(lumas, solidMask, gridW, gridH, blurRadius);
    const comp = opts.shadowComp; // 0..1
    const sens = opts.winSens;

    for (let i = 0; i < total; i++) {
      if (types[i] === TYPE_EMPTY) continue;
      const localDiff = localBg[i] - lumas[i];
      const globalDiff = wallColor.l - lumas[i];
      const darkness = comp * localDiff + (1 - comp) * globalDiff;
      if (darkness > sens) {
        types[i] = TYPE_WINDOW;
      }
    }

    // 5. Двери: тёмные области, касающиеся нижнего ряда фасада
    const doorQueue = [];
    const doorVisited = new Uint8Array(total);
    const minDoorY = Math.floor(gridH * 0.72);
    for (let x = 0; x < gridW; x++) {
      const idx = (gridH - 1) * gridW + x;
      if (types[idx] === TYPE_WINDOW) {
        types[idx] = TYPE_DOOR;
        doorVisited[idx] = 1;
        doorQueue.push(idx);
      }
    }
    while (doorQueue.length > 0) {
      const cur = doorQueue.pop();
      const cx = cur % gridW;
      const cy = (cur / gridW) | 0;
      const neighbors = [];
      if (cx > 0) neighbors.push(cur - 1);
      if (cx < gridW - 1) neighbors.push(cur + 1);
      if (cy > minDoorY) neighbors.push(cur - gridW);
      if (cy < gridH - 1) neighbors.push(cur + gridW);
      for (const nb of neighbors) {
        if (!doorVisited[nb] && types[nb] === TYPE_WINDOW) {
          doorVisited[nb] = 1;
          types[nb] = TYPE_DOOR;
          doorQueue.push(nb);
        }
      }
    }

    // 6. Применение ручных правок кистью
    if (manualOverrides && manualOverrides.length === total) {
      for (let i = 0; i < total; i++) {
        if (manualOverrides[i] >= 0) {
          types[i] = manualOverrides[i];
        }
      }
    }

    // 7. Финальные цвета вокселей (с опциональной квантизацией для чистого воксельного стиля)
    for (let i = 0; i < total; i++) {
      let r = rawColors[i * 3];
      let g = rawColors[i * 3 + 1];
      let b = rawColors[i * 3 + 2];

      if (opts.quantize) {
        r = quantizeChannel(r, 14);
        g = quantizeChannel(g, 14);
        b = quantizeChannel(b, 14);
      }
      colors[i * 3] = r;
      colors[i * 3 + 1] = g;
      colors[i * 3 + 2] = b;
    }

    return {
      width: gridW,
      height: gridH,
      types,
      colors,
      wallColor
    };
  }

  ns.Discretize = {
    TYPE_EMPTY,
    TYPE_WALL,
    TYPE_WINDOW,
    TYPE_DOOR,
    TYPE_ROOF,
    discretizeFacade
  };
})(window.VoxelApp);
