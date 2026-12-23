window.VoxelApp = window.VoxelApp || {};

(function (ns) {
  'use strict';

  // Типы клеток:
  // 0 = пусто, 1 = стена, 2 = окно, 3 = дверь, 4 = крыша, 5 = дерево/зелень
  const TYPE_EMPTY = 0;
  const TYPE_WALL = 1;
  const TYPE_WINDOW = 2;
  const TYPE_DOOR = 3;
  const TYPE_ROOF = 4;
  const TYPE_TREE = 5;

  function clampByte(v) {
    return v < 0 ? 0 : (v > 255 ? 255 : Math.round(v));
  }

  function luma(r, g, b) {
    return 0.299 * r + 0.587 * g + 0.114 * b;
  }

  function colorDist(r1, g1, b1, r2, g2, b2) {
    const dr = r1 - r2, dg = g1 - g2, db = b1 - b2;
    return Math.sqrt(0.3 * dr * dr + 0.59 * dg * dg + 0.11 * db * db);
  }

  function enhanceImageData(src, sharpAmount, contrastBoost) {
    const doSharp = sharpAmount && sharpAmount > 0.01;
    const doContrast = contrastBoost && Math.abs(contrastBoost - 1) > 0.01;
    if (!doSharp && !doContrast) return src;

    const w = src.width, h = src.height;
    const s = src.data;
    const out = new ImageData(w, h);
    const d = out.data;
    const cFactor = contrastBoost || 1;

    for (let y = 0; y < h; y++) {
      const ym = y > 0 ? y - 1 : 0;
      const yp = y < h - 1 ? y + 1 : h - 1;
      for (let x = 0; x < w; x++) {
        const xm = x > 0 ? x - 1 : 0;
        const xp = x < w - 1 ? x + 1 : w - 1;

        const i = (y * w + x) * 4;
        const il = (y * w + xm) * 4;
        const ir = (y * w + xp) * 4;
        const it = (ym * w + x) * 4;
        const ib = (yp * w + x) * 4;

        for (let c = 0; c < 3; c++) {
          let val = s[i + c];
          if (doSharp) {
            const avg = (s[il + c] + s[ir + c] + s[it + c] + s[ib + c]) * 0.25;
            val = val + (val - avg) * sharpAmount;
          }
          if (doContrast) {
            val = (val - 128) * cFactor + 128;
          }
          d[i + c] = clampByte(val);
        }
        d[i + 3] = 255;
      }
    }
    return out;
  }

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

  function estimateWallColor(colors, lumas, W, H) {
    const samples = [];
    const x0 = Math.floor(W * 0.12), x1 = Math.ceil(W * 0.88);
    const y0 = Math.floor(H * 0.18), y1 = Math.ceil(H * 0.86);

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

  function filterSmallComponents(types, W, H, targetType, fallbackType, minArea) {
    if (minArea <= 1) return;
    const total = W * H;
    const visited = new Uint8Array(total);
    const stack = [];
    const comp = [];

    for (let i = 0; i < total; i++) {
      if (types[i] !== targetType || visited[i]) continue;
      visited[i] = 1;
      stack.length = 0;
      comp.length = 0;
      stack.push(i);

      while (stack.length > 0) {
        const cur = stack.pop();
        comp.push(cur);
        const cx = cur % W;
        const cy = (cur / W) | 0;
        if (cx > 0 && types[cur - 1] === targetType && !visited[cur - 1]) {
          visited[cur - 1] = 1; stack.push(cur - 1);
        }
        if (cx < W - 1 && types[cur + 1] === targetType && !visited[cur + 1]) {
          visited[cur + 1] = 1; stack.push(cur + 1);
        }
        if (cy > 0 && types[cur - W] === targetType && !visited[cur - W]) {
          visited[cur - W] = 1; stack.push(cur - W);
        }
        if (cy < H - 1 && types[cur + W] === targetType && !visited[cur + W]) {
          visited[cur + W] = 1; stack.push(cur + W);
        }
      }

      if (comp.length < minArea) {
        for (let k = 0; k < comp.length; k++) {
          types[comp[k]] = fallbackType;
        }
      }
    }
  }

  /**
   * Извлекает кластеры деревьев (связные области TYPE_TREE, объединяя близкие ветки)
   * для генерации отдельных 3D-моделей деревьев перед зданием.
   */
  function extractTreeClusters(types, rawColors, W, H) {
    const total = W * H;
    const visited = new Uint8Array(total);
    const rawClusters = [];
    const stack = [];

    for (let i = 0; i < total; i++) {
      if (types[i] !== TYPE_TREE || visited[i]) continue;
      visited[i] = 1;
      stack.length = 0;
      stack.push(i);

      let minX = W, maxX = 0, minY = H, maxY = 0;
      let sr = 0, sg = 0, sb = 0, cnt = 0;
      const cells = [];

      while (stack.length > 0) {
        const cur = stack.pop();
        const cx = cur % W;
        const cy = (cur / W) | 0;
        const yUp = H - 1 - cy;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (yUp < minY) minY = yUp;
        if (yUp > maxY) maxY = yUp;

        sr += rawColors[cur * 3];
        sg += rawColors[cur * 3 + 1];
        sb += rawColors[cur * 3 + 2];
        cnt++;
        cells.push({ x: cx, y: yUp, r: rawColors[cur * 3], g: rawColors[cur * 3 + 1], b: rawColors[cur * 3 + 2] });

        // 8-связность + небольшой зазор (2 клетки), чтобы ветки одного дерева не распадались
        for (let dy = -2; dy <= 2; dy++) {
          const ny = cy + dy;
          if (ny < 0 || ny >= H) continue;
          for (let dx = -2; dx <= 2; dx++) {
            const nx = cx + dx;
            if (nx < 0 || nx >= W) continue;
            const ni = ny * W + nx;
            if (types[ni] === TYPE_TREE && !visited[ni]) {
              visited[ni] = 1;
              stack.push(ni);
            }
          }
        }
      }

      if (cnt >= 4) {
        rawClusters.push({
          minX, maxX, minY, maxY,
          cx: (minX + maxX) * 0.5,
          cy: (minY + maxY) * 0.5,
          width: maxX - minX + 1,
          height: maxY - minY + 1,
          count: cnt,
          avgColor: {
            r: Math.round(sr / cnt),
            g: Math.round(sg / cnt),
            b: Math.round(sb / cnt)
          },
          cells
        });
      }
    }
    return rawClusters;
  }

  /**
   * Создаёт очищенную 2K-текстуру фасада, где области деревьев (TYPE_TREE)
   * закрашиваются (inpainting) ближайшими чистыми участками стены с того же этажа.
   */
  function createInpaintedFacadeCanvas(srcCanvas, grid) {
    const rw = srcCanvas.width;
    const rh = srcCanvas.height;
    const outCanvas = document.createElement('canvas');
    outCanvas.width = rw;
    outCanvas.height = rh;
    const ctx = outCanvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(srcCanvas, 0, 0);

    const { width: W, height: H, types } = grid;
    let hasTree = false;
    for (let i = 0; i < types.length; i++) {
      if (types[i] === TYPE_TREE) { hasTree = true; break; }
    }
    if (!hasTree) return outCanvas;

    const srcData = ctx.getImageData(0, 0, rw, rh);
    const s = srcData.data;
    const outImg = ctx.createImageData(rw, rh);
    const d = outImg.data;
    d.set(s);

    // Для каждой строки сетки находим ближайшую чистую клетку стены (не дерево и не пусто)
    const cleanColFor = new Int16Array(W * H).fill(-1);
    for (let gy = 0; gy < H; gy++) {
      for (let gx = 0; gx < W; gx++) {
        if (types[gy * W + gx] !== TYPE_TREE) continue;
        let bestX = -1;
        for (let rad = 1; rad < W; rad++) {
          const lx = gx - rad;
          const rx = gx + rad;
          if (lx >= 0 && types[gy * W + lx] === TYPE_WALL) { bestX = lx; break; }
          if (rx < W && types[gy * W + rx] === TYPE_WALL) { bestX = rx; break; }
        }
        cleanColFor[gy * W + gx] = bestX;
      }
    }

    const wc = grid.wallColor;
    for (let gy = 0; gy < H; gy++) {
      const py0 = Math.floor((gy * rh) / H);
      const py1 = Math.max(py0 + 1, Math.floor(((gy + 1) * rh) / H));
      for (let gx = 0; gx < W; gx++) {
        if (types[gy * W + gx] !== TYPE_TREE) continue;
        const srcGx = cleanColFor[gy * W + gx];
        const px0 = Math.floor((gx * rw) / W);
        const px1 = Math.max(px0 + 1, Math.floor(((gx + 1) * rw) / W));

        if (srcGx >= 0) {
          const sx0 = Math.floor((srcGx * rw) / W);
          const sx1 = Math.max(sx0 + 1, Math.floor(((srcGx + 1) * rw) / W));
          const sw = Math.max(1, sx1 - sx0);
          for (let y = py0; y < py1; y++) {
            for (let x = px0; x < px1; x++) {
              const sx = sx0 + ((x - px0) % sw);
              const si = (y * rw + sx) * 4;
              const di = (y * rw + x) * 4;
              d[di] = s[si];
              d[di + 1] = s[si + 1];
              d[di + 2] = s[si + 2];
              d[di + 3] = 255;
            }
          }
        } else {
          for (let y = py0; y < py1; y++) {
            for (let x = px0; x < px1; x++) {
              const di = (y * rw + x) * 4;
              d[di] = wc.r;
              d[di + 1] = wc.g;
              d[di + 2] = wc.b;
              d[di + 3] = 255;
            }
          }
        }
      }
    }

    ctx.putImageData(outImg, 0, 0);
    return outCanvas;
  }

  /**
   * Дискретизирует выпрямленное ImageData в сетку W x H с типами (включая TYPE_TREE),
   * цветами (плюс восстановленными цветами стены за деревьями) и кластерами деревьев.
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

    // 2. Доминирующий цвет стены
    const wallColor = estimateWallColor(rawColors, lumas, gridW, gridH);

    // 3. Отсечение неба/фона по верхнему краю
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

    // 4. Выделение деревьев / листвы в отдельный тип TYPE_TREE (строго зелёная/оливковая листва, не трогает бежевые стены!)
    const separateTrees = opts.ignoreFoliage !== false;
    if (separateTrees) {
      for (let i = 0; i < total; i++) {
        if (types[i] === TYPE_EMPTY) continue;
        const r = rawColors[i * 3];
        const g = rawColors[i * 3 + 1];
        const b = rawColors[i * 3 + 2];
        // У реальной листвы зелёный канал >= красного (или почти равен) и заметно выше синего,
        // а бежевая/жёлтая штукатурка стен всегда имеет r > g + 6 и высокую яркость.
        const isGreenLeaf = (g >= r - 2 && g - b > 16 && lumas[i] < 195);
        if (isGreenLeaf) {
          types[i] = TYPE_TREE;
        }
      }
      // Убираем мелкие случайные зелёные пиксели (< minTreeArea)
      const scaleF = Math.max(1, Math.max(gridW, gridH) / 64);
      const minTreeArea = Math.max(4, Math.round(scaleF * scaleF * 5));
      filterSmallComponents(types, gridW, gridH, TYPE_TREE, TYPE_WALL, minTreeArea);

      // Закрываем мелкие тёмные щели внутри листвы (чтобы просветы между ветками не становились окнами)
      const closed = new Uint8Array(types);
      for (let y = 1; y < gridH - 1; y++) {
        for (let x = 1; x < gridW - 1; x++) {
          const i = y * gridW + x;
          if (types[i] !== TYPE_WALL) continue;
          let treeNbs = 0;
          if (types[i - 1] === TYPE_TREE) treeNbs++;
          if (types[i + 1] === TYPE_TREE) treeNbs++;
          if (types[i - gridW] === TYPE_TREE) treeNbs++;
          if (types[i + gridW] === TYPE_TREE) treeNbs++;
          if (treeNbs >= 3) closed[i] = TYPE_TREE;
        }
      }
      types.set(closed);
    }

    // 5. Компенсация теней и поиск окон (только по стенам, исключая деревья и небо)
    const solidMask = new Uint8Array(total);
    for (let i = 0; i < total; i++) {
      solidMask[i] = (types[i] !== TYPE_EMPTY && types[i] !== TYPE_TREE) ? 1 : 0;
    }

    const blurRadius = Math.max(3, Math.round(Math.max(gridW, gridH) / 7));
    const localBg = maskedBoxBlur(lumas, solidMask, gridW, gridH, blurRadius);
    const comp = opts.shadowComp;
    const sens = opts.winSens;

    for (let i = 0; i < total; i++) {
      if (types[i] !== TYPE_WALL) continue;
      const localDiff = localBg[i] - lumas[i];
      const globalDiff = wallColor.l - lumas[i];
      const darkness = comp * localDiff + (1 - comp) * globalDiff;
      if (darkness > sens) {
        types[i] = TYPE_WINDOW;
      }
    }

    // 6. Очистка мелкого шума окон
    const scaleFactor = Math.max(1, Math.max(gridW, gridH) / 48);
    const minWinArea = opts.cleanNoise ? Math.max(3, Math.round(scaleFactor * scaleFactor * 2.2)) : 1;
    filterSmallComponents(types, gridW, gridH, TYPE_WINDOW, TYPE_WALL, minWinArea);

    // 7. Двери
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

    // 8. Ручные правки кистью (включая кисть «Дерево»)
    if (manualOverrides && manualOverrides.length === total) {
      for (let i = 0; i < total; i++) {
        if (manualOverrides[i] >= 0) {
          types[i] = manualOverrides[i];
        }
      }
    }

    // 9. Извлекаем кластеры деревьев для отдельных 3D-моделей
    const treeClusters = extractTreeClusters(types, rawColors, gridW, gridH);

    // 10. Финальные цвета вокселей фасада (за деревьями — восстановленный цвет стены с того же этажа!)
    for (let gy = 0; gy < gridH; gy++) {
      for (let gx = 0; gx < gridW; gx++) {
        const i = gy * gridW + gx;
        let r = rawColors[i * 3];
        let g = rawColors[i * 3 + 1];
        let b = rawColors[i * 3 + 2];

        if (types[i] === TYPE_TREE) {
          // Ищем ближайшую чистую стену на этом этаже
          let found = false;
          for (let rad = 1; rad < gridW; rad++) {
            const lx = gx - rad;
            const rx = gx + rad;
            if (lx >= 0 && types[gy * gridW + lx] === TYPE_WALL) {
              const si = gy * gridW + lx;
              r = rawColors[si * 3]; g = rawColors[si * 3 + 1]; b = rawColors[si * 3 + 2];
              found = true; break;
            }
            if (rx < gridW && types[gy * gridW + rx] === TYPE_WALL) {
              const si = gy * gridW + rx;
              r = rawColors[si * 3]; g = rawColors[si * 3 + 1]; b = rawColors[si * 3 + 2];
              found = true; break;
            }
          }
          if (!found) { r = wallColor.r; g = wallColor.g; b = wallColor.b; }
        }

        if (opts.quantize) {
          r = quantizeChannel(r, 10);
          g = quantizeChannel(g, 10);
          b = quantizeChannel(b, 10);
        }
        colors[i * 3] = r;
        colors[i * 3 + 1] = g;
        colors[i * 3 + 2] = b;
      }
    }

    return {
      width: gridW,
      height: gridH,
      types,
      colors,
      rawColors,
      wallColor,
      treeClusters
    };
  }

  ns.Discretize = {
    TYPE_EMPTY,
    TYPE_WALL,
    TYPE_WINDOW,
    TYPE_DOOR,
    TYPE_ROOF,
    TYPE_TREE,
    enhanceImageData,
    createInpaintedFacadeCanvas,
    discretizeFacade
  };
})(window.VoxelApp);
