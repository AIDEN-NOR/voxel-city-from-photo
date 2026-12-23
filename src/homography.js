window.VoxelApp = window.VoxelApp || {};

(function (ns) {
  'use strict';

  /**
   * Решает систему линейных уравнений A * x = b методом Гаусса с выбором главного элемента.
   */
  function solveLinearSystem(A, b) {
    const n = b.length;
    const M = A.map((row, i) => row.concat([b[i]]));

    for (let col = 0; col < n; col++) {
      let pivot = col;
      let maxAbs = Math.abs(M[col][col]);
      for (let row = col + 1; row < n; row++) {
        const val = Math.abs(M[row][col]);
        if (val > maxAbs) {
          maxAbs = val;
          pivot = row;
        }
      }
      if (maxAbs < 1e-10) return null;
      if (pivot !== col) {
        const tmp = M[col];
        M[col] = M[pivot];
        M[pivot] = tmp;
      }

      const div = M[col][col];
      for (let j = col; j <= n; j++) M[col][j] /= div;

      for (let row = 0; row < n; row++) {
        if (row === col) continue;
        const factor = M[row][col];
        if (factor === 0) continue;
        for (let j = col; j <= n; j++) {
          M[row][j] -= factor * M[col][j];
        }
      }
    }

    return M.map(row => row[n]);
  }

  /**
   * Вычисляет матрицу гомографии 3x3 (плоский массив из 9 элементов),
   * переводящую точки srcPts -> dstPts (по 4 точки [{x, y}]).
   */
  function computeHomography(srcPts, dstPts) {
    const A = [];
    const b = [];
    for (let i = 0; i < 4; i++) {
      const sx = srcPts[i].x, sy = srcPts[i].y;
      const dx = dstPts[i].x, dy = dstPts[i].y;
      A.push([sx, sy, 1, 0, 0, 0, -dx * sx, -dx * sy]);
      b.push(dx);
      A.push([0, 0, 0, sx, sy, 1, -dy * sx, -dy * sy]);
      b.push(dy);
    }
    const h = solveLinearSystem(A, b);
    if (!h) return null;
    return [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1];
  }

  /**
   * Проецирует точку (u, v) через матрицу гомографии H.
   */
  function projectPoint(H, u, v) {
    const w = H[6] * u + H[7] * v + H[8];
    return {
      x: (H[0] * u + H[1] * v + H[2]) / w,
      y: (H[3] * u + H[4] * v + H[5]) / w
    };
  }

  /**
   * Оценивает соотношение сторон (ширина / высота) фасада по 4 углам (TL, TR, BR, BL).
   */
  function estimateAspectRatio(quad) {
    const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
    const wTop = dist(quad[0], quad[1]);
    const wBot = dist(quad[3], quad[2]);
    const hLeft = dist(quad[0], quad[3]);
    const hRight = dist(quad[1], quad[2]);
    const avgW = (wTop + wBot) * 0.5;
    const avgH = Math.max(1, (hLeft + hRight) * 0.5);
    return Math.min(2.5, Math.max(0.3, avgW / avgH));
  }

  /**
   * Билинейная выборка пикселя из ImageData.
   */
  function sampleBilinear(data, sw, sh, x, y, out, idx) {
    const cx = Math.max(0, Math.min(sw - 1.001, x));
    const cy = Math.max(0, Math.min(sh - 1.001, y));
    const x0 = cx | 0;
    const y0 = cy | 0;
    const x1 = x0 + 1;
    const y1 = y0 + 1;
    const fx = cx - x0;
    const fy = cy - y0;

    const i00 = (y0 * sw + x0) * 4;
    const i10 = (y0 * sw + x1) * 4;
    const i01 = (y1 * sw + x0) * 4;
    const i11 = (y1 * sw + x1) * 4;

    const w00 = (1 - fx) * (1 - fy);
    const w10 = fx * (1 - fy);
    const w01 = (1 - fx) * fy;
    const w11 = fx * fy;

    out[idx]     += data[i00]     * w00 + data[i10]     * w10 + data[i01]     * w01 + data[i11]     * w11;
    out[idx + 1] += data[i00 + 1] * w00 + data[i10 + 1] * w10 + data[i01 + 1] * w01 + data[i11 + 1] * w11;
    out[idx + 2] += data[i00 + 2] * w00 + data[i10 + 2] * w10 + data[i01 + 2] * w01 + data[i11 + 2] * w11;
  }

  /**
   * Выпрямляет область внутри quad (TL, TR, BR, BL) в прямоугольник outW x outH
   * с 2x2 суперсэмплингом для подавления муара на реальных фото.
   */
  function rectifyImage(srcImageData, quad, outW, outH) {
    const rectPts = [
      { x: 0, y: 0 },
      { x: outW, y: 0 },
      { x: outW, y: outH },
      { x: 0, y: outH }
    ];
    const H = computeHomography(rectPts, quad);
    if (!H) return null;

    const sw = srcImageData.width;
    const sh = srcImageData.height;
    const sdata = srcImageData.data;
    const out = new ImageData(outW, outH);
    const odata = out.data;

    const acc = [0, 0, 0];
    const offsets = [0.25, 0.75];

    for (let y = 0; y < outH; y++) {
      for (let x = 0; x < outW; x++) {
        acc[0] = 0; acc[1] = 0; acc[2] = 0;
        for (let oy = 0; oy < 2; oy++) {
          const v = y + offsets[oy];
          for (let ox = 0; ox < 2; ox++) {
            const u = x + offsets[ox];
            const denom = H[6] * u + H[7] * v + H[8];
            const sx = (H[0] * u + H[1] * v + H[2]) / denom;
            const sy = (H[3] * u + H[4] * v + H[5]) / denom;
            sampleBilinear(sdata, sw, sh, sx, sy, acc, 0);
          }
        }
        const oi = (y * outW + x) * 4;
        odata[oi]     = Math.round(acc[0] * 0.25);
        odata[oi + 1] = Math.round(acc[1] * 0.25);
        odata[oi + 2] = Math.round(acc[2] * 0.25);
        odata[oi + 3] = 255;
      }
    }
    return { imageData: out, homography: H };
  }

  ns.Homography = {
    computeHomography,
    projectPoint,
    estimateAspectRatio,
    rectifyImage
  };
})(window.VoxelApp);
