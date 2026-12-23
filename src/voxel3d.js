window.VoxelApp = window.VoxelApp || {};

(function (ns) {
  'use strict';

  const { TYPE_EMPTY, TYPE_WALL, TYPE_WINDOW, TYPE_DOOR, TYPE_ROOF } = ns.Discretize;

  function clampByte(v) {
    return v < 0 ? 0 : (v > 255 ? 255 : v | 0);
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
      this.scene.background = new THREE.Color(0x131b24);

      this.camera = new THREE.PerspectiveCamera(42, w / h, 0.5, 1200);
      this.camera.position.set(55, 42, 72);

      this.renderer = new THREE.WebGLRenderer({ antialias: true });
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      this.renderer.setSize(w, h);
      this.renderer.shadowMap.enabled = true;
      this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
      this.renderer.outputEncoding = THREE.sRGBEncoding;

      this.container.innerHTML = '';
      this.container.appendChild(this.renderer.domElement);

      this.controls = new THREE.OrbitControls(this.camera, this.renderer.domElement);
      this.controls.enableDamping = true;
      this.controls.dampingFactor = 0.08;
      this.controls.maxPolarAngle = Math.PI * 0.495;
      this.controls.minDistance = 12;
      this.controls.maxDistance = 420;

      // Освещение
      const hemi = new THREE.HemisphereLight(0xdbeeff, 0x3b444f, 0.72);
      this.scene.add(hemi);

      const sun = new THREE.DirectionalLight(0xfff4e2, 1.05);
      sun.position.set(65, 110, 80);
      sun.castShadow = true;
      sun.shadow.mapSize.width = 2048;
      sun.shadow.mapSize.height = 2048;
      sun.shadow.camera.near = 10;
      sun.shadow.camera.far = 360;
      const sc = 90;
      sun.shadow.camera.left = -sc;
      sun.shadow.camera.right = sc;
      sun.shadow.camera.top = sc;
      sun.shadow.camera.bottom = -sc;
      sun.shadow.bias = -0.0008;
      this.scene.add(sun);

      const fill = new THREE.DirectionalLight(0x9bc4f2, 0.32);
      fill.position.set(-70, 40, -60);
      this.scene.add(fill);

      // Земля и сетка
      const groundGeo = new THREE.PlaneGeometry(500, 500);
      const groundMat = new THREE.MeshStandardMaterial({
        color: 0x202a36,
        roughness: 0.95,
        metalness: 0.0
      });
      const ground = new THREE.Mesh(groundGeo, groundMat);
      ground.rotation.x = -Math.PI / 2;
      ground.receiveShadow = true;
      this.scene.add(ground);

      const grid = new THREE.GridHelper(240, 48, 0x3b4d63, 0x263342);
      grid.position.y = 0.02;
      this.scene.add(grid);

      this.buildingGroup = new THREE.Group();
      this.scene.add(this.buildingGroup);

      this.initialized = true;
      this._animate();
      return { ok: true };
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
      this.controls.target.set(0, h * 0.45, 0);
      this.camera.position.set(maxDim * 0.95, h * 0.72 + maxDim * 0.25, maxDim * 1.28);
      this.controls.update();
    }

    /**
     * Строит 3D воксельное здание из дискретизированной 2D-сетки фасада.
     */
    buildBuilding(grid, opts) {
      if (!this.initialized) {
        const res = this.init();
        if (!res.ok) return res;
      }

      // Очистка предыдущего здания
      while (this.buildingGroup.children.length > 0) {
        const child = this.buildingGroup.children.pop();
        if (child.geometry) child.geometry.dispose();
        if (child.material) child.material.dispose();
      }

      const W = grid.width;
      const H = grid.height;
      const D = Math.max(4, opts.depth | 0);
      const roofType = opts.roofType || 'parapet';
      const addSideWindows = !!opts.sideWindows;

      const roofExtra = (roofType === 'gable' || roofType === 'hip')
        ? Math.max(2, Math.floor(D * 0.45))
        : (roofType === 'parapet' ? 2 : 0);
      const totalH = H + roofExtra;
      this.lastSize = { w: W, h: totalH, d: D };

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
        r: clampByte(wc.r * 0.62 + 30),
        g: clampByte(wc.g * 0.56 + 16),
        b: clampByte(wc.b * 0.54 + 14)
      };

      // Определяем этажи с окнами для процедурных боковых/задних окон
      const windowRowCount = new Uint16Array(H);
      for (let gy = 0; gy < H; gy++) {
        let cnt = 0;
        for (let gx = 0; gx < W; gx++) {
          if (grid.types[gy * W + gx] === TYPE_WINDOW) cnt++;
        }
        windowRowCount[H - 1 - gy] = cnt;
      }

      // 1. Выдавливание фасада в глубину Z (фасад на z = D - 1, задняя стена на z = 0)
      const colTopY = new Int16Array(W).fill(-1);

      for (let y = 0; y < H; y++) {
        const gy = H - 1 - y;
        for (let x = 0; x < W; x++) {
          const gi = gy * W + x;
          const t = grid.types[gi];
          if (t === TYPE_EMPTY) continue;

          if (y > colTopY[x]) colTopY[x] = y;

          const fr = grid.colors[gi * 3];
          const fg = grid.colors[gi * 3 + 1];
          const fb = grid.colors[gi * 3 + 2];

          // Основной объём здания (z = 0..D-2)
          for (let z = 0; z < D - 1; z++) {
            const noise = ((x * 17 + y * 31 + z * 13) % 9) - 4;
            // Ближе к фасаду используем цвет фасада, на боках и сзади — доминирующий цвет стены
            const isSideOrBack = (x === 0 || x === W - 1 || z === 0);
            const r = isSideOrBack ? wc.r + noise : fr;
            const g = isSideOrBack ? wc.g + noise : fg;
            const b = isSideOrBack ? wc.b + noise : fb;
            setVox(x, y, z, t === TYPE_ROOF ? TYPE_ROOF : TYPE_WALL, r, g, b);
          }

          // Передний слой z = D - 1 с углублением окон и дверей
          if (t === TYPE_WINDOW) {
            // Углубляем окно на 1 воксель: z = D - 1 оставляем пустым, а на z = D - 2 ставим стекло
            const gr = Math.round(fr * 0.45 + 32);
            const gg = Math.round(fg * 0.50 + 52);
            const gb = Math.round(fb * 0.55 + 78);
            setVox(x, y, D - 2, TYPE_WINDOW, gr, gg, gb);
          } else if (t === TYPE_DOOR) {
            // Дверь углубляем на 1 воксель
            const dr = Math.round(fr * 0.6 + 34);
            const dg = Math.round(fg * 0.5 + 22);
            const db = Math.round(fb * 0.45 + 14);
            setVox(x, y, D - 2, TYPE_DOOR, dr, dg, db);
          } else {
            setVox(x, y, D - 1, t, fr, fg, fb);
          }
        }
      }

      // 2. Боковые и задние окна (ритм по этажам, найденным на фасаде)
      if (addSideWindows && D >= 6 && W >= 8) {
        const winStep = Math.max(4, Math.round(W / 7));
        for (let y = 2; y < H - 2; y++) {
          if (windowRowCount[y] < Math.max(2, W * 0.08)) continue;

          // Левая и правая стены
          for (let z = 2; z < D - 2; z++) {
            const mod = (z - 2) % winStep;
            if (mod === 0 || mod === 1) {
              if (volType[idx3(0, y, z)] === TYPE_WALL && volType[idx3(1, y, z)] === TYPE_WALL) {
                setVox(0, y, z, TYPE_EMPTY, 0, 0, 0);
                setVox(1, y, z, TYPE_WINDOW, 52, 74, 102);
              }
              if (volType[idx3(W - 1, y, z)] === TYPE_WALL && volType[idx3(W - 2, y, z)] === TYPE_WALL) {
                setVox(W - 1, y, z, TYPE_EMPTY, 0, 0, 0);
                setVox(W - 2, y, z, TYPE_WINDOW, 52, 74, 102);
              }
            }
          }

          // Задняя стена
          for (let x = 2; x < W - 2; x++) {
            const mod = (x - 2) % winStep;
            if (mod === 0 || mod === 1) {
              if (volType[idx3(x, y, 0)] === TYPE_WALL && volType[idx3(x, y, 1)] === TYPE_WALL) {
                setVox(x, y, 0, TYPE_EMPTY, 0, 0, 0);
                setVox(x, y, 1, TYPE_WINDOW, 52, 74, 102);
              }
            }
          }
        }
      }

      // 3. Крыша
      if (roofType === 'parapet') {
        for (let x = 0; x < W; x++) {
          const ty = colTopY[x];
          if (ty < 0) continue;
          for (let z = 0; z < D; z++) {
            const isEdge = (x === 0 || x === W - 1 || z === 0 || z === D - 1);
            if (isEdge) {
              setVox(x, ty + 1, z, TYPE_ROOF, wc.r - 12, wc.g - 12, wc.b - 12);
            } else {
              // Покрытие крыши чуть темнее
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

      // 4. Отбор только видимых поверхностных вокселей (culling внутренних)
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
          for (let x = 0; x < W; x++) {
            const i = idx3(x, y, z);
            const t = volType[i];
            if (t === TYPE_EMPTY) continue;

            // Видим, если хотя бы один из 6 соседей не является непрозрачным вокселем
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

      const boxGeo = new THREE.BoxGeometry(1, 1, 1);
      const dummy = new THREE.Object3D();
      const tmpColor = new THREE.Color();

      if (solidPositions.length > 0) {
        const count = solidPositions.length / 3;
        const mat = new THREE.MeshStandardMaterial({
          roughness: 0.84,
          metalness: 0.04
        });
        const mesh = new THREE.InstancedMesh(boxGeo, mat, count);
        mesh.castShadow = true;
        mesh.receiveShadow = true;

        for (let i = 0; i < count; i++) {
          dummy.position.set(
            solidPositions[i * 3],
            solidPositions[i * 3 + 1],
            solidPositions[i * 3 + 2]
          );
          dummy.updateMatrix();
          mesh.setMatrixAt(i, dummy.matrix);
          tmpColor.setRGB(solidColors[i * 3], solidColors[i * 3 + 1], solidColors[i * 3 + 2]);
          mesh.setColorAt(i, tmpColor);
        }
        mesh.instanceMatrix.needsUpdate = true;
        mesh.instanceColor.needsUpdate = true;
        this.buildingGroup.add(mesh);
      }

      if (glassPositions.length > 0) {
        const count = glassPositions.length / 3;
        const glassMat = new THREE.MeshStandardMaterial({
          roughness: 0.16,
          metalness: 0.35
        });
        const mesh = new THREE.InstancedMesh(boxGeo.clone(), glassMat, count);
        mesh.receiveShadow = true;

        for (let i = 0; i < count; i++) {
          dummy.position.set(
            glassPositions[i * 3],
            glassPositions[i * 3 + 1],
            glassPositions[i * 3 + 2]
          );
          dummy.updateMatrix();
          mesh.setMatrixAt(i, dummy.matrix);
          tmpColor.setRGB(glassColors[i * 3], glassColors[i * 3 + 1], glassColors[i * 3 + 2]);
          mesh.setColorAt(i, tmpColor);
        }
        mesh.instanceMatrix.needsUpdate = true;
        mesh.instanceColor.needsUpdate = true;
        this.buildingGroup.add(mesh);
      }

      return {
        ok: true,
        solidCount: solidPositions.length / 3,
        glassCount: glassPositions.length / 3,
        dimensions: { w: W, h: totalH, d: D }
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

  ns.Voxel3D = { VoxelScene };
})(window.VoxelApp);
