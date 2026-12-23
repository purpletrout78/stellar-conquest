import * as T from 'three';
import { BIOMES, FACTIONS } from './defs';
import { GALAXY_RADIUS } from './galaxy';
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
  cam = new T.PerspectiveCamera(50, 1, 0.3, 3200);

  planetVisuals: PlanetVisual[] = [];
  hitMeshes: T.Object3D[] = [];

  // Camera state: galaxy orbital view + seamless planetary surface vista mode
  camTarget = new T.Vector3(0, 0, 0);
  camGoal = new T.Vector3(0, 0, 0);
  camYaw = 0.6;
  camPitch = 0.72;
  camDist = 560;
  goalYaw = 0.6;
  goalPitch = 0.72;
  goalDist = 560;

  surfacePlanetId = -1; // >= 0 when zoomed RIGHT AT the planet's surface!
  surfaceYaw = 0;

  shake = 0;
  calm = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;

  private raycaster = new T.Raycaster();
  private ndc = new T.Vector2();
  private galaxyStars!: T.Points;
  private nebulaGroup = new T.Group();
  private coreGlow!: T.Sprite;
  private surfaceSky!: T.Mesh;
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
  private dustTex: T.CanvasTexture;

  constructor(public canvas: HTMLCanvasElement, sim: Sim) {
    this.renderer = new T.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.toneMapping = T.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.12;
    this.renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 1.75));

    this.glowTex = this.makeRadialTex('rgba(255,255,255,1)', 'rgba(255,220,165,0.68)', 'rgba(90,175,255,0.18)');
    this.dustTex = this.makeRadialTex('rgba(255,255,255,0.52)', 'rgba(180,210,255,0.18)', 'rgba(0,0,0,0)');

    this.buildSkyAndLights();
    this.buildSpiralGalaxy(sim);
    this.buildPools();
    this.resize();
  }

  private makeRadialTex(c0: string, c1: string, c2: string): T.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const ctx = c.getContext('2d')!;
    const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
    g.addColorStop(0, c0);
    g.addColorStop(0.32, c1);
    g.addColorStop(0.68, c2);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 128, 128);
    return new T.CanvasTexture(c);
  }

  private buildSkyAndLights(): void {
    // Deep-space distant stars & cosmic gradient dome
    const skyMat = new T.ShaderMaterial({
      side: T.BackSide,
      depthWrite: false,
      uniforms: { uTime: { value: 0 } },
      vertexShader: `
        varying vec3 vDir;
        void main() { vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
      `,
      fragmentShader: `
        varying vec3 vDir;
        uniform float uTime;
        float hash3(vec3 p) { return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453); }
        void main() {
          vec3 d = normalize(vDir);
          vec3 base = mix(vec3(0.01, 0.015, 0.045), vec3(0.025, 0.038, 0.095), smoothstep(-0.6, 0.8, d.y));
          vec3 g = d * 210.0;
          float r = hash3(floor(g));
          float s = step(0.986, r) * smoothstep(0.35, 0.0, length(fract(g) - 0.5));
          base += s * (0.7 + 0.3 * sin(uTime * 1.4 + r * 700.0)) * mix(vec3(0.75, 0.88, 1.0), vec3(1.0, 0.86, 0.68), fract(r * 31.0));
          gl_FragColor = vec4(base, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    });
    const dome = new T.Mesh(new T.SphereGeometry(2400, 32, 20), skyMat);
    dome.name = 'sky';
    this.scene.add(dome);

    // Local atmospheric sky shell that fades in when zoomed right down onto a planet's surface
    this.surfaceSky = new T.Mesh(
      new T.SphereGeometry(280, 24, 16),
      new T.ShaderMaterial({
        side: T.BackSide,
        transparent: true,
        depthWrite: false,
        uniforms: {
          uTop: { value: new T.Color(0x1b5fa8) },
          uHorizon: { value: new T.Color(0x9ce2f8) },
          uAlpha: { value: 0 },
        },
        vertexShader: `
          varying vec3 vDir;
          void main() { vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
        `,
        fragmentShader: `
          varying vec3 vDir;
          uniform vec3 uTop, uHorizon;
          uniform float uAlpha;
          void main() {
            float h = smoothstep(-0.22, 0.58, vDir.y);
            vec3 c = mix(uHorizon, uTop, h);
            gl_FragColor = vec4(c, uAlpha * (0.35 + 0.65 * (1.0 - smoothstep(0.35, 0.95, vDir.y))));
          }
        `,
      }),
    );
    this.surfaceSky.visible = false;
    this.scene.add(this.surfaceSky);

    this.scene.add(new T.HemisphereLight(0xb5d6ff, 0x262248, 1.25));
    const key = new T.DirectionalLight(0xfff1d6, 1.55);
    key.position.set(160, 240, 120);
    this.scene.add(key);

    const coreLight = new T.PointLight(0xffd48f, 6.0, 900, 0.42);
    coreLight.position.set(0, 4, 0);
    this.scene.add(coreLight);
  }

  /** Builds a sweeping 4-arm barred spiral galaxy with 7,500 stars, glowing dust nebulae, and 48 sculpted worlds. */
  private buildSpiralGalaxy(sim: Sim): void {
    const r = rng(sim.seed + 2026);
    const starCount = 7500;
    const positions = new Float32Array(starCount * 3);
    const colors = new Float32Array(starCount * 3);

    const coreCol = new T.Color(0xfff3cc);
    const midCol = new T.Color(0x70c4ff);
    const outerCol = new T.Color(0xb07cff);
    const roseCol = new T.Color(0xff6b9d);
    const tmp = new T.Color();

    for (let i = 0; i < starCount; i++) {
      const isBulge = i < 1600;
      let x = 0;
      let y = 0;
      let z = 0;

      if (isBulge) {
        const rad = Math.pow(r(), 1.65) * 92;
        const ang = r() * Math.PI * 2;
        x = Math.cos(ang) * rad * 1.15;
        z = Math.sin(ang) * rad * 0.92;
        y = (r() - 0.5) * 34 * (1 - rad / 110);
        tmp.copy(coreCol).lerp(new T.Color(0xffb866), rad / 100);
      } else {
        const arm = i % 4;
        const t = Math.pow(r(), 0.78);
        const dist = 42 + t * (GALAXY_RADIUS + 85);
        const twist = t * 2.45;
        const spread = (r() + r() - 1) * (0.14 + t * 0.42);
        const angle = (arm / 4) * Math.PI * 2 + twist + spread;
        x = Math.cos(angle) * dist;
        z = Math.sin(angle) * dist;
        y = (r() - 0.5) * (24 * (1 - t * 0.55) + 8);

        if (r() < 0.08 && t > 0.15 && t < 0.85) tmp.copy(roseCol);
        else tmp.copy(coreCol).lerp(midCol, Math.min(1, t * 1.2)).lerp(outerCol, Math.max(0, t - 0.45));
      }

      positions[i * 3] = x;
      positions[i * 3 + 1] = y;
      positions[i * 3 + 2] = z;
      colors[i * 3] = tmp.r;
      colors[i * 3 + 1] = tmp.g;
      colors[i * 3 + 2] = tmp.b;
    }

    const starGeo = new T.BufferGeometry();
    starGeo.setAttribute('position', new T.BufferAttribute(positions, 3));
    starGeo.setAttribute('color', new T.BufferAttribute(colors, 3));
    this.galaxyStars = new T.Points(
      starGeo,
      new T.PointsMaterial({
        size: 3.1,
        vertexColors: true,
        transparent: true,
        opacity: 0.92,
        blending: T.AdditiveBlending,
        depthWrite: false,
        map: this.glowTex,
      }),
    );
    this.scene.add(this.galaxyStars);

    // Volumetric Spiral Arm Nebula Dust Clouds
    this.scene.add(this.nebulaGroup);
    const nebPalette = [0x38bdf8, 0x8b5cf6, 0xec4899, 0xfbbf24];
    for (let arm = 0; arm < 4; arm++) {
      for (let s = 0; s < 14; s++) {
        const t = s / 13;
        const dist = 56 + t * (GALAXY_RADIUS - 10);
        const angle = (arm / 4) * Math.PI * 2 + t * 2.2 + (r() - 0.5) * 0.18;
        const sp = new T.Sprite(
          new T.SpriteMaterial({
            map: this.dustTex,
            color: nebPalette[(arm + (s % 2)) % nebPalette.length],
            transparent: true,
            opacity: 0.12 + (1 - t) * 0.08,
            blending: T.AdditiveBlending,
            depthWrite: false,
          }),
        );
        sp.position.set(Math.cos(angle) * dist, (r() - 0.5) * 14, Math.sin(angle) * dist);
        sp.scale.setScalar(85 + r() * 75);
        this.nebulaGroup.add(sp);
      }
    }

    // Luminous Supermassive Galactic Core
    this.coreGlow = new T.Sprite(
      new T.SpriteMaterial({
        map: this.glowTex,
        color: 0xffe0a3,
        transparent: true,
        opacity: 0.95,
        blending: T.AdditiveBlending,
        depthWrite: false,
      }),
    );
    this.coreGlow.scale.setScalar(160);
    this.scene.add(this.coreGlow);

    // Hyperlane filaments along spiral arms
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
    this.scene.add(
      new T.LineSegments(
        new T.BufferGeometry().setFromPoints(lanePts),
        new T.LineBasicMaterial({ color: 0x7dd3fc, transparent: true, opacity: 0.14, depthWrite: false }),
      ),
    );

    // 48 Sculpted 3D Worlds
    for (const bp of sim.blueprints) {
      const vis = buildPlanetVisual(bp);
      this.planetVisuals.push(vis);
      this.hitMeshes.push(vis.hitSphere);
      this.scene.add(vis.root);
    }
  }

  private buildPools(): void {
    this.ships = new T.InstancedMesh(
      buildShipGeometry(),
      new T.MeshStandardMaterial({ vertexColors: true, roughness: 0.3, metalness: 0.35, flatShading: true }),
      520,
    );
    this.ships.frustumCulled = false;
    this.ships.count = 0;
    this.ships.setColorAt(0, col.setHex(0xffffff));
    this.scene.add(this.ships);

    this.particles = new T.InstancedMesh(
      new T.OctahedronGeometry(0.55, 0),
      new T.MeshBasicMaterial({ toneMapped: false }),
      640,
    );
    this.particles.frustumCulled = false;
    this.particles.count = 0;
    this.particles.setColorAt(0, col.setHex(0xffffff));
    this.scene.add(this.particles);

    this.beams = new T.InstancedMesh(
      new T.CylinderGeometry(0.18, 0.18, 1, 5).translate(0, 0.5, 0),
      new T.MeshBasicMaterial({ transparent: true, blending: T.AdditiveBlending, depthWrite: false, toneMapped: false }),
      140,
    );
    this.beams.frustumCulled = false;
    this.beams.count = 0;
    this.beams.setColorAt(0, col.setHex(0xffffff));
    this.scene.add(this.beams);

    this.scene.add(this.fleetArcGroup);
    for (let i = 0; i < 64; i++) {
      const geo = new T.BufferGeometry();
      geo.setAttribute('position', new T.BufferAttribute(new Float32Array(25 * 3), 3));
      const line = new T.Line(
        geo,
        new T.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.62, depthWrite: false }),
      );
      line.visible = false;
      this.fleetArcPool.push(line);
      this.fleetArcGroup.add(line);
    }

    this.previewArcGeo = new T.BufferGeometry();
    this.previewArcGeo.setAttribute('position', new T.BufferAttribute(new Float32Array(29 * 3), 3));
    this.previewArc = new T.Line(
      this.previewArcGeo,
      new T.LineBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.95, depthWrite: false }),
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

  enterSurfaceView(sim: Sim, planetId: number): void {
    const p = sim.planets[planetId];
    if (!p) return;
    this.surfacePlanetId = planetId;
    const pal = BIOMES[p.def.biome].palette;
    const mat = this.surfaceSky.material as T.ShaderMaterial;
    mat.uniforms.uTop.value.setHex(pal.skyTop);
    mat.uniforms.uHorizon.value.setHex(pal.skyHorizon);
    this.surfaceSky.visible = true;
    this.planetVisuals[planetId].surfaceProps.visible = true;
  }

  exitSurfaceView(): void {
    if (this.surfacePlanetId >= 0) {
      this.planetVisuals[this.surfacePlanetId].surfaceProps.visible = false;
    }
    this.surfacePlanetId = -1;
    this.surfaceSky.visible = false;
    (this.surfaceSky.material as T.ShaderMaterial).uniforms.uAlpha.value = 0;
  }

  focusPlanet(sim: Sim, planetId: number, zoomDist = 175): void {
    const p = sim.planets[planetId];
    if (!p) return;
    this.exitSurfaceView();
    this.camGoal.set(p.def.x, p.def.y, p.def.z);
    this.goalDist = zoomDist;
  }

  panCamera(dxScreen: number, dyScreen: number): void {
    if (this.surfacePlanetId >= 0) {
      this.surfaceYaw -= dxScreen * 0.004;
      return;
    }
    const scale = this.camDist * 0.00145;
    const rightX = Math.cos(this.camYaw);
    const rightZ = -Math.sin(this.camYaw);
    const fwdX = -Math.sin(this.camYaw);
    const fwdZ = -Math.cos(this.camYaw);
    this.camGoal.x = T.MathUtils.clamp(this.camGoal.x + (-dxScreen * rightX + dyScreen * fwdX) * scale, -420, 420);
    this.camGoal.z = T.MathUtils.clamp(this.camGoal.z + (-dxScreen * rightZ + dyScreen * fwdZ) * scale, -420, 420);
  }

  orbitCamera(dx: number, dy: number): void {
    if (this.surfacePlanetId >= 0) {
      this.surfaceYaw -= dx * 0.005;
      return;
    }
    this.goalYaw -= dx * 0.006;
    this.goalPitch = T.MathUtils.clamp(this.goalPitch + dy * 0.005, 0.24, 1.42);
  }

  zoomCamera(delta: number, sim: Sim, selectedId: number): void {
    if (this.surfacePlanetId >= 0) {
      if (delta > 0) this.exitSurfaceView();
      return;
    }
    this.goalDist = T.MathUtils.clamp(this.goalDist * (1 + Math.sign(delta) * 0.14), 26, 860);
    // Automatically swoop onto the selected planet's surface when zooming all the way in!
    if (this.goalDist < 42 && selectedId >= 0 && sim.planets[selectedId]) {
      this.enterSurfaceView(sim, selectedId);
    }
  }

  pickPlanet(clientX: number, clientY: number): number {
    if (this.surfacePlanetId >= 0) return -1;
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

  curvePoint(sim: Sim, fromId: number, toId: number, t: number, out: T.Vector3): T.Vector3 {
    const a = sim.blueprints[fromId];
    const b = sim.blueprints[toId];
    const mx = (a.x + b.x) * 0.5;
    const mz = (a.z + b.z) * 0.5;
    const dist = Math.hypot(b.x - a.x, b.z - a.z);
    const arcY = (a.y + b.y) * 0.5 + Math.min(46, 10 + dist * 0.14);
    const u = 1 - t;
    out.set(
      u * u * a.x + 2 * u * t * mx + t * t * b.x,
      u * u * a.y + 2 * u * t * arcY + t * t * b.y,
      u * u * a.z + 2 * u * t * mz + t * t * b.z,
    );
    return out;
  }

  setPreviewRoute(sim: Sim, fromId: number, toId: number, factionColor: number): void {
    if (fromId < 0 || toId < 0 || fromId === toId || this.surfacePlanetId >= 0) {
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

  spawnBurst(x: number, y: number, z: number, count: number, colorHex: number, speed = 16, size = 0.9): void {
    const baseCol = new T.Color(colorHex);
    for (let i = 0; i < count && this.fx.length < 620; i++) {
      const th = Math.random() * Math.PI * 2;
      const ph = Math.acos(Math.random() * 2 - 1);
      const spd = speed * (0.35 + Math.random() * 0.85);
      this.fx.push({
        p: new T.Vector3(x, y, z),
        v: new T.Vector3(Math.sin(ph) * Math.cos(th) * spd, Math.cos(ph) * spd, Math.sin(ph) * Math.sin(th) * spd),
        life: 0.45 + Math.random() * 0.55,
        max: 1.0,
        size: size * (0.5 + Math.random() * 0.85),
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

  spawnBeam(a: T.Vector3, b: T.Vector3, colorHex: number, duration = 0.3): void {
    if (this.beamList.length >= 135) return;
    this.beamList.push({ a: a.clone(), b: b.clone(), t: 0, max: duration, c: new T.Color(colorHex) });
  }

  handleSimEvent(sim: Sim, ev: SimEvent): void {
    if (ev.type === 'dispatch') {
      const src = sim.blueprints[ev.fleet.fromPlanet];
      const hex = ev.fleet.mission === 1 ? 0x38bdf8 : FACTIONS[ev.fleet.faction].hex;
      this.spawnRing(src.x, src.y, src.z, src.radius * 2.6, hex, 0.55);
      this.spawnBurst(src.x, src.y, src.z, 10, hex, 11, 0.6);
    } else if (ev.type === 'upgrade' || ev.type === 'harvest') {
      const p = sim.blueprints[ev.planetId];
      this.spawnRing(p.x, p.y, p.z, p.radius * 2.8, 0xffd166, 0.65);
      this.spawnBurst(p.x, p.y, p.z, 14, 0xffd166, 12, 0.65);
    } else if (ev.type === 'explore') {
      const p = sim.blueprints[ev.planetId];
      this.spawnRing(p.x, p.y, p.z, p.radius * 3.4, 0x38bdf8, 0.85);
      this.spawnBurst(p.x, p.y, p.z, 18, 0x7df0ff, 14, 0.75);
    } else if (ev.type === 'battle') {
      const p = sim.blueprints[ev.planetId];
      const atkHex = FACTIONS[ev.attackerFaction].hex;
      const defHex = FACTIONS[ev.defenderFaction].hex;
      this.spawnRing(p.x, p.y, p.z, p.radius * 4.0, ev.captured ? atkHex : defHex, 0.9);
      this.spawnBurst(p.x, p.y, p.z, 28, 0xffa94d, 20, 1.0);
      for (let i = 0; i < 8; i++) {
        const ang = (i / 8) * Math.PI * 2 + Math.random() * 0.4;
        const dist = p.radius * (2.2 + Math.random() * 1.4);
        this.spawnBeam(
          new T.Vector3(p.x + Math.cos(ang) * dist, p.y + (Math.random() - 0.5) * 6, p.z + Math.sin(ang) * dist),
          new T.Vector3(p.x + Math.cos(ang + 0.2) * p.radius, p.y, p.z + Math.sin(ang + 0.2) * p.radius),
          i % 2 === 0 ? atkHex : defHex,
          0.35,
        );
      }
      if (!this.calm) this.shake = Math.min(1, this.shake + 0.35);
    }
  }

  update(sim: Sim, dt: number, mode: 'title' | 'play', selectedIds: Set<number>, hoveredId: number): void {
    this.time += dt;
    const sky = this.scene.getObjectByName('sky') as T.Mesh | undefined;
    if (sky) {
      (sky.material as T.ShaderMaterial).uniforms.uTime.value = this.time;
      sky.position.copy(this.cam.position);
    }

    // Gentle galactic spin
    this.galaxyStars.rotation.y += dt * 0.004;
    this.nebulaGroup.rotation.y += dt * 0.003;
    this.coreGlow.scale.setScalar(155 + Math.sin(this.time * 1.4) * 12);

    // Build incoming fleet lookup so every planet shows exploration/assault status before clicking!
    const incomingKind = new Map<number, 'none' | 'scout' | 'attack'>();
    for (const f of sim.fleets) {
      const prev = incomingKind.get(f.toPlanet);
      if (f.mission === 0) incomingKind.set(f.toPlanet, 'attack');
      else if (prev !== 'attack') incomingKind.set(f.toPlanet, 'scout');
    }

    for (let i = 0; i < sim.planets.length; i++) {
      const ps = sim.planets[i];
      const vis = this.planetVisuals[i];
      if (this.surfacePlanetId !== ps.id) {
        vis.body.rotation.y += ps.def.spin * dt;
      }
      vis.shipyardRing.rotation.y -= dt * 0.5;

      const fCol = FACTIONS[ps.faction].hex;
      const haloMat = vis.halo.material as T.MeshBasicMaterial;
      haloMat.color.setHex(fCol);
      haloMat.opacity = ps.faction === 0 ? 0.36 : ps.def.orbitRing === 0 ? 0.7 + 0.25 * Math.sin(this.time * 3 + vis.pulsePhase) : 0.72;

      const isSel = selectedIds.has(ps.id);
      const isHov = hoveredId === ps.id;
      vis.selectRing.visible = (isSel || isHov) && this.surfacePlanetId !== ps.id;
      if (vis.selectRing.visible) {
        (vis.selectRing.material as T.MeshBasicMaterial).color.setHex(isSel ? 0xffe066 : 0xffffff);
        vis.selectRing.rotation.z = this.time * (isSel ? 0.9 : 0.4);
      }

      // Diegetic radar alert ring for planets actively being explored or assaulted
      const inc = incomingKind.get(ps.id);
      vis.alertRing.visible = Boolean(inc) && this.surfacePlanetId !== ps.id;
      if (inc) {
        const pulse = 1 + 0.28 * ((this.time * 1.4 + vis.pulsePhase) % 1);
        vis.alertRing.scale.setScalar(pulse);
        (vis.alertRing.material as T.MeshBasicMaterial).color.setHex(inc === 'attack' ? 0xfb7185 : 0x38bdf8);
        (vis.alertRing.material as T.MeshBasicMaterial).opacity = 1 - ((this.time * 1.4 + vis.pulsePhase) % 1) * 0.85;
      }

      vis.extractorGroup.children.forEach((child, idx) => {
        child.visible = idx < ps.extractor;
      });
      vis.shipyardRing.visible = ps.shipyard > 0;
      vis.shieldDome.visible = ps.shield > 0;
      if (vis.shieldDome.visible) {
        vis.shieldDome.rotation.y += dt * 0.22;
        (vis.shieldDome.material as T.MeshBasicMaterial).color.setHex(fCol);
      }
      vis.warpBeacon.visible = ps.warpGate > 0;
    }

    // Ledger-interpolated 3D starships & curved arcs
    let shipIdx = 0;
    let arcIdx = 0;
    for (const f of sim.fleets) {
      const t = sim.fleetProgress(f);
      const isScout = f.mission === 1;
      const fCol = isScout ? new T.Color(0x38bdf8) : FACTION_COLS[f.faction] || FACTION_COLS[1];

      if (arcIdx < this.fleetArcPool.length && this.surfacePlanetId < 0) {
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

      this.curvePoint(sim, f.fromPlanet, f.toPlanet, t, v1);
      this.curvePoint(sim, f.fromPlanet, f.toPlanet, Math.min(1, t + 0.025), v2);
      v3.copy(v2).sub(v1);
      if (v3.lengthSq() < 1e-6) v3.set(0, 0, 1);
      else v3.normalize();
      q4.setFromUnitVectors(fwdZ, v3);

      const wingCount = isScout ? 2 : Math.min(7, Math.max(2, Math.ceil(f.ships / 8)));
      const right = new T.Vector3().crossVectors(v3, upY).normalize();
      for (let w = 0; w < wingCount && shipIdx < 518; w++) {
        const side = w === 0 ? 0 : w % 2 === 1 ? Math.ceil(w / 2) : -Math.ceil(w / 2);
        const back = Math.abs(side) * 2.2;
        const scale = isScout ? 0.95 : w === 0 ? 1.45 : 0.95;
        v2.copy(v1).addScaledVector(right, side * 2.4).addScaledVector(v3, -back);
        v2.y += Math.sin(this.time * 4 + f.id + w) * 0.35;
        m4.compose(v2, q4, new T.Vector3(scale, scale, scale));
        this.ships.setMatrixAt(shipIdx, m4);
        this.ships.setColorAt(shipIdx++, fCol);
      }
    }
    for (let i = arcIdx; i < this.fleetArcPool.length; i++) this.fleetArcPool[i].visible = false;
    this.ships.count = shipIdx;
    this.ships.instanceMatrix.needsUpdate = true;
    if (this.ships.instanceColor) this.ships.instanceColor.needsUpdate = true;

    // Particles, beams, rings
    let pIdx = 0;
    this.fx = this.fx.filter((pt) => {
      pt.life -= dt;
      if (pt.life <= 0) return false;
      pt.p.addScaledVector(pt.v, dt);
      pt.v.multiplyScalar(1 - dt * 1.8);
      if (pIdx < 638) {
        m4.compose(pt.p, q4.identity(), v1.setScalar(Math.max(0.05, pt.size * (pt.life / pt.max))));
        this.particles.setMatrixAt(pIdx, m4);
        this.particles.setColorAt(pIdx++, pt.c);
      }
      return true;
    });
    this.particles.count = pIdx;
    this.particles.instanceMatrix.needsUpdate = true;
    if (this.particles.instanceColor) this.particles.instanceColor.needsUpdate = true;

    let bIdx = 0;
    this.beamList = this.beamList.filter((bm) => {
      bm.t += dt;
      if (bm.t >= bm.max) return false;
      const dist = bm.a.distanceTo(bm.b);
      if (dist > 0.1 && bIdx < 138) {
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

    // Camera modes: Title flyby | Galaxy Orbital | Planetary Surface Vista
    if (mode === 'title') {
      const a = this.time * 0.055;
      this.cam.position.set(Math.sin(a) * 510, 290 + Math.sin(a * 1.4) * 32, Math.cos(a) * 510);
      this.cam.lookAt(0, 0, 0);
    } else if (this.surfacePlanetId >= 0) {
      const p = sim.planets[this.surfacePlanetId];
      const r = p.def.radius;
      const yaw = this.surfaceYaw + this.time * 0.04;
      const eye = v1.set(
        p.def.x + Math.sin(yaw) * r * 0.86,
        p.def.y + r * 1.24,
        p.def.z + Math.cos(yaw) * r * 0.86,
      );
      const look = v2.set(
        p.def.x - Math.sin(yaw) * r * 1.2,
        p.def.y + r * 1.02,
        p.def.z - Math.cos(yaw) * r * 1.2,
      );
      this.cam.position.lerp(eye, 1 - Math.exp(-dt * 5.5));
      this.cam.lookAt(look);
      this.surfaceSky.position.copy(this.cam.position);
      const sm = this.surfaceSky.material as T.ShaderMaterial;
      sm.uniforms.uAlpha.value = Math.min(0.62, sm.uniforms.uAlpha.value + dt * 1.1);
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
        this.cam.position.x += (Math.random() - 0.5) * this.shake * 4.0;
        this.cam.position.y += (Math.random() - 0.5) * this.shake * 4.0;
        this.shake *= Math.exp(-dt * 8);
      } else {
        this.shake = 0;
      }
    }

    this.renderer.render(this.scene, this.cam);
  }

  fleetScreenPos(sim: Sim, f: FleetSim): { x: number; y: number; visible: boolean } {
    const t = sim.fleetProgress(f);
    this.curvePoint(sim, f.fromPlanet, f.toPlanet, t, v1);
    return this.project(v1.x, v1.y + 3.4, v1.z);
  }
}
