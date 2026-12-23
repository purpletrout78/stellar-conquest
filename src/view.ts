import * as T from 'three';
import { FACTIONS } from './defs';
import { buildPlanetVisual, buildShipGeometry, type PlanetVisual } from './models';
import { rng } from './rng';
import type { FleetSim, Sim, SimEvent } from './sim';

interface Particle {
  p: T.Vector3;
  v: T.Vector3;
  life: number;
  max: number;
  size: number;
  c: T.Color;
}

interface LaserBeam {
  a: T.Vector3;
  b: T.Vector3;
  t: number;
  max: number;
  c: T.Color;
}

interface ShockRing {
  mesh: T.Mesh;
  t: number;
  max: number;
  radius: number;
}

const m4 = new T.Matrix4();
const q4 = new T.Quaternion();
const v1 = new T.Vector3();
const v2 = new T.Vector3();
const v3 = new T.Vector3();
const upY = new T.Vector3(0, 1, 0);
const fwdZ = new T.Vector3(0, 0, 1);
const col = new T.Color();
const FACTION_COLS = FACTIONS.map((f) => new T.Color(f.hex));

export class GalaxyView {
  renderer: T.WebGLRenderer;
  scene = new T.Scene();
  cam = new T.PerspectiveCamera(48, 1, 0.5, 1600);

  planetVisuals: PlanetVisual[] = [];
  hitMeshes: T.Object3D[] = [];

  // Smooth orbital tactical camera state
  camTarget = new T.Vector3(0, 0, 0);
  camGoal = new T.Vector3(0, 0, 0);
  camYaw = 0.55;
  camPitch = 0.82;
  camDist = 310;
  goalYaw = 0.55;
  goalPitch = 0.82;
  goalDist = 310;

  shake = 0;
  calm = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;

  private raycaster = new T.Raycaster();
  private ndc = new T.Vector2();
  private starCore!: T.Mesh;
  private starCorona!: T.Sprite;
  private asteroids!: T.InstancedMesh;
  private ships!: T.InstancedMesh;
  private particles!: T.InstancedMesh;
  private beams!: T.InstancedMesh;

  private fleetArcGroup = new T.Group();
  private fleetArcPool: T.Line[] = [];
  private previewArc!: T.Line;
  private previewArcGeo!: T.BufferGeometry;

  private fx: Particle[] = [];
  private beamList: LaserBeam[] = [];
  private rings: ShockRing[] = [];
  private time = 0;
  private glowTex: T.CanvasTexture;

  constructor(public canvas: HTMLCanvasElement, sim: Sim) {
    this.renderer = new T.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.toneMapping = T.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.1;
    this.renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 1.75));

    this.glowTex = this.makeGlowTexture();
    this.buildSkyAndLights();
    this.buildGalaxyGeometry(sim);
    this.buildPools();
    this.resize();
  }

  private makeGlowTexture(): T.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const ctx = c.getContext('2d')!;
    const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(0.22, 'rgba(255,236,179,0.75)');
    g.addColorStop(0.55, 'rgba(110,200,255,0.22)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 128, 128);
    return new T.CanvasTexture(c);
  }

  private buildSkyAndLights(): void {
    // Deep-space nebula + starfield dome
    const skyMat = new T.ShaderMaterial({
      side: T.BackSide,
      depthWrite: false,
      uniforms: { uTime: { value: 0 } },
      vertexShader: `
        varying vec3 vDir;
        void main() {
          vDir = normalize(position);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        varying vec3 vDir;
        uniform float uTime;
        float hash3(vec3 p) { return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453); }
        float noise(vec3 p) {
          vec3 i = floor(p), f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(mix(hash3(i), hash3(i+vec3(1,0,0)), f.x), mix(hash3(i+vec3(0,1,0)), hash3(i+vec3(1,1,0)), f.x), f.y),
            mix(mix(hash3(i+vec3(0,0,1)), hash3(i+vec3(1,0,1)), f.x), mix(hash3(i+vec3(0,1,1)), hash3(i+vec3(1,1,1)), f.x), f.y),
            f.z
          );
        }
        void main() {
          vec3 d = normalize(vDir);
          vec3 base = mix(vec3(0.015, 0.025, 0.065), vec3(0.04, 0.06, 0.14), smoothstep(-0.6, 0.7, d.y));
          float band = exp(-abs(d.y * 2.8 + sin(d.x * 2.4) * 0.35));
          float neb1 = noise(d * 4.2) * 0.65 + noise(d * 8.5) * 0.35;
          float neb2 = noise(d * 3.1 + 7.3);
          base += vec3(0.06, 0.22, 0.36) * band * smoothstep(0.36, 0.85, neb1) * 0.55;
          base += vec3(0.28, 0.11, 0.42) * band * smoothstep(0.45, 0.9, neb2) * 0.42;

          // Multi-scale crisp stars
          vec3 g1 = d * 190.0;
          float r1 = hash3(floor(g1));
          float s1 = step(0.985, r1) * smoothstep(0.36, 0.0, length(fract(g1) - 0.5));
          float tw = 0.72 + 0.28 * sin(uTime * 1.8 + r1 * 800.0);
          base += s1 * tw * mix(vec3(0.75, 0.88, 1.0), vec3(1.0, 0.88, 0.7), fract(r1 * 47.0));

          vec3 g2 = d * 95.0;
          float r2 = hash3(floor(g2));
          float s2 = step(0.992, r2) * smoothstep(0.28, 0.0, length(fract(g2) - 0.5));
          base += s2 * 1.35 * vec3(0.95, 0.98, 1.0);

          gl_FragColor = vec4(base, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    });
    const dome = new T.Mesh(new T.SphereGeometry(1100, 32, 20), skyMat);
    dome.name = 'sky';
    this.scene.add(dome);

    // Balanced galaxy lighting: central star + cool cosmic ambient + rim fill so dark sides stay readable
    const hemi = new T.HemisphereLight(0x9cc4ff, 0x222040, 1.15);
    const key = new T.DirectionalLight(0xfff1d6, 1.35);
    key.position.set(80, 140, 60);
    const starLight = new T.PointLight(0xffd28a, 4.2, 520, 0.45);
    starLight.position.set(0, 0, 0);
    this.scene.add(hemi, key, starLight);

    // Central Binary Pulsar Star
    this.starCore = new T.Mesh(
      new T.IcosahedronGeometry(11.5, 3),
      new T.MeshBasicMaterial({ color: 0xffe4a0, toneMapped: false }),
    );
    this.starCorona = new T.Sprite(
      new T.SpriteMaterial({
        map: this.glowTex,
        color: 0xffc66d,
        transparent: true,
        blending: T.AdditiveBlending,
        depthWrite: false,
      }),
    );
    this.starCorona.scale.setScalar(76);
    this.scene.add(this.starCore, this.starCorona);
  }

  private buildGalaxyGeometry(sim: Sim): void {
    // 1. Etched concentric orbital rings
    const ringRadii = [42, 95, 162];
    const ringMat = new T.LineBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.14,
      depthWrite: false,
    });
    for (const rad of ringRadii) {
      const pts: T.Vector3[] = [];
      for (let i = 0; i <= 96; i++) {
        const a = (i / 96) * Math.PI * 2;
        pts.push(new T.Vector3(Math.cos(a) * rad, -0.4, Math.sin(a) * rad));
      }
      this.scene.add(new T.Line(new T.BufferGeometry().setFromPoints(pts), ringMat));
    }

    // 2. Hyperlane filaments connecting neighboring planets
    const lanePts: T.Vector3[] = [];
    const seen = new Set<string>();
    for (const bp of sim.blueprints) {
      for (const nId of bp.lanes) {
        const key = bp.id < nId ? `${bp.id}-${nId}` : `${nId}-${bp.id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const nb = sim.blueprints[nId];
        lanePts.push(new T.Vector3(bp.x, bp.y, bp.z), new T.Vector3(nb.x, nb.y, nb.z));
      }
    }
    const laneGeo = new T.BufferGeometry().setFromPoints(lanePts);
    const lanes = new T.LineSegments(
      laneGeo,
      new T.LineBasicMaterial({
        color: 0x7dd3fc,
        transparent: true,
        opacity: 0.16,
        depthWrite: false,
      }),
    );
    this.scene.add(lanes);

    // 3. Sculpted 3D Planets
    for (const bp of sim.blueprints) {
      const vis = buildPlanetVisual(bp);
      this.planetVisuals.push(vis);
      this.hitMeshes.push(vis.hitSphere);
      this.scene.add(vis.root);
    }

    // 4. Instanced Asteroid Belt between Mid & Outer rings
    const r = rng(sim.seed + 404);
    const astCount = 190;
    this.asteroids = new T.InstancedMesh(
      new T.DodecahedronGeometry(0.95, 0),
      new T.MeshStandardMaterial({ color: 0x64748b, roughness: 0.9, flatShading: true }),
      astCount,
    );
    for (let i = 0; i < astCount; i++) {
      const a = r() * Math.PI * 2;
      const rad = 122 + (r() - 0.5) * 26;
      const y = (r() - 0.5) * 14;
      const s = 0.45 + r() * 1.15;
      m4.compose(
        v1.set(Math.cos(a) * rad, y, Math.sin(a) * rad),
        q4.setFromEuler(new T.Euler(r() * 6, r() * 6, r() * 6)),
        v2.set(s, s * (0.6 + r() * 0.6), s),
      );
      this.asteroids.setMatrixAt(i, m4);
    }
    this.asteroids.instanceMatrix.needsUpdate = true;
    this.scene.add(this.asteroids);
  }

  private buildPools(): void {
    // Instanced 3D Starships
    this.ships = new T.InstancedMesh(
      buildShipGeometry(),
      new T.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.32,
        metalness: 0.35,
        flatShading: true,
      }),
      420,
    );
    this.ships.frustumCulled = false;
    this.ships.count = 0;
    this.ships.setColorAt(0, col.setHex(0xffffff));
    this.scene.add(this.ships);

    // Instanced Particles
    this.particles = new T.InstancedMesh(
      new T.OctahedronGeometry(0.55, 0),
      new T.MeshBasicMaterial({ toneMapped: false }),
      640,
    );
    this.particles.frustumCulled = false;
    this.particles.count = 0;
    this.particles.setColorAt(0, col.setHex(0xffffff));
    this.scene.add(this.particles);

    // Instanced Orbital Laser Beams
    this.beams = new T.InstancedMesh(
      new T.CylinderGeometry(0.16, 0.16, 1, 5).translate(0, 0.5, 0),
      new T.MeshBasicMaterial({
        transparent: true,
        blending: T.AdditiveBlending,
        depthWrite: false,
        toneMapped: false,
      }),
      120,
    );
    this.beams.frustumCulled = false;
    this.beams.count = 0;
    this.beams.setColorAt(0, col.setHex(0xffffff));
    this.scene.add(this.beams);

    // Pooled curved trajectory arcs for active fleets
    this.scene.add(this.fleetArcGroup);
    for (let i = 0; i < 48; i++) {
      const geo = new T.BufferGeometry();
      geo.setAttribute('position', new T.BufferAttribute(new Float32Array(25 * 3), 3));
      const line = new T.Line(
        geo,
        new T.LineBasicMaterial({
          color: 0xffffff,
          transparent: true,
          opacity: 0.55,
          depthWrite: false,
        }),
      );
      line.visible = false;
      this.fleetArcPool.push(line);
      this.fleetArcGroup.add(line);
    }

    // Live Drag/Hover Preview Arc
    this.previewArcGeo = new T.BufferGeometry();
    this.previewArcGeo.setAttribute('position', new T.BufferAttribute(new Float32Array(29 * 3), 3));
    this.previewArc = new T.Line(
      this.previewArcGeo,
      new T.LineBasicMaterial({
        color: 0x38bdf8,
        transparent: true,
        opacity: 0.92,
        depthWrite: false,
      }),
    );
    this.previewArc.visible = false;
    this.scene.add(this.previewArc);
  }

  resize(): void {
    const w = Math.max(1, innerWidth);
    const h = Math.max(1, innerHeight);
    this.renderer.setSize(w, h, false);
    this.cam.aspect = w / h;
    this.cam.updateProjectionMatrix();
  }

  setQuality(level: 0 | 1 | 2): void {
    const pr = Math.min(devicePixelRatio || 1, [0.85, 1.25, 1.75][level]);
    this.renderer.setPixelRatio(pr);
    this.resize();
  }

  focusPlanet(sim: Sim, planetId: number, zoomDist = 145): void {
    const p = sim.planets[planetId];
    if (!p) return;
    this.camGoal.set(p.def.x, p.def.y, p.def.z);
    this.goalDist = Math.min(this.goalDist, zoomDist);
  }

  panCamera(dxScreen: number, dyScreen: number): void {
    const scale = this.camDist * 0.00145;
    const rightX = Math.cos(this.camYaw);
    const rightZ = -Math.sin(this.camYaw);
    const fwdX = -Math.sin(this.camYaw);
    const fwdZ = -Math.cos(this.camYaw);
    this.camGoal.x = T.MathUtils.clamp(this.camGoal.x + (-dxScreen * rightX + dyScreen * fwdX) * scale, -220, 220);
    this.camGoal.z = T.MathUtils.clamp(this.camGoal.z + (-dxScreen * rightZ + dyScreen * fwdZ) * scale, -220, 220);
  }

  orbitCamera(dx: number, dy: number): void {
    this.goalYaw -= dx * 0.0065;
    this.goalPitch = T.MathUtils.clamp(this.goalPitch + dy * 0.0055, 0.28, 1.38);
  }

  zoomCamera(delta: number): void {
    this.goalDist = T.MathUtils.clamp(this.goalDist * (1 + Math.sign(delta) * 0.12), 75, 470);
  }

  pickPlanet(clientX: number, clientY: number): number {
    this.ndc.set((clientX / innerWidth) * 2 - 1, -(clientY / innerHeight) * 2 + 1);
    this.raycaster.setFromCamera(this.ndc, this.cam);
    const hits = this.raycaster.intersectObjects(this.hitMeshes, false);
    if (!hits.length) return -1;
    const id = hits[0].object.userData.planetId;
    return typeof id === 'number' ? id : -1;
  }

  project(x: number, y: number, z: number): { x: number; y: number; visible: boolean } {
    v1.set(x, y, z).project(this.cam);
    return {
      x: (v1.x * 0.5 + 0.5) * innerWidth,
      y: (0.5 - v1.y * 0.5) * innerHeight,
      visible: v1.z > -1 && v1.z < 1,
    };
  }

  /** Compute a raised 3D flight curve point between two planets at t in [0..1]. */
  curvePoint(sim: Sim, fromId: number, toId: number, t: number, out: T.Vector3): T.Vector3 {
    const a = sim.blueprints[fromId];
    const b = sim.blueprints[toId];
    const mx = (a.x + b.x) * 0.5;
    const mz = (a.z + b.z) * 0.5;
    const dist = Math.hypot(b.x - a.x, b.z - a.z);
    const arcY = (a.y + b.y) * 0.5 + Math.min(34, 8 + dist * 0.14);
    const u = 1 - t;
    out.set(
      u * u * a.x + 2 * u * t * mx + t * t * b.x,
      u * u * a.y + 2 * u * t * arcY + t * t * b.y,
      u * u * a.z + 2 * u * t * mz + t * t * b.z,
    );
    return out;
  }

  setPreviewRoute(sim: Sim, fromId: number, toId: number, factionColor: number): void {
    if (fromId < 0 || toId < 0 || fromId === toId) {
      this.previewArc.visible = false;
      return;
    }
    const pos = this.previewArcGeo.attributes.position as T.BufferAttribute;
    const segs = pos.count - 1;
    for (let i = 0; i <= segs; i++) {
      this.curvePoint(sim, fromId, toId, i / segs, v1);
      pos.setXYZ(i, v1.x, v1.y, v1.z);
    }
    pos.needsUpdate = true;
    (this.previewArc.material as T.LineBasicMaterial).color.setHex(factionColor);
    this.previewArc.visible = true;
  }

  spawnBurst(x: number, y: number, z: number, count: number, colorHex: number, speed = 14, size = 0.85): void {
    const baseCol = new T.Color(colorHex);
    for (let i = 0; i < count && this.fx.length < 620; i++) {
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos(Math.random() * 2 - 1);
      const spd = speed * (0.35 + Math.random() * 0.85);
      this.fx.push({
        p: new T.Vector3(x, y, z),
        v: new T.Vector3(
          Math.sin(phi) * Math.cos(theta) * spd,
          Math.cos(phi) * spd,
          Math.sin(phi) * Math.sin(theta) * spd,
        ),
        life: 0.45 + Math.random() * 0.55,
        max: 1.0,
        size: size * (0.5 + Math.random() * 0.9),
        c: baseCol.clone().offsetHSL(0, 0, (Math.random() - 0.5) * 0.14),
      });
    }
  }

  spawnRing(x: number, y: number, z: number, radius: number, colorHex: number, duration = 0.75): void {
    const mesh = new T.Mesh(
      new T.RingGeometry(0.84, 1.0, 42).rotateX(-Math.PI / 2),
      new T.MeshBasicMaterial({
        color: colorHex,
        transparent: true,
        opacity: 0.9,
        side: T.DoubleSide,
        blending: T.AdditiveBlending,
        depthWrite: false,
      }),
    );
    mesh.position.set(x, y, z);
    this.scene.add(mesh);
    this.rings.push({ mesh, t: 0, max: duration, radius });
  }

  spawnBeam(a: T.Vector3, b: T.Vector3, colorHex: number, duration = 0.28): void {
    if (this.beamList.length >= 115) return;
    this.beamList.push({ a: a.clone(), b: b.clone(), t: 0, max: duration, c: new T.Color(colorHex) });
  }

  handleSimEvent(sim: Sim, ev: SimEvent): void {
    if (ev.type === 'dispatch') {
      const src = sim.blueprints[ev.fleet.fromPlanet];
      const hex = FACTIONS[ev.fleet.faction].hex;
      this.spawnRing(src.x, src.y, src.z, src.radius * 2.5, hex, 0.55);
      this.spawnBurst(src.x, src.y, src.z, 10, hex, 10, 0.55);
    } else if (ev.type === 'upgrade') {
      const p = sim.blueprints[ev.planetId];
      this.spawnRing(p.x, p.y, p.z, p.radius * 2.7, 0xffd166, 0.65);
      this.spawnBurst(p.x, p.y, p.z, 14, 0xffd166, 11, 0.65);
    } else if (ev.type === 'reinforce') {
      const p = sim.blueprints[ev.planetId];
      const hex = FACTIONS[ev.faction].hex;
      this.spawnRing(p.x, p.y, p.z, p.radius * 2.2, hex, 0.5);
    } else if (ev.type === 'battle') {
      const p = sim.blueprints[ev.planetId];
      const atkHex = FACTIONS[ev.attackerFaction].hex;
      const defHex = FACTIONS[ev.defenderFaction].hex;
      this.spawnRing(p.x, p.y, p.z, p.radius * 3.8, ev.captured ? atkHex : defHex, 0.9);
      this.spawnBurst(p.x, p.y, p.z, 26, 0xffa94d, 19, 1.0);
      this.spawnBurst(p.x, p.y, p.z, 16, atkHex, 15, 0.75);
      // Orbital laser barrage around the contested world
      for (let i = 0; i < 8; i++) {
        const ang = (i / 8) * Math.PI * 2 + Math.random() * 0.4;
        const dist = p.radius * (2.1 + Math.random() * 1.4);
        const shipPos = new T.Vector3(
          p.x + Math.cos(ang) * dist,
          p.y + (Math.random() - 0.5) * 6,
          p.z + Math.sin(ang) * dist,
        );
        const surfPos = new T.Vector3(
          p.x + Math.cos(ang + 0.2) * p.radius * 1.05,
          p.y + (Math.random() - 0.5) * 2,
          p.z + Math.sin(ang + 0.2) * p.radius * 1.05,
        );
        this.spawnBeam(shipPos, surfPos, i % 2 === 0 ? atkHex : defHex, 0.34);
      }
      if (!this.calm) this.shake = Math.min(1, this.shake + 0.35);
    }
  }

  update(
    sim: Sim,
    dt: number,
    mode: 'title' | 'play',
    selectedIds: Set<number>,
    hoveredId: number,
  ): void {
    this.time += dt;
    const sky = this.scene.getObjectByName('sky') as T.Mesh | undefined;
    if (sky) {
      (sky.material as T.ShaderMaterial).uniforms.uTime.value = this.time;
      sky.position.copy(this.cam.position);
    }

    // Central star pulse & asteroid slow drift
    const starPulse = 1 + Math.sin(this.time * 2.2) * 0.04;
    this.starCore.scale.setScalar(starPulse);
    this.starCore.rotation.y += dt * 0.2;
    this.starCorona.scale.setScalar(74 + Math.sin(this.time * 1.7) * 5);
    this.asteroids.rotation.y += dt * 0.008;

    // Update sculpted 3D planets & orbital infrastructure
    for (let i = 0; i < sim.planets.length; i++) {
      const ps = sim.planets[i];
      const vis = this.planetVisuals[i];
      vis.body.rotation.y += ps.def.spin * dt;
      vis.shipyardRing.rotation.y -= dt * 0.55;

      const fCol = FACTIONS[ps.faction].hex;
      const haloMat = vis.halo.material as T.MeshBasicMaterial;
      haloMat.color.setHex(fCol);
      const pulse = ps.def.orbitRing === 0 ? 0.65 + 0.25 * Math.sin(this.time * 3 + vis.pulsePhase) : 0.68;
      haloMat.opacity = ps.faction === 0 ? 0.35 : pulse;

      const isSel = selectedIds.has(ps.id);
      const isHov = hoveredId === ps.id;
      vis.selectRing.visible = isSel || isHov;
      if (vis.selectRing.visible) {
        (vis.selectRing.material as T.MeshBasicMaterial).color.setHex(isSel ? 0xffe066 : 0xffffff);
        vis.selectRing.rotation.z = this.time * (isSel ? 0.9 : 0.4);
      }

      // Structures reflect live levels
      vis.extractorGroup.children.forEach((child, idx) => {
        child.visible = idx < ps.extractor;
      });
      vis.shipyardRing.visible = ps.shipyard > 0;
      vis.shieldDome.visible = ps.shield > 0;
      if (vis.shieldDome.visible) {
        vis.shieldDome.rotation.y += dt * 0.25;
        (vis.shieldDome.material as T.MeshBasicMaterial).color.setHex(fCol);
        (vis.shieldDome.material as T.MeshBasicMaterial).opacity = 0.22 + ps.shield * 0.1;
      }
      vis.warpBeacon.visible = ps.warpGate > 0;
    }

    // Render Ledger-Interpolated 3D Fleets & Trajectory Arcs
    let shipIdx = 0;
    let arcIdx = 0;
    for (const f of sim.fleets) {
      const t = sim.fleetProgress(f);
      const fCol = FACTION_COLS[f.faction] || FACTION_COLS[1];

      // Update trajectory arc line
      if (arcIdx < this.fleetArcPool.length) {
        const line = this.fleetArcPool[arcIdx++];
        const pos = line.geometry.attributes.position as T.BufferAttribute;
        const segs = pos.count - 1;
        for (let s = 0; s <= segs; s++) {
          this.curvePoint(sim, f.fromPlanet, f.toPlanet, s / segs, v1);
          pos.setXYZ(s, v1.x, v1.y, v1.z);
        }
        pos.needsUpdate = true;
        (line.material as T.LineBasicMaterial).color.copy(fCol);
        line.visible = true;
      }

      // Squadron formation of 3D starships flying along the curve at exact ledger progress `t`
      this.curvePoint(sim, f.fromPlanet, f.toPlanet, t, v1);
      this.curvePoint(sim, f.fromPlanet, f.toPlanet, Math.min(1, t + 0.025), v2);
      v3.copy(v2).sub(v1);
      if (v3.lengthSq() < 1e-6) v3.set(0, 0, 1);
      else v3.normalize();
      q4.setFromUnitVectors(fwdZ, v3);

      const wingCount = Math.min(7, Math.max(2, Math.ceil(f.ships / 8)));
      const right = new T.Vector3().crossVectors(v3, upY).normalize();
      for (let w = 0; w < wingCount && shipIdx < 418; w++) {
        const side = w === 0 ? 0 : w % 2 === 1 ? Math.ceil(w / 2) : -Math.ceil(w / 2);
        const back = Math.abs(side) * 2.1;
        const scale = w === 0 ? 1.35 : 0.92;
        v2.copy(v1)
          .addScaledVector(right, side * 2.3)
          .addScaledVector(v3, -back);
        v2.y += Math.sin(this.time * 4 + f.id + w) * 0.35;
        m4.compose(v2, q4, new T.Vector3(scale, scale, scale));
        this.ships.setMatrixAt(shipIdx, m4);
        this.ships.setColorAt(shipIdx++, fCol);
      }

      // Subtle engine trail spark
      if (Math.random() < dt * 16 && this.fx.length < 600) {
        this.fx.push({
          p: v1.clone(),
          v: v3.clone().multiplyScalar(-4),
          life: 0.25,
          max: 0.25,
          size: 0.42,
          c: fCol.clone(),
        });
      }
    }
    for (let i = arcIdx; i < this.fleetArcPool.length; i++) {
      this.fleetArcPool[i].visible = false;
    }
    this.ships.count = shipIdx;
    this.ships.instanceMatrix.needsUpdate = true;
    if (this.ships.instanceColor) this.ships.instanceColor.needsUpdate = true;

    // Update particles
    let pIdx = 0;
    this.fx = this.fx.filter((pt) => {
      pt.life -= dt;
      if (pt.life <= 0) return false;
      pt.p.addScaledVector(pt.v, dt);
      pt.v.multiplyScalar(1 - dt * 1.8);
      const s = pt.size * (pt.life / pt.max);
      if (pIdx < 638) {
        m4.compose(pt.p, q4.identity(), v1.setScalar(Math.max(0.05, s)));
        this.particles.setMatrixAt(pIdx, m4);
        this.particles.setColorAt(pIdx++, pt.c);
      }
      return true;
    });
    this.particles.count = pIdx;
    this.particles.instanceMatrix.needsUpdate = true;
    if (this.particles.instanceColor) this.particles.instanceColor.needsUpdate = true;

    // Update orbital laser beams
    let bIdx = 0;
    this.beamList = this.beamList.filter((bm) => {
      bm.t += dt;
      if (bm.t >= bm.max) return false;
      const dist = bm.a.distanceTo(bm.b);
      if (dist > 0.1 && bIdx < 118) {
        v1.copy(bm.b).sub(bm.a).divideScalar(dist);
        q4.setFromUnitVectors(upY, v1);
        const w = 1 - bm.t / bm.max;
        m4.compose(bm.a, q4, v2.set(w, dist, w));
        this.beams.setMatrixAt(bIdx, m4);
        this.beams.setColorAt(bIdx++, bm.c);
      }
      return true;
    });
    this.beams.count = bIdx;
    this.beams.instanceMatrix.needsUpdate = true;
    if (this.beams.instanceColor) this.beams.instanceColor.needsUpdate = true;

    // Update expanding shockwave rings
    this.rings = this.rings.filter((rg) => {
      rg.t += dt;
      if (rg.t >= rg.max) {
        this.scene.remove(rg.mesh);
        rg.mesh.geometry.dispose();
        (rg.mesh.material as T.Material).dispose();
        return false;
      }
      const f = rg.t / rg.max;
      rg.mesh.scale.setScalar(Math.max(0.2, rg.radius * (0.35 + f * 0.9)));
      (rg.mesh.material as T.MeshBasicMaterial).opacity = (1 - f) * 0.85;
      return true;
    });

    // Update camera
    if (mode === 'title') {
      const a = this.time * 0.08;
      this.cam.position.set(Math.sin(a) * 285, 165 + Math.sin(a * 1.5) * 18, Math.cos(a) * 285);
      this.cam.lookAt(0, 0, 0);
    } else {
      const k = 1 - Math.exp(-dt * 11);
      this.camTarget.lerp(this.camGoal, k);
      this.camYaw += (this.goalYaw - this.camYaw) * k;
      this.camPitch += (this.goalPitch - this.camPitch) * k;
      this.camDist += (this.goalDist - this.camDist) * k;

      const cp = Math.cos(this.camPitch);
      const sp = Math.sin(this.camPitch);
      this.cam.position.set(
        this.camTarget.x + Math.sin(this.camYaw) * cp * this.camDist,
        this.camTarget.y + sp * this.camDist,
        this.camTarget.z + Math.cos(this.camYaw) * cp * this.camDist,
      );
      this.cam.lookAt(this.camTarget);

      if (this.shake > 0.005 && !this.calm) {
        this.cam.position.x += (Math.random() - 0.5) * this.shake * 3.5;
        this.cam.position.y += (Math.random() - 0.5) * this.shake * 3.5;
        this.shake *= Math.exp(-dt * 8);
      } else {
        this.shake = 0;
      }
    }

    this.renderer.render(this.scene, this.cam);
  }

  /** Returns screen position of a fleet's current real-time ledger-interpolated midpoint. */
  fleetScreenPos(sim: Sim, f: FleetSim): { x: number; y: number; visible: boolean } {
    const t = sim.fleetProgress(f);
    this.curvePoint(sim, f.fromPlanet, f.toPlanet, t, v1);
    return this.project(v1.x, v1.y + 3.2, v1.z);
  }
}
