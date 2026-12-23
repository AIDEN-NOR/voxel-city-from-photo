window.VoxelApp = window.VoxelApp || {};

(function (ns) {
  'use strict';

  const { buildVoxelBuildingGroup, buildMidLodMesh, buildFarLodMesh } = ns.Voxel3D;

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
   * Лёгкое рекурсивное клонирование шаблонной группы с общими GPU-буферами.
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
      this.buildingsGroup = null;
      this.selectionBox = null;
      this.lodEntries = [];
      this.templateMap = new Map(); // id -> compiled template
      this.selectedEntry = null;
      this.initialized = false;
      this.rafId = null;
      this.onLodStats = null;
      this.onSelectBuilding = null;
      this._lastHudTime = 0;
      this._blockCount = 5;
      this._lodDistances = { mid: 170, far: 360 };
      this._raycaster = null;
      this._pointerDown = null;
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

      this._raycaster = new THREE.Raycaster();
      this._bindPicking();

      this.initialized = true;
      this._animate();
      return { ok: true };
    }

    _bindPicking() {
      const dom = this.renderer.domElement;
      dom.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        this._pointerDown = { x: e.clientX, y: e.clientY };
      });
      dom.addEventListener('pointerup', (e) => {
        if (e.button !== 0 || !this._pointerDown) return;
        const dist = Math.hypot(e.clientX - this._pointerDown.x, e.clientY - this._pointerDown.y);
        this._pointerDown = null;
        if (dist > 6) return; // это было вращение камеры, не клик
        this._pickAtClient(e.clientX, e.clientY);
      });
    }

    _pickAtClient(clientX, clientY) {
      if (!this.buildingsGroup || this.lodEntries.length === 0) return;
      const rect = this.renderer.domElement.getBoundingClientRect();
      const ndc = new THREE.Vector2(
        ((clientX - rect.left) / rect.width) * 2 - 1,
        -((clientY - rect.top) / rect.height) * 2 + 1
      );

      this._raycaster.setFromCamera(ndc, this.camera);

      // Собираем видимые хитбоксы (m1 / m2 всегда имеют простой BoxGeometry для мгновенного точного raycast!)
      const pickTargets = [];
      for (let i = 0; i < this.lodEntries.length; i++) {
        const e = this.lodEntries[i];
        if (e.hitMesh) pickTargets.push(e.hitMesh);
      }

      const hits = this._raycaster.intersectObjects(pickTargets, false);
      if (hits.length > 0) {
        const entry = hits[0].object.userData.entry;
        this.selectEntry(entry);
      } else {
        this.selectEntry(null);
      }
    }

    selectEntry(entry) {
      this.selectedEntry = entry || null;
      if (this.selectionBox) {
        this.scene.remove(this.selectionBox);
        this.selectionBox.geometry.dispose();
        this.selectionBox.material.dispose();
        this.selectionBox = null;
      }

      if (this.selectedEntry) {
        const e = this.selectedEntry;
        const boxGeo = new THREE.BoxGeometry(
          e.dims.w * e.unitScale * e.scaleVar + 1.4,
          e.dims.h * e.unitScale * e.scaleVar * e.heightVar + 1.4,
          e.dims.d * e.unitScale * e.scaleVar + 1.4
        );
        const edges = new THREE.EdgesGeometry(boxGeo);
        boxGeo.dispose();
        const lineMat = new THREE.LineBasicMaterial({ color: 0x38bdf8, linewidth: 2 });
        this.selectionBox = new THREE.LineSegments(edges, lineMat);
        this.selectionBox.position.set(
          e.x,
          0.4 + (e.dims.h * e.unitScale * e.scaleVar * e.heightVar) * 0.5,
          e.z
        );
        this.selectionBox.rotation.y = e.rotY;
        this.scene.add(this.selectionBox);
      }

      if (this.onSelectBuilding) {
        this.onSelectBuilding(this.selectedEntry ? {
          id: this.selectedEntry.id,
          templateId: this.selectedEntry.templateId,
          templateName: this.selectedEntry.templateName,
          heightVar: this.selectedEntry.heightVar,
          rotDeg: Math.round((this.selectedEntry.rotY * 180) / Math.PI) % 360
        } : null);
      }
    }

    compileTemplate(item) {
      if (this.templateMap.has(item.id)) return this.templateMap.get(item.id);
      const maxAniso = this.renderer ? this.renderer.capabilities.getMaxAnisotropy() : 4;
      const ArchStyle = ns.ArchStyle;
      const detected = ArchStyle.detectArchStyle(item.grid);
      const style = (item.archStyle && item.archStyle !== 'auto') ? item.archStyle : detected.style;

      const makeTex = (canvas) => {
        if (!canvas) return null;
        const t = new THREE.CanvasTexture(canvas);
        t.encoding = THREE.sRGBEncoding;
        t.anisotropy = maxAniso;
        return t;
      };

      const facadeTex = makeTex(item.facadeCanvas);
      const sideCanvas = ArchStyle.createSideWallCanvas(item.grid, style, detected.floors, item.facadeCanvas);
      const backCanvas = item.facadeCanvas ? ArchStyle.createBackFacadeCanvas(item.facadeCanvas) : null;
      const roofCanvas = ArchStyle.createRoofCanvas(item.grid, style);

      const sideTex = makeTex(sideCanvas);
      const backTex = makeTex(backCanvas);
      const roofTex = makeTex(roofCanvas);

      // Гарантируем реалистичную толщину корпуса в районе (не плоская доминошка)
      const styleDef = ArchStyle.getStyleDefaults(style);
      const bodyForm = (item.bodyForm && item.bodyForm !== 'auto') ? item.bodyForm : detected.bodyForm;
      const effectiveDepth = Math.max(
        item.depth || 20,
        Math.round(item.grid.width * styleDef.depthRatio)
      );

      const built0 = buildVoxelBuildingGroup(item.grid, {
        depth: effectiveDepth,
        roofType: item.roofType || styleDef.roofType,
        archStyle: style,
        bodyForm,
        sideWindows: item.sideWindows,
        recessDepth: item.recessDepth !== undefined ? item.recessDepth : 4,
        archProtrusion: item.archProtrusion !== undefined ? item.archProtrusion : 2,
        treeOffset: item.treeOffset !== undefined ? item.treeOffset : 8,
        ultraSharp: item.ultraSharp !== false,
        facadeTexture: facadeTex,
        sideTexture: sideTex,
        backTexture: backTex,
        castShadows: true
      });
      const dims = built0.dimensions;
      const targetW = 24;
      const unitScale = targetW / Math.max(8, dims.w);

      const lod1 = buildMidLodMesh(dims, item.grid.wallColor, facadeTex, sideTex, backTex, roofTex);
      const lod2 = buildFarLodMesh(dims, item.grid.wallColor);

      const tpl = {
        id: item.id,
        name: item.name,
        lod0Template: built0.group,
        lod1Template: lod1,
        lod2Template: lod2,
        dims,
        unitScale
      };
      this.templateMap.set(item.id, tpl);
      return tpl;
    }

    _populateEntryWrapper(entry, tpl) {
      while (entry.wrapper.children.length > 0) {
        entry.wrapper.remove(entry.wrapper.children[0]);
      }

      const s = tpl.unitScale * entry.scaleVar;
      const hy = entry.heightVar;

      const g0 = cloneVoxelTemplate(tpl.lod0Template);
      g0.scale.set(s, s * hy, s);

      const m1 = tpl.lod1Template.clone();
      m1.scale.set(s, s * hy, s);
      m1.position.y = tpl.dims.h * s * hy * 0.5;

      const m2 = tpl.lod2Template.clone();
      m2.scale.set(s, s * hy, s);
      m2.position.y = tpl.dims.h * s * hy * 0.5;

      // Невидимый хитбокс для быстрого и точного выбора кликом на любом уровне LOD
      const hitGeo = new THREE.BoxGeometry(tpl.dims.w * s, tpl.dims.h * s * hy, tpl.dims.d * s);
      const hitMat = new THREE.MeshBasicMaterial({ visible: false });
      const hitMesh = new THREE.Mesh(hitGeo, hitMat);
      hitMesh.position.y = tpl.dims.h * s * hy * 0.5;
      hitMesh.userData.entry = entry;

      g0.visible = (entry.level === 0);
      m1.visible = (entry.level === 1);
      m2.visible = (entry.level === 2);

      entry.wrapper.add(g0, m1, m2, hitMesh);
      entry.g0 = g0;
      entry.m1 = m1;
      entry.m2 = m2;
      entry.hitMesh = hitMesh;
      entry.dims = tpl.dims;
      entry.unitScale = tpl.unitScale;
      entry.templateId = tpl.id;
      entry.templateName = tpl.name;
    }

    /**
     * Заменяет выбранное здание в районе на другую модель из библиотеки.
     */
    replaceSelectedWithItem(item) {
      if (!this.selectedEntry || !item) return false;
      const tpl = this.compileTemplate(item);
      this._populateEntryWrapper(this.selectedEntry, tpl);
      this.selectEntry(this.selectedEntry);
      return true;
    }

    rotateSelected90() {
      if (!this.selectedEntry) return;
      this.selectedEntry.rotY = (this.selectedEntry.rotY + Math.PI / 2) % (Math.PI * 2);
      this.selectedEntry.wrapper.rotation.y = this.selectedEntry.rotY;
      this.selectEntry(this.selectedEntry);
    }

    setSelectedHeightScale(hVar) {
      if (!this.selectedEntry) return;
      const e = this.selectedEntry;
      e.heightVar = hVar;
      const tpl = this.templateMap.get(e.templateId);
      if (tpl) {
        this._populateEntryWrapper(e, tpl);
        this.selectEntry(e);
      }
    }

    deleteSelected() {
      if (!this.selectedEntry) return;
      const e = this.selectedEntry;
      this.buildingsGroup.remove(e.wrapper);
      const idx = this.lodEntries.indexOf(e);
      if (idx >= 0) this.lodEntries.splice(idx, 1);
      this.selectEntry(null);
      this._lastHudTime = 0;
      this._updateLod();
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

    buildDistrict(buildingItems, opts) {
      if (!this.initialized) {
        const res = this.init();
        if (!res.ok) return res;
      }

      this.selectEntry(null);
      while (this.cityGroup.children.length > 0) {
        this.cityGroup.remove(this.cityGroup.children[0]);
      }
      this.lodEntries = [];
      this.templateMap.clear();

      if (!buildingItems || buildingItems.length === 0) {
        return { ok: true, buildingCount: 0, blocks: 0 };
      }

      const blocks = Math.max(2, Math.min(12, opts.blocks || 5));
      const seed = opts.seed || 42;
      this._blockCount = blocks;
      const rng = mulberry32(seed);

      const templates = buildingItems.map((item) => this.compileTemplate(item));

      const blockSize = 68;
      const roadW = 14;
      const step = blockSize + roadW;
      const citySpan = blocks * step + roadW;
      const halfSpan = citySpan * 0.5;

      const groundGeo = new THREE.PlaneGeometry(citySpan + 400, citySpan + 400);
      const groundMat = new THREE.MeshStandardMaterial({ color: 0x3b424c, roughness: 0.95 });
      const ground = new THREE.Mesh(groundGeo, groundMat);
      ground.rotation.x = -Math.PI / 2;
      ground.receiveShadow = true;
      this.cityGroup.add(ground);

      const dashPositions = [];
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

      this.buildingsGroup = new THREE.Group();
      this.cityGroup.add(this.buildingsGroup);

      const sidewalkMat = new THREE.MeshStandardMaterial({ color: 0x9aa3ad, roughness: 0.92 });
      const lawnMat = new THREE.MeshStandardMaterial({ color: 0x4f7a49, roughness: 0.95 });
      const parkMat = new THREE.MeshStandardMaterial({ color: 0x447240, roughness: 0.95 });

      const treePositions = [];
      const dummy = new THREE.Object3D();
      let nextEntryId = 1;

      for (let bx = 0; bx < blocks; bx++) {
        for (let bz = 0; bz < blocks; bz++) {
          const cx = -halfSpan + roadW + bx * step + blockSize * 0.5;
          const cz = -halfSpan + roadW + bz * step + blockSize * 0.5;
          const isPark = (blocks >= 3 && rng() < 0.14);

          const swMesh = new THREE.Mesh(new THREE.BoxGeometry(blockSize, 0.4, blockSize), sidewalkMat);
          swMesh.position.set(cx, 0.2, cz);
          swMesh.receiveShadow = true;
          this.cityGroup.add(swMesh);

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

          for (let t = 0; t < 3; t++) {
            treePositions.push({
              x: cx + (rng() - 0.5) * 14,
              z: cz + (rng() - 0.5) * 14,
              s: 0.75 + rng() * 0.45
            });
          }

          const slots = [
            { dx: -15, dz: 19, rotY: 0 },
            { dx: 15, dz: 19, rotY: 0 },
            { dx: 15, dz: -19, rotY: Math.PI },
            { dx: -15, dz: -19, rotY: Math.PI }
          ];

          if (rng() < 0.45) {
            slots[1] = { dx: 19, dz: 0, rotY: Math.PI / 2 };
            slots[3] = { dx: -19, dz: 0, rotY: -Math.PI / 2 };
          }

          slots.forEach((slot) => {
            if (rng() < 0.12) return;
            const tpl = templates[Math.floor(rng() * templates.length)];
            const scaleVar = 0.86 + rng() * 0.24;
            const heightVar = 0.85 + rng() * 0.32;

            const wrapper = new THREE.Group();
            wrapper.position.set(cx + slot.dx, 0.4, cz + slot.dz);
            wrapper.rotation.y = slot.rotY;

            const entry = {
              id: nextEntryId++,
              wrapper,
              x: cx + slot.dx,
              z: cz + slot.dz,
              rotY: slot.rotY,
              scaleVar,
              heightVar,
              level: 1,
              g0: null,
              m1: null,
              m2: null,
              hitMesh: null,
              dims: tpl.dims,
              unitScale: tpl.unitScale,
              templateId: tpl.id,
              templateName: tpl.name
            };

            this._populateEntryWrapper(entry, tpl);
            this.buildingsGroup.add(wrapper);
            this.lodEntries.push(entry);
          });
        }
      }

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

      this._lastHudTime = 0;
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
          if (e.g0) e.g0.visible = (nextLevel === 0);
          if (e.m1) e.m1.visible = (nextLevel === 1);
          if (e.m2) e.m2.visible = (nextLevel === 2);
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
