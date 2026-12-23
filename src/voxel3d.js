window.VoxelApp = window.VoxelApp || {};

(function (ns) {
  'use strict';

  const { TYPE_EMPTY, TYPE_WALL, TYPE_WINDOW, TYPE_DOOR, TYPE_ROOF } = ns.Discretize;

  function clampByte(v) {
    return v < 0 ? 0 : (v > 255 ? 255 : v | 0);
  }

  /**
   * Строит высокочёткий 3D-рельеф фасада (BufferGeometry) с точным UV-маппингом 2K-текстуры
   * на каждую переднюю грань и 3D-откосами (глубиной) вокруг окон и дверей.
   */
  function buildUltraSharpFacadeMesh(grid, D, recessDepth, facadeTexture, castShadows) {
    const W = grid.width;
    const H = grid.height;
    const types = grid.types;
    const ox = -W * 0.5;
    const zBase = D * 0.5;
    const rd = recessDepth > 0 ? recessDepth : 0;

    // Глубина передней поверхности для каждой клетки (NaN = пусто)
    const zMap = new Float32Array(W * H);
    for (let y = 0; y < H; y++) {
      const gy = H - 1 - y;
      for (let x = 0; x < W; x++) {
        const t = types[gy * W + x];
        if (t === TYPE_EMPTY) {
          zMap[y * W + x] = -9999;
        } else if (rd > 0 && (t === TYPE_WINDOW || t === TYPE_DOOR)) {
          zMap[y * W + x] = zBase - rd;
        } else {
          zMap[y * W + x] = zBase;
        }
      }
    }

    const positions = [];
    const normals = [];
    const uvs = [];

    const pushQuad = (
      x0, y0, z0, u0, v0,
      x1, y1, z1, u1, v1,
      x2, y2, z2, u2, v2,
      x3, y3, z3, u3, v3,
      nx, ny, nz
    ) => {
      // Треугольник 1: 0-1-2, Треугольник 2: 0-2-3
      positions.push(
        x0, y0, z0, x1, y1, z1, x2, y2, z2,
        x0, y0, z0, x2, y2, z2, x3, y3, z3
      );
      normals.push(
        nx, ny, nz, nx, ny, nz, nx, ny, nz,
        nx, ny, nz, nx, ny, nz, nx, ny, nz
      );
      uvs.push(
        u0, v0, u1, v1, u2, v2,
        u0, v0, u2, v2, u3, v3
      );
    };

    const getZ = (x, y) => {
      if (x < 0 || x >= W || y < 0 || y >= H) return -9999;
      return zMap[y * W + x];
    };

    for (let y = 0; y < H; y++) {
      const v0 = y / H;
      const v1 = (y + 1) / H;
      const vm = (v0 + v1) * 0.5;
      for (let x = 0; x < W; x++) {
        const z = zMap[y * W + x];
        if (z < -9000) continue;

        const u0 = x / W;
        const u1 = (x + 1) / W;
        const um = (u0 + u1) * 0.5;
        const px0 = ox + x;
        const px1 = ox + x + 1;
        const py0 = y;
        const py1 = y + 1;

        // Передняя грань (+Z) с точной проекцией 2K-текстуры
        pushQuad(
          px0, py0, z, u0, v0,
          px1, py0, z, u1, v0,
          px1, py1, z, u1, v1,
          px0, py1, z, u0, v1,
          0, 0, 1
        );

        // 3D-откосы при перепаде глубины с соседями (окна/двери)
        if (rd > 0) {
          const zRight = getZ(x + 1, y);
          if (zRight > -9000 && zRight < z) {
            pushQuad(
              px1, py0, z, u1, v0,
              px1, py0, zRight, u1, v0,
              px1, py1, zRight, u1, v1,
              px1, py1, z, u1, v1,
              1, 0, 0
            );
          }
          const zLeft = getZ(x - 1, y);
          if (zLeft > -9000 && zLeft < z) {
            pushQuad(
              px0, py0, zLeft, u0, v0,
              px0, py0, z, u0, v0,
              px0, py1, z, u0, v1,
              px0, py1, zLeft, u0, v1,
              -1, 0, 0
            );
          }
          const zTop = getZ(x, y + 1);
          if (zTop > -9000 && zTop < z) {
            pushQuad(
              px0, py1, z, u0, v1,
              px1, py1, z, u1, v1,
              px1, py1, zTop, u1, v1,
              px0, py1, zTop, u0, v1,
              0, 1, 0
            );
          }
          const zBot = getZ(x, y - 1);
          if (zBot > -9000 && zBot < z) {
            pushQuad(
              px0, py0, zBot, u0, v0,
              px1, py0, zBot, u1, v0,
              px1, py0, z, u1, v0,
              px0, py0, z, u0, v0,
              0, -1, 0
            );
          }
        }
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));

    const mat = new THREE.MeshStandardMaterial({
      map: facadeTexture,
      roughness: 0.78,
      metalness: 0.04
    });

    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = castShadows;
    mesh.receiveShadow = true;
    return { mesh, quadCount: positions.length / 18 };
  }

  /**
   * Строит полное воксельное 3D-здание (THREE.Group с InstancedMesh и опциональным 2K-рельефом фасада).
   */
  function buildVoxelBuildingGroup(grid, opts) {
    const W = grid.width;
    const H = grid.height;
    const D = Math.max(4, opts.depth | 0);
    const roofType = opts.roofType || 'parapet';
    const addSideWindows = opts.sideWindows !== false;
    const castShadows = opts.castShadows !== false;
    const recessDepth = opts.recessDepth !== undefined ? opts.recessDepth : 1;
    const useUltraSharp = !!(opts.ultraSharp && opts.facadeTexture);

    const roofExtra = (roofType === 'gable' || roofType === 'hip')
      ? Math.max(2, Math.floor(D * 0.45))
      : (roofType === 'parapet' ? 2 : 0);
    const totalH = H + roofExtra;

    const volSize = W * totalH * D;
    const volType = new Uint8Array(volSize);
    const volCol = new Uint8Array(volSize * 3);

    const idx3 = (x, y, z) => (y * D + z) * W + x;
    const setVox = (x, y, z, t, r, g, b) => {
      if (x < 0 || x >= W || y < 0 || y >= totalH || z < 0 || z >= D) return;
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

    // Находим верхнюю непустую клетку каждого столбца и этажи с окнами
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

    // Оптимизированное заполнение оболочки (пропускаем глубокую внутреннюю толщу)
    for (let y = 0; y < H; y++) {
      const gy = H - 1 - y;
      for (let x = 0; x < W; x++) {
        const gi = gy * W + x;
        const t = grid.types[gi];
        if (t === TYPE_EMPTY) continue;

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

        // В режиме ultraSharp передний рельеф рисуется 2K-мешем, поэтому воксельный корпус
        // доходит до z = D - 2 (чтобы не было z-fighting с передней текстурой)
        const maxWallZ = useUltraSharp ? Math.max(0, D - 2) : D - 2;

        if (fillAllZ) {
          for (let z = 0; z <= maxWallZ; z++) {
            const noise = ((x * 17 + y * 31 + z * 13) % 7) - 3;
            const isSideOrBack = (x === 0 || x === W - 1 || z === 0);
            const r = isSideOrBack ? wc.r + noise : fr;
            const g = isSideOrBack ? wc.g + noise : fg;
            const b = isSideOrBack ? wc.b + noise : fb;
            setVox(x, y, z, t === TYPE_ROOF ? TYPE_ROOF : TYPE_WALL, r, g, b);
          }
        } else {
          // Заполняем только заднюю стену (z = 0, 1) и прифасадный слой (z = D - 3, D - 2)
          const zSlots = [0, 1, Math.max(0, D - 3), maxWallZ];
          for (let k = 0; k < zSlots.length; k++) {
            const z = zSlots[k];
            const noise = ((x * 17 + y * 31 + z * 13) % 7) - 3;
            const isBack = (z === 0);
            const r = isBack ? wc.r + noise : fr;
            const g = isBack ? wc.g + noise : fg;
            const b = isBack ? wc.b + noise : fb;
            setVox(x, y, z, t === TYPE_ROOF ? TYPE_ROOF : TYPE_WALL, r, g, b);
          }
        }

        // Передний слой вокселей (только если НЕ включена 2K-проекция рельефа)
        if (!useUltraSharp) {
          const zGlass = recessDepth > 0 ? D - 2 : D - 1;
          if (t === TYPE_WINDOW) {
            const gr = Math.round(fr * 0.45 + 28);
            const gg = Math.round(fg * 0.50 + 48);
            const gb = Math.round(fb * 0.55 + 74);
            setVox(x, y, zGlass, TYPE_WINDOW, gr, gg, gb);
          } else if (t === TYPE_DOOR) {
            const dr = Math.round(fr * 0.6 + 32);
            const dg = Math.round(fg * 0.5 + 20);
            const db = Math.round(fb * 0.45 + 12);
            setVox(x, y, zGlass, TYPE_DOOR, dr, dg, db);
          } else {
            setVox(x, y, D - 1, t, fr, fg, fb);
          }
        } else {
          // Если у клетки стена без углубления — доводим боковые/верхние грани до D - 1
          if (isEdgeX || isNearTop || hasEmptyNeighbor) {
            if (!(recessDepth > 0 && (t === TYPE_WINDOW || t === TYPE_DOOR))) {
              const noise = ((x * 17 + y * 31) % 7) - 3;
              setVox(x, y, D - 1, t, wc.r + noise, wc.g + noise, wc.b + noise);
            }
          }
        }
      }
    }

    // Боковые и задние окна
    if (addSideWindows && D >= 6 && W >= 8) {
      const winStep = Math.max(4, Math.round(W / 7));
      const winW = Math.max(1, Math.round(W / 24));
      for (let y = 2; y < H - 2; y++) {
        if (windowRowCount[y] < Math.max(2, W * 0.08)) continue;

        for (let z = 2; z < D - 2; z++) {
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

    // Крыша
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

    // Отбор видимых поверхностных вокселей
    const solidPositions = [];
    const solidColors = [];
    const glassPositions = [];
    const glassColors = [];

    const isOpaque = (x, y, z) => {
      if (x < 0 || x >= W || y < 0 || y >= totalH || z < 0 || z >= D) return false;
      const t = volType[idx3(x, y, z)];
      return t !== TYPE_EMPTY && t !== TYPE_WINDOW;
    };

    const offsetX = -W * 0.5 + 0.5;
    const offsetZ = -D * 0.5 + 0.5;

    for (let y = 0; y < totalH; y++) {
      for (let z = 0; z < D; z++) {
        // В режиме ultraSharp передняя плоскость полностью покрыта 2K-рельефом,
        // поэтому пропускаем внутренние слои z = 2..D-3 (кроме боков и крыши)
        for (let x = 0; x < W; x++) {
          const i = idx3(x, y, z);
          const t = volType[i];
          if (t === TYPE_EMPTY) continue;

          // Пропускаем внутренние воксели, закрытые оболочкой
          if (useUltraSharp && z >= 2 && z <= D - 3 && x >= 2 && x <= W - 3 && y < colTopY[x]) {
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
            glassPositions.push(x + offsetX, y + 0.5, z + offsetZ);
            glassColors.push(r, g, b);
          } else {
            solidPositions.push(x + offsetX, y + 0.5, z + offsetZ);
            solidColors.push(r, g, b);
          }
        }
      }
    }

    const group = new THREE.Group();
    const boxGeo = new THREE.BoxGeometry(1, 1, 1);
    const dummy = new THREE.Object3D();
    const tmpColor = new THREE.Color();

    if (solidPositions.length > 0) {
      const count = solidPositions.length / 3;
      const mat = new THREE.MeshStandardMaterial({
        roughness: 0.86,
        metalness: 0.03
      });
      const mesh = new THREE.InstancedMesh(boxGeo, mat, count);
      mesh.castShadow = castShadows;
      mesh.receiveShadow = true;

      for (let i = 0; i < count; i++) {
        dummy.position.set(solidPositions[i * 3], solidPositions[i * 3 + 1], solidPositions[i * 3 + 2]);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
        tmpColor.setRGB(solidColors[i * 3], solidColors[i * 3 + 1], solidColors[i * 3 + 2]);
        mesh.setColorAt(i, tmpColor);
      }
      mesh.instanceMatrix.needsUpdate = true;
      mesh.instanceColor.needsUpdate = true;
      group.add(mesh);
    }

    if (glassPositions.length > 0) {
      const count = glassPositions.length / 3;
      const glassMat = new THREE.MeshStandardMaterial({
        roughness: 0.16,
        metalness: 0.38
      });
      const mesh = new THREE.InstancedMesh(boxGeo.clone(), glassMat, count);
      mesh.receiveShadow = true;

      for (let i = 0; i < count; i++) {
        dummy.position.set(glassPositions[i * 3], glassPositions[i * 3 + 1], glassPositions[i * 3 + 2]);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
        tmpColor.setRGB(glassColors[i * 3], glassColors[i * 3 + 1], glassColors[i * 3 + 2]);
        mesh.setColorAt(i, tmpColor);
      }
      mesh.instanceMatrix.needsUpdate = true;
      mesh.instanceColor.needsUpdate = true;
      group.add(mesh);
    }

    let reliefQuads = 0;
    if (useUltraSharp) {
      // Сдвигаем 2K-рельеф на +0.02 по Z, чтобы исключить z-fighting с крайними вокселями
      const relief = buildUltraSharpFacadeMesh(grid, D, recessDepth, opts.facadeTexture, castShadows);
      relief.mesh.position.z = 0.02;
      group.add(relief.mesh);
      reliefQuads = relief.quadCount;
    }

    return {
      group,
      solidCount: solidPositions.length / 3,
      glassCount: glassPositions.length / 3,
      reliefQuads,
      dimensions: { w: W, h: totalH, d: D }
    };
  }

  /**
   * Облегчённый 3D-блок для LOD 1 (среднее расстояние в районе).
   */
  function buildMidLodMesh(dimensions, wallColor, facadeTexture) {
    const { w, h, d } = dimensions;
    const geo = new THREE.BoxGeometry(w, h, d);
    const sideHex = (clampByte(wallColor.r) << 16) | (clampByte(wallColor.g) << 8) | clampByte(wallColor.b);
    const roofHex = (clampByte(wallColor.r * 0.62) << 16) | (clampByte(wallColor.g * 0.58) << 8) | clampByte(wallColor.b * 0.55);

    const sideMat = new THREE.MeshStandardMaterial({ color: sideHex, roughness: 0.88 });
    const roofMat = new THREE.MeshStandardMaterial({ color: roofHex, roughness: 0.92 });
    const frontMat = facadeTexture
      ? new THREE.MeshStandardMaterial({ map: facadeTexture, roughness: 0.80 })
      : sideMat;

    const mats = [sideMat, sideMat, roofMat, sideMat, frontMat, sideMat];
    const mesh = new THREE.Mesh(geo, mats);
    mesh.position.y = h * 0.5;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    return mesh;
  }

  /**
   * Сверхлёгкий цветной блок для LOD 2 (дальнее расстояние в районе).
   */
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

      const hemi = new THREE.HemisphereLight(0xe4f1ff, 0x3b444f, 0.8);
      this.scene.add(hemi);

      const sun = new THREE.DirectionalLight(0xfff5e6, 1.12);
      sun.position.set(140, 220, 160);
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

      const fill = new THREE.DirectionalLight(0x9bc4f2, 0.35);
      fill.position.set(-120, 70, -100);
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

    resetCamera() {
      if (!this.initialized) return;
      const { w, h, d } = this.lastSize;
      const maxDim = Math.max(w, h, d);
      this.controls.target.set(0, h * 0.48, 0);
      this.camera.position.set(maxDim * 0.72, h * 0.62 + maxDim * 0.18, maxDim * 1.25);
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
      this.buildingGroup.add(built.group);

      return {
        ok: true,
        solidCount: built.solidCount,
        glassCount: built.glassCount,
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
