window.VoxelApp = window.VoxelApp || {};

(function (ns) {
  'use strict';

  const { buildVoxelBuildingGroup, buildMidLodMesh, buildFarLodMesh } = ns.Voxel3D;

  // Детерминированный генератор случайных чисел (Mulberry32)
  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a |= 0;
      a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /**
   * Лёгкое рекурсивное клонирование шаблонной группы с общими GPU-буферами (нулевые расходы VRAM).
   */
  function cloneVoxelTemplate(srcGroup) {
    const g = new THREE.Group();
    g.position.copy(srcGroup.position);
    g.rotation.copy(srcGroup.rotation);
    g.scale.copy(srcGroup.scale);
    srcGroup.children.forEach((child) => {
      if (child.isInstancedMesh) {
        const m = new THREE.InstancedMesh(child.geometry, child.material, child.count);
        m.instanceMatrix = child.instanceMatrix;
        m.instanceColor = child.instanceColor;
        m.castShadow = child.castShadow;
        m.receiveShadow = child.receiveShadow;
        g.add(m);
      } else if (child.isMesh) {
        const m = new THREE.Mesh(child.geometry, child.material);
        m.position.copy(child.position);
        m.rotation.copy(child.rotation);
        m.scale.copy(child.scale);
        m.castShadow = child.castShadow;
        m.receiveShadow = child.receiveShadow;
        g.add(m);
      } else if (child.isGroup) {
        g.add(cloneVoxelTemplate(child));
      }
    });
    return g;
  }

  class CityScene {
    constructor(containerEl) {
      this.container = containerEl;
      this.scene = null;
      this.camera = null;
      this.renderer = null;
      this.controls = null;
      this.cityGroup = null;
      this.lodEntries = []; // { lod, x, z, level }
      this.initialized = false;
      this.rafId = null;
      this.onLodStats = null;
      this._lastHudTime = 0;
      this._blockCount = 5;
      this._lodDistances = { mid: 170, far: 360 };
    }

    init() {
      if (this.initialized) return { ok: true };
      if (typeof window.THREE === 'undefined') {
        return {
          ok: false,
          error: 'Не удалось загрузить Three.js с CDN. Режим района требует Three.js.'
        };
      }

      const w = Math.max(200, this.container.clientWidth);
      const h = Math.max(200, this.container.clientHeight);

      this.scene = new THREE.Scene();
      this.scene.background = new THREE.Color(0x9ec0de);
      this.scene.fog = new THREE.Fog(0x9ec0de, 420, 1450);

      this.camera = new THREE.PerspectiveCamera(44, w / h, 1, 2200);
      this.camera.position.set(180, 150, 220);

      this.renderer = new THREE.WebGLRenderer({ antialias: true });
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      this.renderer.setSize(w, h);
      this.renderer.shadowMap.enabled = true;
      this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
      this.renderer.outputEncoding = THREE.sRGBEncoding;
      this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
      this.renderer.toneMappingExposure = 1.05;

      this.container.innerHTML = '';
      this.container.appendChild(this.renderer.domElement);

      this.controls = new THREE.OrbitControls(this.camera, this.renderer.domElement);
      this.controls.enableDamping = true;
      this.controls.dampingFactor = 0.08;
      this.controls.maxPolarAngle = Math.PI * 0.485;
      this.controls.minDistance = 24;
      this.controls.maxDistance = 1150;

      const hemi = new THREE.HemisphereLight(0xeef6ff, 0x4d5863, 0.82);
      this.scene.add(hemi);

      const sun = new THREE.DirectionalLight(0xfff4e0, 1.1);
      sun.position.set(220, 320, 180);
      sun.castShadow = true;
      sun.shadow.mapSize.width = 2048;
      sun.shadow.mapSize.height = 2048;
      sun.shadow.camera.near = 20;
      sun.shadow.camera.far = 1100;
      const sc = 320;
      sun.shadow.camera.left = -sc;
      sun.shadow.camera.right = sc;
      sun.shadow.camera.top = sc;
      sun.shadow.camera.bottom = -sc;
      sun.shadow.bias = -0.0005;
      sun.shadow.normalBias = 0.08;
      this.scene.add(sun);

      this.cityGroup = new THREE.Group();
      this.scene.add(this.cityGroup);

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

    resetCamera(blocks) {
      if (!this.initialized) return;
      const n = blocks || this._blockCount;
      const dist = Math.max(150, n * 48);
      this.controls.target.set(0, 12, 0);
      this.camera.position.set(dist * 0.72, dist * 0.62, dist * 0.85);
      this.controls.update();
    }

    setLodPreset(preset) {
      if (preset === 'near') this._lodDistances = { mid: 260, far: 520 };
      else if (preset === 'far') this._lodDistances = { mid: 100, far: 220 };
      else this._lodDistances = { mid: 170, far: 360 };
    }

    /**
     * Генерирует процедурный район из массива зданий-шаблонов с 3-уровневым LOD.
     * buildingItems: [{ name, grid, depth, roofType, sideWindows, facadeCanvas }]
     */
    buildDistrict(buildingItems, opts) {
      if (!this.initialized) {
        const res = this.init();
        if (!res.ok) return res;
      }

      // Очистка прошлой сцены района
      while (this.cityGroup.children.length > 0) {
        this.cityGroup.remove(this.cityGroup.children[0]);
      }
      this.lodEntries = [];

      if (!buildingItems || buildingItems.length === 0) {
        return { ok: true, buildingCount: 0, blocks: 0 };
      }

      const blocks = Math.max(2, Math.min(12, opts.blocks || 5));
      const seed = opts.seed || 42;
      this._blockCount = blocks;
      const rng = mulberry32(seed);

      // 1. Готовим 3 уровня LOD для каждого уникального здания из библиотеки
      const maxAniso = this.renderer ? this.renderer.capabilities.getMaxAnisotropy() : 4;
      const templates = buildingItems.map((item) => {
        let facadeTex = null;
        if (item.facadeCanvas) {
          facadeTex = new THREE.CanvasTexture(item.facadeCanvas);
          facadeTex.encoding = THREE.sRGBEncoding;
          facadeTex.anisotropy = maxAniso;
        }

        const built0 = buildVoxelBuildingGroup(item.grid, {
          depth: item.depth,
          roofType: item.roofType,
          sideWindows: item.sideWindows,
          recessDepth: item.recessDepth !== undefined ? item.recessDepth : 4,
          archProtrusion: item.archProtrusion !== undefined ? item.archProtrusion : 2,
          ultraSharp: item.ultraSharp !== false,
          facadeTexture: facadeTex,
          castShadows: true
        });
        const dims = built0.dimensions;
        // Нормируем масштаб здания в районе: ширина фасада ~ 24 мировых единицы
        const targetW = 24;
        const unitScale = targetW / Math.max(8, dims.w);

        const lod1 = buildMidLodMesh(dims, item.grid.wallColor, facadeTex);
        const lod2 = buildFarLodMesh(dims, item.grid.wallColor);

        return {
          name: item.name,
          lod0Template: built0.group,
          lod1Template: lod1,
          lod2Template: lod2,
          dims,
          unitScale,
          worldW: dims.w * unitScale,
          worldH: dims.h * unitScale,
          worldD: dims.d * unitScale
        };
      });

      // 2. Геометрия земли, улиц, проспектов и кварталов
      const blockSize = 68;
      const roadW = 14;
      const step = blockSize + roadW;
      const citySpan = blocks * step + roadW;

      // Асфальтовая подложка всего района
      const groundGeo = new THREE.PlaneGeometry(citySpan + 400, citySpan + 400);
      const groundMat = new THREE.MeshStandardMaterial({ color: 0x3b424c, roughness: 0.95 });
      const ground = new THREE.Mesh(groundGeo, groundMat);
      ground.rotation.x = -Math.PI / 2;
      ground.receiveShadow = true;
      this.cityGroup.add(ground);

      // Разметка дорог (пунктир)
      const dashPositions = [];
      const halfSpan = citySpan * 0.5;
      for (let i = 0; i <= blocks; i++) {
        const pos = -halfSpan + roadW * 0.5 + i * step;
        for (let t = -halfSpan + 8; t < halfSpan - 8; t += 12) {
          dashPositions.push({ x: t, z: pos, rotY: 0 });
          dashPositions.push({ x: pos, z: t, rotY: Math.PI / 2 });
        }
      }
      if (dashPositions.length > 0) {
        const dashGeo = new THREE.PlaneGeometry(5, 0.7);
        const dashMat = new THREE.MeshBasicMaterial({ color: 0xd9dee6 });
        const dashMesh = new THREE.InstancedMesh(dashGeo, dashMat, dashPositions.length);
        const dummy = new THREE.Object3D();
        dashPositions.forEach((p, idx) => {
          dummy.position.set(p.x, 0.06, p.z);
          dummy.rotation.set(-Math.PI / 2, 0, p.rotY);
          dummy.updateMatrix();
          dashMesh.setMatrixAt(idx, dummy.matrix);
        });
        dashMesh.instanceMatrix.needsUpdate = true;
        this.cityGroup.add(dashMesh);
      }

      // Кварталы (тротуары, дворы, парки, деревья и здания)
      const sidewalkMat = new THREE.MeshStandardMaterial({ color: 0x9aa3ad, roughness: 0.92 });
      const lawnMat = new THREE.MeshStandardMaterial({ color: 0x4f7a49, roughness: 0.95 });
      const parkMat = new THREE.MeshStandardMaterial({ color: 0x447240, roughness: 0.95 });

      const treePositions = [];
      const dummy = new THREE.Object3D();

      for (let bx = 0; bx < blocks; bx++) {
        for (let bz = 0; bz < blocks; bz++) {
          const cx = -halfSpan + roadW + bx * step + blockSize * 0.5;
          const cz = -halfSpan + roadW + bz * step + blockSize * 0.5;

          const isPark = (blocks >= 3 && rng() < 0.14);

          // Тротуар квартала
          const swMesh = new THREE.Mesh(new THREE.BoxGeometry(blockSize, 0.4, blockSize), sidewalkMat);
          swMesh.position.set(cx, 0.2, cz);
          swMesh.receiveShadow = true;
          this.cityGroup.add(swMesh);

          // Внутренний газон / парк
          const lawnSize = isPark ? blockSize - 5 : blockSize - 18;
          const lawn = new THREE.Mesh(
            new THREE.PlaneGeometry(lawnSize, lawnSize),
            isPark ? parkMat : lawnMat
          );
          lawn.rotation.x = -Math.PI / 2;
          lawn.position.set(cx, 0.43, cz);
          lawn.receiveShadow = true;
          this.cityGroup.add(lawn);

          if (isPark) {
            const treeCount = 7 + Math.floor(rng() * 7);
            for (let t = 0; t < treeCount; t++) {
              treePositions.push({
                x: cx + (rng() - 0.5) * (lawnSize - 6),
                z: cz + (rng() - 0.5) * (lawnSize - 6),
                s: 0.8 + rng() * 0.7
              });
            }
            continue;
          }

          // Дворовые деревья
          for (let t = 0; t < 3; t++) {
            treePositions.push({
              x: cx + (rng() - 0.5) * 14,
              z: cz + (rng() - 0.5) * 14,
              s: 0.75 + rng() * 0.45
            });
          }

          // Расстановка 4 зданий по периметру квартала лицом к улицам
          const slots = [
            { dx: -15, dz: 19, rotY: 0 },          // южная улица
            { dx: 15, dz: 19, rotY: 0 },
            { dx: 15, dz: -19, rotY: Math.PI },    // северная улица
            { dx: -15, dz: -19, rotY: Math.PI }
          ];

          // Иногда ставим здания вдоль западной/восточной улиц для разнообразия квартала
          if (rng() < 0.45) {
            slots[1] = { dx: 19, dz: 0, rotY: Math.PI / 2 };
            slots[3] = { dx: -19, dz: 0, rotY: -Math.PI / 2 };
          }

          slots.forEach((slot) => {
            if (rng() < 0.12) return; // небольшой просвет между домами
            const tpl = templates[Math.floor(rng() * templates.length)];
            const scaleVar = 0.86 + rng() * 0.24;
            const heightVar = 0.85 + rng() * 0.32;
            const s = tpl.unitScale * scaleVar;

            const wrapper = new THREE.Group();
            wrapper.position.set(cx + slot.dx, 0.4, cz + slot.dz);
            wrapper.rotation.y = slot.rotY;

            const g0 = cloneVoxelTemplate(tpl.lod0Template);
            g0.scale.set(s, s * heightVar, s);

            const m1 = tpl.lod1Template.clone();
            m1.scale.set(s, s * heightVar, s);
            m1.position.y = tpl.dims.h * s * heightVar * 0.5;

            const m2 = tpl.lod2Template.clone();
            m2.scale.set(s, s * heightVar, s);
            m2.position.y = tpl.dims.h * s * heightVar * 0.5;

            g0.visible = false;
            m1.visible = true;
            m2.visible = false;

            wrapper.add(g0, m1, m2);
            this.cityGroup.add(wrapper);

            this.lodEntries.push({
              x: cx + slot.dx,
              z: cz + slot.dz,
              g0,
              m1,
              m2,
              level: 1
            });
          });
        }
      }

      // 3. Воксельные деревья (одним InstancedMesh на весь район)
      if (treePositions.length > 0) {
        const trunkGeo = new THREE.BoxGeometry(1.1, 3.2, 1.1);
        const trunkMat = new THREE.MeshStandardMaterial({ color: 0x594230, roughness: 0.95 });
        const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, treePositions.length);

        const crownGeo = new THREE.BoxGeometry(4.2, 4.4, 4.2);
        const crownMat = new THREE.MeshStandardMaterial({ color: 0x3b6e38, roughness: 0.9 });
        const crowns = new THREE.InstancedMesh(crownGeo, crownMat, treePositions.length);
        crowns.castShadow = true;

        treePositions.forEach((tp, idx) => {
          dummy.rotation.set(0, (idx * 1.1) % 3, 0);
          dummy.scale.set(tp.s, tp.s, tp.s);
          dummy.position.set(tp.x, 0.4 + 1.6 * tp.s, tp.z);
          dummy.updateMatrix();
          trunks.setMatrixAt(idx, dummy.matrix);

          dummy.position.set(tp.x, 0.4 + 4.4 * tp.s, tp.z);
          dummy.updateMatrix();
          crowns.setMatrixAt(idx, dummy.matrix);
        });
        trunks.instanceMatrix.needsUpdate = true;
        crowns.instanceMatrix.needsUpdate = true;
        this.cityGroup.add(trunks, crowns);
      }

      this._updateLod();
      return {
        ok: true,
        buildingCount: this.lodEntries.length,
        blocks
      };
    }

    _updateLod() {
      if (!this.camera || this.lodEntries.length === 0) return;
      const cx = this.camera.position.x;
      const cy = this.camera.position.y;
      const cz = this.camera.position.z;
      const dMidSq = this._lodDistances.mid * this._lodDistances.mid;
      const dFarSq = this._lodDistances.far * this._lodDistances.far;

      let c0 = 0, c1 = 0, c2 = 0;
      for (let i = 0; i < this.lodEntries.length; i++) {
        const e = this.lodEntries[i];
        const dx = e.x - cx;
        const dz = e.z - cz;
        const distSq = dx * dx + cy * cy * 0.45 + dz * dz;

        const nextLevel = distSq < dMidSq ? 0 : (distSq < dFarSq ? 1 : 2);
        if (nextLevel !== e.level) {
          e.level = nextLevel;
          e.g0.visible = (nextLevel === 0);
          e.m1.visible = (nextLevel === 1);
          e.m2.visible = (nextLevel === 2);
        }
        if (nextLevel === 0) c0++;
        else if (nextLevel === 1) c1++;
        else c2++;
      }

      const now = performance.now();
      if (this.onLodStats && now - this._lastHudTime > 180) {
        this._lastHudTime = now;
        this.onLodStats({
          total: this.lodEntries.length,
          lod0: c0,
          lod1: c1,
          lod2: c2,
          blocks: this._blockCount
        });
      }
    }

    _animate() {
      this.rafId = requestAnimationFrame(() => this._animate());
      if (this.controls) this.controls.update();
      if (this.renderer && this.scene && this.camera) {
        this._updateLod();
        this.renderer.render(this.scene, this.camera);
      }
    }
  }

  ns.City = { CityScene };
})(window.VoxelApp);
