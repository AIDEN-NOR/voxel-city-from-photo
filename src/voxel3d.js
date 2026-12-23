window.VoxelApp = window.VoxelApp || {};

(function (ns) {
  'use strict';

  const { TYPE_EMPTY, TYPE_WALL, TYPE_WINDOW, TYPE_DOOR, TYPE_ROOF, TYPE_TREE } = ns.Discretize;

  function clampByte(v) {
    return v < 0 ? 0 : (v > 255 ? 255 : v | 0);
  }

  /**
   * Вычисляет 2D-карту рельефа фасада (в вокселях относительно zBase):
   * клетки TYPE_TREE на самом здании трактуются как восстановленная стена (0).
   */
  function computeFacadeReliefMap(grid, recessDepth, archProtrusion) {
    const W = grid.width;
    const H = grid.height;
    const types = grid.types;
    const colors = grid.colors;
    const wc = grid.wallColor;
    const wallLuma = 0.299 * wc.r + 0.587 * wc.g + 0.114 * wc.b;

    const zOff = new Float32Array(W * H);

    for (let y = 0; y < H; y++) {
      const gy = H - 1 - y;
      for (let x = 0; x < W; x++) {
        const gi = gy * W + x;
        const t = types[gi];
        const idx = y * W + x;

        if (t === TYPE_EMPTY) {
          zOff[idx] = -9999;
        } else if (t === TYPE_WINDOW) {
          zOff[idx] = -recessDepth;
        } else if (t === TYPE_DOOR) {
          zOff[idx] = -recessDepth * 1.25;
        } else if (t === TYPE_TREE) {
          // За деревом — ровная восстановленная стена
          zOff[idx] = 0;
        } else if (archProtrusion > 0) {
          const r = colors[gi * 3];
          const g = colors[gi * 3 + 1];
          const b = colors[gi * 3 + 2];
          const l = 0.299 * r + 0.587 * g + 0.114 * b;
          const diff = l - wallLuma;
          if (diff > 18) {
            zOff[idx] = archProtrusion * Math.min(1, (diff - 18) / 36);
          } else {
            zOff[idx] = 0;
          }
        } else {
          zOff[idx] = 0;
        }
      }
    }

    if (archProtrusion > 0) {
      const smooth = new Float32Array(zOff);
      for (let y = 1; y < H - 1; y++) {
        for (let x = 1; x < W - 1; x++) {
          const idx = y * W + x;
          if (zOff[idx] < 0) continue;
          let sum = zOff[idx] * 2, cnt = 2;
          const nbs = [idx - 1, idx + 1, idx - W, idx + W];
          for (let k = 0; k < 4; k++) {
            if (zOff[nbs[k]] >= 0) { sum += zOff[nbs[k]]; cnt++; }
          }
          const v = sum / cnt;
          smooth[idx] = v > archProtrusion * 0.48 ? archProtrusion : 0;
        }
      }
      zOff.set(smooth);
    }

    // Подоконники под окнами
    if (recessDepth > 0 && archProtrusion > 0) {
      const sill = Math.max(0.7, archProtrusion * 0.65);
      for (let y = 0; y < H - 1; y++) {
        const gyAbove = H - 1 - (y + 1);
        const gyCur = H - 1 - y;
        for (let x = 0; x < W; x++) {
          if (types[gyCur * W + x] === TYPE_WALL && types[gyAbove * W + x] === TYPE_WINDOW) {
            zOff[y * W + x] = Math.max(zOff[y * W + x], sill);
          }
        }
      }
    }

    return zOff;
  }

  /**
   * Строит объёмный 3D-фасад, разделённый на 3 независимых меша:
   * - wallMesh (стены и откосы с AO)
   * - protrusionMesh (балконы, подоконники, выступы)
   * - glassMesh (глянцевые стёкла окон)
   */
  function buildUltraSharpFacadeMeshes(grid, D, recessDepth, archProtrusion, facadeTexture, castShadows) {
    const W = grid.width;
    const H = grid.height;
    const types = grid.types;
    const ox = -W * 0.5;
    const zBase = D * 0.5;

    const zOff = computeFacadeReliefMap(grid, recessDepth, archProtrusion);
    const zMap = new Float32Array(W * H);
    for (let i = 0; i < W * H; i++) {
      zMap[i] = zOff[i] < -9000 ? -9999 : zBase + zOff[i];
    }

    const wallBuf = { pos: [], norm: [], uv: [], col: [] };
    const protBuf = { pos: [], norm: [], uv: [], col: [] };
    const glassBuf = { pos: [], norm: [], uv: [] };

    const pushBufQuad = (
      buf,
      x0, y0, z0, u0, v0, c0,
      x1, y1, z1, u1, v1, c1,
      x2, y2, z2, u2, v2, c2,
      x3, y3, z3, u3, v3, c3,
      nx, ny, nz
    ) => {
      buf.pos.push(
        x0, y0, z0, x1, y1, z1, x2, y2, z2,
        x0, y0, z0, x2, y2, z2, x3, y3, z3
      );
      buf.norm.push(
        nx, ny, nz, nx, ny, nz, nx, ny, nz,
        nx, ny, nz, nx, ny, nz, nx, ny, nz
      );
      buf.uv.push(
        u0, v0, u1, v1, u2, v2,
        u0, v0, u2, v2, u3, v3
      );
      buf.col.push(
        c0, c0, c0, c1, c1, c1, c2, c2, c2,
        c0, c0, c0, c2, c2, c2, c3, c3, c3
      );
    };

    const pushGlassQuad = (
      x0, y0, z0, u0, v0,
      x1, y1, z1, u1, v1,
      x2, y2, z2, u2, v2,
      x3, y3, z3, u3, v3
    ) => {
      glassBuf.pos.push(
        x0, y0, z0, x1, y1, z1, x2, y2, z2,
        x0, y0, z0, x2, y2, z2, x3, y3, z3
      );
      glassBuf.norm.push(
        0, 0, 1, 0, 0, 1, 0, 0, 1,
        0, 0, 1, 0, 0, 1, 0, 0, 1
      );
      glassBuf.uv.push(
        u0, v0, u1, v1, u2, v2,
        u0, v0, u2, v2, u3, v3
      );
    };

    const getZ = (x, y) => {
      if (x < 0 || x >= W || y < 0 || y >= H) return zBase - 0.5;
      const v = zMap[y * W + x];
      return v < -9000 ? zBase - 0.5 : v;
    };

    const aoOuter = 0.94;
    const aoInner = 0.48;

    for (let y = 0; y < H; y++) {
      const gy = H - 1 - y;
      const v0 = y / H;
      const v1 = (y + 1) / H;
      for (let x = 0; x < W; x++) {
        const z = zMap[y * W + x];
        if (z < -9000) continue;

        const t = types[gy * W + x];
        const isProtrusion = zOff[y * W + x] > 0.1;
        const targetBuf = isProtrusion ? protBuf : wallBuf;

        const u0 = x / W;
        const u1 = (x + 1) / W;
        const px0 = ox + x;
        const px1 = ox + x + 1;
        const py0 = y;
        const py1 = y + 1;

        if (t === TYPE_WINDOW) {
          pushGlassQuad(
            px0, py0, z, u0, v0,
            px1, py0, z, u1, v0,
            px1, py1, z, u1, v1,
            px0, py1, z, u0, v1
          );
        } else {
          const cFront = t === TYPE_DOOR ? 0.78 : 1.0;
          pushBufQuad(
            targetBuf,
            px0, py0, z, u0, v0, cFront,
            px1, py0, z, u1, v0, cFront,
            px1, py1, z, u1, v1, cFront,
            px0, py1, z, u0, v1, cFront,
            0, 0, 1
          );
        }

        const zRight = getZ(x + 1, y);
        if (zRight < z - 0.05) {
          pushBufQuad(
            targetBuf,
            px1, py0, z, u1, v0, aoOuter,
            px1, py0, zRight, u1, v0, aoInner,
            px1, py1, zRight, u1, v1, aoInner,
            px1, py1, z, u1, v1, aoOuter,
            1, 0, 0
          );
        }
        const zLeft = getZ(x - 1, y);
        if (zLeft < z - 0.05) {
          pushBufQuad(
            targetBuf,
            px0, py0, zLeft, u0, v0, aoInner,
            px0, py0, z, u0, v0, aoOuter,
            px0, py1, z, u0, v1, aoOuter,
            px0, py1, zLeft, u0, v1, aoInner,
            -1, 0, 0
          );
        }
        const zTop = getZ(x, y + 1);
        if (zTop < z - 0.05) {
          pushBufQuad(
            targetBuf,
            px0, py1, z, u0, v1, aoOuter,
            px1, py1, z, u1, v1, aoOuter,
            px1, py1, zTop, u1, v1, aoInner,
            px0, py1, zTop, u0, v1, aoInner,
            0, 1, 0
          );
        }
        const zBot = getZ(x, y - 1);
        if (zBot < z - 0.05) {
          pushBufQuad(
            targetBuf,
            px0, py0, zBot, u0, v0, aoInner,
            px1, py0, zBot, u1, v0, aoInner,
            px1, py0, z, u1, v0, aoOuter,
            px0, py0, z, u0, v0, aoOuter,
            0, -1, 0
          );
        }
      }
    }

    const makeTexturedMesh = (buf) => {
      if (buf.pos.length === 0) return null;
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(buf.pos, 3));
      geo.setAttribute('normal', new THREE.Float32BufferAttribute(buf.norm, 3));
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(buf.uv, 2));
      geo.setAttribute('color', new THREE.Float32BufferAttribute(buf.col, 3));
      const mat = new THREE.MeshStandardMaterial({
        map: facadeTexture,
        vertexColors: true,
        roughness: 0.84,
        metalness: 0.03
      });
      const m = new THREE.Mesh(geo, mat);
      m.castShadow = castShadows;
      m.receiveShadow = true;
      return m;
    };

    let glassMesh = null;
    if (glassBuf.pos.length > 0) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(glassBuf.pos, 3));
      geo.setAttribute('normal', new THREE.Float32BufferAttribute(glassBuf.norm, 3));
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(glassBuf.uv, 2));
      const glassMat = new THREE.MeshStandardMaterial({
        map: facadeTexture,
        color: 0xc2d8ee,
        roughness: 0.14,
        metalness: 0.45
      });
      glassMesh = new THREE.Mesh(geo, glassMat);
      glassMesh.receiveShadow = true;
    }

    return {
      wallMesh: makeTexturedMesh(wallBuf),
      protrusionMesh: makeTexturedMesh(protBuf),
      glassMesh,
      quadCount: (wallBuf.pos.length + protBuf.pos.length + glassBuf.pos.length) / 18
    };
  }

  /**
   * Строит отдельные объёмные 3D-модели деревьев и кустов из найденных кластеров листвы.
   * Выносятся перед фасадом на тротуар в независимой группе.
   */
  function buildTreeModelsGroup(grid, D, treeOffset, castShadows) {
    const group = new THREE.Group();
    group.name = 'trees';
    const clusters = grid.treeClusters || [];
    if (clusters.length === 0) return { group, treeCount: 0, voxelCount: 0 };

    const W = grid.width;
    const H = grid.height;
    const ox = -W * 0.5 + 0.5;

    const leafPos = [];
    const leafCol = [];
    const trunkPos = [];
    const trunkCol = [];

    clusters.forEach((cl, cIdx) => {
      // Шаг вокселя кроны: чуть крупнее на больших сетках, чтобы дерево было пышным и лёгким
      const step = Math.max(1, Math.round(Math.max(W, H) / 75));
      const maxThick = Math.max(3, Math.min(14, Math.round(Math.min(cl.width, cl.height) * 0.42)));
      const radX = Math.max(1, cl.width * 0.5);
      const radY = Math.max(1, cl.height * 0.5);

      // Занимаем 3D-объём кроны по реальным клеткам листвы с фото
      const used = new Set();
      for (let i = 0; i < cl.cells.length; i++) {
        const cell = cl.cells[i];
        if (step > 1 && (cell.x % step !== 0 || cell.y % step !== 0)) continue;

        const nx = (cell.x - cl.cx) / radX;
        const ny = (cell.y - cl.cy) / radY;
        const dist2 = nx * nx + ny * ny;
        // Эллипсоидальная толщина кроны по глубине Z
        const halfZ = Math.max(1, Math.round(maxThick * 0.5 * Math.sqrt(Math.max(0.12, 1 - dist2 * 0.72))));

        for (let dz = -halfZ; dz <= halfZ; dz += step) {
          const key = `${cell.x},${cell.y},${dz}`;
          if (used.has(key)) continue;
          used.add(key);

          // Лёгкое затемнение глубины кроны для объёма
          const shade = 0.85 + 0.15 * ((dz + halfZ) / Math.max(1, 2 * halfZ));
          leafPos.push(cell.x + ox, cell.y + 0.5, dz);
          leafCol.push(
            clampByte(cell.r * shade) / 255,
            clampByte(cell.g * shade) / 255,
            clampByte(cell.b * shade) / 255
          );
        }
      }

      // Ствол и ветки (если кластер достаточно высокий — это дерево, а не низкий куст)
      const isTree = (cl.maxY > H * 0.24 || cl.minY > H * 0.08);
      if (isTree) {
        const trunkX = Math.round(cl.cx);
        const trunkTop = Math.round(cl.minY + cl.height * 0.55);
        const trunkR = Math.max(1, Math.round(Math.min(cl.width, W * 0.12) * 0.09));
        for (let y = 0; y <= trunkTop; y += step) {
          const taper = y < trunkTop * 0.3 ? trunkR : Math.max(1, trunkR - 1);
          for (let dx = -taper; dx <= taper; dx += step) {
            for (let dz = -taper; dz <= taper; dz += step) {
              const barkNoise = ((y * 7 + dx * 13 + dz * 5 + cIdx) % 16) - 8;
              trunkPos.push(trunkX + dx + ox, y + 0.5, dz);
              trunkCol.push(
                clampByte(88 + barkNoise) / 255,
                clampByte(64 + barkNoise) / 255,
                clampByte(46 + barkNoise) / 255
              );
            }
          }
        }
      }
    });

    const voxelStep = Math.max(1, Math.round(Math.max(W, H) / 75));
    const boxGeo = new THREE.BoxGeometry(voxelStep, voxelStep, voxelStep);
    const dummy = new THREE.Object3D();
    const tmpCol = new THREE.Color();

    if (leafPos.length > 0) {
      const count = leafPos.length / 3;
      const mat = new THREE.MeshStandardMaterial({ roughness: 0.92, metalness: 0.0 });
      const mesh = new THREE.InstancedMesh(boxGeo, mat, count);
      mesh.castShadow = castShadows;
      mesh.receiveShadow = true;
      for (let i = 0; i < count; i++) {
        dummy.position.set(leafPos[i * 3], leafPos[i * 3 + 1], leafPos[i * 3 + 2]);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
        tmpCol.setRGB(leafCol[i * 3], leafCol[i * 3 + 1], leafCol[i * 3 + 2]);
        mesh.setColorAt(i, tmpCol);
      }
      mesh.instanceMatrix.needsUpdate = true;
      mesh.instanceColor.needsUpdate = true;
      group.add(mesh);
    }

    if (trunkPos.length > 0) {
      const count = trunkPos.length / 3;
      const mat = new THREE.MeshStandardMaterial({ roughness: 0.95, metalness: 0.0 });
      const mesh = new THREE.InstancedMesh(boxGeo.clone(), mat, count);
      mesh.castShadow = castShadows;
      mesh.receiveShadow = true;
      for (let i = 0; i < count; i++) {
        dummy.position.set(trunkPos[i * 3], trunkPos[i * 3 + 1], trunkPos[i * 3 + 2]);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
        tmpCol.setRGB(trunkCol[i * 3], trunkCol[i * 3 + 1], trunkCol[i * 3 + 2]);
        mesh.setColorAt(i, tmpCol);
      }
      mesh.instanceMatrix.needsUpdate = true;
      mesh.instanceColor.needsUpdate = true;
      group.add(mesh);
    }

    group.position.z = D * 0.5 + (treeOffset !== undefined ? treeOffset : 10);

    return {
      group,
      treeCount: clusters.length,
      voxelCount: (leafPos.length + trunkPos.length) / 3
    };
  }

  /**
   * Строит полное 3D-здание, разбитое на 5 независимых блоков:
   * blocks: { walls, windows, protrusions, roof, trees }
   */
  function buildVoxelBuildingGroup(grid, opts) {
    const W = grid.width;
    const H = grid.height;
    const D = Math.max(6, opts.depth | 0);
    const roofType = opts.roofType || 'parapet';
    const addSideWindows = opts.sideWindows !== false;
    const castShadows = opts.castShadows !== false;
    const recessDepth = opts.recessDepth !== undefined ? opts.recessDepth : 4;
    const archProtrusion = opts.archProtrusion !== undefined ? opts.archProtrusion : 2;
    const treeOffset = opts.treeOffset !== undefined ? opts.treeOffset : 10;
    const archStyle = opts.archStyle || 'panel';
    const bodyForm = opts.bodyForm || 'section';
    const useUltraSharp = !!(opts.ultraSharp && opts.facadeTexture);

    const safeRecess = Math.min(Math.max(0, Math.round(recessDepth)), Math.max(1, D - 4));
    const safeProtrude = Math.min(Math.max(0, Math.round(archProtrusion)), 4);

    const roofExtra = (roofType === 'gable' || roofType === 'hip')
      ? Math.max(2, Math.floor(D * 0.45))
      : (roofType === 'parapet' ? 2 : 0);
    const totalH = H + roofExtra;

    const Dbuf = useUltraSharp ? D : D + safeProtrude;
    const volSize = W * totalH * Dbuf;
    const volType = new Uint8Array(volSize);
    const volCol = new Uint8Array(volSize * 3);

    const idx3 = (x, y, z) => (y * Dbuf + z) * W + x;
    const setVox = (x, y, z, t, r, g, b) => {
      if (x < 0 || x >= W || y < 0 || y >= totalH || z < 0 || z >= Dbuf) return;
      const i = idx3(x, y, z);
      volType[i] = t;
      volCol[i * 3] = clampByte(r);
      volCol[i * 3 + 1] = clampByte(g);
      volCol[i * 3 + 2] = clampByte(b);
    };

    const wc = grid.wallColor;
    const roofCol = {
      r: clampByte(wc.r * 0.60 + 28),
      g: clampByte(wc.g * 0.55 + 16),
      b: clampByte(wc.b * 0.53 + 14)
    };

    const colTopY = new Int16Array(W).fill(-1);
    const windowRowCount = new Uint16Array(H);
    for (let gy = 0; gy < H; gy++) {
      const y = H - 1 - gy;
      let cnt = 0;
      for (let x = 0; x < W; x++) {
        const t = grid.types[gy * W + x];
        if (t !== TYPE_EMPTY && y > colTopY[x]) colTopY[x] = y;
        if (t === TYPE_WINDOW) cnt++;
      }
      windowRowCount[y] = cnt;
    }

    const zOffMap = !useUltraSharp ? computeFacadeReliefMap(grid, safeRecess, safeProtrude) : null;
    const frontStopZ = useUltraSharp ? Math.max(1, D - 1 - safeRecess - 1) : D - 2;

    for (let y = 0; y < H; y++) {
      const gy = H - 1 - y;
      for (let x = 0; x < W; x++) {
        const gi = gy * W + x;
        const rawT = grid.types[gi];
        if (rawT === TYPE_EMPTY) continue;
        // На самом здании клетка дерева заменяется восстановленной стеной
        const t = rawT === TYPE_TREE ? TYPE_WALL : rawT;

        const fr = grid.colors[gi * 3];
        const fg = grid.colors[gi * 3 + 1];
        const fb = grid.colors[gi * 3 + 2];

        const isEdgeX = (x <= 1 || x >= W - 2);
        const isNearTop = (y >= colTopY[x] - 1);
        const hasEmptyNeighbor =
          (x > 0 && grid.types[gi - 1] === TYPE_EMPTY) ||
          (x < W - 1 && grid.types[gi + 1] === TYPE_EMPTY) ||
          (gy > 0 && grid.types[gi - W] === TYPE_EMPTY) ||
          (gy < H - 1 && grid.types[gi + W] === TYPE_EMPTY);

        const fillAllZ = isEdgeX || isNearTop || hasEmptyNeighbor;

        if (useUltraSharp) {
          const edgeEndZ = (t === TYPE_WINDOW || t === TYPE_DOOR) ? frontStopZ : D - 1;
          if (fillAllZ) {
            for (let z = 0; z <= edgeEndZ; z++) {
              const noise = ((x * 17 + y * 31 + z * 13) % 7) - 3;
              const isSideOrBack = (x === 0 || x === W - 1 || z === 0);
              const r = isSideOrBack ? wc.r + noise : fr;
              const g = isSideOrBack ? wc.g + noise : fg;
              const b = isSideOrBack ? wc.b + noise : fb;
              setVox(x, y, z, t === TYPE_ROOF ? TYPE_ROOF : TYPE_WALL, r, g, b);
            }
          } else {
            const zSlots = [0, 1, frontStopZ];
            for (let k = 0; k < zSlots.length; k++) {
              const z = zSlots[k];
              const noise = ((x * 17 + y * 31 + z * 13) % 7) - 3;
              setVox(x, y, z, TYPE_WALL, wc.r + noise, wc.g + noise, wc.b + noise);
            }
          }
        } else {
          const off = Math.round(zOffMap[y * W + x]);
          const zFront = Math.max(2, Math.min(Dbuf - 1, D - 1 + off));

          if (fillAllZ) {
            for (let z = 0; z < zFront; z++) {
              const noise = ((x * 17 + y * 31 + z * 13) % 7) - 3;
              const isSideOrBack = (x === 0 || x === W - 1 || z === 0);
              const r = isSideOrBack ? wc.r + noise : fr;
              const g = isSideOrBack ? wc.g + noise : fg;
              const b = isSideOrBack ? wc.b + noise : fb;
              setVox(x, y, z, t === TYPE_ROOF ? TYPE_ROOF : TYPE_WALL, r, g, b);
            }
          } else {
            setVox(x, y, 0, TYPE_WALL, wc.r, wc.g, wc.b);
            setVox(x, y, 1, TYPE_WALL, wc.r, wc.g, wc.b);
            const zStart = Math.max(2, D - 1 - safeRecess - 1);
            for (let z = zStart; z < zFront; z++) {
              const shade = 0.86;
              setVox(x, y, z, TYPE_WALL, fr * shade, fg * shade, fb * shade);
            }
          }

          if (t === TYPE_WINDOW) {
            const gr = Math.round(fr * 0.45 + 28);
            const gg = Math.round(fg * 0.50 + 48);
            const gb = Math.round(fb * 0.55 + 74);
            setVox(x, y, zFront, TYPE_WINDOW, gr, gg, gb);
          } else if (t === TYPE_DOOR) {
            const dr = Math.round(fr * 0.6 + 32);
            const dg = Math.round(fg * 0.5 + 20);
            const db = Math.round(fb * 0.45 + 12);
            setVox(x, y, zFront, TYPE_DOOR, dr, dg, db);
          } else {
            setVox(x, y, zFront, t, fr, fg, fb);
          }
        }
      }
    }

    // Боковые и задние окна
    if (addSideWindows && D >= 8 && W >= 10) {
      const winStep = Math.max(5, Math.round(W / 7));
      const winW = Math.max(1, Math.round(W / 24));
      for (let y = 2; y < H - 2; y++) {
        if (windowRowCount[y] < Math.max(2, W * 0.08)) continue;

        for (let z = 2; z < D - safeRecess - 2; z++) {
          const mod = (z - 2) % winStep;
          if (mod < winW) {
            if (volType[idx3(0, y, z)] === TYPE_WALL && volType[idx3(1, y, z)] === TYPE_WALL) {
              setVox(0, y, z, TYPE_EMPTY, 0, 0, 0);
              setVox(1, y, z, TYPE_WINDOW, 48, 70, 98);
            }
            if (volType[idx3(W - 1, y, z)] === TYPE_WALL && volType[idx3(W - 2, y, z)] === TYPE_WALL) {
              setVox(W - 1, y, z, TYPE_EMPTY, 0, 0, 0);
              setVox(W - 2, y, z, TYPE_WINDOW, 48, 70, 98);
            }
          }
        }

        for (let x = 2; x < W - 2; x++) {
          const mod = (x - 2) % winStep;
          if (mod < winW) {
            if (volType[idx3(x, y, 0)] === TYPE_WALL && volType[idx3(x, y, 1)] === TYPE_WALL) {
              setVox(x, y, 0, TYPE_EMPTY, 0, 0, 0);
              setVox(x, y, 1, TYPE_WINDOW, 48, 70, 98);
            }
          }
        }
      }
    }

    // Крыша (помечается TYPE_ROOF, чтобы попасть в отдельный блок blocks.roof)
    if (roofType === 'parapet') {
      for (let x = 0; x < W; x++) {
        const ty = colTopY[x];
        if (ty < 0) continue;
        for (let z = 0; z < D; z++) {
          const isEdge = (x === 0 || x === W - 1 || z === 0 || z === D - 1);
          if (isEdge) {
            setVox(x, ty + 1, z, TYPE_ROOF, wc.r - 12, wc.g - 12, wc.b - 12);
          } else {
            setVox(x, ty, z, TYPE_ROOF, roofCol.r, roofCol.g, roofCol.b);
          }
        }
      }
    } else if (roofType === 'gable' || roofType === 'hip') {
      const halfD = (D - 1) * 0.5;
      const halfW = (W - 1) * 0.5;
      for (let x = 0; x < W; x++) {
        const ty = colTopY[x];
        if (ty < 0) continue;
        for (let z = 0; z < D; z++) {
          const dz = 1 - Math.abs(z - halfD) / Math.max(1, halfD);
          let hRatio = dz;
          if (roofType === 'hip') {
            const dx = 1 - Math.abs(x - halfW) / Math.max(1, halfW);
            hRatio = Math.min(dz, dx * (W / Math.max(1, D)));
            hRatio = Math.max(0, Math.min(1, hRatio));
          }
          const layers = Math.round(hRatio * roofExtra);
          for (let ly = 1; ly <= layers; ly++) {
            const shade = ((x + z + ly) % 2) * 8 - 4;
            setVox(x, ty + ly, z, TYPE_ROOF, roofCol.r + shade, roofCol.g + shade, roofCol.b + shade);
          }
        }
      }
    }

    // Разделяем видимые воксели по блокам: стены, выступы, крыша, окна
    const wallPos = [], wallCol = [];
    const protPos = [], protCol = [];
    const roofPos = [], roofColArr = [];
    const glassPos = [], glassCol = [];

    const isOpaque = (x, y, z) => {
      if (x < 0 || x >= W || y < 0 || y >= totalH || z < 0 || z >= Dbuf) return false;
      const t = volType[idx3(x, y, z)];
      return t !== TYPE_EMPTY && t !== TYPE_WINDOW;
    };

    const offsetX = -W * 0.5 + 0.5;
    const offsetZ = -D * 0.5 + 0.5;

    for (let y = 0; y < totalH; y++) {
      for (let z = 0; z < Dbuf; z++) {
        for (let x = 0; x < W; x++) {
          const i = idx3(x, y, z);
          const t = volType[i];
          if (t === TYPE_EMPTY) continue;

          if (useUltraSharp && z >= 2 && z <= frontStopZ && x >= 2 && x <= W - 3 && y < colTopY[x]) {
            continue;
          }

          const visible =
            !isOpaque(x + 1, y, z) ||
            !isOpaque(x - 1, y, z) ||
            !isOpaque(x, y + 1, z) ||
            !isOpaque(x, y - 1, z) ||
            !isOpaque(x, y, z + 1) ||
            !isOpaque(x, y, z - 1);

          if (!visible) continue;

          const r = volCol[i * 3] / 255;
          const g = volCol[i * 3 + 1] / 255;
          const b = volCol[i * 3 + 2] / 255;

          if (t === TYPE_WINDOW) {
            glassPos.push(x + offsetX, y + 0.5, z + offsetZ);
            glassCol.push(r, g, b);
          } else if (t === TYPE_ROOF) {
            roofPos.push(x + offsetX, y + 0.5, z + offsetZ);
            roofColArr.push(r, g, b);
          } else if (!useUltraSharp && z >= D) {
            protPos.push(x + offsetX, y + 0.5, z + offsetZ);
            protCol.push(r, g, b);
          } else {
            wallPos.push(x + offsetX, y + 0.5, z + offsetZ);
            wallCol.push(r, g, b);
          }
        }
      }
    }

    const makeInstanced = (positions, colors, roughness, metalness, shadowCast) => {
      if (positions.length === 0) return null;
      const count = positions.length / 3;
      const geo = new THREE.BoxGeometry(1, 1, 1);
      const mat = new THREE.MeshStandardMaterial({ roughness, metalness });
      const mesh = new THREE.InstancedMesh(geo, mat, count);
      mesh.castShadow = shadowCast;
      mesh.receiveShadow = true;
      const dummy = new THREE.Object3D();
      const tmpC = new THREE.Color();
      for (let i = 0; i < count; i++) {
        dummy.position.set(positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
        tmpC.setRGB(colors[i * 3], colors[i * 3 + 1], colors[i * 3 + 2]);
        mesh.setColorAt(i, tmpC);
      }
      mesh.instanceMatrix.needsUpdate = true;
      mesh.instanceColor.needsUpdate = true;
      return mesh;
    };

    // Создаём 5 независимых именованных блоков
    const blocks = {
      walls: new THREE.Group(),
      windows: new THREE.Group(),
      protrusions: new THREE.Group(),
      roof: new THREE.Group(),
      trees: null
    };
    blocks.walls.name = 'walls';
    blocks.windows.name = 'windows';
    blocks.protrusions.name = 'protrusions';
    blocks.roof.name = 'roof';

    const mWalls = makeInstanced(wallPos, wallCol, 0.86, 0.03, castShadows);
    if (mWalls) blocks.walls.add(mWalls);

    const mProt = makeInstanced(protPos, protCol, 0.84, 0.03, castShadows);
    if (mProt) blocks.protrusions.add(mProt);

    const mRoof = makeInstanced(roofPos, roofColArr, 0.90, 0.02, castShadows);
    if (mRoof) blocks.roof.add(mRoof);

    const mGlass = makeInstanced(glassPos, glassCol, 0.14, 0.42, false);
    if (mGlass) blocks.windows.add(mGlass);

    let reliefQuads = 0;
    if (useUltraSharp) {
      const relief = buildUltraSharpFacadeMeshes(
        grid, D, safeRecess, safeProtrude, opts.facadeTexture, castShadows
      );
      if (relief.wallMesh) {
        relief.wallMesh.position.z = 0.02;
        blocks.walls.add(relief.wallMesh);
      }
      if (relief.protrusionMesh) {
        relief.protrusionMesh.position.z = 0.02;
        blocks.protrusions.add(relief.protrusionMesh);
      }
      if (relief.glassMesh) {
        relief.glassMesh.position.z = 0.02;
        blocks.windows.add(relief.glassMesh);
      }
      reliefQuads = relief.quadCount;

      // Глухая внутренняя подложка за оконными проёмами, чтобы исключить любые просветы
      const backingGeo = new THREE.PlaneGeometry(W - 0.2, H - 0.2);
      const backingMat = new THREE.MeshStandardMaterial({ color: 0x1b232d, roughness: 0.95 });
      const backingMesh = new THREE.Mesh(backingGeo, backingMat);
      backingMesh.position.set(0, H * 0.5, D * 0.5 - safeRecess - 0.45);
      blocks.walls.add(backingMesh);

      // 360° додумывание: задний фасад (-Z) и торцы (±X) в выбранном архитектурном стиле
      if (opts.backTexture) {
        const backGeo = new THREE.PlaneGeometry(W, H);
        const backMat = new THREE.MeshStandardMaterial({
          map: opts.backTexture,
          roughness: 0.85,
          metalness: 0.04
        });
        const backMesh = new THREE.Mesh(backGeo, backMat);
        backMesh.position.set(0, H * 0.5, -D * 0.5 - 0.04);
        backMesh.rotation.y = Math.PI;
        backMesh.receiveShadow = true;
        blocks.walls.add(backMesh);
      }

      if (opts.sideTexture) {
        const sideGeo = new THREE.PlaneGeometry(D, H);
        const sideMat = new THREE.MeshStandardMaterial({
          map: opts.sideTexture,
          roughness: 0.86,
          metalness: 0.04
        });
        const rightMesh = new THREE.Mesh(sideGeo, sideMat);
        rightMesh.position.set(W * 0.5 + 0.04, H * 0.5, 0);
        rightMesh.rotation.y = Math.PI / 2;
        rightMesh.receiveShadow = true;

        const leftMesh = new THREE.Mesh(sideGeo.clone(), sideMat);
        leftMesh.position.set(-W * 0.5 - 0.04, H * 0.5, 0);
        leftMesh.rotation.y = -Math.PI / 2;
        leftMesh.receiveShadow = true;

        blocks.walls.add(rightMesh, leftMesh);
      }
    }

    // 3D-козырьки подъездов над найденными дверями (TYPE_DOOR)
    const doorRowY = Math.max(1, Math.floor(H * 0.22));
    const doorCols = new Uint8Array(W);
    const doorTopY = new Int16Array(W).fill(0);
    for (let y = 0; y < doorRowY; y++) {
      const gy = H - 1 - y;
      for (let x = 0; x < W; x++) {
        if (grid.types[gy * W + x] === TYPE_DOOR) {
          doorCols[x] = 1;
          if (y > doorTopY[x]) doorTopY[x] = y;
        }
      }
    }
    const canopyMat = new THREE.MeshStandardMaterial({ color: 0x5c646d, roughness: 0.85 });
    let dx0 = -1;
    for (let x = 0; x <= W; x++) {
      if (x < W && doorCols[x]) {
        if (dx0 < 0) dx0 = x;
      } else if (dx0 >= 0) {
        const dx1 = x - 1;
        const dw = dx1 - dx0 + 1;
        if (dw >= 2 && dw <= W * 0.4) {
          let maxY = 0;
          for (let k = dx0; k <= dx1; k++) if (doorTopY[k] > maxY) maxY = doorTopY[k];
          const cw = dw + 3;
          const cd = Math.max(3, Math.round(D * 0.10));
          const ch = Math.max(1, Math.round(H * 0.015));
          const canopy = new THREE.Mesh(new THREE.BoxGeometry(cw, ch, cd), canopyMat);
          canopy.position.set(offsetX + (dx0 + dx1) * 0.5, maxY + 1.5, D * 0.5 + cd * 0.5);
          canopy.castShadow = castShadows;
          canopy.receiveShadow = true;
          blocks.protrusions.add(canopy);
        }
        dx0 = -1;
      }
    }

    // 3D-форма корпуса и надстройки на крыше (универсально для хрущёвок, сталинок, небоскрёбов)
    const roofBaseY = H + (roofType === 'parapet' ? 1 : 0);
    const techMat = new THREE.MeshStandardMaterial({
      color: (clampByte(wc.r * 0.82) << 16) | (clampByte(wc.g * 0.82) << 8) | clampByte(wc.b * 0.84),
      roughness: 0.88
    });
    const darkMat = new THREE.MeshStandardMaterial({ color: 0x3b424b, roughness: 0.9 });
    const metalMat = new THREE.MeshStandardMaterial({ color: 0x9aa8b8, roughness: 0.35, metalness: 0.7 });

    if (bodyForm === 'setback') {
      // Ступенчатый небоскрёб (стиль Нью-Йорка): 2 сужающихся яруса в текстуре фото + шпиль
      const tier1H = Math.round(H * 0.24);
      const tier2H = Math.round(H * 0.16);
      const texMat = opts.facadeTexture
        ? new THREE.MeshStandardMaterial({ map: opts.facadeTexture, roughness: 0.78, metalness: 0.12 })
        : techMat;

      const t1 = new THREE.Mesh(new THREE.BoxGeometry(W * 0.68, tier1H, D * 0.68), texMat);
      t1.position.set(0, roofBaseY + tier1H * 0.5, 0);
      t1.castShadow = castShadows;
      t1.receiveShadow = true;
      blocks.roof.add(t1);

      const t2 = new THREE.Mesh(new THREE.BoxGeometry(W * 0.40, tier2H, D * 0.40), texMat);
      t2.position.set(0, roofBaseY + tier1H + tier2H * 0.5, 0);
      t2.castShadow = castShadows;
      t2.receiveShadow = true;
      blocks.roof.add(t2);

      const spireH = Math.round(H * 0.28);
      const spire = new THREE.Mesh(
        new THREE.CylinderGeometry(Math.max(0.4, W * 0.008), Math.max(1.2, W * 0.032), spireH, 8),
        metalMat
      );
      spire.position.set(0, roofBaseY + tier1H + tier2H + spireH * 0.5, 0);
      spire.castShadow = castShadows;
      blocks.roof.add(spire);
    } else if (bodyForm === 'tower') {
      // Современная башня (стиль Москва-Сити): стеклянная корона + скошенный техэтаж + шпили
      const crownH = Math.round(H * 0.12);
      const crownMat = opts.facadeTexture
        ? new THREE.MeshStandardMaterial({ map: opts.facadeTexture, roughness: 0.22, metalness: 0.45 })
        : metalMat;
      const crown = new THREE.Mesh(new THREE.BoxGeometry(W * 0.86, crownH, D * 0.86), crownMat);
      crown.position.set(0, roofBaseY + crownH * 0.5, 0);
      crown.castShadow = castShadows;
      blocks.roof.add(crown);

      const rim = new THREE.Mesh(new THREE.BoxGeometry(W * 0.92, Math.max(2, H * 0.02), D * 0.92), metalMat);
      rim.position.set(0, roofBaseY + crownH, 0);
      blocks.roof.add(rim);

      const antH = Math.round(H * 0.20);
      [-0.18, 0.18].forEach((fx) => {
        const ant = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.9, antH, 6), metalMat);
        ant.position.set(W * fx, roofBaseY + crownH + antH * 0.5, 0);
        blocks.roof.add(ant);
      });
    } else {
      // Жилой дом / секция / Г-образный корпус
      if (bodyForm === 'lshape') {
        const wingW = Math.round(W * 0.46);
        const wingD = Math.round(D * 0.78);
        const wingTex = opts.facadeTexture
          ? new THREE.MeshStandardMaterial({ map: opts.facadeTexture, roughness: 0.82 })
          : techMat;
        const sideT = opts.sideTexture
          ? new THREE.MeshStandardMaterial({ map: opts.sideTexture, roughness: 0.85 })
          : techMat;
        const wingMats = [wingTex, wingTex, darkMat, darkMat, sideT, sideT];
        const wing = new THREE.Mesh(new THREE.BoxGeometry(wingW, H, wingD), wingMats);
        wing.position.set(W * 0.5 - wingW * 0.5, H * 0.5, -D * 0.5 - wingD * 0.5);
        wing.castShadow = castShadows;
        wing.receiveShadow = true;
        blocks.walls.add(wing);
      }

      if (archStyle === 'panel' || archStyle === 'modern') {
        // Ряд вентшахт/труб вдоль крыши (как на референсе 5-этажной панельки) + лифтовая будка + антенны
        const ventCount = Math.max(2, Math.min(6, Math.round(W / 24)));
        const vw = Math.max(2.5, Math.round(W * 0.045));
        const vh = Math.max(3.5, Math.round(H * 0.065));
        for (let i = 0; i < ventCount; i++) {
          const fx = ventCount === 1 ? 0 : -0.36 + (i / (ventCount - 1)) * 0.72;
          const v = new THREE.Mesh(new THREE.BoxGeometry(vw, vh, vw * 1.4), techMat);
          v.position.set(W * fx, roofBaseY + vh * 0.5, -D * 0.08);
          v.castShadow = castShadows;
          blocks.roof.add(v);

          const cap = new THREE.Mesh(new THREE.BoxGeometry(vw * 1.25, Math.max(0.8, vh * 0.16), vw * 1.65), darkMat);
          cap.position.set(W * fx, roofBaseY + vh + 0.4, -D * 0.08);
          blocks.roof.add(cap);
        }

        // Выход на крышу / техбудка
        const pw = Math.max(5, Math.round(W * 0.12));
        const pd = Math.max(5, Math.round(D * 0.22));
        const ph = Math.max(3.5, Math.round(H * 0.06));
        const pent = new THREE.Mesh(new THREE.BoxGeometry(pw, ph, pd), techMat);
        pent.position.set(-W * 0.22, roofBaseY + ph * 0.5, D * 0.12);
        pent.castShadow = castShadows;
        blocks.roof.add(pent);

        // Тонкая ТВ-антенна
        const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.25, 0.35, Math.max(6, H * 0.12), 5), metalMat);
        mast.position.set(W * 0.18, roofBaseY + Math.max(3, H * 0.06), D * 0.08);
        blocks.roof.add(mast);
      } else if (archStyle === 'stalinka' || archStyle === 'brick') {
        const chW = Math.max(2.5, Math.round(W * 0.05));
        const chH = Math.max(4, Math.round(H * 0.075));
        const topOffset = (roofType === 'gable' || roofType === 'hip') ? roofExtra * 0.72 : 1;
        [-0.26, 0, 0.26].forEach((fx) => {
          const chim = new THREE.Mesh(new THREE.BoxGeometry(chW, chH, chW), techMat);
          chim.position.set(W * fx, H + topOffset + chH * 0.4, 0);
          chim.castShadow = castShadows;
          blocks.roof.add(chim);
        });
      }
    }

    // Отдельные 3D-модели деревьев перед зданием
    const builtTrees = buildTreeModelsGroup(grid, D, treeOffset, castShadows);
    blocks.trees = builtTrees.group;

    const group = new THREE.Group();
    group.add(blocks.walls, blocks.windows, blocks.protrusions, blocks.roof, blocks.trees);

    return {
      group,
      blocks,
      solidCount: (wallPos.length + protPos.length + roofPos.length) / 3,
      glassCount: glassPos.length / 3,
      treeCount: builtTrees.treeCount,
      treeVoxels: builtTrees.voxelCount,
      reliefQuads,
      dimensions: { w: W, h: totalH, d: D }
    };
  }

  function buildMidLodMesh(dimensions, wallColor, facadeTexture, sideTexture, backTexture, roofTexture) {
    const { w, h, d } = dimensions;
    const geo = new THREE.BoxGeometry(w, h, d);
    const sideHex = (clampByte(wallColor.r) << 16) | (clampByte(wallColor.g) << 8) | clampByte(wallColor.b);
    const roofHex = (clampByte(wallColor.r * 0.62) << 16) | (clampByte(wallColor.g * 0.58) << 8) | clampByte(wallColor.b * 0.55);

    const sideMat = sideTexture
      ? new THREE.MeshStandardMaterial({ map: sideTexture, roughness: 0.86 })
      : new THREE.MeshStandardMaterial({ color: sideHex, roughness: 0.88 });
    const roofMat = roofTexture
      ? new THREE.MeshStandardMaterial({ map: roofTexture, roughness: 0.92 })
      : new THREE.MeshStandardMaterial({ color: roofHex, roughness: 0.92 });
    const frontMat = facadeTexture
      ? new THREE.MeshStandardMaterial({ map: facadeTexture, roughness: 0.80 })
      : sideMat;
    const backMat = backTexture
      ? new THREE.MeshStandardMaterial({ map: backTexture, roughness: 0.84 })
      : frontMat;

    const mats = [sideMat, sideMat, roofMat, sideMat, frontMat, backMat];
    const mesh = new THREE.Mesh(geo, mats);
    mesh.position.y = h * 0.5;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    return mesh;
  }

  function buildFarLodMesh(dimensions, wallColor) {
    const { w, h, d } = dimensions;
    const geo = new THREE.BoxGeometry(w, h, d);
    const hex = (clampByte(wallColor.r) << 16) | (clampByte(wallColor.g) << 8) | clampByte(wallColor.b);
    const mat = new THREE.MeshLambertMaterial({ color: hex });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.y = h * 0.5;
    return mesh;
  }

  function disposeGroup(group) {
    if (!group) return;
    group.traverse((obj) => {
      if (obj.geometry) obj.geometry.dispose();
      if (obj.material) {
        if (Array.isArray(obj.material)) obj.material.forEach(m => m.dispose());
        else obj.material.dispose();
      }
    });
  }

  class VoxelScene {
    constructor(containerEl) {
      this.container = containerEl;
      this.scene = null;
      this.camera = null;
      this.renderer = null;
      this.controls = null;
      this.buildingGroup = null;
      this.blocks = null;
      this.rafId = null;
      this.autoRotate = false;
      this.initialized = false;
      this.lastSize = { w: 40, h: 50, d: 12 };
    }

    init() {
      if (this.initialized) return { ok: true };
      if (typeof window.THREE === 'undefined') {
        return {
          ok: false,
          error: 'Не удалось загрузить Three.js с CDN (нет интернета или CDN заблокирован). 3D-просмотр требует Three.js.'
        };
      }

      const w = Math.max(200, this.container.clientWidth);
      const h = Math.max(200, this.container.clientHeight);

      this.scene = new THREE.Scene();
      this.scene.background = new THREE.Color(0x16202b);

      this.camera = new THREE.PerspectiveCamera(40, w / h, 0.5, 2400);
      this.camera.position.set(110, 80, 140);

      this.renderer = new THREE.WebGLRenderer({ antialias: true });
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      this.renderer.setSize(w, h);
      this.renderer.shadowMap.enabled = true;
      this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
      this.renderer.outputEncoding = THREE.sRGBEncoding;
      this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
      this.renderer.toneMappingExposure = 1.04;

      this.container.innerHTML = '';
      this.container.appendChild(this.renderer.domElement);

      this.controls = new THREE.OrbitControls(this.camera, this.renderer.domElement);
      this.controls.enableDamping = true;
      this.controls.dampingFactor = 0.08;
      this.controls.maxPolarAngle = Math.PI * 0.495;
      this.controls.minDistance = 12;
      this.controls.maxDistance = 900;

      const hemi = new THREE.HemisphereLight(0xe4f1ff, 0x3b444f, 0.72);
      this.scene.add(hemi);

      const sun = new THREE.DirectionalLight(0xfff4e0, 1.25);
      sun.position.set(165, 190, 130);
      sun.castShadow = true;
      sun.shadow.mapSize.width = 2048;
      sun.shadow.mapSize.height = 2048;
      sun.shadow.camera.near = 10;
      sun.shadow.camera.far = 750;
      const sc = 220;
      sun.shadow.camera.left = -sc;
      sun.shadow.camera.right = sc;
      sun.shadow.camera.top = sc;
      sun.shadow.camera.bottom = -sc;
      sun.shadow.bias = -0.0004;
      sun.shadow.normalBias = 0.06;
      this.scene.add(sun);

      const fill = new THREE.DirectionalLight(0x8fbce8, 0.35);
      fill.position.set(-130, 65, -90);
      this.scene.add(fill);

      const groundGeo = new THREE.PlaneGeometry(1200, 1200);
      const groundMat = new THREE.MeshStandardMaterial({
        color: 0x222c38,
        roughness: 0.95,
        metalness: 0.0
      });
      const ground = new THREE.Mesh(groundGeo, groundMat);
      ground.rotation.x = -Math.PI / 2;
      ground.receiveShadow = true;
      this.scene.add(ground);

      const grid = new THREE.GridHelper(520, 64, 0x3b4d63, 0x263342);
      grid.position.y = 0.02;
      this.scene.add(grid);

      this.buildingGroup = new THREE.Group();
      this.scene.add(this.buildingGroup);

      this.initialized = true;
      this._animate();
      return { ok: true };
    }

    getMaxAnisotropy() {
      return this.renderer ? this.renderer.capabilities.getMaxAnisotropy() : 4;
    }

    resize() {
      if (!this.initialized) return;
      const w = Math.max(100, this.container.clientWidth);
      const h = Math.max(100, this.container.clientHeight);
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(w, h);
    }

    setAutoRotate(enabled) {
      this.autoRotate = !!enabled;
      if (this.controls) {
        this.controls.autoRotate = this.autoRotate;
        this.controls.autoRotateSpeed = 1.6;
      }
    }

    setBlockVisibility(name, visible) {
      if (this.blocks && this.blocks[name]) {
        this.blocks[name].visible = !!visible;
      }
    }

    setTreesOffset(offset) {
      if (this.blocks && this.blocks.trees) {
        this.blocks.trees.position.z = this.lastSize.d * 0.5 + offset;
      }
    }

    resetCamera() {
      if (!this.initialized) return;
      const { w, h, d } = this.lastSize;
      const maxDim = Math.max(w, h, d);
      this.controls.target.set(0, h * 0.48, 0);
      this.camera.position.set(maxDim * 0.92, h * 0.62 + maxDim * 0.22, maxDim * 1.52);
      this.controls.update();
    }

    buildBuilding(grid, opts) {
      if (!this.initialized) {
        const res = this.init();
        if (!res.ok) return res;
      }

      while (this.buildingGroup.children.length > 0) {
        const child = this.buildingGroup.children.pop();
        disposeGroup(child);
      }

      const built = buildVoxelBuildingGroup(grid, opts);
      this.lastSize = built.dimensions;
      this.blocks = built.blocks;
      this.buildingGroup.add(built.group);

      return {
        ok: true,
        solidCount: built.solidCount,
        glassCount: built.glassCount,
        treeCount: built.treeCount,
        treeVoxels: built.treeVoxels,
        reliefQuads: built.reliefQuads,
        dimensions: built.dimensions
      };
    }

    _animate() {
      this.rafId = requestAnimationFrame(() => this._animate());
      if (this.controls) this.controls.update();
      if (this.renderer && this.scene && this.camera) {
        this.renderer.render(this.scene, this.camera);
      }
    }
  }

  ns.Voxel3D = {
    VoxelScene,
    buildVoxelBuildingGroup,
    buildMidLodMesh,
    buildFarLodMesh,
    disposeGroup
  };
})(window.VoxelApp);
