import * as T from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { BIOMES, FACTIONS, STATION_MAX_RANGE } from './defs';
import {
  GALAXY_RADIUS,
  getBlackHoleOrbitPos,
  getPlanetOrbitPos,
  getStationOrbitPos,
  getStationSystemRadius,
  getSystemOrbitPos,
  samplePlanetTerrain,
  type BlackHoleBlueprint,
  type StarSystemBlueprint,
} from './galaxy';
import { buildPlanetVisual, buildShipGeometry, type PlanetVisual } from './models';
import { rng } from './rng';
import type { FleetSim, Sim, SimEvent } from './sim';
import { PlanetSurfaceScene } from './surface';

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

interface BlackHoleVis {
  group: T.Group;
  disk: T.Mesh;
  halo: T.Mesh;
  haloMat: T.ShaderMaterial;
}

interface MothershipVis {
  group: T.Group;
  hullMat: T.MeshStandardMaterial;
  beaconRing: T.Mesh;
  beaconMat: T.MeshBasicMaterial;
  thrusterMat: T.MeshBasicMaterial;
}

interface StationVis {
  group: T.Group;
  coreGroup: T.Group;
  weaponRing: T.Group;
  hullMat: T.MeshStandardMaterial;
  accentMat: T.MeshBasicMaterial;
  perimeterRing: T.Mesh;
  perimeterMat: T.MeshBasicMaterial;
  perimeterRadius: number;
  orbitPath: T.LineLoop;
  orbitPathMat: T.LineBasicMaterial;
  isBuilding: boolean;
  turretAngles: number[];
}

interface StationLike {
  id: number;
  owner: string;
  faction: number;
  x: number;
  z: number;
  hp: number;
  power: number;
  radius: number;
  readyLedger?: number;
  originPlanet?: number;
}

type FleetWithRecall = FleetSim & {
  recalledFromPos?: { x: number; y: number; z: number };
};

interface CapturedStarOrbit {
  bhIdx: number;
  a: number;       // semi-major axis
  e: number;       // orbital eccentricity (elliptical slingshot!)
  incl: number;    // orbital inclination
  omega: number;   // argument of periapsis
  lan: number;     // longitude of ascending node
  m0: number;      // initial mean anomaly
  n: number;       // Keplerian mean angular motion (rad/s)
}

interface SunCoronaVis {
  corona: T.Sprite;
  mat: T.SpriteMaterial;
  baseScale: number;
  phase: number;
  speed: number;
  lastCalm: boolean;
}

interface PlanetExtraVis {
  cloudMesh: T.Mesh | null;
  cloudSpeed: number;
  cityGroup: T.Group;
  cityMat: T.ShaderMaterial;
  lastCityFaction: number;
}

interface BridgeLedData {
  baseCol: T.Color;
  phase: number;
  speed: number;
}

const m4 = new T.Matrix4();
const q4 = new T.Quaternion();
const v1 = new T.Vector3();
const v2 = new T.Vector3();
const v3 = new T.Vector3();
const _followPos = new T.Vector3();
const upY = new T.Vector3(0, 1, 0);
const fwdZ = new T.Vector3(0, 0, 1);
const shipZero = new T.Vector3(0, 0, 0);
const shipAltUp = new T.Vector3(0, 0, 1);
const qShip = new T.Quaternion();
const qLook = new T.Quaternion();
const shipEuler = new T.Euler(0, 0, 0, 'YXZ');
const col = new T.Color();
const BUILD_AMBER = new T.Color(0xf59e0b);
const HOLO_CYAN_TINT = new T.Color(0x38bdf8);
const HOLO_WHITE_TINT = new T.Color(0xe0f2fe);
const KEY_LIGHT_DIR = new T.Vector3(180, 260, 140).normalize();
const FACTION_COLS = FACTIONS.map((f) => new T.Color(f.hex));

function mergeStaticGeos(geos: T.BufferGeometry[]): T.BufferGeometry {
  const nonIndexed: T.BufferGeometry[] = [];
  let totalVerts = 0;
  for (const src of geos) {
    const g = src.index ? src.toNonIndexed() : src;
    if (!g.attributes.normal) g.computeVertexNormals();
    totalVerts += g.attributes.position.count;
    nonIndexed.push(g);
    if (g !== src) src.dispose();
  }
  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const uvs = new Float32Array(totalVerts * 2);
  let vOff = 0;
  for (const g of nonIndexed) {
    const posAttr = g.attributes.position as T.BufferAttribute;
    const normAttr = g.attributes.normal as T.BufferAttribute;
    const uvAttr = g.attributes.uv as T.BufferAttribute | undefined;
    const count = posAttr.count;
    for (let i = 0; i < count; i++) {
      const i3 = (vOff + i) * 3;
      positions[i3] = posAttr.getX(i);
      positions[i3 + 1] = posAttr.getY(i);
      positions[i3 + 2] = posAttr.getZ(i);
      normals[i3] = normAttr.getX(i);
      normals[i3 + 1] = normAttr.getY(i);
      normals[i3 + 2] = normAttr.getZ(i);
      if (uvAttr) {
        const i2 = (vOff + i) * 2;
        uvs[i2] = uvAttr.getX(i);
        uvs[i2 + 1] = uvAttr.getY(i);
      }
    }
    vOff += count;
    g.dispose();
  }
  const merged = new T.BufferGeometry();
  merged.setAttribute('position', new T.BufferAttribute(positions, 3));
  merged.setAttribute('normal', new T.BufferAttribute(normals, 3));
  merged.setAttribute('uv', new T.BufferAttribute(uvs, 2));
  return merged;
}

export class GalaxyView {
  renderer: T.WebGLRenderer;
  scene = new T.Scene();
  cam = new T.PerspectiveCamera(48, 1, 0.25, 3600);

  planetVisuals: PlanetVisual[] = [];
  planetLivePos: T.Vector3[] = [];
  hitMeshes: T.Object3D[] = [];
  blackHoleVis: BlackHoleVis[] = [];
  private systemGroups: T.Group[] = [];
  private sunCoronas: SunCoronaVis[] = [];
  private planetExtras: PlanetExtraVis[] = [];
  private bhOrbitStars!: T.Points;
  private bhStarOrbits: CapturedStarOrbit[] = [];

  private composer: EffectComposer | null = null;
  private renderPass: RenderPass | null = null;
  private bloomPass: UnrealBloomPass | null = null;
  private outputPass: OutputPass | null = null;
  private envRT: T.WebGLRenderTarget | null = null;
  private cityScaleUniform = { value: Math.max(1, innerHeight) * 0.5 };

  camTarget = new T.Vector3(0, 0, 0);
  camGoal = new T.Vector3(0, 0, 0);
  camYaw = 0.65;
  camPitch = 0.68;
  camDist = 660;
  goalYaw = 0.65;
  goalPitch = 0.68;
  goalDist = 660;

  surfacePlanetId = -1;
  private surfaceScene = new PlanetSurfaceScene();

  public followPlanetId = -1;
  public shipCamFleetId = -1;
  private shipLookYaw = 0;
  private shipLookPitch = 0;
  private shipGoalYaw = 0;
  private shipGoalPitch = 0;
  private shipBridgeGroup!: T.Group;
  private warpDustLines!: T.LineSegments;
  private warpDustData: { x: number; y: number; z: number; speed: number; len: number }[] = [];
  private bridgeHoloTrimMat!: T.MeshBasicMaterial;
  private bridgeAmberTrimMat!: T.MeshBasicMaterial;
  private bridgeBeaconMat!: T.MeshBasicMaterial;
  private bridgeRadarSweep!: T.Mesh;
  private bridgeYokeGroup!: T.Group;
  private bridgeHoloGlobe!: T.Mesh;
  private bridgeHoloOrbitRing!: T.Group;
  private bridgeHoloScanRing!: T.Mesh;
  private bridgeHoloGlobeMat!: T.MeshBasicMaterial;
  private bridgeHoloCoreMat!: T.MeshBasicMaterial;
  private bridgeHoloRingMat!: T.MeshBasicMaterial;
  private bridgeHoloScanMat!: T.MeshBasicMaterial;
  private bridgeLedMesh!: T.InstancedMesh;
  private bridgeLedsData: BridgeLedData[] = [];
  private savedCamFov = 48;
  private savedCamNear = 0.25;
  private shipCamExitBlend = 0;
  private shipCamExitPos = new T.Vector3();
  private shipCamExitQuat = new T.Quaternion();

  private systemsRef: StarSystemBlueprint[] = [];
  private blackHolesRef: BlackHoleBlueprint[] = [];
  private fleetPosMap = new Map<number, { pos: T.Vector3; dir: T.Vector3 }>();
  private activeFleetIds = new Set<number>();
  private seenRangeSystems = new Set<number>();

  shake = 0;
  calm = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;

  private raycaster = new T.Raycaster();
  private ndc = new T.Vector2();
  private galacticPlane = new T.Plane(new T.Vector3(0, 1, 0), 0);
  private galaxyStars!: T.Points;
  private galaxyStarsMat!: T.ShaderMaterial;
  private nebulaGroup = new T.Group();
  private nebulaInnerGroup = new T.Group();
  private nebulaOuterGroup = new T.Group();
  private surfaceSky!: T.Mesh;
  private ships!: T.InstancedMesh;
  private particles!: T.InstancedMesh;
  private beams!: T.InstancedMesh;

  private fleetArcGroup = new T.Group();
  private fleetArcPool: T.Line[] = [];
  private mothershipPool: MothershipVis[] = [];
  private stationPool: StationVis[] = [];
  private stationFireCd = new Map<string, number>();
  private msOriginVec = new T.Vector3();
  private fleetPosVec = new T.Vector3();
  private turretPosVec = new T.Vector3();
  private stationPosVec = new T.Vector3();
  private previewArc!: T.Line;
  private previewArcGeo!: T.BufferGeometry;

  private stationBuildActive = false;
  private stationBuildOwner = '';
  private stationBuildOriginPlanetId = -1;
  private stationRangeGroup = new T.Group();
  private stationRangePool: T.Group[] = [];
  private stationRangeRingGeo!: T.BufferGeometry;
  private stationRangeLineGeo!: T.BufferGeometry;
  private stationRangeRingMat!: T.MeshBasicMaterial;
  private stationRangeLineMat!: T.LineDashedMaterial;

  private fx: Particle[] = [];
  private beamList: LaserBeam[] = [];
  private rings: ShockRing[] = [];
  private time = 0;
  private glowTex: T.CanvasTexture;
  private dustTex: T.CanvasTexture;

  constructor(public canvas: HTMLCanvasElement, sim: Sim) {
    this.renderer = new T.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.toneMapping = T.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.92;
    this.renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 1.75));

    this.glowTex = this.makeRadialTex('rgba(255,255,255,1)', 'rgba(255,220,165,0.68)', 'rgba(90,175,255,0.18)');
    this.dustTex = this.makeRadialTex('rgba(255,255,255,0.5)', 'rgba(180,210,255,0.16)', 'rgba(0,0,0,0)');
    this.systemsRef = sim.systems;
    this.blackHolesRef = sim.blackHoles;

    this.buildSpaceEnvironment();
    this.buildSkyAndLights();
    this.buildSpiralGalaxy(sim);
    this.buildPools();
    this.buildShipBridge();
    this.buildComposer();
    this.resize();
  }

  private buildComposer(): void {
    try {
      const w = Math.max(1, innerWidth);
      const h = Math.max(1, innerHeight);
      const dpr = this.renderer.getPixelRatio();
      const maxSamples = this.renderer.capabilities.isWebGL2
        ? Math.min(4, this.renderer.capabilities.maxSamples || 0)
        : 0;
      const rt = new T.WebGLRenderTarget(Math.max(1, Math.floor(w * dpr)), Math.max(1, Math.floor(h * dpr)), {
        type: T.HalfFloatType,
        samples: maxSamples,
      });
      const composer = new EffectComposer(this.renderer, rt);
      composer.setPixelRatio(dpr);
      composer.setSize(w, h);

      const renderPass = new RenderPass(this.scene, this.cam);
      const bloomPass = new UnrealBloomPass(new T.Vector2(w, h), this.calm ? 0.06 : 0.13, 0.30, 1.28);
      const outputPass = new OutputPass();

      composer.addPass(renderPass);
      composer.addPass(bloomPass);
      composer.addPass(outputPass);

      this.composer = composer;
      this.renderPass = renderPass;
      this.bloomPass = bloomPass;
      this.outputPass = outputPass;
    } catch {
      this.composer = null;
      this.renderPass = null;
      this.bloomPass = null;
      this.outputPass = null;
    }
  }

  private renderActiveScene(targetScene: T.Scene, targetCam: T.Camera, isSurface: boolean): void {
    if (this.composer && this.renderPass && this.bloomPass && this.outputPass) {
      this.renderPass.scene = targetScene;
      this.renderPass.camera = targetCam;
      if (isSurface) {
        this.bloomPass.strength = this.calm ? 0.04 : 0.07;
        this.bloomPass.threshold = 1.38;
        this.bloomPass.radius = 0.22;
      } else {
        this.bloomPass.strength = this.calm ? 0.06 : 0.13;
        this.bloomPass.threshold = 1.28;
        this.bloomPass.radius = 0.30;
      }
      this.composer.render();
      return;
    }
    this.renderer.render(targetScene, targetCam);
  }

  private buildSpaceEnvironment(): void {
    try {
      const pmrem = new T.PMREMGenerator(this.renderer);
      const envScene = new T.Scene();
      const tempGeos: T.BufferGeometry[] = [];
      const tempMats: T.Material[] = [];

      // Deep indigo cosmic dome with subtle galactic plane nebula band for realistic horizon reflections
      const domeGeo = new T.SphereGeometry(20, 24, 16);
      const domeMat = new T.ShaderMaterial({
        side: T.BackSide,
        vertexShader: `
          varying vec3 vDir;
          void main() { vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
        `,
        fragmentShader: `
          varying vec3 vDir;
          void main() {
            vec3 d = normalize(vDir);
            vec3 nadir = vec3(0.03, 0.04, 0.10);
            vec3 zenith = vec3(0.05, 0.08, 0.20);
            vec3 base = mix(nadir, zenith, smoothstep(-0.85, 0.85, d.y));
            float band = exp(-pow(d.y * 3.2, 2.0));
            vec3 galBand = mix(vec3(0.09, 0.18, 0.36), vec3(0.20, 0.12, 0.28), 0.5 + 0.5 * d.x);
            base += galBand * band * 0.32;
            gl_FragColor = vec4(base, 1.0);
          }
        `,
      });
      tempGeos.push(domeGeo);
      tempMats.push(domeMat);
      envScene.add(new T.Mesh(domeGeo, domeMat));

      const addLobe = (
        radius: number,
        pos: [number, number, number],
        hex: number,
        intensity: number,
        opacity = 1.0,
      ) => {
        const g = new T.SphereGeometry(radius, 14, 10);
        const m = new T.MeshBasicMaterial({
          color: new T.Color(hex).multiplyScalar(intensity),
          transparent: opacity < 1,
          opacity,
          blending: opacity < 1 ? T.AdditiveBlending : T.NormalBlending,
          depthWrite: opacity >= 1,
        });
        tempGeos.push(g);
        tempMats.push(m);
        const mesh = new T.Mesh(g, m);
        mesh.position.set(pos[0], pos[1], pos[2]);
        envScene.add(mesh);
      };

      // Warm golden sun lobe aligned with key directional light (180, 260, 140) — calmed ~65% for satin glints
      addLobe(2.4, [6.2, 8.8, 4.9], 0xffdfa8, 0.90);
      addLobe(4.8, [6.2, 8.8, 4.9], 0xffb866, 0.30, 0.45);

      // Cool cyan nebula lobe opposite key for subtle starlight metallic contrast
      addLobe(5.8, [-8.8, 3.6, -6.2], 0x38bdf8, 0.44, 0.65);
      addLobe(4.2, [-4.2, -2.4, 8.4], 0x818cf8, 0.30, 0.55);

      // Subtle grazing starlight rim highlights for sleek titanium hull bevel glints
      addLobe(1.45, [9.6, 1.4, -7.2], 0xdbeafe, 0.66);
      addLobe(1.3, [-6.4, 7.6, 7.4], 0xe0f2fe, 0.58);
      addLobe(2.2, [0.4, -5.2, -9.4], 0xfdba74, 0.33, 0.55);

      this.envRT = pmrem.fromScene(envScene, 0.04);
      this.scene.environment = this.envRT.texture;
      this.scene.environmentIntensity = 0.55;

      for (const g of tempGeos) g.dispose();
      for (const m of tempMats) m.dispose();
      pmrem.dispose();
    } catch {
      this.envRT = null;
    }
  }

  private makePlanetCloudTex(): T.CanvasTexture {
    const w = 256;
    const h = 128;
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d')!;
    const img = ctx.createImageData(w, h);
    const data = img.data;

    const hash3 = (ix: number, iy: number, iz: number): number => {
      let n = Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(iz, 2147483647);
      n = Math.imul(n ^ (n >>> 13), 1274126177);
      return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
    };
    const noise3 = (x: number, y: number, z: number): number => {
      const ix = Math.floor(x);
      const iy = Math.floor(y);
      const iz = Math.floor(z);
      const fx = x - ix;
      const fy = y - iy;
      const fz = z - iz;
      const ux = fx * fx * (3 - 2 * fx);
      const uy = fy * fy * (3 - 2 * fy);
      const uz = fz * fz * (3 - 2 * fz);
      const c000 = hash3(ix, iy, iz);
      const c100 = hash3(ix + 1, iy, iz);
      const c010 = hash3(ix, iy + 1, iz);
      const c110 = hash3(ix + 1, iy + 1, iz);
      const c001 = hash3(ix, iy, iz + 1);
      const c101 = hash3(ix + 1, iy, iz + 1);
      const c011 = hash3(ix, iy + 1, iz + 1);
      const c111 = hash3(ix + 1, iy + 1, iz + 1);
      const x00 = c000 + (c100 - c000) * ux;
      const x10 = c010 + (c110 - c010) * ux;
      const x01 = c001 + (c101 - c001) * ux;
      const x11 = c011 + (c111 - c011) * ux;
      const y0 = x00 + (x10 - x00) * uy;
      const y1 = x01 + (x11 - x01) * uy;
      return y0 + (y1 - y0) * uz;
    };
    const fbm = (x: number, y: number, z: number): number =>
      noise3(x, y, z) * 0.52 +
      noise3(x * 2.03 + 11.4, y * 2.03 - 7.1, z * 2.03 + 3.7) * 0.27 +
      noise3(x * 4.11 - 5.2, y * 4.11 + 13.8, z * 4.11 - 9.3) * 0.14 +
      noise3(x * 8.17 + 19.1, y * 8.17 - 4.6, z * 8.17 + 14.2) * 0.07;

    for (let py = 0; py < h; py++) {
      const v = (py + 0.5) / h;
      const phi = v * Math.PI;
      const sinP = Math.sin(phi);
      const cosP = Math.cos(phi);
      const swirl = 0.48 * Math.sin(phi * 3.0);
      for (let px = 0; px < w; px++) {
        const u = px / w;
        const theta = u * Math.PI * 2 + swirl;
        const sx = sinP * Math.cos(theta);
        const sy = cosP;
        const sz = sinP * Math.sin(theta);
        const w0 = noise3(sx * 2.2 + 4.1, sy * 2.2, sz * 2.2 - 2.3) - 0.5;
        const n = fbm(sx * 2.6 + w0 * 0.85, sy * 3.4, sz * 2.6 - w0 * 0.85);
        const alpha = T.MathUtils.smoothstep(n, 0.49, 0.78);
        const idx = (py * w + px) * 4;
        data[idx] = 255;
        data[idx + 1] = 255;
        data[idx + 2] = 255;
        data[idx + 3] = Math.round(alpha * 255);
      }
    }
    ctx.putImageData(img, 0, 0);
    const tex = new T.CanvasTexture(c);
    tex.wrapS = T.RepeatWrapping;
    tex.wrapT = T.ClampToEdgeWrapping;
    tex.colorSpace = T.SRGBColorSpace;
    return tex;
  }

  private makeCanopyGlareTex(): T.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const ctx = c.getContext('2d')!;
    // Soft corner specular sheen fading smoothly to zero toward center so zero hard edges show
    const g = ctx.createRadialGradient(12, 12, 2, 12, 12, 118);
    g.addColorStop(0, 'rgba(210, 240, 255, 0.95)');
    g.addColorStop(0.28, 'rgba(148, 215, 255, 0.55)');
    g.addColorStop(0.62, 'rgba(90, 175, 245, 0.14)');
    g.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 128, 128);

    // Subtle angled glass micro-streak near the frame strut
    ctx.strokeStyle = 'rgba(225, 245, 255, 0.45)';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(4, 34);
    ctx.lineTo(38, 4);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(165, 224, 255, 0.25)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(4, 58);
    ctx.lineTo(62, 4);
    ctx.stroke();

    const tex = new T.CanvasTexture(c);
    tex.colorSpace = T.SRGBColorSpace;
    return tex;
  }

  get elapsedSec(): number {
    return this.time;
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
          vec3 base = mix(vec3(0.008, 0.012, 0.036), vec3(0.02, 0.032, 0.082), smoothstep(-0.6, 0.8, d.y));
          vec3 g = d * 220.0;
          float r = hash3(floor(g));
          float s = step(0.986, r) * smoothstep(0.34, 0.0, length(fract(g) - 0.5));
          base += s * (0.7 + 0.3 * sin(uTime * 1.4 + r * 700.0)) * mix(vec3(0.75, 0.88, 1.0), vec3(1.0, 0.86, 0.68), fract(r * 31.0));
          gl_FragColor = vec4(base, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    });
    const dome = new T.Mesh(new T.SphereGeometry(2800, 32, 20), skyMat);
    dome.name = 'sky';
    this.scene.add(dome);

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
            gl_FragColor = vec4(c, uAlpha * (0.35 + 0.65 * (1.0 - smoothstep(0.38, 0.95, vDir.y))));
          }
        `,
      }),
    );
    this.surfaceSky.visible = false;
    this.scene.add(this.surfaceSky);

    this.scene.add(new T.HemisphereLight(0xb5d6ff, 0x241f42, 1.0));
    const key = new T.DirectionalLight(0xfff1d6, 1.32);
    key.position.set(180, 260, 140);
    this.scene.add(key);

    const coreLight = new T.PointLight(0xffb866, 3.8, 1100, 0.42);
    coreLight.position.set(0, 6, 0);
    this.scene.add(coreLight);
  }

  private buildSpiralGalaxy(sim: Sim): void {
    const r = rng(sim.seed + 2026);

    // 1. 9,000 multi-colored spiral arm stars
    const starCount = 9000;
    const positions = new Float32Array(starCount * 3);
    const colors = new Float32Array(starCount * 3);
    const coreCol = new T.Color(0xffe8b8);
    const midCol = new T.Color(0x70c4ff);
    const outerCol = new T.Color(0xa78bfa);
    const roseCol = new T.Color(0xff6b9d);
    const tmp = new T.Color();

    for (let i = 0; i < starCount; i++) {
      const isBulge = i < 1800;
      let x = 0;
      let y = 0;
      let z = 0;
      if (isBulge) {
        const rad = 18 + Math.pow(r(), 1.6) * 105;
        const ang = r() * Math.PI * 2;
        x = Math.cos(ang) * rad * 1.1;
        z = Math.sin(ang) * rad * 0.95;
        y = (r() - 0.5) * 32 * (1 - rad / 135);
        tmp.copy(coreCol).lerp(new T.Color(0xffa94d), rad / 130);
      } else {
        const arm = i % 4;
        const t = Math.pow(r(), 0.78);
        const dist = 62 + t * (GALAXY_RADIUS + 110);
        const twist = t * 2.35;
        const spread = (r() + r() - 1) * (0.14 + t * 0.4);
        const angle = (arm / 4) * Math.PI * 2 + twist + spread;
        x = Math.cos(angle) * dist;
        z = Math.sin(angle) * dist;
        y = (r() - 0.5) * (24 * (1 - t * 0.55) + 10);
        if (r() < 0.085 && t > 0.12 && t < 0.85) tmp.copy(roseCol);
        else tmp.copy(coreCol).lerp(midCol, Math.min(1, t * 1.15)).lerp(outerCol, Math.max(0, t - 0.45));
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
    this.galaxyStarsMat = new T.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: T.AdditiveBlending,
      uniforms: {
        uTime: { value: 0 },
        uScale: { value: Math.max(1, innerHeight) * this.renderer.getPixelRatio() * 0.5 },
        uMap: { value: this.glowTex },
      },
      vertexShader: `
        attribute vec3 color;
        uniform float uTime;
        uniform float uScale;
        varying vec3 vColor;
        void main() {
          vColor = color;
          float r = length(position.xz);
          float normR = clamp((r - 30.0) / 560.0, 0.0, 1.0);
          // Differential galactic swirl in the same direction as getSystemOrbitPos (ang = ang0 + omega * t):
          // faster near the core bulge (~0.020 rad/s), tapering smoothly along the arms (~0.0115 rad/s outer rim)
          float omega = mix(0.020, 0.0115, pow(normR, 0.65));
          float d = omega * uTime;
          float c = cos(d);
          float s = sin(d);
          vec3 p = vec3(
            position.x * c - position.z * s,
            position.y,
            position.x * s + position.z * c
          );
          vec4 mvPosition = modelViewMatrix * vec4(p, 1.0);
          gl_Position = projectionMatrix * mvPosition;
          gl_PointSize = clamp(3.1 * (uScale / max(1.0, -mvPosition.z)), 1.0, 28.0);
        }
      `,
      fragmentShader: `
        uniform sampler2D uMap;
        varying vec3 vColor;
        void main() {
          vec4 tex = texture2D(uMap, gl_PointCoord);
          if (tex.a < 0.01) discard;
          gl_FragColor = vec4(vColor * tex.rgb, tex.a * 0.9);
        }
      `,
    });
    this.galaxyStars = new T.Points(starGeo, this.galaxyStarsMat);
    this.galaxyStars.frustumCulled = false;
    this.scene.add(this.galaxyStars);

    // 2. Sweeping Volumetric Nebula Clouds along spiral arms (inner & outer bands for subtle differential swirl)
    this.nebulaGroup.add(this.nebulaInnerGroup, this.nebulaOuterGroup);
    this.scene.add(this.nebulaGroup);
    const nebPalette = [0x38bdf8, 0x8b5cf6, 0xec4899, 0xfbbf24];
    for (let arm = 0; arm < 4; arm++) {
      for (let s = 0; s < 14; s++) {
        const t = s / 13;
        const dist = 85 + t * (GALAXY_RADIUS - 35);
        const angle = (arm / 4) * Math.PI * 2 + t * 2.2 + (r() - 0.5) * 0.16;
        const sp = new T.Sprite(
          new T.SpriteMaterial({
            map: this.dustTex,
            color: nebPalette[(arm + (s % 2)) % nebPalette.length],
            transparent: true,
            opacity: 0.1 + (1 - t) * 0.08,
            blending: T.AdditiveBlending,
            depthWrite: false,
          }),
        );
        sp.position.set(Math.cos(angle) * dist, (r() - 0.5) * 14, Math.sin(angle) * dist);
        sp.scale.setScalar(95 + r() * 85);
        if (t < 0.48) this.nebulaInnerGroup.add(sp);
        else this.nebulaOuterGroup.add(sp);
      }
    }

    // 3. Black Holes (Supermassive Galactic Core + 3 Rogue Gravity Wells)
    for (const bh of sim.blackHoles) {
      const grp = new T.Group();
      grp.position.set(bh.x, bh.y, bh.z);

      // Pitch-black Event Horizon sphere
      const horizon = new T.Mesh(
        new T.SphereGeometry(bh.horizonRadius, 28, 20),
        new T.MeshBasicMaterial({ color: 0x000000 }),
      );
      grp.add(horizon);

      // Swirling golden-orange relativistic Accretion Disk shader
      const disk = new T.Mesh(
        new T.RingGeometry(bh.horizonRadius * 1.15, bh.horizonRadius * 3.1, 64).rotateX(-Math.PI / 2),
        new T.ShaderMaterial({
          transparent: true,
          depthWrite: false,
          side: T.DoubleSide,
          blending: T.AdditiveBlending,
          uniforms: {
            uTime: { value: 0 },
            uInner: { value: bh.horizonRadius * 1.15 },
            uOuter: { value: bh.horizonRadius * 3.1 },
          },
          vertexShader: `
            varying vec2 vPos;
            void main() { vPos = position.xz; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
          `,
          fragmentShader: `
            varying vec2 vPos;
            uniform float uTime, uInner, uOuter;
            void main() {
              float r = length(vPos);
              float t = clamp((r - uInner) / (uOuter - uInner), 0.0, 1.0);
              float ang = atan(vPos.y, vPos.x);
              float swirl = 0.65 + 0.35 * sin(ang * 5.0 - uTime * 3.5 + t * 14.0);
              vec3 hot = vec3(1.0, 0.92, 0.65);
              vec3 mid = vec3(1.0, 0.45, 0.12);
              vec3 outer = vec3(0.55, 0.15, 0.72);
              vec3 c = mix(hot, mid, smoothstep(0.0, 0.45, t));
              c = mix(c, outer, smoothstep(0.45, 1.0, t));
              float alpha = (1.0 - t) * smoothstep(0.0, 0.15, t) * swirl * 0.82;
              gl_FragColor = vec4(c * 1.02, alpha);
            }
          `,
        }),
      );
      disk.rotation.x = bh.isSupermassive ? 0.12 : 0.25;
      grp.add(disk);

      // Interstellar-style Gravitational Lensing Shader (billboarded toward camera):
      // pitch-black event horizon shadow + razor-sharp golden-white Einstein photon ring
      // + warped upper & lower bent-light accretion arches + refractive Einstein halo shimmer
      const haloMat = new T.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        side: T.DoubleSide,
        uniforms: {
          uTime: { value: 0 },
          uSupermassive: { value: bh.isSupermassive ? 1.0 : 0.0 },
        },
        vertexShader: `
          varying vec2 vUv;
          void main() {
            vUv = uv;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: `
          varying vec2 vUv;
          uniform float uTime;
          uniform float uSupermassive;

          void main() {
            // Map quad UV to horizon-radius units: r = 1.0 is the event horizon edge
            vec2 p = (vUv - 0.5) * 7.2;
            float r = length(p);
            if (r > 3.55) discard;

            float ang = atan(p.y, p.x);
            float absY = abs(p.y);
            float poleWeight = pow(absY / max(r, 0.0001), 1.55);
            float doppler = 0.84 + 0.24 * cos(ang - 0.55);

            // 1. Pitch-black central event horizon shadow
            float shadowMask = smoothstep(1.06, 0.94, r);

            // 2. Razor-sharp golden-white Einstein photon ring + inner sub-ring
            float photonRing = exp(-pow((r - 1.05) / 0.052, 2.0)) * 1.18;
            float subRing = exp(-pow((r - 1.17) / 0.095, 2.0)) * 0.42;

            // 3. Warped upper & lower bent-light accretion arches (Gargantua lensing signature)
            // Back side of the accretion disk bends over the top (p.y > 0) and under the bottom (p.y < 0)
            float archCenter = mix(1.08, 1.48, poleWeight);
            float archWidth = mix(0.11, 0.34, poleWeight);
            float archEnv = exp(-pow((r - archCenter) / archWidth, 2.0)) * smoothstep(0.98, 1.10, r);
            float topBoost = p.y >= 0.0 ? 1.18 : 0.78;
            float filaments = 0.62 + 0.38 * sin(ang * 7.0 - uTime * 2.6 + r * 8.5)
                            * (0.75 + 0.25 * sin(ang * 13.0 + uTime * 1.9 - r * 12.0));
            float bentArch = archEnv * poleWeight * topBoost * filaments * (0.95 + 0.20 * uSupermassive);

            // 4. Subtle refractive Einstein halo shimmer around the lensing radius
            float shimmerWave = 0.72 + 0.28 * sin(ang * 5.0 + uTime * 1.5 - r * 3.0);
            float refractHalo = exp(-pow((r - 1.58) / 0.62, 2.0)) * smoothstep(3.5, 1.2, r) * shimmerWave * 0.24;
            float outerCaustic = exp(-pow((r - 2.15) / 0.14, 2.0)) * shimmerWave * 0.10;

            vec3 whiteHot = vec3(1.0, 0.96, 0.84);
            vec3 amberGold = vec3(1.0, 0.56, 0.16);
            vec3 deepViolet = vec3(0.48, 0.68, 1.0);

            vec3 lightCol = vec3(0.0);
            lightCol += whiteHot * photonRing * doppler;
            lightCol += mix(whiteHot, amberGold, 0.55) * subRing * doppler;
            lightCol += mix(amberGold, whiteHot, smoothstep(1.55, 1.08, r)) * bentArch * 1.02 * doppler;
            lightCol += mix(amberGold, deepViolet, smoothstep(1.35, 2.45, r)) * (refractHalo + outerCaustic);

            // Combine opaque black shadow core with luminous lensed rings & arches
            float lightAlpha = clamp(photonRing * 0.95 + subRing * 0.7 + bentArch * 0.9 + refractHalo + outerCaustic, 0.0, 1.0);
            float outAlpha = max(shadowMask, lightAlpha) * smoothstep(3.55, 2.85, r);
            vec3 outCol = mix(lightCol, vec3(0.0), shadowMask * (1.0 - clamp(photonRing * 0.85, 0.0, 1.0)));

            gl_FragColor = vec4(outCol, outAlpha);
          }
        `,
      });
      const lensing = new T.Mesh(
        new T.PlaneGeometry(bh.horizonRadius * 7.2, bh.horizonRadius * 7.2),
        haloMat,
      );
      grp.add(lensing);

      // Crimson Danger Zone Ring showing where fleets suffer gravitational loss!
      const danger = new T.Mesh(
        new T.RingGeometry(bh.dangerRadius - 0.85, bh.dangerRadius, 64).rotateX(-Math.PI / 2),
        new T.MeshBasicMaterial({
          color: 0xf43f5e,
          transparent: true,
          opacity: 0.48,
          side: T.DoubleSide,
          depthWrite: false,
        }),
      );
      grp.add(danger);

      // Subtle hierarchical orbit ring for any satellite Star System orbiting this minor Black Hole
      if (!bh.isSupermassive) {
        const satSys = sim.systems.find((s) => s.parentBhId === bh.id);
        if (satSys && satSys.bhOrbitRadius > 0) {
          const satPts: T.Vector3[] = [];
          for (let k = 0; k <= 72; k++) {
            const ang = (k / 72) * Math.PI * 2;
            satPts.push(new T.Vector3(Math.cos(ang) * satSys.bhOrbitRadius, 0, Math.sin(ang) * satSys.bhOrbitRadius));
          }
          grp.add(
            new T.Line(
              new T.BufferGeometry().setFromPoints(satPts),
              new T.LineBasicMaterial({ color: 0xfbbf24, transparent: true, opacity: 0.22, depthWrite: false }),
            ),
          );
        }
      }

      this.blackHoleVis.push({ group: grp, disk, halo: lensing, haloMat });
      this.scene.add(grp);
    }

    // 3b. Captured Stellar Streams orbiting ALL 4 Black Holes in elliptical Keplerian trajectories!
    const bhStarPositions: number[] = [];
    const bhStarColors: number[] = [];
    const hotStarCol = new T.Color(0xfff5d6);
    const blueStarCol = new T.Color(0x7dd3fc);
    const amberStarCol = new T.Color(0xff9f43);
    const roseStarCol = new T.Color(0xf472b6);

    sim.blackHoles.forEach((bh, bhIdx) => {
      const count = bh.isSupermassive ? 180 : 75;
      for (let i = 0; i < count; i++) {
        const u = Math.pow(r(), 0.72);
        const a = bh.horizonRadius * 1.9 + u * (bh.dangerRadius * 1.38 - bh.horizonRadius * 1.4);
        const e = 0.2 + r() * 0.44;
        const incl = (r() - 0.5) * (bh.isSupermassive ? 0.55 : 0.75);
        const omega = r() * Math.PI * 2;
        const lan = r() * Math.PI * 2;
        const m0 = r() * Math.PI * 2;
        // Kepler's 3rd Law: ω ∝ sqrt(M) / a^1.5 (inner stars whip rapidly around the horizon!)
        const gravScale = bh.isSupermassive ? 92 : 42;
        const dirSign = bh.isSupermassive ? 1 : i % 5 === 0 ? -1 : 1;
        const n = (gravScale / Math.pow(a, 1.42)) * dirSign;

        this.bhStarOrbits.push({ bhIdx, a, e, incl, omega, lan, m0, n });
        bhStarPositions.push(bh.x, bh.y, bh.z);

        const cPick = r();
        if (u < 0.25) tmp.copy(hotStarCol);
        else if (cPick < 0.45) tmp.copy(blueStarCol);
        else if (cPick < 0.8) tmp.copy(amberStarCol);
        else tmp.copy(roseStarCol);
        bhStarColors.push(tmp.r, tmp.g, tmp.b);
      }
    });

    const bhStarGeo = new T.BufferGeometry();
    bhStarGeo.setAttribute('position', new T.BufferAttribute(new Float32Array(bhStarPositions), 3));
    bhStarGeo.setAttribute('color', new T.BufferAttribute(new Float32Array(bhStarColors), 3));
    this.bhOrbitStars = new T.Points(
      bhStarGeo,
      new T.PointsMaterial({
        size: 3.6,
        vertexColors: true,
        transparent: true,
        opacity: 0.95,
        blending: T.AdditiveBlending,
        depthWrite: false,
        map: this.glowTex,
      }),
    );
    this.bhOrbitStars.frustumCulled = false;
    this.scene.add(this.bhOrbitStars);

    // 4. 16 Star Systems with real glowing Suns & Keplerian orbital tracks orbiting the Galactic Core Black Hole!
    const orbitMat = new T.LineBasicMaterial({
      color: 0x7dd3fc,
      transparent: true,
      opacity: 0.22,
      depthWrite: false,
    });
    for (const sys of sim.systems) {
      const sysGroup = new T.Group();
      sysGroup.position.set(sys.x, sys.y, sys.z);

      const sun = new T.Mesh(
        new T.IcosahedronGeometry(sys.sunRadius, 3),
        new T.MeshBasicMaterial({ color: new T.Color(sys.color).multiplyScalar(1.18), toneMapped: false }),
      );
      sysGroup.add(sun);

      const coronaMat = new T.SpriteMaterial({
        map: this.glowTex,
        color: sys.coronaColor,
        transparent: true,
        opacity: 0.56,
        blending: T.AdditiveBlending,
        depthWrite: false,
      });
      const corona = new T.Sprite(coronaMat);
      const baseCoronaScale = sys.sunRadius * 4.8;
      corona.scale.setScalar(baseCoronaScale);
      sysGroup.add(corona);
      this.sunCoronas.push({
        corona,
        mat: coronaMat,
        baseScale: baseCoronaScale,
        phase: sys.id * 1.37 + 0.45,
        speed: 1.12 + (sys.id % 5) * 0.19,
        lastCalm: false,
      });

      // Draw crisp orbit rings in local system space so they travel with the orbiting Sun
      for (const pid of sys.planetIds) {
        const bp = sim.blueprints[pid];
        const pts: T.Vector3[] = [];
        for (let k = 0; k <= 64; k++) {
          const ang = (k / 64) * Math.PI * 2;
          pts.push(
            new T.Vector3(
              Math.cos(ang) * bp.orbitRadius,
              Math.sin(ang) * bp.orbitRadius * Math.sin(bp.orbitInclination),
              Math.sin(ang) * bp.orbitRadius,
            ),
          );
        }
        sysGroup.add(new T.Line(new T.BufferGeometry().setFromPoints(pts), orbitMat));
      }

      this.systemGroups.push(sysGroup);
      this.scene.add(sysGroup);
    }

    // 5. Compact Realistic Orbiting Planets + Fresnel Atmospheric Scattering, Clouds & Night-Side Colony City Lights
    const fresnelSphereGeo = new T.SphereGeometry(1, 28, 20);
    const cloudSphereGeo = new T.SphereGeometry(1, 24, 18);
    const cloudTex = this.makePlanetCloudTex();

    // Shared per-biome Fresnel scattering rim materials (5 total for zero shader bloat)
    const fresnelMats = BIOMES.map(
      (b) =>
        new T.ShaderMaterial({
          side: T.FrontSide,
          transparent: true,
          depthWrite: false,
          blending: T.AdditiveBlending,
          uniforms: {
            uColor: { value: new T.Color(b.palette.atmo) },
            uIntensity: { value: 0.56 },
          },
          vertexShader: `
            varying vec3 vNormal;
            varying vec3 vViewDir;
            void main() {
              vec4 mv = modelViewMatrix * vec4(position, 1.0);
              vNormal = normalize(normalMatrix * normal);
              vViewDir = normalize(-mv.xyz);
              gl_Position = projectionMatrix * mv;
            }
          `,
          fragmentShader: `
            uniform vec3 uColor;
            uniform float uIntensity;
            varying vec3 vNormal;
            varying vec3 vViewDir;
            void main() {
              float fresnel = pow(1.0 - max(dot(normalize(vNormal), normalize(vViewDir)), 0.0), 3.0);
              gl_FragColor = vec4(uColor * uIntensity, fresnel * 0.62);
            }
          `,
        }),
    );

    const cloudMats: Record<number, T.MeshStandardMaterial> = {
      0: new T.MeshStandardMaterial({
        map: cloudTex,
        color: 0xf4f9ff,
        transparent: true,
        opacity: 0.44,
        roughness: 0.9,
        metalness: 0.0,
        depthWrite: false,
      }),
      3: new T.MeshStandardMaterial({
        map: cloudTex,
        color: 0xdbf0ff,
        transparent: true,
        opacity: 0.36,
        roughness: 0.88,
        metalness: 0.0,
        depthWrite: false,
      }),
      4: new T.MeshStandardMaterial({
        map: cloudTex,
        color: 0xfff2cc,
        transparent: true,
        opacity: 0.32,
        roughness: 0.86,
        metalness: 0.0,
        depthWrite: false,
      }),
    };

    const cityDotDir = new T.Vector3();
    const hubDirs: T.Vector3[] = [];
    for (const bp of sim.blueprints) {
      const vis = buildPlanetVisual(bp);

      // 5a. Fresnel atmospheric scattering rim halo at bp.radius * 1.14
      const fresnelRim = new T.Mesh(fresnelSphereGeo, fresnelMats[bp.biome] || fresnelMats[0]);
      fresnelRim.scale.setScalar(bp.radius * 1.14);
      vis.root.add(fresnelRim);

      // 5b. Drifting procedural cloud layer sphere at bp.radius * 1.045 on Terran (0), Cryo (3), and Relic (4)
      let cloudMesh: T.Mesh | null = null;
      let cloudSpeed = 0;
      const pr = rng(bp.seed + 7717);
      if (bp.biome === 0 || bp.biome === 3 || bp.biome === 4) {
        cloudMesh = new T.Mesh(cloudSphereGeo, cloudMats[bp.biome]);
        cloudMesh.scale.setScalar(bp.radius * 1.045);
        cloudMesh.rotation.z = bp.tilt;
        cloudMesh.rotation.y = pr() * Math.PI * 2;
        cloudSpeed = bp.spin * 1.38 + (bp.biome === 0 ? 0.065 : 0.048);
        vis.root.add(cloudMesh);
      }

      // 5c. Colony night-side city lights clustered on land (visible when p.owner !== null)
      const cityGroup = new T.Group();
      cityGroup.visible = false;
      const cityRng = rng(bp.seed + 4242);
      hubDirs.length = 0;
      const hubCount = 5;
      for (let hIdx = 0; hIdx < hubCount; hIdx++) {
        let bestX = 1;
        let bestY = 0;
        let bestZ = 0;
        let bestH = -99;
        for (let attempt = 0; attempt < 12; attempt++) {
          const theta = cityRng() * Math.PI * 2;
          const phi = Math.acos((cityRng() * 2 - 1) * 0.82);
          const nx = Math.sin(phi) * Math.cos(theta);
          const ny = Math.cos(phi);
          const nz = Math.sin(phi) * Math.sin(theta);
          const th = samplePlanetTerrain(nx, ny, nz, bp.seed, bp.biome);
          if (th > bestH) {
            bestH = th;
            bestX = nx;
            bestY = ny;
            bestZ = nz;
          }
          if (th >= 0.01) break;
        }
        hubDirs.push(new T.Vector3(bestX, bestY, bestZ).normalize());
      }

      const cityPts: number[] = [];
      const cityBrt: number[] = [];
      const dotsPerHub = 7;
      for (const hub of hubDirs) {
        for (let dIdx = 0; dIdx < dotsPerHub; dIdx++) {
          const spread = dIdx === 0 ? 0.02 : 0.06 + cityRng() * 0.22;
          cityDotDir
            .set(
              hub.x + (cityRng() - 0.5) * spread * 2,
              hub.y + (cityRng() - 0.5) * spread * 2,
              hub.z + (cityRng() - 0.5) * spread * 2,
            )
            .normalize();
          const hVal = samplePlanetTerrain(cityDotDir.x, cityDotDir.y, cityDotDir.z, bp.seed, bp.biome);
          const rad = bp.radius * (1 + Math.max(0.005, hVal) + 0.024);
          cityPts.push(cityDotDir.x * rad, cityDotDir.y * rad, cityDotDir.z * rad);
          cityBrt.push(dIdx === 0 ? 1.0 : 0.52 + cityRng() * 0.48);
        }
      }

      const cityGeo = new T.BufferGeometry();
      cityGeo.setAttribute('position', new T.BufferAttribute(new Float32Array(cityPts), 3));
      cityGeo.setAttribute('aBright', new T.BufferAttribute(new Float32Array(cityBrt), 1));
      const cityMat = new T.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        depthTest: true,
        blending: T.AdditiveBlending,
        uniforms: {
          uFactionColor: { value: new T.Color(0x38bdf8) },
          uKeyDir: { value: KEY_LIGHT_DIR },
          uScale: this.cityScaleUniform,
          uMap: { value: this.glowTex },
        },
        vertexShader: `
          attribute float aBright;
          uniform vec3 uKeyDir;
          uniform float uScale;
          varying float vVis;
          void main() {
            vec3 wNorm = normalize((modelMatrix * vec4(normalize(position), 0.0)).xyz);
            float ndl = dot(wNorm, uKeyDir);
            // Bright on the shadowed night hemisphere, gentle warm glimmer across twilight & day side
            float nightBias = mix(0.24, 1.0, smoothstep(0.32, -0.22, ndl));
            vVis = aBright * nightBias;
            vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
            gl_Position = projectionMatrix * mvPosition;
            gl_PointSize = clamp((1.35 + aBright * 0.85) * (uScale / max(1.0, -mvPosition.z)), 1.6, 5.2);
          }
        `,
        fragmentShader: `
          uniform vec3 uFactionColor;
          uniform sampler2D uMap;
          varying float vVis;
          void main() {
            vec4 tex = texture2D(uMap, gl_PointCoord);
            if (tex.a < 0.05) discard;
            vec3 warmCity = mix(vec3(1.0, 0.92, 0.72), uFactionColor, 0.62);
            gl_FragColor = vec4(warmCity * 1.18, tex.a * vVis * 0.92);
          }
        `,
      });
      const cityPoints = new T.Points(cityGeo, cityMat);
      cityGroup.add(cityPoints);
      vis.body.add(cityGroup);

      this.planetExtras.push({
        cloudMesh,
        cloudSpeed,
        cityGroup,
        cityMat,
        lastCityFaction: -1,
      });

      this.planetVisuals.push(vis);
      this.planetLivePos.push(new T.Vector3(bp.x, bp.y, bp.z));
      this.hitMeshes.push(vis.hitSphere);
      this.scene.add(vis.root);
    }
  }

  private buildPools(): void {
    this.ships = new T.InstancedMesh(
      buildShipGeometry(),
      new T.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.58,
        metalness: 0.42,
        envMapIntensity: 0.36,
        flatShading: true,
      }),
      520,
    );
    this.ships.frustumCulled = false;
    this.ships.count = 0;
    this.ships.setColorAt(0, col.setHex(0xffffff));
    this.scene.add(this.ships);

    this.particles = new T.InstancedMesh(
      new T.OctahedronGeometry(0.45, 0),
      new T.MeshBasicMaterial({ toneMapped: false }),
      640,
    );
    this.particles.frustumCulled = false;
    this.particles.count = 0;
    this.particles.setColorAt(0, col.setHex(0xffffff));
    this.scene.add(this.particles);

    this.beams = new T.InstancedMesh(
      new T.CylinderGeometry(0.16, 0.16, 1, 5).translate(0, 0.5, 0),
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

    for (let i = 0; i < 12; i++) {
      const msVis = this.buildMothershipVis();
      msVis.group.visible = false;
      this.mothershipPool.push(msVis);
      this.scene.add(msVis.group);
    }

    // Pool up to 16 Deep-Space Defense Station starforts with shared static geometries
    const stGeos = {
      core: new T.CylinderGeometry(4.2, 4.8, 2.0, 6),
      capTop: new T.CylinderGeometry(2.8, 4.0, 0.9, 6),
      capBot: new T.CylinderGeometry(4.0, 2.4, 1.1, 6),
      spoke: new T.BoxGeometry(0.65, 0.72, 10.8),
      spireTop: new T.ConeGeometry(1.15, 5.6, 6),
      spireBot: new T.ConeGeometry(0.95, 3.8, 6).rotateX(Math.PI),
      collar: new T.TorusGeometry(2.2, 0.24, 8, 24).rotateX(Math.PI / 2),
      outerRing: new T.TorusGeometry(6.8, 0.48, 8, 24).rotateX(Math.PI / 2),
      conduitRing: new T.TorusGeometry(6.1, 0.14, 6, 24).rotateX(Math.PI / 2),
      turretBody: new T.BoxGeometry(1.45, 0.92, 1.75),
      barrel: new T.CylinderGeometry(0.14, 0.19, 2.4, 6).rotateX(Math.PI / 2),
      emitterTip: new T.SphereGeometry(0.24, 6, 6),
    };
    // Shared unit-radius galactic orbital path ring (scaled per active station to r = hypot(st.x, st.z))
    const orbitSegs = 96;
    const orbitPts = new Float32Array(orbitSegs * 3);
    for (let k = 0; k < orbitSegs; k++) {
      const ang = (k / orbitSegs) * Math.PI * 2;
      orbitPts[k * 3] = Math.cos(ang);
      orbitPts[k * 3 + 1] = 0;
      orbitPts[k * 3 + 2] = Math.sin(ang);
    }
    const stationOrbitGeo = new T.BufferGeometry();
    stationOrbitGeo.setAttribute('position', new T.BufferAttribute(orbitPts, 3));

    for (let i = 0; i < 16; i++) {
      const stVis = this.buildStationVis(stGeos, stationOrbitGeo);
      stVis.group.visible = false;
      stVis.orbitPath.visible = false;
      this.stationPool.push(stVis);
      this.scene.add(stVis.group);
      this.scene.add(stVis.orbitPath);
    }

    // Reusable pool of Deep-Space Defense Station deployment-range perimeters (135-unit radius on XZ plane)
    const rangeR = STATION_MAX_RANGE || 135;
    this.stationRangeRingGeo = new T.RingGeometry(Math.max(1, rangeR - 3), rangeR, 64).rotateX(-Math.PI / 2);
    const rangeSegs = 96;
    const rangePts = new Float32Array(rangeSegs * 3);
    for (let k = 0; k < rangeSegs; k++) {
      const ang = (k / rangeSegs) * Math.PI * 2;
      rangePts[k * 3] = Math.cos(ang) * rangeR;
      rangePts[k * 3 + 1] = 0.05;
      rangePts[k * 3 + 2] = Math.sin(ang) * rangeR;
    }
    this.stationRangeLineGeo = new T.BufferGeometry();
    this.stationRangeLineGeo.setAttribute('position', new T.BufferAttribute(rangePts, 3));

    this.stationRangeRingMat = new T.MeshBasicMaterial({
      color: 0x2dd4bf,
      transparent: true,
      opacity: 0.28,
      side: T.DoubleSide,
      blending: T.AdditiveBlending,
      depthWrite: false,
    });
    this.stationRangeLineMat = new T.LineDashedMaterial({
      color: 0x5eead4,
      dashSize: 7,
      gapSize: 4,
      transparent: true,
      opacity: 0.48,
      blending: T.AdditiveBlending,
      depthWrite: false,
    });

    this.stationRangeGroup.visible = false;
    this.scene.add(this.stationRangeGroup);
    const initialRangeCount = Math.max(24, this.planetVisuals.length);
    for (let i = 0; i < initialRangeCount; i++) {
      const ringGrp = this.createStationRangeRing();
      this.stationRangePool.push(ringGrp);
      this.stationRangeGroup.add(ringGrp);
    }
  }

  private createStationRangeRing(): T.Group {
    const grp = new T.Group();
    const band = new T.Mesh(this.stationRangeRingGeo, this.stationRangeRingMat);
    const outline = new T.LineLoop(this.stationRangeLineGeo, this.stationRangeLineMat);
    if (!this.stationRangeLineGeo.attributes.lineDistance) {
      outline.computeLineDistances();
    }
    grp.add(band, outline);
    grp.visible = false;
    return grp;
  }

  private buildStationVis(
    geos: {
      core: T.BufferGeometry;
      capTop: T.BufferGeometry;
      capBot: T.BufferGeometry;
      spoke: T.BufferGeometry;
      spireTop: T.BufferGeometry;
      spireBot: T.BufferGeometry;
      collar: T.BufferGeometry;
      outerRing: T.BufferGeometry;
      conduitRing: T.BufferGeometry;
      turretBody: T.BufferGeometry;
      barrel: T.BufferGeometry;
      emitterTip: T.BufferGeometry;
    },
    orbitUnitGeo: T.BufferGeometry,
  ): StationVis {
    const group = new T.Group();
    const coreGroup = new T.Group();
    const weaponRing = new T.Group();
    // Scale down the 3D Starfort chassis to realistic compact proportions next to planets & starships
    coreGroup.scale.setScalar(0.38);
    weaponRing.scale.setScalar(0.38);

    const hullMat = new T.MeshStandardMaterial({
      color: 0x334155,
      emissive: 0x0b1a2e,
      emissiveIntensity: 0.24,
      roughness: 0.60,
      metalness: 0.48,
      envMapIntensity: 0.36,
      flatShading: true,
    });
    const accentMat = new T.MeshBasicMaterial({
      color: 0x38bdf8,
      toneMapped: false,
    });

    // Armored hexagonal starfort core
    coreGroup.add(new T.Mesh(geos.core, hullMat));
    const capTop = new T.Mesh(geos.capTop, hullMat);
    capTop.position.y = 1.45;
    coreGroup.add(capTop);
    const capBot = new T.Mesh(geos.capBot, hullMat);
    capBot.position.y = -1.55;
    coreGroup.add(capBot);

    for (let s = 0; s < 3; s++) {
      const spoke = new T.Mesh(geos.spoke, hullMat);
      spoke.rotation.y = (s / 3) * Math.PI;
      coreGroup.add(spoke);
    }

    // Central glowing faction reactor spire
    const spireTop = new T.Mesh(geos.spireTop, accentMat);
    spireTop.position.y = 4.2;
    coreGroup.add(spireTop);
    const spireBot = new T.Mesh(geos.spireBot, accentMat);
    spireBot.position.y = -3.4;
    coreGroup.add(spireBot);
    const collar = new T.Mesh(geos.collar, accentMat);
    collar.position.y = 0.2;
    coreGroup.add(collar);

    // Slowly counter-rotating outer weapon ring with 4 twin laser turret emitters
    weaponRing.add(new T.Mesh(geos.outerRing, hullMat));
    weaponRing.add(new T.Mesh(geos.conduitRing, accentMat));

    const turretAngles = [0, Math.PI * 0.5, Math.PI, Math.PI * 1.5];
    for (const ang of turretAngles) {
      const tGrp = new T.Group();
      const cx = Math.cos(ang);
      const cz = Math.sin(ang);
      tGrp.position.set(cx * 6.8, 0.35, cz * 6.8);
      tGrp.lookAt(cx * 14, 0.35, cz * 14);
      tGrp.add(new T.Mesh(geos.turretBody, hullMat));
      for (const side of [-1, 1]) {
        const barrel = new T.Mesh(geos.barrel, hullMat);
        barrel.position.set(side * 0.38, 0.05, 1.35);
        tGrp.add(barrel);
        const tip = new T.Mesh(geos.emitterTip, accentMat);
        tip.position.set(side * 0.38, 0.05, 2.55);
        tGrp.add(tip);
      }
      weaponRing.add(tGrp);
    }

    // Translucent Interception Perimeter Ring on the galactic plane
    const defaultRadius = 46;
    const perimeterMat = new T.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.22,
      side: T.DoubleSide,
      blending: T.AdditiveBlending,
      depthWrite: false,
    });
    const perimeterRing = new T.Mesh(
      new T.RingGeometry(defaultRadius - 0.8, defaultRadius, 48).rotateX(-Math.PI / 2),
      perimeterMat,
    );

    // Faint galactic orbital path ring around the Supermassive Core Black Hole (0, 0, 0)
    const orbitPathMat = new T.LineBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.14,
      depthWrite: false,
    });
    const orbitPath = new T.LineLoop(orbitUnitGeo, orbitPathMat);
    orbitPath.frustumCulled = false;

    group.add(coreGroup, weaponRing, perimeterRing);
    return {
      group,
      coreGroup,
      weaponRing,
      hullMat,
      accentMat,
      perimeterRing,
      perimeterMat,
      perimeterRadius: defaultRadius,
      orbitPath,
      orbitPathMat,
      isBuilding: false,
      turretAngles,
    };
  }

  private buildMothershipVis(): MothershipVis {
    const group = new T.Group();
    const hullMat = new T.MeshStandardMaterial({
      color: 0x38bdf8,
      emissive: 0x0b1a2e,
      emissiveIntensity: 0.26,
      roughness: 0.58,
      metalness: 0.48,
      envMapIntensity: 0.38,
      flatShading: true,
    });
    const thrusterMat = new T.MeshBasicMaterial({ color: 0x7dd3fc, toneMapped: false });
    const beaconMat = new T.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.82,
      depthWrite: false,
      toneMapped: false,
    });

    // Sleek capital cruiser fuselage pointing +Z
    const prowGeo = new T.ConeGeometry(2.0, 11.5, 6);
    prowGeo.rotateX(Math.PI / 2);
    const prow = new T.Mesh(prowGeo, hullMat);
    prow.position.z = 2.0;
    group.add(prow);

    const stern = new T.Mesh(new T.BoxGeometry(3.4, 1.45, 4.4), hullMat);
    stern.position.z = -3.2;
    group.add(stern);

    const bridge = new T.Mesh(new T.BoxGeometry(0.9, 1.65, 3.4), hullMat);
    bridge.position.set(0, 1.25, -1.6);
    group.add(bridge);

    // Twin engine nacelles + glowing thruster cores
    const nacGeo = new T.CylinderGeometry(0.6, 0.8, 5.2, 8);
    nacGeo.rotateX(Math.PI / 2);
    const glowGeo = new T.ConeGeometry(0.62, 2.2, 8);
    glowGeo.rotateX(-Math.PI / 2);
    for (const side of [-1, 1]) {
      const nac = new T.Mesh(nacGeo, hullMat);
      nac.position.set(side * 2.85, 0.05, -3.1);
      group.add(nac);

      const glow = new T.Mesh(glowGeo, thrusterMat);
      glow.position.set(side * 2.85, 0.05, -6.4);
      group.add(glow);
    }

    // Faction-colored beacon ring
    const beaconRing = new T.Mesh(new T.TorusGeometry(6.6, 0.24, 8, 36), beaconMat);
    beaconRing.rotation.x = Math.PI / 2;
    group.add(beaconRing);

    return { group, hullMat, beaconRing, beaconMat, thrusterMat };
  }

  private makeBridgeHullTex(): T.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = c.height = 256;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#1b2638';
    ctx.fillRect(0, 0, 256, 256);

    // Subtle brushed titanium horizontal micro-grain
    for (let y = 0; y < 256; y += 2) {
      const lum = ((y * 37) % 13) - 6;
      ctx.fillStyle = lum >= 0 ? `rgba(148,184,225,${0.02 + lum * 0.004})` : `rgba(5,10,20,${0.04 - lum * 0.005})`;
      ctx.fillRect(0, y, 256, 1);
    }

    // Armored titanium hull plate seams & bevel highlights
    ctx.strokeStyle = '#09101d';
    ctx.lineWidth = 3;
    ctx.strokeRect(2, 2, 252, 252);
    ctx.beginPath();
    ctx.moveTo(0, 128);
    ctx.lineTo(256, 128);
    ctx.moveTo(128, 0);
    ctx.lineTo(128, 128);
    ctx.moveTo(64, 128);
    ctx.lineTo(64, 256);
    ctx.moveTo(192, 128);
    ctx.lineTo(192, 256);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(130, 178, 228, 0.22)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(4, 5);
    ctx.lineTo(252, 5);
    ctx.moveTo(4, 131);
    ctx.lineTo(252, 131);
    ctx.stroke();

    // Subtle recessed corner rivets
    ctx.fillStyle = '#0d1626';
    const rivets: [number, number][] = [
      [12, 12], [116, 12], [140, 12], [244, 12],
      [12, 116], [116, 116], [140, 116], [244, 116],
      [12, 140], [52, 140], [76, 140], [180, 140], [204, 140], [244, 140],
      [12, 244], [52, 244], [76, 244], [180, 244], [204, 244], [244, 244],
    ];
    for (const [rx, ry] of rivets) {
      ctx.beginPath();
      ctx.arc(rx, ry, 2.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(148, 197, 255, 0.25)';
      ctx.fillRect(rx - 1, ry - 2, 2, 1);
      ctx.fillStyle = '#0d1626';
    }

    const tex = new T.CanvasTexture(c);
    tex.wrapS = tex.wrapT = T.RepeatWrapping;
    tex.colorSpace = T.SRGBColorSpace;
    tex.anisotropy = 4;
    return tex;
  }

  private makeBridgeFloorTex(): T.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = c.height = 256;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#182438';
    ctx.fillRect(0, 0, 256, 256);

    // Metallic deck grating ribs
    ctx.fillStyle = '#273854';
    for (let y = 8; y < 256; y += 16) {
      for (let x = 8; x < 256; x += 32) {
        const off = ((y / 16) | 0) % 2 === 0 ? 0 : 16;
        ctx.fillRect((x + off) % 256, y, 18, 5);
      }
    }

    // Heavy deck plate joints
    ctx.strokeStyle = '#070d18';
    ctx.lineWidth = 4;
    ctx.strokeRect(2, 2, 252, 252);
    ctx.beginPath();
    ctx.moveTo(0, 128);
    ctx.lineTo(256, 128);
    ctx.moveTo(128, 0);
    ctx.lineTo(128, 256);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(96, 165, 250, 0.2)';
    ctx.lineWidth = 1;
    ctx.strokeRect(6, 6, 116, 116);
    ctx.strokeRect(134, 6, 116, 116);
    ctx.strokeRect(6, 134, 116, 116);
    ctx.strokeRect(134, 134, 116, 116);

    const tex = new T.CanvasTexture(c);
    tex.wrapS = tex.wrapT = T.RepeatWrapping;
    tex.colorSpace = T.SRGBColorSpace;
    tex.anisotropy = 4;
    return tex;
  }

  private makeBridgeCentralDisplayTex(): T.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 512;
    c.height = 256;
    const ctx = c.getContext('2d')!;

    // Deep high-contrast holographic obsidian glass backdrop
    const bg = ctx.createLinearGradient(0, 0, 0, 256);
    bg.addColorStop(0, '#020b16');
    bg.addColorStop(0.5, '#051629');
    bg.addColorStop(1, '#020a14');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, 512, 256);

    // High-contrast vector star-chart coordinate gridlines across full console screen
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.14)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = 24; x < 504; x += 24) {
      ctx.moveTo(x + 0.5, 10);
      ctx.lineTo(x + 0.5, 246);
    }
    for (let y = 24; y < 248; y += 24) {
      ctx.moveTo(10, y + 0.5);
      ctx.lineTo(502, y + 0.5);
    }
    ctx.stroke();

    // Subtle crisp CRT scanlines
    ctx.fillStyle = 'rgba(125, 211, 252, 0.045)';
    for (let y = 0; y < 256; y += 4) ctx.fillRect(0, y, 512, 1);

    // Outer tactical bezel frame, corner reticles & section dividers
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 2.5;
    ctx.strokeRect(6, 6, 500, 244);
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.52)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(186, 12);
    ctx.lineTo(186, 244);
    ctx.moveTo(334, 12);
    ctx.lineTo(334, 244);
    ctx.stroke();

    // Header underline bars
    ctx.fillStyle = 'rgba(56, 189, 248, 0.16)';
    ctx.fillRect(10, 10, 172, 24);
    ctx.fillRect(190, 10, 140, 24);
    ctx.fillRect(338, 10, 164, 24);

    // --- LEFT SECTION: NAV VECTOR & STAR-CHART RADAR (center 96, 134, radius 66) ---
    ctx.fillStyle = '#e0f2fe';
    ctx.font = 'bold 12px monospace';
    ctx.fillText('NAV VECTOR', 18, 26);
    ctx.fillStyle = '#fbbf24';
    ctx.fillText('LIVE', 144, 26);

    const rcx = 96;
    const rcy = 134;
    const rMax = 66;
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.48)';
    ctx.lineWidth = 1.3;
    for (const frac of [0.33, 0.66, 1.0]) {
      ctx.beginPath();
      ctx.arc(rcx, rcy, rMax * frac, 0, Math.PI * 2);
      ctx.stroke();
    }
    // Azimuthal bearing ticks every 30 deg
    ctx.strokeStyle = 'rgba(125, 211, 252, 0.55)';
    ctx.lineWidth = 1.2;
    for (let deg = 0; deg < 360; deg += 30) {
      const rad = (deg * Math.PI) / 180;
      const rIn = deg % 90 === 0 ? rMax - 8 : rMax - 4;
      ctx.beginPath();
      ctx.moveTo(rcx + Math.cos(rad) * rIn, rcy + Math.sin(rad) * rIn);
      ctx.lineTo(rcx + Math.cos(rad) * (rMax + 3), rcy + Math.sin(rad) * (rMax + 3));
      ctx.stroke();
    }
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.42)';
    ctx.beginPath();
    ctx.moveTo(rcx - rMax - 6, rcy);
    ctx.lineTo(rcx + rMax + 6, rcy);
    ctx.moveTo(rcx, rcy - rMax - 6);
    ctx.lineTo(rcx, rcy + rMax + 6);
    ctx.stroke();

    // Plotted active navigation trajectory vector line + target lock diamond
    ctx.strokeStyle = '#34d399';
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.moveTo(rcx, rcy);
    ctx.lineTo(rcx + 26, rcy - 24);
    ctx.lineTo(rcx + 42, rcy - 44);
    ctx.stroke();
    ctx.strokeStyle = '#fbbf24';
    ctx.lineWidth = 1.6;
    ctx.strokeRect(rcx + 21, rcy - 29, 10, 10);

    // High-contrast radar blips (planets, core, fleets)
    const blips: [number, number, string, number][] = [
      [0, 0, '#ffffff', 3.4],
      [26, -24, '#38bdf8', 3.6],
      [-34, -18, '#38bdf8', 3.1],
      [42, 16, '#fbbf24', 3.5],
      [-22, 36, '#34d399', 3.0],
      [14, -48, '#fb7185', 3.2],
      [-46, 12, '#7dd3fc', 2.6],
    ];
    for (const [bx, by, bcol, br] of blips) {
      ctx.fillStyle = bcol;
      ctx.beginPath();
      ctx.arc(rcx + bx, rcy + by, br, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = '#bae6fd';
    ctx.font = 'bold 10px monospace';
    ctx.fillText('RNG 420 LY  HDG 042', 18, 236);

    // --- CENTER SECTION: WARP CORE 98% & SOROBAN SYNC ---
    ctx.fillStyle = '#e0f2fe';
    ctx.font = 'bold 12px monospace';
    ctx.fillText('WARP CORE 98%', 198, 26);

    // Circular warp flux ring
    const wcx = 260;
    const wcy = 92;
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.28)';
    ctx.lineWidth = 8;
    ctx.beginPath();
    ctx.arc(wcx, wcy, 36, 0, Math.PI * 2);
    ctx.stroke();

    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.arc(wcx, wcy, 36, -Math.PI * 0.72, Math.PI * 0.94);
    ctx.stroke();

    ctx.strokeStyle = '#fbbf24';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(wcx, wcy, 27, -Math.PI * 0.48, Math.PI * 0.62);
    ctx.stroke();

    ctx.fillStyle = '#f0f9ff';
    ctx.font = 'bold 15px monospace';
    ctx.textAlign = 'center';
    ctx.fillText('98%', wcx, wcy + 5);
    ctx.textAlign = 'left';

    // Plasma drive harmonic waveform over crisp vector baseline
    ctx.strokeStyle = 'rgba(125, 211, 252, 0.32)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(196, 160);
    ctx.lineTo(326, 160);
    ctx.stroke();

    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    for (let x = 196; x <= 326; x += 3) {
      const t = (x - 196) / 130;
      const y = 160 + Math.sin(t * Math.PI * 4) * 14 * Math.sin(t * Math.PI);
      if (x === 196) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
    ctx.strokeStyle = '#fbbf24';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    for (let x = 196; x <= 326; x += 3) {
      const t = (x - 196) / 130;
      const y = 160 + Math.cos(t * Math.PI * 6) * 9 * Math.sin(t * Math.PI);
      if (x === 196) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    // SOROBAN SYNC badge & ledger finality bars
    ctx.fillStyle = 'rgba(52, 211, 153, 0.16)';
    ctx.fillRect(196, 192, 130, 18);
    ctx.strokeStyle = '#34d399';
    ctx.lineWidth = 1.2;
    ctx.strokeRect(196, 192, 130, 18);
    ctx.fillStyle = '#6ee7b7';
    ctx.font = 'bold 11px monospace';
    ctx.fillText('SOROBAN SYNC', 216, 205);
    ctx.fillStyle = '#34d399';
    ctx.beginPath();
    ctx.arc(206, 201, 3.5, 0, Math.PI * 2);
    ctx.fill();

    for (let i = 0; i < 10; i++) {
      ctx.fillStyle = i < 8 ? '#38bdf8' : '#fbbf24';
      ctx.fillRect(198 + i * 12.6, 220, 9.5, 13);
    }

    // --- RIGHT SECTION: SHIELD MATRIX & HULL INTEGRITY ---
    ctx.fillStyle = '#e0f2fe';
    ctx.font = 'bold 12px monospace';
    ctx.fillText('SHIELD MATRIX', 350, 26);

    // Top-down wireframe cruiser silhouette + double cyan deflector arcs
    const scx = 420;
    const scy = 104;
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.85)';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.ellipse(scx, scy, 44, 54, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(52, 211, 153, 0.48)';
    ctx.lineWidth = 1.4;
    ctx.setLineDash([6, 4]);
    ctx.beginPath();
    ctx.ellipse(scx, scy, 50, 60, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.strokeStyle = '#f0f9ff';
    ctx.fillStyle = 'rgba(56, 189, 248, 0.24)';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(scx, scy - 40);
    ctx.lineTo(scx + 14, scy - 4);
    ctx.lineTo(scx + 30, scy + 22);
    ctx.lineTo(scx + 12, scy + 26);
    ctx.lineTo(scx + 10, scy + 38);
    ctx.lineTo(scx - 10, scy + 38);
    ctx.lineTo(scx - 12, scy + 26);
    ctx.lineTo(scx - 30, scy + 22);
    ctx.lineTo(scx - 14, scy - 4);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Hull & Shield segmented bars
    ctx.fillStyle = '#6ee7b7';
    ctx.font = 'bold 11px monospace';
    ctx.fillText('HULL 100%', 348, 184);
    for (let i = 0; i < 12; i++) {
      ctx.fillStyle = '#34d399';
      ctx.fillRect(348 + i * 12, 190, 9.5, 10);
    }
    ctx.fillStyle = '#7dd3fc';
    ctx.fillText('SHLD 100%', 348, 218);
    for (let i = 0; i < 12; i++) {
      ctx.fillStyle = '#38bdf8';
      ctx.fillRect(348 + i * 12, 224, 9.5, 10);
    }

    const tex = new T.CanvasTexture(c);
    tex.colorSpace = T.SRGBColorSpace;
    tex.anisotropy = 4;
    return tex;
  }

  private makeBridgeSideDisplayTex(mode: 'throttle' | 'shields'): T.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 256;
    const ctx = c.getContext('2d')!;

    ctx.fillStyle = '#030d1a';
    ctx.fillRect(0, 0, 256, 256);

    // High-contrast vector star-chart gridlines
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.14)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let p = 24; p < 248; p += 24) {
      ctx.moveTo(p + 0.5, 10);
      ctx.lineTo(p + 0.5, 246);
      ctx.moveTo(10, p + 0.5);
      ctx.lineTo(246, p + 0.5);
    }
    ctx.stroke();

    ctx.fillStyle = 'rgba(125, 211, 252, 0.04)';
    for (let y = 0; y < 256; y += 4) ctx.fillRect(0, y, 256, 1);

    ctx.strokeStyle = mode === 'throttle' ? '#fbbf24' : '#38bdf8';
    ctx.lineWidth = 3;
    ctx.strokeRect(8, 8, 240, 240);

    // Header band
    ctx.fillStyle = mode === 'throttle' ? 'rgba(245, 158, 11, 0.16)' : 'rgba(56, 189, 248, 0.16)';
    ctx.fillRect(12, 12, 232, 28);

    if (mode === 'throttle') {
      ctx.fillStyle = '#fde68a';
      ctx.font = 'bold 14px monospace';
      ctx.fillText('NAV VECTOR // DRIVE', 20, 31);

      // 6 segmented vertical thrust & reactor output bars
      const levels = [9, 10, 8, 10, 9, 8];
      for (let colIdx = 0; colIdx < 6; colIdx++) {
        const bx = 26 + colIdx * 35;
        for (let seg = 0; seg < 10; seg++) {
          const by = 168 - seg * 12;
          const lit = seg < levels[colIdx];
          ctx.fillStyle = !lit
            ? 'rgba(56, 189, 248, 0.15)'
            : seg >= 8
              ? '#fbbf24'
              : '#38bdf8';
          ctx.fillRect(bx, by, 24, 8);
        }
      }
      ctx.fillStyle = '#e0f2fe';
      ctx.font = 'bold 13px monospace';
      ctx.fillText('WARP CORE 98%  OK', 22, 206);
      ctx.fillStyle = '#6ee7b7';
      ctx.font = 'bold 12px monospace';
      ctx.fillText('SOROBAN SYNC // LOCKED', 22, 230);
    } else {
      ctx.fillStyle = '#e0f2fe';
      ctx.font = 'bold 14px monospace';
      ctx.fillText('SHIELD MATRIX', 20, 31);

      // Quadrant shield emitter arc ring + inner hex vector guide
      const cx = 128;
      const cy = 112;
      ctx.strokeStyle = 'rgba(125, 211, 252, 0.32)';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      for (let k = 0; k <= 6; k++) {
        const a = (k / 6) * Math.PI * 2 - Math.PI / 6;
        const hx = cx + Math.cos(a) * 34;
        const hy = cy + Math.sin(a) * 34;
        if (k === 0) ctx.moveTo(hx, hy);
        else ctx.lineTo(hx, hy);
      }
      ctx.stroke();

      const quads = [
        [-Math.PI * 0.72, -Math.PI * 0.28, '#38bdf8'],
        [-Math.PI * 0.22, Math.PI * 0.22, '#34d399'],
        [Math.PI * 0.28, Math.PI * 0.72, '#38bdf8'],
        [Math.PI * 0.78, Math.PI * 1.22, '#fbbf24'],
      ] as const;
      for (const [a0, a1, colHex] of quads) {
        ctx.strokeStyle = colHex;
        ctx.lineWidth = 10;
        ctx.beginPath();
        ctx.arc(cx, cy, 48, a0, a1);
        ctx.stroke();
      }
      ctx.fillStyle = '#f0f9ff';
      ctx.font = 'bold 13px monospace';
      ctx.textAlign = 'center';
      ctx.fillText('MATRIX', cx, cy + 4);
      ctx.textAlign = 'left';

      // Soroban sync + Weapons capacitor bars
      ctx.fillStyle = '#6ee7b7';
      ctx.font = 'bold 11px monospace';
      ctx.fillText('SOROBAN SYNC // ARMED', 22, 196);
      for (let i = 0; i < 12; i++) {
        ctx.fillStyle = i < 10 ? (i < 7 ? '#38bdf8' : '#fbbf24') : 'rgba(56,189,248,0.18)';
        ctx.fillRect(24 + i * 17, 208, 13, 18);
      }
    }

    const tex = new T.CanvasTexture(c);
    tex.colorSpace = T.SRGBColorSpace;
    tex.anisotropy = 4;
    return tex;
  }

  private buildShipBridge(): void {
    this.shipBridgeGroup = new T.Group();
    this.shipBridgeGroup.visible = false;

    const hullTex = this.makeBridgeHullTex();
    const floorTex = this.makeBridgeFloorTex();
    const centralDisplayTex = this.makeBridgeCentralDisplayTex();
    const leftThrottleTex = this.makeBridgeSideDisplayTex('throttle');
    const rightShieldTex = this.makeBridgeSideDisplayTex('shields');

    const hullPlateMat = new T.MeshStandardMaterial({
      map: hullTex,
      color: 0x4b607e,
      emissive: 0x162338,
      emissiveMap: hullTex,
      emissiveIntensity: 0.38,
      roughness: 0.64,
      metalness: 0.42,
      envMapIntensity: 0.34,
    });
    const floorDeckMat = new T.MeshStandardMaterial({
      map: floorTex,
      color: 0x3c4f6b,
      emissive: 0x121e31,
      emissiveMap: floorTex,
      emissiveIntensity: 0.38,
      roughness: 0.72,
      metalness: 0.36,
      envMapIntensity: 0.32,
    });
    const ribFrameMat = new T.MeshStandardMaterial({
      color: 0x2f405c,
      emissive: 0x111e33,
      emissiveIntensity: 0.34,
      roughness: 0.60,
      metalness: 0.48,
      envMapIntensity: 0.36,
      flatShading: true,
    });
    const consoleTrimMat = new T.MeshStandardMaterial({
      color: 0x4e6686,
      emissive: 0x19283f,
      emissiveIntensity: 0.32,
      roughness: 0.58,
      metalness: 0.46,
      envMapIntensity: 0.38,
      flatShading: true,
    });
    const bowMat = new T.MeshStandardMaterial({
      color: 0x2e4058,
      emissive: 0x0b182c,
      emissiveIntensity: 0.28,
      roughness: 0.62,
      metalness: 0.50,
      envMapIntensity: 0.40,
      flatShading: true,
    });
    this.bridgeHoloTrimMat = new T.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.57,
      depthWrite: false,
      toneMapped: false,
    });
    this.bridgeAmberTrimMat = new T.MeshBasicMaterial({
      color: 0xf59e0b,
      transparent: true,
      opacity: 0.57,
      depthWrite: false,
      toneMapped: false,
    });
    const holoGlassMat = new T.MeshBasicMaterial({
      color: 0x7dd3fc,
      transparent: true,
      opacity: 0.08,
      blending: T.AdditiveBlending,
      depthWrite: false,
      side: T.DoubleSide,
      toneMapped: false,
    });
    this.bridgeBeaconMat = new T.MeshBasicMaterial({
      color: 0x38bdf8,
      toneMapped: false,
    });

    // Dedicated local cockpit interior lighting calmed ~55% so satin titanium bevels read crisply without glare
    const consoleBounceLight = new T.PointLight(0x7dd3fc, 1.04, 4.6, 1.4);
    consoleBounceLight.position.set(0, -0.15, -0.82);
    this.shipBridgeGroup.add(consoleBounceLight);

    const cabinFillLight = new T.PointLight(0xffb86b, 0.60, 4.6, 1.4);
    cabinFillLight.position.set(0, 0.56, 0.55);
    this.shipBridgeGroup.add(cabinFillLight);

    // Geometry buckets merged per material for minimal draw calls and zero memory leaks
    const hullGeos: T.BufferGeometry[] = [];
    const floorGeos: T.BufferGeometry[] = [];
    const ribGeos: T.BufferGeometry[] = [];
    const trimGeos: T.BufferGeometry[] = [];
    const cyanGeos: T.BufferGeometry[] = [];
    const amberGeos: T.BufferGeometry[] = [];

    const tmpEuler = new T.Euler(0, 0, 0, 'YXZ');
    const tmpMat = new T.Matrix4();
    const scaleUv = (g: T.BufferGeometry, su: number, sv: number): void => {
      const uv = g.attributes.uv as T.BufferAttribute | undefined;
      if (!uv) return;
      for (let i = 0; i < uv.count; i++) {
        uv.setXY(i, uv.getX(i) * su, uv.getY(i) * sv);
      }
    };
    const addBox = (
      bucket: T.BufferGeometry[],
      w: number,
      h: number,
      d: number,
      px: number,
      py: number,
      pz: number,
      rx = 0,
      ry = 0,
      rz = 0,
      uvDensity = 0,
    ) => {
      const g = new T.BoxGeometry(w, h, d);
      if (uvDensity > 0) scaleUv(g, Math.max(w, d) * uvDensity, Math.max(h, d) * uvDensity);
      tmpEuler.set(rx, ry, rz, 'YXZ');
      tmpMat.makeRotationFromEuler(tmpEuler);
      tmpMat.setPosition(px, py, pz);
      g.applyMatrix4(tmpMat);
      bucket.push(g);
    };
    const addTube = (bucket: T.BufferGeometry[], pts: [number, number, number][], radius: number, tubularSegs = 12) => {
      const curve = new T.CatmullRomCurve3(pts.map(([x, y, z]) => new T.Vector3(x, y, z)));
      bucket.push(new T.TubeGeometry(curve, tubularSegs, radius, 6, false));
    };

    // =========================================================================
    // 1. SOLID METALLIC BRIDGE FLOOR DECK (y = -0.92, x: ±1.48, z: -1.96..+1.44)
    // =========================================================================
    addBox(floorGeos, 2.96, 0.08, 3.4, 0, -0.96, -0.26, 0, 0, 0, 1.35);
    // Raised center walkway spine plate & angled commander footrest wedges
    addBox(ribGeos, 0.72, 0.025, 2.25, 0, -0.908, 0.16);
    for (const side of [-1, 1]) {
      addBox(trimGeos, 0.24, 0.05, 0.22, side * 0.22, -0.875, -1.04, 0.42, 0, 0);
      // Recessed glowing cyan floor guide rails
      addBox(cyanGeos, 0.014, 0.008, 2.25, side * 0.44, -0.914, 0.16);
    }

    // =========================================================================
    // 2. SOLID ARMORED SIDE WALLS & FRAMED SIDE OBSERVATION WINDOWS (x = ±1.35)
    // =========================================================================
    for (const side of [-1, 1]) {
      // Lower solid dark-titanium side hull bulkhead (runs full length z = -1.94..+1.44)
      addBox(hullGeos, 0.08, 0.56, 3.38, side * 1.39, -0.68, -0.25, 0, 0, 0, 0.9);
      // Upper solid dark-titanium side hull cantrail (runs full length z = -1.74..+1.44)
      addBox(hullGeos, 0.08, 0.42, 3.18, side * 1.39, 0.76, -0.15, 0, 0, 0, 0.9);
      // Rear full-height solid side hull wall behind aft side window (z = +0.18..+1.44)
      addBox(hullGeos, 0.08, 1.94, 1.26, side * 1.39, 0.0, 0.81, 0, 0, 0, 0.9);

      // Angled inner lower side armor skirt & armrest console ledge (z = -0.82..+1.32)
      addBox(ribGeos, 0.24, 0.46, 2.14, side * 1.26, -0.7, 0.25);
      addBox(trimGeos, 0.22, 0.04, 2.08, side * 1.24, -0.465, 0.25, 0, 0, side * 0.12);
      // Side armrest status conduits (cyan + amber telemetry pips)
      addBox(cyanGeos, 0.012, 0.012, 1.65, side * 1.15, -0.455, 0.05);
      addBox(amberGeos, 0.014, 0.012, 0.26, side * 1.15, -0.455, -0.58);
      addBox(amberGeos, 0.014, 0.012, 0.22, side * 1.15, -0.455, 0.68);

      // Heavy Front Corner A-Pillar (completely seals corner between front viewport & side window)
      addBox(ribGeos, 0.18, 1.48, 0.26, side * 1.33, 0.21, -1.73);
      // Sculpted inner raked A-pillar strut & glowing cyan edge conduit
      addTube(
        ribGeos,
        [
          [side * 1.28, -0.54, -1.68],
          [side * 1.27, 0.08, -1.66],
          [side * 1.24, 0.56, -1.64],
          [side * 1.15, 0.9, -1.61],
        ],
        0.046,
      );
      addTube(
        cyanGeos,
        [
          [side * 1.23, -0.48, -1.65],
          [side * 1.22, 0.08, -1.63],
          [side * 1.19, 0.54, -1.61],
          [side * 1.12, 0.86, -1.59],
        ],
        0.008,
      );

      // Mid Side Observation Window B-Pillar (z = -0.74) & Rear C-Pillar (z = +0.20)
      addBox(ribGeos, 0.14, 1.9, 0.14, side * 1.33, 0.0, -0.74);
      addBox(cyanGeos, 0.014, 0.94, 0.016, side * 1.255, 0.06, -0.74);
      addBox(amberGeos, 0.014, 0.14, 0.018, side * 1.255, -0.34, -0.74);

      addBox(ribGeos, 0.14, 1.9, 0.15, side * 1.33, 0.0, 0.2);
      addBox(cyanGeos, 0.014, 0.94, 0.016, side * 1.255, 0.06, 0.2);

      // Side observation window horizontal sill & header trim frames + octagonal corner chamfers
      addBox(trimGeos, 0.12, 0.055, 1.88, side * 1.32, -0.425, -0.72);
      addBox(trimGeos, 0.12, 0.055, 1.88, side * 1.32, 0.565, -0.72);
      addBox(cyanGeos, 0.01, 0.01, 1.82, side * 1.26, 0.545, -0.72);
      // Angled corner chamfers on both side window bays for iconic starship viewport geometry
      for (const [cz, rotX] of [
        [-1.53, 0.72],
        [-0.86, -0.72],
        [-0.62, 0.72],
        [0.08, -0.72],
      ] as [number, number][]) {
        addBox(ribGeos, 0.11, 0.055, 0.24, side * 1.32, 0.5, cz, rotX, 0, 0);
      }

      // Vertical structural ribs along solid rear side bulkheads (z = +0.62, +1.02)
      for (const rz of [0.62, 1.02]) {
        addBox(ribGeos, 0.1, 1.88, 0.09, side * 1.32, 0.0, rz);
        addBox(amberGeos, 0.012, 0.28, 0.016, side * 1.265, 0.12, rz);
      }
    }

    // =========================================================================
    // 3. SOLID OVERHEAD CEILING HULL & SKYLIGHT RIBS (y = +0.88..+1.08)
    // =========================================================================
    // Solid overhead armored ceiling crown behind the forward skylight (z = -0.74..+1.44)
    addBox(hullGeos, 1.8, 0.08, 2.18, 0, 1.05, 0.35, 0, 0, 0, 0.9);
    // Left & right sloped ceiling shoulder plates (z = -1.74..+1.44, seamlessly sealing skylight sides & roof eaves)
    for (const side of [-1, 1]) {
      addBox(hullGeos, 0.68, 0.08, 3.18, side * 1.12, 0.96, -0.15, 0, 0, -side * 0.285, 0.9);
      // Longitudinal skylight side frame beams
      addBox(ribGeos, 0.08, 0.08, 1.02, side * 0.82, 0.99, -1.17);
      addBox(cyanGeos, 0.012, 0.012, 0.92, side * 0.78, 0.96, -1.17);
    }

    // Solid Front Upper Windshield Brow Header (seals front top edge above panoramic viewport)
    addBox(hullGeos, 2.94, 0.18, 0.22, 0, 0.99, -1.68, 0, 0, 0, 0.9);
    addTube(
      ribGeos,
      [
        [-1.24, 0.86, -1.62],
        [-0.62, 0.92, -1.65],
        [0, 0.945, -1.66],
        [0.62, 0.92, -1.65],
        [1.24, 0.86, -1.62],
      ],
      0.044,
    );
    addTube(
      cyanGeos,
      [
        [-0.78, 0.895, -1.63],
        [0, 0.915, -1.64],
        [0.78, 0.895, -1.63],
      ],
      0.008,
    );

    // Slim transverse skylight structural rib (splits forward skylight cleanly)
    addBox(ribGeos, 1.72, 0.045, 0.055, 0, 1.01, -1.16);
    addBox(cyanGeos, 0.96, 0.008, 0.01, 0, 0.985, -1.16);

    // Transverse structural ceiling arch ribs across the solid overhead canopy (z = -0.72..+0.96)
    for (const rz of [-0.72, -0.16, 0.4, 0.96]) {
      addBox(ribGeos, 1.74, 0.085, 0.095, 0, 0.98, rz);
      for (const side of [-1, 1]) {
        addBox(ribGeos, 0.56, 0.085, 0.095, side * 1.09, 0.9, rz, 0, 0, -side * 0.285);
      }
    }
    // Overhead bridge status light strips & forward ceiling instrumentation pod (z = -0.72)
    addBox(trimGeos, 0.72, 0.06, 0.14, 0, 0.945, -0.72, 0.2, 0, 0);
    addBox(cyanGeos, 0.46, 0.012, 0.012, 0, 0.925, -0.78);
    for (const ax of [-0.28, -0.22, 0.22, 0.28]) {
      addBox(amberGeos, 0.032, 0.012, 0.012, ax, 0.925, -0.78);
    }
    // Subtle recessed ceiling strip lights along the overhead canopy spine
    for (const side of [-1, 1]) {
      addBox(cyanGeos, 0.014, 0.01, 1.85, side * 0.42, 1.005, 0.26);
    }
    addBox(amberGeos, 0.36, 0.01, 0.014, 0, 0.935, -0.16);
    addBox(cyanGeos, 0.44, 0.01, 0.014, 0, 0.935, 0.4);

    // =========================================================================
    // 4. REAR ARMORED BULKHEAD WALL & AIRLOCK/REACTOR STATUS BAR (z = +1.35)
    // =========================================================================
    addBox(hullGeos, 2.96, 2.12, 0.1, 0, 0.06, 1.4, 0, 0, 0, 0.85);
    // Flanking rear structural bulkhead columns
    for (const side of [-1, 1]) {
      addBox(ribGeos, 0.14, 1.98, 0.1, side * 0.82, 0.04, 1.32);
      addBox(cyanGeos, 0.014, 1.4, 0.014, side * 0.82, 0.0, 1.265);
    }
    // Central recessed bridge airlock blast door frame & center seam
    addBox(trimGeos, 0.96, 1.62, 0.05, 0, -0.11, 1.34);
    addBox(ribGeos, 0.025, 1.56, 0.065, 0, -0.11, 1.325);
    addBox(ribGeos, 1.08, 0.1, 0.09, 0, 0.72, 1.32);
    for (const side of [-1, 1]) {
      addBox(ribGeos, 0.09, 1.66, 0.09, side * 0.51, -0.1, 1.32);
    }
    // Glowing bridge airlock / reactor status bar above the rear blast door
    addBox(amberGeos, 0.64, 0.028, 0.016, 0, 0.725, 1.27);
    addBox(cyanGeos, 0.36, 0.014, 0.016, 0, 0.775, 1.27);
    for (const side of [-1, 1]) {
      addBox(cyanGeos, 0.04, 0.04, 0.018, side * 0.4, 0.725, 1.27);
    }

    // =========================================================================
    // 5. WRAP-AROUND COMMANDER DASHBOARD, CONSOLES & INSTRUMENTS (y = -0.48..-0.95)
    // =========================================================================
    // Watertight lower front firewall sealing nose from floor (-0.96) up to windshield sill (-0.43)
    addBox(hullGeos, 2.96, 0.56, 0.1, 0, -0.7, -1.86, 0, 0, 0, 0.9);

    // Center curved glare-shield hood & under-dash structural console body
    addBox(ribGeos, 1.62, 0.05, 0.54, 0, -0.438, -1.58, 0.06, 0, 0);
    addBox(hullGeos, 1.48, 0.38, 0.6, 0, -0.72, -1.52, 0, 0, 0, 1.0);
    // Central console knee-well support pedestal anchored cleanly to floor deck
    addBox(ribGeos, 0.68, 0.34, 0.52, 0, -0.78, -1.24);
    // Sloped lower center instrument deck (top at y ≈ -0.695 under center display)
    addBox(ribGeos, 1.36, 0.1, 0.58, 0, -0.77, -1.12, 0.32, 0, 0);

    // Glowing cyan glare-shield edge trim rail below front panoramic viewport
    addTube(
      cyanGeos,
      [
        [-1.18, -0.46, -1.64],
        [-0.58, -0.435, -1.56],
        [0, -0.428, -1.54],
        [0.58, -0.435, -1.56],
        [1.18, -0.46, -1.64],
      ],
      0.01,
    );

    // Central Tactical Star-Radar / Warp-Core / Hull-Integrity Screen + Bezel + Animated Radar Sweep
    const centerDisplayGroup = new T.Group();
    centerDisplayGroup.position.set(0, -0.57, -1.24);
    centerDisplayGroup.rotation.x = -0.52;
    const centerBezel = new T.Mesh(new T.BoxGeometry(0.63, 0.28, 0.036), consoleTrimMat);
    centerBezel.position.z = -0.02;
    centerDisplayGroup.add(centerBezel);
    const centerScreen = new T.Mesh(
      new T.PlaneGeometry(0.58, 0.24),
      new T.MeshBasicMaterial({ map: centralDisplayTex, toneMapped: false }),
    );
    centerDisplayGroup.add(centerScreen);

    // Live rotating cyan sweep wedge aligned over the left Star-Radar dial (pixel 96, 134 -> local -0.18125, -0.0056)
    this.bridgeRadarSweep = new T.Mesh(
      new T.CircleGeometry(0.062, 12, 0, Math.PI * 0.36),
      new T.MeshBasicMaterial({
        color: 0x38bdf8,
        transparent: true,
        opacity: 0.34,
        blending: T.AdditiveBlending,
        depthWrite: false,
        toneMapped: false,
      }),
    );
    this.bridgeRadarSweep.position.set(-0.18125, -0.0056, 0.003);
    centerDisplayGroup.add(this.bridgeRadarSweep);
    this.shipBridgeGroup.add(centerDisplayGroup);

    // Flanking Left & Right Angled Wing Consoles wrapping seamlessly to the lower side walls
    for (const side of [-1, 1]) {
      const yaw = -side * 0.52;
      // Main angled wing console deck (top at y ≈ -0.66 under wing displays)
      addBox(ribGeos, 0.74, 0.12, 0.56, side * 0.88, -0.72, -1.14, 0.28, yaw, 0);
      // Solid lower kick-panel sealing wing console down to the floor deck (y = -0.92)
      addBox(hullGeos, 0.74, 0.34, 0.58, side * 0.94, -0.8, -1.22, 0, yaw, 0, 1.0);
      // Side gap filler sealing outer wing edge into the lower side hull bulkhead
      addBox(hullGeos, 0.38, 0.48, 0.74, side * 1.24, -0.7, -1.44, 0, 0, 0, 1.0);

      // Wing console glowing display panel (Left: Throttle/Drive, Right: Shields/Defense)
      const wingGrp = new T.Group();
      wingGrp.position.set(side * 0.85, -0.55, -1.15);
      wingGrp.rotation.order = 'YXZ';
      wingGrp.rotation.set(-0.56, yaw, 0);

      const wingBezel = new T.Mesh(new T.BoxGeometry(0.39, 0.26, 0.032), consoleTrimMat);
      wingBezel.position.z = -0.018;
      wingGrp.add(wingBezel);

      const wingScreen = new T.Mesh(
        new T.PlaneGeometry(0.34, 0.22),
        new T.MeshBasicMaterial({
          map: side < 0 ? leftThrottleTex : rightShieldTex,
          toneMapped: false,
        }),
      );
      wingGrp.add(wingScreen);
      this.shipBridgeGroup.add(wingGrp);

      // Flanking amber/cyan glowing bar-graph indicators along the console lip
      for (let b = 0; b < 5; b++) {
        const bx = side * (0.42 + b * 0.062);
        const bz = -1.03 - b * 0.032;
        addBox(b % 2 === 0 ? cyanGeos : amberGeos, 0.036, 0.012, 0.022, bx, -0.682, bz, 0.3, yaw * 0.65, 0);
      }

      // Subtle translucent holographic telemetry glass accents low above the wing consoles
      const holoPanel = new T.Mesh(new T.PlaneGeometry(0.4, 0.1), holoGlassMat);
      holoPanel.position.set(side * 0.74, -0.415, -1.48);
      holoPanel.rotation.order = 'YXZ';
      holoPanel.rotation.set(-0.2, -side * 0.32, 0);
      this.shipBridgeGroup.add(holoPanel);

      const holoBar = new T.Mesh(new T.BoxGeometry(0.36, 0.01, 0.008), this.bridgeHoloTrimMat);
      holoBar.position.set(side * 0.74, -0.37, -1.47);
      holoBar.rotation.order = 'YXZ';
      holoBar.rotation.set(-0.2, -side * 0.32, 0);
      this.shipBridgeGroup.add(holoBar);
    }

    // Physical 3D Dual Warp Throttle Quadrant on Left Wing Console
    addBox(trimGeos, 0.14, 0.045, 0.18, -0.64, -0.695, -0.95, 0.28, 0.42, 0);
    for (const tOff of [-0.03, 0.03]) {
      addBox(trimGeos, 0.016, 0.12, 0.02, -0.64 + tOff, -0.63, -0.94, -0.22, 0.42, 0);
    }
    addBox(trimGeos, 0.11, 0.028, 0.036, -0.64, -0.575, -0.95, 0, 0.42, 0);
    addBox(amberGeos, 0.09, 0.01, 0.012, -0.64, -0.565, -0.932, 0, 0.42, 0);

    // Physical 3D Illuminated Tactical Keypad Array on Right Wing Console
    addBox(trimGeos, 0.18, 0.03, 0.15, 0.64, -0.695, -0.95, 0.28, -0.42, 0);
    for (let rIdx = 0; rIdx < 2; rIdx++) {
      for (let cIdx = 0; cIdx < 4; cIdx++) {
        const kx = 0.58 + cIdx * 0.036;
        const kz = -0.97 + rIdx * 0.042;
        addBox(
          (rIdx + cIdx) % 3 === 0 ? amberGeos : cyanGeos,
          0.022,
          0.012,
          0.022,
          kx,
          -0.678 - rIdx * 0.01,
          kz,
          0.28,
          -0.42,
          0,
        );
      }
    }

    // Minimalist low center holographic compass chevron (kept well below horizon line)
    const chevGeo = new T.BufferGeometry().setFromPoints([
      new T.Vector3(-0.13, -0.385, -1.56),
      new T.Vector3(0, -0.36, -1.56),
      new T.Vector3(0.13, -0.385, -1.56),
    ]);
    this.shipBridgeGroup.add(
      new T.Line(
        chevGeo,
        new T.LineBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.72, depthWrite: false }),
      ),
    );

    // =========================================================================
    // 6. TWIN PILOT CONTROL GRIPS / YOKE ASSEMBLY (distance >= 0.88 from eye)
    // =========================================================================
    // Floor-mounted steering column base
    addBox(ribGeos, 0.14, 0.28, 0.14, 0, -0.8, -0.84, 0.18, 0, 0);

    this.bridgeYokeGroup = new T.Group();
    this.bridgeYokeGroup.position.set(0, -0.67, -0.78);

    const yokeBarGeos: T.BufferGeometry[] = [];
    const yokeTrimGeos: T.BufferGeometry[] = [];
    const yokeCyanGeos: T.BufferGeometry[] = [];
    const yokeAmberGeos: T.BufferGeometry[] = [];

    // Central yoke hub & sculpted swept horizontal crossbar
    addBox(yokeBarGeos, 0.16, 0.085, 0.1, 0, 0, 0);
    addBox(yokeCyanGeos, 0.08, 0.016, 0.012, 0, 0.01, 0.052);
    for (const side of [-1, 1]) {
      // Swept yoke arms extending left/right
      addBox(yokeBarGeos, 0.27, 0.042, 0.05, side * 0.19, 0.012, 0.01, 0, -side * 0.14, side * 0.1);
      // Contoured vertical ergonomic pilot control grip handle
      addBox(yokeTrimGeos, 0.048, 0.185, 0.055, side * 0.315, 0.085, 0.032, 0.18, -side * 0.16, -side * 0.12);
      // Upper thumb-hat switch crown
      addBox(yokeBarGeos, 0.062, 0.038, 0.068, side * 0.305, 0.178, 0.045, 0.18, -side * 0.16, -side * 0.12);
      // Glowing amber trigger & cyan grip status strip
      addBox(yokeAmberGeos, 0.018, 0.042, 0.018, side * 0.315, 0.11, -0.005, 0.18, -side * 0.16, -side * 0.12);
      addBox(yokeCyanGeos, 0.01, 0.09, 0.01, side * 0.292, 0.085, 0.052, 0.18, -side * 0.16, -side * 0.12);
    }

    this.bridgeYokeGroup.add(
      new T.Mesh(mergeStaticGeos(yokeBarGeos), ribFrameMat),
      new T.Mesh(mergeStaticGeos(yokeTrimGeos), consoleTrimMat),
      new T.Mesh(mergeStaticGeos(yokeCyanGeos), this.bridgeHoloTrimMat),
      new T.Mesh(mergeStaticGeos(yokeAmberGeos), this.bridgeAmberTrimMat),
    );
    this.shipBridgeGroup.add(this.bridgeYokeGroup);

    // Merge all static bridge interior buckets into 6 crisp draw calls (all temp geometries disposed!)
    this.shipBridgeGroup.add(
      new T.Mesh(mergeStaticGeos(hullGeos), hullPlateMat),
      new T.Mesh(mergeStaticGeos(floorGeos), floorDeckMat),
      new T.Mesh(mergeStaticGeos(ribGeos), ribFrameMat),
      new T.Mesh(mergeStaticGeos(trimGeos), consoleTrimMat),
      new T.Mesh(mergeStaticGeos(cyanGeos), this.bridgeHoloTrimMat),
      new T.Mesh(mergeStaticGeos(amberGeos), this.bridgeAmberTrimMat),
    );

    // =========================================================================
    // 6b. FLOATING 3D HOLOGRAPHIC TARGET-PLANET PROJECTOR (y = -0.34, z = -1.26)
    // =========================================================================
    const holoProjector = new T.Group();
    holoProjector.position.set(0, -0.34, -1.26);

    this.bridgeHoloGlobeMat = new T.MeshBasicMaterial({
      color: 0x38bdf8,
      wireframe: true,
      transparent: true,
      opacity: 0.46,
      blending: T.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });
    this.bridgeHoloCoreMat = new T.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.09,
      blending: T.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });
    this.bridgeHoloRingMat = new T.MeshBasicMaterial({
      color: 0x7dd3fc,
      transparent: true,
      opacity: 0.50,
      blending: T.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });
    this.bridgeHoloScanMat = new T.MeshBasicMaterial({
      color: 0xe0f2fe,
      transparent: true,
      opacity: 0.34,
      side: T.DoubleSide,
      blending: T.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });

    // Miniature glowing wireframe geodesic target planet + translucent inner holo-core
    this.bridgeHoloGlobe = new T.Mesh(new T.IcosahedronGeometry(0.072, 1), this.bridgeHoloGlobeMat);
    this.bridgeHoloGlobe.rotation.z = 0.24;
    const holoInnerCore = new T.Mesh(new T.IcosahedronGeometry(0.056, 1), this.bridgeHoloCoreMat);
    this.bridgeHoloGlobe.add(holoInnerCore);
    holoProjector.add(this.bridgeHoloGlobe);

    // Tilted orbital ring + miniature orbiting fleet marker
    const holoOrbitTilt = new T.Group();
    holoOrbitTilt.rotation.set(0.32, 0, 0.26);
    this.bridgeHoloOrbitRing = new T.Group();
    const orbitTorus = new T.Mesh(
      new T.TorusGeometry(0.112, 0.0028, 8, 40).rotateX(Math.PI / 2),
      this.bridgeHoloRingMat,
    );
    const orbitMarker = new T.Mesh(new T.SphereGeometry(0.008, 6, 6), this.bridgeHoloScanMat);
    orbitMarker.position.set(0.112, 0, 0);
    this.bridgeHoloOrbitRing.add(orbitTorus, orbitMarker);
    holoOrbitTilt.add(this.bridgeHoloOrbitRing);
    holoProjector.add(holoOrbitTilt);

    // Animated vertical holographic scan ring hugging the geodesic sphere curvature
    this.bridgeHoloScanRing = new T.Mesh(
      new T.RingGeometry(0.074, 0.086, 32).rotateX(-Math.PI / 2),
      this.bridgeHoloScanMat,
    );
    holoProjector.add(this.bridgeHoloScanRing);

    // Subtle upward projection cone & emitter base ring anchored on top of the dash
    const holoCone = new T.Mesh(
      new T.CylinderGeometry(0.068, 0.022, 0.095, 16, 1, true),
      new T.MeshBasicMaterial({
        color: 0x38bdf8,
        transparent: true,
        opacity: 0.07,
        side: T.DoubleSide,
        blending: T.AdditiveBlending,
        depthWrite: false,
        toneMapped: false,
      }),
    );
    holoCone.position.y = -0.075;
    holoProjector.add(holoCone);

    const emitterRing = new T.Mesh(
      new T.RingGeometry(0.018, 0.032, 24).rotateX(-Math.PI / 2),
      this.bridgeHoloRingMat,
    );
    emitterRing.position.y = -0.118;
    holoProjector.add(emitterRing);
    this.shipBridgeGroup.add(holoProjector);

    // =========================================================================
    // 6c. SUBTLE PANORAMIC CANOPY GLASS CORNER GLARE ACCENTS (center 100% clear)
    // =========================================================================
    const glareTex = this.makeCanopyGlareTex();
    const canopyGlareMat = new T.MeshBasicMaterial({
      map: glareTex,
      color: 0xbbe6ff,
      transparent: true,
      opacity: 0.025,
      blending: T.AdditiveBlending,
      depthWrite: false,
      side: T.DoubleSide,
      toneMapped: false,
    });
    const cornerGlareGeo = new T.PlaneGeometry(0.46, 0.42);
    // 4 outer corners tucked right alongside the windshield A-pillars & brow/sill
    const glareCorners: [number, number, number, number, number, number][] = [
      [-1.02, 0.67, -1.59, 0.04, 0.12, 0],
      [1.02, 0.67, -1.59, 0.04, -0.12, -Math.PI * 0.5],
      [-1.03, -0.24, -1.58, -0.04, 0.12, Math.PI * 0.5],
      [1.03, -0.24, -1.58, -0.04, -0.12, Math.PI],
    ];
    for (const [gx, gy, gz, rx, ry, rz] of glareCorners) {
      const pane = new T.Mesh(cornerGlareGeo, canopyGlareMat);
      pane.position.set(gx, gy, gz);
      pane.rotation.set(rx, ry, rz);
      this.shipBridgeGroup.add(pane);
    }
    // Delicate upper-corner glass glint inside the side observation window chamfers
    const sideGlareGeo = new T.PlaneGeometry(0.32, 0.28);
    for (const side of [-1, 1]) {
      const sidePane = new T.Mesh(sideGlareGeo, canopyGlareMat);
      sidePane.position.set(side * 1.29, 0.4, -1.42);
      sidePane.rotation.set(0, -side * Math.PI * 0.5, side > 0 ? 0 : -Math.PI * 0.5);
      this.shipBridgeGroup.add(sidePane);
    }

    // =========================================================================
    // 6d. ANIMATED GLOWING CONSOLE STATUS LEDS (single InstancedMesh draw call)
    // =========================================================================
    const ledSpecs: { pos: [number, number, number]; rot: [number, number, number]; hex: number; speed: number; phase: number }[] = [];
    const ledPalette = [0x38bdf8, 0x34d399, 0xfbbf24, 0x38bdf8, 0xe0f2fe, 0x34d399];
    // 8 center console status LEDs
    for (let i = 0; i < 8; i++) {
      ledSpecs.push({
        pos: [-0.26 + i * 0.074, -0.686, -1.075],
        rot: [0.32, 0, 0],
        hex: ledPalette[i % ledPalette.length],
        speed: 2.1 + (i % 4) * 0.72,
        phase: i * 0.85,
      });
    }
    // 5 left + 5 right wing console status LEDs
    for (const side of [-1, 1]) {
      const yaw = -side * 0.52;
      for (let i = 0; i < 5; i++) {
        ledSpecs.push({
          pos: [side * (0.56 + i * 0.068), -0.654, -1.0 - i * 0.036],
          rot: [0.28, yaw, 0],
          hex: ledPalette[(i + (side > 0 ? 2 : 0)) % ledPalette.length],
          speed: 1.85 + ((i * 3) % 5) * 0.64,
          phase: i * 1.15 + (side > 0 ? 2.1 : 0.4),
        });
      }
    }
    // 4 overhead ceiling instrumentation pod status LEDs
    for (let i = 0; i < 4; i++) {
      const ox = [-0.24, -0.16, 0.16, 0.24][i];
      ledSpecs.push({
        pos: [ox, 0.918, -0.778],
        rot: [0.2, 0, 0],
        hex: i === 0 || i === 3 ? 0xfbbf24 : 0x34d399,
        speed: 2.4 + i * 0.55,
        phase: i * 1.4,
      });
    }
    // 2 rear airlock/reactor header status LEDs
    for (let i = 0; i < 2; i++) {
      ledSpecs.push({
        pos: [i === 0 ? -0.4 : 0.4, 0.725, 1.258],
        rot: [0, 0, 0],
        hex: 0x34d399,
        speed: 1.9 + i * 0.6,
        phase: i * 2.2,
      });
    }

    this.bridgeLedMesh = new T.InstancedMesh(
      new T.BoxGeometry(0.015, 0.008, 0.015),
      new T.MeshBasicMaterial({ color: 0xffffff, toneMapped: false }),
      ledSpecs.length,
    );
    this.bridgeLedsData = [];
    for (let i = 0; i < ledSpecs.length; i++) {
      const spec = ledSpecs[i];
      tmpEuler.set(spec.rot[0], spec.rot[1], spec.rot[2], 'YXZ');
      tmpMat.makeRotationFromEuler(tmpEuler);
      tmpMat.setPosition(spec.pos[0], spec.pos[1], spec.pos[2]);
      this.bridgeLedMesh.setMatrixAt(i, tmpMat);
      const baseCol = new T.Color(spec.hex);
      this.bridgeLedMesh.setColorAt(i, baseCol);
      this.bridgeLedsData.push({ baseCol, phase: spec.phase, speed: spec.speed });
    }
    this.bridgeLedMesh.instanceMatrix.needsUpdate = true;
    if (this.bridgeLedMesh.instanceColor) this.bridgeLedMesh.instanceColor.needsUpdate = true;
    this.shipBridgeGroup.add(this.bridgeLedMesh);

    // =========================================================================
    // 7. EXTERIOR FORWARD STARSHIP BOW PRONGS & SWEPT WINGTIPS (outside windows)
    // =========================================================================
    const bowProngGeo = new T.ConeGeometry(0.22, 2.3, 4);
    bowProngGeo.rotateX(-Math.PI / 2);
    bowProngGeo.scale(1.15, 0.45, 1.0);
    const wingBladeGeo = new T.BoxGeometry(1.15, 0.065, 1.55);
    const beaconGeo = new T.SphereGeometry(0.045, 8, 6);
    const navStripGeo = new T.BoxGeometry(0.02, 0.014, 1.45);

    for (const side of [-1, 1]) {
      const prong = new T.Mesh(bowProngGeo, bowMat);
      prong.position.set(side * 0.88, -1.16, -3.15);
      prong.rotation.set(0.04, -side * 0.14, side * 0.12);
      this.shipBridgeGroup.add(prong);

      const navStrip = new T.Mesh(navStripGeo, this.bridgeHoloTrimMat);
      navStrip.position.set(side * 0.74, -1.11, -3.05);
      navStrip.rotation.set(0.04, -side * 0.14, 0);
      this.shipBridgeGroup.add(navStrip);

      const wing = new T.Mesh(wingBladeGeo, bowMat);
      wing.position.set(side * 2.18, -1.24, -2.85);
      wing.rotation.set(0.03, side * 0.36, -side * 0.14);
      this.shipBridgeGroup.add(wing);

      const tipBeacon = new T.Mesh(beaconGeo, this.bridgeBeaconMat);
      tipBeacon.position.set(side * 2.74, -1.3, -3.32);
      this.shipBridgeGroup.add(tipBeacon);
    }

    // =========================================================================
    // 8. RUSHING WARP-DUST STAR STREAKS OUTSIDE THE CANOPY (-z -> +z)
    // =========================================================================
    const streakCount = 120;
    const positions = new Float32Array(streakCount * 2 * 3);
    const colors = new Float32Array(streakCount * 2 * 3);
    const r = rng(90421);
    const cHead = new T.Color();
    const cTail = new T.Color();

    for (let i = 0; i < streakCount; i++) {
      const ang = r() * Math.PI * 2;
      const rad = 2.6 + Math.pow(r(), 0.72) * 14.5;
      const x = Math.cos(ang) * rad;
      const y = Math.sin(ang) * rad * 0.72;
      const z = -48 + r() * 54;
      const speed = 26 + r() * 34;
      const len = 1.2 + r() * 2.2;
      this.warpDustData.push({ x, y, z, speed, len });

      positions[i * 6] = x;
      positions[i * 6 + 1] = y;
      positions[i * 6 + 2] = z;
      positions[i * 6 + 3] = x;
      positions[i * 6 + 4] = y;
      positions[i * 6 + 5] = z - len;

      const tint = r();
      if (tint < 0.45) cHead.setHex(0xe0f2fe);
      else if (tint < 0.8) cHead.setHex(0x7dd3fc);
      else cHead.setHex(0xffffff);
      cTail.copy(cHead).multiplyScalar(0.12);

      colors[i * 6] = cHead.r;
      colors[i * 6 + 1] = cHead.g;
      colors[i * 6 + 2] = cHead.b;
      colors[i * 6 + 3] = cTail.r;
      colors[i * 6 + 4] = cTail.g;
      colors[i * 6 + 5] = cTail.b;
    }

    const dustGeo = new T.BufferGeometry();
    dustGeo.setAttribute('position', new T.BufferAttribute(positions, 3));
    dustGeo.setAttribute('color', new T.BufferAttribute(colors, 3));
    this.warpDustLines = new T.LineSegments(
      dustGeo,
      new T.LineBasicMaterial({
        vertexColors: true,
        transparent: true,
        opacity: 0.62,
        blending: T.AdditiveBlending,
        depthWrite: false,
      }),
    );
    this.warpDustLines.frustumCulled = false;
    this.shipBridgeGroup.add(this.warpDustLines);

    this.cam.add(this.shipBridgeGroup);
    this.scene.add(this.cam);
  }

  resize(): void {
    const w = Math.max(1, innerWidth);
    const h = Math.max(1, innerHeight);
    const dpr = Math.min(devicePixelRatio || 1, 1.75);
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(w, h, false);
    if (this.composer) {
      this.composer.setPixelRatio(dpr);
      this.composer.setSize(w, h);
    }
    if (this.bloomPass) {
      this.bloomPass.setSize(Math.max(1, Math.floor(w * dpr)), Math.max(1, Math.floor(h * dpr)));
    }
    this.cam.aspect = w / h;
    this.cam.updateProjectionMatrix();
    const scaleVal = h * this.renderer.getPixelRatio() * 0.5;
    if (this.galaxyStarsMat) {
      this.galaxyStarsMat.uniforms.uScale.value = scaleVal;
    }
    this.cityScaleUniform.value = scaleVal;
    this.surfaceScene.resize(w / h);
  }

  enterSurfaceView(sim: Sim, planetId: number): void {
    const p = sim.planets[planetId];
    if (!p) return;
    if (this.shipCamFleetId >= 0) this.exitShipCam();
    this.surfacePlanetId = planetId;
    this.surfaceScene.loadPlanet(p.def, sim.systems[p.def.systemId], sim, this.time);
    this.surfaceScene.resize(this.cam.aspect);
  }

  public enterShipCam(fleetId: number): void {
    if (fleetId < 0) return;
    if (this.surfacePlanetId >= 0) this.exitSurfaceView();
    this.shipCamFleetId = fleetId;
    this.shipLookYaw = 0;
    this.shipLookPitch = 0;
    this.shipGoalYaw = 0;
    this.shipGoalPitch = 0;
    this.shipCamExitBlend = 0;
    this.shipBridgeGroup.visible = true;
    this.stationRangeGroup.visible = false;
    this.previewArc.visible = false;
    this.cam.fov = 62;
    this.cam.near = 0.08;
    this.cam.updateProjectionMatrix();
  }

  public exitShipCam(): void {
    if (this.shipCamFleetId < 0 && !this.shipBridgeGroup.visible) return;
    this.shipCamFleetId = -1;
    this.shipBridgeGroup.visible = false;
    this.shipCamExitPos.copy(this.cam.position);
    this.shipCamExitQuat.copy(this.cam.quaternion);
    this.shipCamExitBlend = 1.0;
    this.cam.fov = this.savedCamFov;
    this.cam.near = this.savedCamNear;
    this.cam.updateProjectionMatrix();
  }

  public lookShipCam(dx: number, dy: number): void {
    if (this.shipCamFleetId < 0) return;
    this.shipGoalYaw = T.MathUtils.clamp(this.shipGoalYaw - dx * 0.005, -1.15, 1.15);
    this.shipGoalPitch = T.MathUtils.clamp(this.shipGoalPitch - dy * 0.0045, -0.48, 0.52);
  }

  getSystemLivePos(systemId: number): { x: number; y: number; z: number } | null {
    if (systemId < 0 || systemId >= this.systemsRef.length) return null;
    const sys = this.systemsRef[systemId];
    if (!sys) return null;
    const out = { x: sys.x, y: sys.y, z: sys.z };
    getSystemOrbitPos(sys, this.time, out, this.blackHolesRef);
    return out;
  }

  getFleetLivePos(fleetId: number): { x: number; y: number; z: number } | null {
    const entry = this.fleetPosMap.get(fleetId);
    if (!entry) return null;
    return { x: entry.pos.x, y: entry.pos.y, z: entry.pos.z };
  }

  lookSurface(dx: number, dy: number): void {
    this.surfaceScene.look(dx, dy);
  }

  walkOnSurface(fwd: number, right: number, dt: number): void {
    if (this.surfacePlanetId < 0) return;
    this.surfaceScene.fly(fwd, right, dt);
  }

  getSurfaceObjectLabels(sim: Sim): { label: string; kind: 'poi' | 'troop' | 'ship' | 'wild'; x: number; y: number }[] {
    if (this.surfacePlanetId < 0) return [];
    const p = sim.planets[this.surfacePlanetId];
    return p ? this.surfaceScene.getObjectLabels(p) : [];
  }

  getSurfaceDayPhase(): string {
    return this.surfaceScene.getDayPhase();
  }

  exitSurfaceView(): void {
    this.surfacePlanetId = -1;
  }

  public setFollowPlanet(planetId: number): void {
    this.followPlanetId = planetId;
  }

  focusPlanet(sim: Sim, planetId: number, zoomDist = 92): void {
    const pos = this.planetLivePos[planetId];
    if (!pos || !sim.planets[planetId]) return;
    if (this.shipCamFleetId >= 0) this.exitShipCam();
    this.exitSurfaceView();
    this.camGoal.copy(pos);
    this.goalDist = zoomDist;
  }

  focusPoint(x: number, y: number, z: number, zoomDist = 115): void {
    if (this.shipCamFleetId >= 0) this.exitShipCam();
    this.exitSurfaceView();
    this.followPlanetId = -1;
    this.camGoal.set(x, y, z);
    this.goalDist = zoomDist;
  }

  panCamera(dxScreen: number, dyScreen: number): void {
    if (this.shipCamFleetId >= 0) {
      this.lookShipCam(dxScreen, dyScreen);
      return;
    }
    if (this.surfacePlanetId >= 0) {
      this.lookSurface(dxScreen, dyScreen);
      return;
    }
    if (this.followPlanetId >= 0 && Math.abs(dxScreen) + Math.abs(dyScreen) > 1.5) {
      this.followPlanetId = -1;
    }
    const scale = this.camDist * 0.00145;
    const rightX = Math.cos(this.camYaw);
    const rightZ = -Math.sin(this.camYaw);
    const fwdX = -Math.sin(this.camYaw);
    const fwdZ = -Math.cos(this.camYaw);
    this.camGoal.x = T.MathUtils.clamp(this.camGoal.x + (-dxScreen * rightX + dyScreen * fwdX) * scale, -560, 560);
    this.camGoal.z = T.MathUtils.clamp(this.camGoal.z + (-dxScreen * rightZ + dyScreen * fwdZ) * scale, -560, 560);
  }

  orbitCamera(dx: number, dy: number): void {
    if (this.shipCamFleetId >= 0) {
      this.lookShipCam(dx, dy);
      return;
    }
    if (this.surfacePlanetId >= 0) {
      this.lookSurface(dx, dy);
      return;
    }
    this.goalYaw -= dx * 0.006;
    this.goalPitch = T.MathUtils.clamp(this.goalPitch + dy * 0.005, 0.2, 1.42);
  }

  zoomCamera(delta: number, sim: Sim, selectedId: number): void {
    if (this.shipCamFleetId >= 0) {
      this.cam.fov = T.MathUtils.clamp(this.cam.fov + Math.sign(delta) * 2.5, 50, 76);
      this.cam.updateProjectionMatrix();
      return;
    }
    if (this.surfacePlanetId >= 0) {
      if (this.surfaceScene.zoom(delta)) this.exitSurfaceView();
      return;
    }
    this.goalDist = T.MathUtils.clamp(this.goalDist * (1 + Math.sign(delta) * 0.15), 14, 1080);
    if (this.goalDist < 22 && selectedId >= 0 && sim.planets[selectedId]) {
      this.enterSurfaceView(sim, selectedId);
    }
  }

  pickFleet(clientX: number, clientY: number): number {
    if (this.surfacePlanetId >= 0 || this.shipCamFleetId >= 0) return -1;
    let bestId = -1;
    let bestDist = 28;
    for (const [fleetId, entry] of this.fleetPosMap) {
      v1.copy(entry.pos).project(this.cam);
      if (v1.z <= -1 || v1.z >= 1) continue;
      const sx = (v1.x * 0.5 + 0.5) * innerWidth;
      const sy = (0.5 - v1.y * 0.5) * innerHeight;
      const d = Math.hypot(sx - clientX, sy - clientY);
      if (d <= bestDist) {
        bestDist = d;
        bestId = fleetId;
      }
    }
    return bestId;
  }

  pickPlanet(clientX: number, clientY: number): number {
    if (this.surfacePlanetId >= 0 || this.shipCamFleetId >= 0) return -1;
    this.ndc.set((clientX / innerWidth) * 2 - 1, -(clientY / innerHeight) * 2 + 1);
    this.raycaster.setFromCamera(this.ndc, this.cam);
    const hits = this.raycaster.intersectObjects(this.hitMeshes, false);
    if (!hits.length) return -1;
    const id = hits[0].object.userData.planetId;
    return typeof id === 'number' ? id : -1;
  }

  pickSpacePoint(clientX: number, clientY: number): { x: number; z: number } | null {
    if (this.surfacePlanetId >= 0 || this.shipCamFleetId >= 0) return null;
    this.ndc.set((clientX / innerWidth) * 2 - 1, -(clientY / innerHeight) * 2 + 1);
    this.raycaster.setFromCamera(this.ndc, this.cam);
    const hit = this.raycaster.ray.intersectPlane(this.galacticPlane, v1);
    if (!hit) return null;
    return {
      x: Math.round(T.MathUtils.clamp(hit.x, -400, 400)),
      z: Math.round(T.MathUtils.clamp(hit.z, -400, 400)),
    };
  }

  project(x: number, y: number, z: number): { x: number; y: number; visible: boolean } {
    v1.set(x, y, z).project(this.cam);
    return {
      x: (v1.x * 0.5 + 0.5) * innerWidth,
      y: (0.5 - v1.y * 0.5) * innerHeight,
      visible: v1.z > -1 && v1.z < 1,
    };
  }

  private resolveFleetOrigin(sim: Sim, f: FleetWithRecall): T.Vector3 | undefined {
    const rp = f.recalledFromPos;
    if (rp && Number.isFinite(rp.x) && Number.isFinite(rp.y) && Number.isFinite(rp.z)) {
      this.msOriginVec.set(rp.x, rp.y, rp.z);
      return this.msOriginVec;
    }
    if (f.fromPlanet >= 0 && f.fromPlanet < sim.planets.length && this.planetLivePos[f.fromPlanet]) {
      return undefined;
    }
    const ms = sim.motherships.find((m) => m.alive && m.owner === f.owner);
    this.msOriginVec.set(ms ? ms.x : 0, ms ? 9 : 15, ms ? ms.z : 360);
    return this.msOriginVec;
  }

  curvePoint(fromId: number, toId: number, t: number, out: T.Vector3, originOverride?: T.Vector3): T.Vector3 {
    const a =
      originOverride ??
      (fromId >= 0 && fromId < this.planetLivePos.length ? this.planetLivePos[fromId] : undefined);
    const b = toId >= 0 && toId < this.planetLivePos.length ? this.planetLivePos[toId] : undefined;
    if (!a || !b) return out.set(0, 0, 0);
    const mx = (a.x + b.x) * 0.5;
    const mz = (a.z + b.z) * 0.5;
    const dist = Math.hypot(b.x - a.x, b.z - a.z);
    const arcY = (a.y + b.y) * 0.5 + Math.min(44, 8 + dist * 0.12);
    const u = 1 - t;
    out.set(
      u * u * a.x + 2 * u * t * mx + t * t * b.x,
      u * u * a.y + 2 * u * t * arcY + t * t * b.y,
      u * u * a.z + 2 * u * t * mz + t * t * b.z,
    );
    return out;
  }

  setStationBuildMode(active: boolean, ownerAddr: string, originPlanetId = -1): void {
    this.stationBuildActive = active;
    this.stationBuildOwner = ownerAddr;
    this.stationBuildOriginPlanetId = originPlanetId;
    if (!active || !ownerAddr) {
      this.stationRangeGroup.visible = false;
    }
  }

  setPreviewRoute(fromId: number, toId: number, colorHex: number): void {
    if (fromId < 0 || toId < 0 || fromId === toId || this.surfacePlanetId >= 0 || this.shipCamFleetId >= 0) {
      this.previewArc.visible = false;
      return;
    }
    const pos = this.previewArcGeo.attributes.position as T.BufferAttribute;
    const segs = pos.count - 1;
    for (let i = 0; i <= segs; i++) {
      this.curvePoint(fromId, toId, i / segs, v1);
      pos.setXYZ(i, v1.x, v1.y, v1.z);
    }
    pos.needsUpdate = true;
    (this.previewArc.material as T.LineBasicMaterial).color.setHex(colorHex);
    this.previewArc.visible = true;
  }

  spawnBurst(x: number, y: number, z: number, count: number, colorHex: number, speed = 12, size = 0.65): void {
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
      const p = this.planetLivePos[ev.fleet.fromPlanet];
      const r = sim.blueprints[ev.fleet.fromPlanet].radius;
      const hex = ev.fleet.mission === 1 ? 0x38bdf8 : FACTIONS[ev.fleet.faction].hex;
      this.spawnRing(p.x, p.y, p.z, r * 3.8, hex, 0.55);
      this.spawnBurst(p.x, p.y, p.z, 10, hex, 9, 0.5);
    } else if (ev.type === 'upgrade' || ev.type === 'harvest') {
      const p = this.planetLivePos[ev.planetId];
      this.spawnRing(p.x, p.y, p.z, 10, 0xffd166, 0.65);
      this.spawnBurst(p.x, p.y, p.z, 12, 0xffd166, 10, 0.55);
    } else if (ev.type === 'stealth_reveal') {
      const p = this.planetLivePos[ev.planetId];
      this.spawnRing(p.x, p.y, p.z, 15, 0xc084fc, 0.85);
      this.spawnBurst(p.x, p.y, p.z, 22, 0xd8b4fe, 14, 0.72);
    } else if (ev.type === 'explore') {
      const p = this.planetLivePos[ev.planetId];
      this.spawnRing(p.x, p.y, p.z, 13, 0x38bdf8, 0.85);
      this.spawnBurst(p.x, p.y, p.z, 16, 0x7df0ff, 12, 0.65);
    } else if (ev.type === 'blackhole') {
      const bh = sim.blackHoles[ev.bhId];
      if (bh) {
        getBlackHoleOrbitPos(bh, this.time, v1);
        this.spawnRing(v1.x, v1.y, v1.z, bh.dangerRadius, 0xf43f5e, 1.0);
        this.spawnBurst(v1.x, v1.y, v1.z, 30, 0xf43f5e, 18, 0.9);
      }
      if (!this.calm) this.shake = Math.min(1, this.shake + 0.45);
    } else if (ev.type === 'battle') {
      const p = this.planetLivePos[ev.planetId];
      const atkHex = FACTIONS[ev.attackerFaction].hex;
      const defHex = FACTIONS[ev.defenderFaction].hex;
      this.spawnRing(p.x, p.y, p.z, 16, ev.captured ? atkHex : defHex, 0.9);
      this.spawnBurst(p.x, p.y, p.z, 24, 0xffa94d, 15, 0.85);
      for (let i = 0; i < 6; i++) {
        const ang = (i / 6) * Math.PI * 2;
        this.spawnBeam(
          new T.Vector3(p.x + Math.cos(ang) * 9, p.y + (Math.random() - 0.5) * 4, p.z + Math.sin(ang) * 9),
          p,
          i % 2 === 0 ? atkHex : defHex,
          0.32,
        );
      }
      if (!this.calm) this.shake = Math.min(1, this.shake + 0.3);
    }
  }

  update(sim: Sim, dt: number, mode: 'title' | 'spectate' | 'play', selectedIds: Set<number>, hoveredId: number): void {
    this.time += dt;
    this.systemsRef = sim.systems;
    this.blackHolesRef = sim.blackHoles;
    const sky = this.scene.getObjectByName('sky') as T.Mesh | undefined;
    if (sky) {
      (sky.material as T.ShaderMaterial).uniforms.uTime.value = this.time;
      sky.position.copy(this.cam.position);
    }

    // Galactic spiral arm & nebula differential rotation (matching getSystemOrbitPos direction: rotation.y = -omega * t)
    this.galaxyStarsMat.uniforms.uTime.value = this.time;
    this.nebulaInnerGroup.rotation.y = -this.time * 0.0175;
    this.nebulaOuterGroup.rotation.y = -this.time * 0.012;
    for (let i = 0; i < this.blackHoleVis.length; i++) {
      const bhv = this.blackHoleVis[i];
      const bh = sim.blackHoles[i];
      if (bh) {
        getBlackHoleOrbitPos(bh, this.time, bhv.group.position);
      }
      (bhv.disk.material as T.ShaderMaterial).uniforms.uTime.value = this.time;
      bhv.haloMat.uniforms.uTime.value = this.time;
      bhv.halo.quaternion.copy(this.cam.quaternion);
    }

    // Update Star Systems orbiting the Supermassive Core Black Hole (or their parent minor Black Hole)
    for (let i = 0; i < sim.systems.length; i++) {
      const grp = this.systemGroups[i];
      if (!grp) continue;
      getSystemOrbitPos(sim.systems[i], this.time, v1, sim.blackHoles);
      grp.position.copy(v1);
    }

    // Subtle breathing solar corona pulse on each of the 16 Suns (respecting this.calm)
    for (let i = 0; i < this.sunCoronas.length; i++) {
      const sc = this.sunCoronas[i];
      if (this.calm) {
        if (!sc.lastCalm) {
          sc.corona.scale.setScalar(sc.baseScale);
          sc.mat.opacity = 0.56;
          sc.lastCalm = true;
        }
      } else {
        sc.lastCalm = false;
        const wave =
          Math.sin(this.time * sc.speed + sc.phase) * 0.65 +
          Math.sin(this.time * sc.speed * 1.73 + sc.phase * 2.1) * 0.35;
        sc.corona.scale.setScalar(sc.baseScale * (1.0 + wave * 0.06));
        sc.mat.opacity = 0.52 + wave * 0.06;
      }
    }

    // Update captured stellar streams whipping around all 4 Black Holes (Keplerian elliptical slingshots)
    if (this.bhOrbitStars && this.bhStarOrbits.length > 0) {
      const posAttr = this.bhOrbitStars.geometry.attributes.position as T.BufferAttribute;
      for (let i = 0; i < this.bhStarOrbits.length; i++) {
        const st = this.bhStarOrbits[i];
        const bhPos = this.blackHoleVis[st.bhIdx]?.group.position;
        if (!bhPos) continue;
        const M = st.m0 + this.time * st.n;
        // 2-step Newton solver for Kepler's Equation E - e*sin(E) = M (stars accelerate at periapsis!)
        let E = M + st.e * Math.sin(M);
        E -= (E - st.e * Math.sin(E) - M) / (1 - st.e * Math.cos(E));
        E -= (E - st.e * Math.sin(E) - M) / (1 - st.e * Math.cos(E));

        const cosE = Math.cos(E);
        const sinE = Math.sin(E);
        const b = st.a * Math.sqrt(1 - st.e * st.e);
        const ox = st.a * (cosE - st.e);
        const oz = b * sinE;

        // Rotate by argument of periapsis, inclination, and longitude of ascending node
        const cosW = Math.cos(st.omega);
        const sinW = Math.sin(st.omega);
        const rx = ox * cosW - oz * sinW;
        const rz = ox * sinW + oz * cosW;

        const cosI = Math.cos(st.incl);
        const sinI = Math.sin(st.incl);
        const iy = rz * sinI;
        const iz = rz * cosI;

        const cosL = Math.cos(st.lan);
        const sinL = Math.sin(st.lan);
        const wx = rx * cosL - iz * sinL;
        const wz = rx * sinL + iz * cosL;

        posAttr.setXYZ(i, bhPos.x + wx, bhPos.y + iy, bhPos.z + wz);
      }
      posAttr.needsUpdate = true;
    }

    const incomingKind = new Map<number, 'scout' | 'attack' | 'stealth'>();
    for (const f of sim.fleets) {
      const prev = incomingKind.get(f.toPlanet);
      if (f.isStealth && !f.revealed) {
        // Unrevealed stealth fleet waiting at arriveLedger must NOT trigger attack/hit alerts
        if (sim.ledger < f.arriveLedger) incomingKind.set(f.toPlanet, 'stealth');
      } else if (f.mission === 0 && prev !== 'stealth') {
        incomingKind.set(f.toPlanet, 'attack');
      } else if (!prev) {
        incomingKind.set(f.toPlanet, 'scout');
      }
    }

    // Live Keplerian orbital motion for EVERY planet around its parent Sun!
    for (let i = 0; i < sim.planets.length; i++) {
      const ps = sim.planets[i];
      const vis = this.planetVisuals[i];
      const sys = sim.systems[ps.def.systemId];
      const live = this.planetLivePos[i];
      getPlanetOrbitPos(ps.def, sys, this.time, live, sim.blackHoles);
      vis.root.position.copy(live);

      if (this.surfacePlanetId !== ps.id) {
        vis.body.rotation.y += ps.def.spin * dt;
      }
      vis.shipyardRing.rotation.y -= dt * 0.55;

      const fCol = FACTIONS[ps.faction].hex;
      (vis.halo.material as T.MeshBasicMaterial).color.setHex(fCol);
      (vis.halo.material as T.MeshBasicMaterial).opacity = ps.faction === 0 ? 0.35 : 0.78;

      const extra = this.planetExtras[i];
      if (extra) {
        if (extra.cloudMesh && this.surfacePlanetId !== ps.id) {
          extra.cloudMesh.rotation.y += extra.cloudSpeed * (this.calm ? 0.25 : 1.0) * dt;
        }
        const showCities = ps.owner !== null && this.surfacePlanetId !== ps.id;
        if (extra.cityGroup.visible !== showCities) {
          extra.cityGroup.visible = showCities;
        }
        if (showCities && extra.lastCityFaction !== ps.faction) {
          extra.lastCityFaction = ps.faction;
          (extra.cityMat.uniforms.uFactionColor.value as T.Color).setHex(fCol);
        }
      }

      const isSel = selectedIds.has(ps.id);
      const isHov = hoveredId === ps.id;
      vis.selectRing.visible = (isSel || isHov) && this.surfacePlanetId !== ps.id;
      if (vis.selectRing.visible) {
        (vis.selectRing.material as T.MeshBasicMaterial).color.setHex(isSel ? 0xffe066 : 0xffffff);
        vis.selectRing.rotation.z = this.time * (isSel ? 0.9 : 0.4);
      }

      const inc = incomingKind.get(ps.id);
      vis.alertRing.visible = Boolean(inc) && this.surfacePlanetId !== ps.id;
      if (inc) {
        const pulse = 1 + 0.35 * ((this.time * 1.4 + vis.pulsePhase) % 1);
        vis.alertRing.scale.setScalar(pulse);
        (vis.alertRing.material as T.MeshBasicMaterial).color.setHex(
          inc === 'stealth' ? 0xc084fc : inc === 'attack' ? 0xfb7185 : 0x38bdf8,
        );
        (vis.alertRing.material as T.MeshBasicMaterial).opacity = 1 - ((this.time * 1.4 + vis.pulsePhase) % 1) * 0.85;
      }

      vis.extractorGroup.children.forEach((child, idx) => { child.visible = idx < ps.extractor; });
      vis.shipyardRing.visible = ps.shipyard > 0;
      vis.shieldDome.visible = ps.shield > 0;
      if (vis.shieldDome.visible) (vis.shieldDome.material as T.MeshBasicMaterial).color.setHex(fCol);
      vis.warpBeacon.visible = ps.warpGate > 0;
    }

    // Nomad Motherships (up to 12 live ships)
    const aliveMs = sim.motherships.filter((m) => m.alive);
    const msFollowK = 1 - Math.exp(-dt * 4.5);
    for (let i = 0; i < this.mothershipPool.length; i++) {
      const vis = this.mothershipPool[i];
      const ms = aliveMs[i];
      if (!ms || this.surfacePlanetId >= 0) {
        vis.group.visible = false;
        continue;
      }
      const targetY = 9 + Math.sin(this.time * 1.5 + i * 0.85) * 1.2;
      if (!vis.group.visible) {
        vis.group.position.set(ms.x, targetY, ms.z);
        vis.group.visible = true;
      } else {
        v1.set(ms.x, targetY, ms.z);
        vis.group.position.lerp(v1, msFollowK);
      }
      const dx = ms.x - vis.group.position.x;
      const dz = ms.z - vis.group.position.z;
      if (dx * dx + dz * dz > 1.5) {
        vis.group.lookAt(ms.x, targetY, ms.z);
      } else {
        vis.group.lookAt(0, targetY, 0);
      }
      const fHex = FACTIONS[ms.faction]?.hex ?? 0x38bdf8;
      vis.hullMat.color.setHex(fHex);
      vis.hullMat.emissive.setHex(fHex).multiplyScalar(0.28);
      vis.beaconMat.color.setHex(fHex);
      vis.thrusterMat.color.setHex(fHex).lerp(col.setHex(0xffffff), 0.45);
      vis.beaconRing.rotation.z += dt * 0.85;
    }

    // Deep-Space Defense Stations (up to 16 pooled starforts orbiting their parent Star System or Core)
    const rawStations: StationLike[] = Array.isArray((sim as any).stations) ? (sim as any).stations : [];
    const activeStations: { st: StationLike; vis: StationVis }[] = [];
    for (let i = 0; i < this.stationPool.length; i++) {
      const vis = this.stationPool[i];
      const st = rawStations[i];
      if (!st || st.hp <= 0 || this.surfacePlanetId >= 0) {
        vis.group.visible = false;
        vis.orbitPath.visible = false;
        continue;
      }

      getStationOrbitPos(st, this.time, v1, sim.blueprints, sim.systems, sim.blackHoles);
      const hoverY = 2.6 + Math.sin(this.time * 1.15 + i * 1.25) * 0.45;
      vis.group.position.set(v1.x, v1.y + hoverY, v1.z);
      vis.group.visible = true;
      vis.perimeterRing.position.y = -hoverY;

      const stRadius = Math.max(8, st.radius || 46);
      if (Math.abs(stRadius - vis.perimeterRadius) > 0.25) {
        vis.perimeterRing.geometry.dispose();
        vis.perimeterRing.geometry = new T.RingGeometry(Math.max(1, stRadius - 0.8), stRadius, 48).rotateX(-Math.PI / 2);
        vis.perimeterRadius = stRadius;
      }

      const stHex = FACTIONS[st.faction]?.hex ?? 0x38bdf8;
      const origIdx = typeof st.originPlanet === 'number' ? st.originPlanet : -1;
      const origBp = origIdx >= 0 && origIdx < sim.blueprints.length ? sim.blueprints[origIdx] : undefined;
      const parentSys = origBp ? sim.systems[origBp.systemId] : undefined;
      if (parentSys) {
        getSystemOrbitPos(parentSys, this.time, v2, sim.blackHoles);
        const orbitR = Math.max(
          parentSys.sunRadius + 8,
          Math.min(135, Math.hypot(st.x - parentSys.x, st.z - parentSys.z)),
        );
        vis.orbitPath.visible = true;
        vis.orbitPath.position.set(v2.x, v2.y, v2.z);
        vis.orbitPath.scale.set(orbitR, 1, orbitR);
        vis.orbitPathMat.color.setHex(stHex);
        vis.orbitPathMat.opacity = 0.22;
      } else {
        const orbitR = Math.hypot(st.x, st.z);
        if (orbitR > 1) {
          vis.orbitPath.visible = true;
          vis.orbitPath.position.set(0, 0, 0);
          vis.orbitPath.scale.set(orbitR, 1, orbitR);
          vis.orbitPathMat.color.setHex(stHex);
          vis.orbitPathMat.opacity = 0.14;
        } else {
          vis.orbitPath.visible = false;
        }
      }

      const building = typeof st.readyLedger === 'number' && sim.ledger < st.readyLedger;
      if (building !== vis.isBuilding) {
        vis.isBuilding = building;
        vis.hullMat.wireframe = building;
        vis.accentMat.wireframe = building;
        vis.hullMat.transparent = building;
        vis.accentMat.transparent = building;
        vis.hullMat.needsUpdate = true;
        vis.accentMat.needsUpdate = true;
      }

      if (building) {
        const pulse = 0.5 + 0.5 * Math.sin(this.time * 4.2 + i * 1.1);
        col.setHex(0x38bdf8).lerp(BUILD_AMBER, pulse);
        vis.coreGroup.rotation.y += dt * 0.07;
        vis.weaponRing.rotation.y -= dt * 0.14;
        vis.hullMat.color.copy(col);
        vis.hullMat.emissive.copy(col).multiplyScalar(0.55 + 0.35 * pulse);
        vis.hullMat.opacity = 0.52 + 0.28 * pulse;
        vis.accentMat.color.copy(col);
        vis.accentMat.opacity = 0.65 + 0.3 * pulse;
        vis.perimeterMat.color.copy(col);
        vis.perimeterMat.opacity = 0.1;
      } else {
        vis.coreGroup.rotation.y += dt * 0.2;
        vis.weaponRing.rotation.y -= dt * 0.45;
        vis.hullMat.color.setHex(0x334155);
        vis.hullMat.emissive.setHex(stHex).multiplyScalar(0.24);
        vis.hullMat.opacity = 1;
        vis.accentMat.color.setHex(stHex);
        vis.accentMat.opacity = 1;
        vis.perimeterMat.color.setHex(stHex);
        vis.perimeterMat.opacity = 0.26;
        activeStations.push({ st, vis });
      }
    }

    // Station deployment-range indicators following the live moving Star System(s) of owned planet(s)
    if (this.stationBuildActive && this.stationBuildOwner && this.surfacePlanetId < 0 && this.shipCamFleetId < 0) {
      const pulse = 0.5 + 0.5 * Math.sin(this.time * 2.6);
      this.stationRangeRingMat.opacity = 0.22 + 0.14 * pulse;
      this.stationRangeLineMat.opacity = 0.38 + 0.22 * pulse;

      let rangeIdx = 0;
      const originP =
        this.stationBuildOriginPlanetId >= 0 ? sim.planets[this.stationBuildOriginPlanetId] : undefined;
      if (originP && originP.owner === this.stationBuildOwner) {
        const sys = sim.systems[originP.def.systemId];
        if (sys) {
          let ringGrp = this.stationRangePool[0];
          if (!ringGrp) {
            ringGrp = this.createStationRangeRing();
            this.stationRangePool.push(ringGrp);
            this.stationRangeGroup.add(ringGrp);
          }
          getSystemOrbitPos(sys, this.time, v1, sim.blackHoles);
          ringGrp.position.set(v1.x, v1.y + 0.25, v1.z);
          const safeR = getStationSystemRadius(originP.def, sys, STATION_MAX_RANGE);
          const rangeScale = safeR / (STATION_MAX_RANGE || 135);
          ringGrp.scale.set(rangeScale, 1, rangeScale);
          ringGrp.visible = true;
          rangeIdx = 1;
        }
      } else {
        this.seenRangeSystems.clear();
        for (let i = 0; i < sim.planets.length; i++) {
          const p = sim.planets[i];
          if (p.owner !== this.stationBuildOwner) continue;
          const sysId = p.def.systemId;
          if (this.seenRangeSystems.has(sysId)) continue;
          const sys = sim.systems[sysId];
          if (!sys) continue;
          this.seenRangeSystems.add(sysId);
          let ringGrp = this.stationRangePool[rangeIdx];
          if (!ringGrp) {
            ringGrp = this.createStationRangeRing();
            this.stationRangePool.push(ringGrp);
            this.stationRangeGroup.add(ringGrp);
          }
          getSystemOrbitPos(sys, this.time, v1, sim.blackHoles);
          ringGrp.position.set(v1.x, v1.y + 0.25, v1.z);
          const safeR = getStationSystemRadius(p.def, sys, STATION_MAX_RANGE);
          const rangeScale = safeR / (STATION_MAX_RANGE || 135);
          ringGrp.scale.set(rangeScale, 1, rangeScale);
          ringGrp.visible = true;
          rangeIdx++;
        }
      }
      for (let i = rangeIdx; i < this.stationRangePool.length; i++) {
        this.stationRangePool[i].visible = false;
      }
      this.stationRangeGroup.visible = rangeIdx > 0;
    } else {
      this.stationRangeGroup.visible = false;
    }

    // Active fleets following live orbiting endpoints
    let shipIdx = 0;
    let arcIdx = 0;
    this.activeFleetIds.clear();
    let shipCamFleet: FleetSim | undefined;
    for (const f of sim.fleets) {
      this.activeFleetIds.add(f.id);
      if (f.id === this.shipCamFleetId) shipCamFleet = f;
      const t = sim.fleetProgress(f);
      const fallbackOrigin = this.resolveFleetOrigin(sim, f);
      const isScout = f.mission === 1;
      const isStealth = Boolean(f.isStealth && !f.revealed);
      const isHazard = f.hazardBhId >= 0;
      const fCol = isHazard
        ? new T.Color(0xf43f5e)
        : isStealth
          ? new T.Color(0xc084fc)
          : isScout
            ? new T.Color(0x38bdf8)
            : FACTION_COLS[f.faction] || FACTION_COLS[1];

      if (arcIdx < this.fleetArcPool.length && this.surfacePlanetId < 0) {
        const line = this.fleetArcPool[arcIdx++];
        const pos = line.geometry.attributes.position as T.BufferAttribute;
        const segs = pos.count - 1;
        for (let s = 0; s <= segs; s++) {
          this.curvePoint(f.fromPlanet, f.toPlanet, s / segs, v1, fallbackOrigin);
          pos.setXYZ(s, v1.x, v1.y, v1.z);
        }
        pos.needsUpdate = true;
        (line.material as T.LineBasicMaterial).color.copy(fCol);
        line.visible = true;
      }

      this.curvePoint(f.fromPlanet, f.toPlanet, t, v1, fallbackOrigin);
      this.fleetPosVec.copy(v1);
      if (t <= 0.975) {
        this.curvePoint(f.fromPlanet, f.toPlanet, Math.min(1, t + 0.025), v2, fallbackOrigin);
        v3.copy(v2).sub(v1);
      } else {
        this.curvePoint(f.fromPlanet, f.toPlanet, Math.max(0, t - 0.025), v2, fallbackOrigin);
        v3.copy(v1).sub(v2);
      }
      if (v3.lengthSq() < 1e-6) v3.set(0, 0, 1);
      else v3.normalize();
      q4.setFromUnitVectors(fwdZ, v3);

      let tracked = this.fleetPosMap.get(f.id);
      if (!tracked) {
        tracked = { pos: new T.Vector3(), dir: new T.Vector3() };
        this.fleetPosMap.set(f.id, tracked);
      }
      tracked.pos.copy(v1);
      tracked.dir.copy(v3);

      const wingCount = isScout ? 2 : Math.min(6, Math.max(2, Math.ceil(f.ships / 9)));
      const right = new T.Vector3().crossVectors(v3, upY).normalize();
      for (let w = 0; w < wingCount && shipIdx < 518; w++) {
        // Skip lead ship mesh when viewing from its First-Person Commander Bridge so it never clips the canopy
        if (w === 0 && f.id === this.shipCamFleetId) continue;
        const side = w === 0 ? 0 : w % 2 === 1 ? Math.ceil(w / 2) : -Math.ceil(w / 2);
        const back = Math.abs(side) * 1.9;
        const scale = isScout ? 0.72 : w === 0 ? 1.1 : 0.74;
        v2.copy(v1).addScaledVector(right, side * 1.8).addScaledVector(v3, -back);
        m4.compose(v2, q4, new T.Vector3(scale, scale, scale));
        this.ships.setMatrixAt(shipIdx, m4);
        this.ships.setColorAt(shipIdx++, fCol);
      }

      // Live mid-flight spatial laser interception when enemy assault fleets cross operational hostile Defense Stations
      if (this.surfacePlanetId < 0 && f.mission === 0 && (!f.isStealth || f.revealed) && activeStations.length > 0) {
        for (const { st, vis } of activeStations) {
          if (st.owner === f.owner || st.hp <= 0) continue;
          const stRadius = st.radius || 46;
          const distXZ = Math.hypot(
            this.fleetPosVec.x - vis.group.position.x,
            this.fleetPosVec.z - vis.group.position.z,
          );
          if (distXZ <= stRadius * 1.05) {
            vis.perimeterMat.opacity = 0.56;
            const fireKey = `${st.id}:${f.id}`;
            const lastFire = this.stationFireCd.get(fireKey) ?? -999;
            if (this.time - lastFire >= 0.18) {
              this.stationFireCd.set(fireKey, this.time);

              // Pick the rotating turret emitter closest to the enemy fleet (scaled by 0.38 chassis)
              const ry = vis.weaponRing.rotation.y;
              let bestX = vis.group.position.x;
              let bestZ = vis.group.position.z;
              let bestD2 = Infinity;
              for (const ta of vis.turretAngles) {
                const ang = ta - ry;
                const tx = vis.group.position.x + Math.cos(ang) * 3.5;
                const tz = vis.group.position.z + Math.sin(ang) * 3.5;
                const d2 = (tx - this.fleetPosVec.x) ** 2 + (tz - this.fleetPosVec.z) ** 2;
                if (d2 < bestD2) {
                  bestD2 = d2;
                  bestX = tx;
                  bestZ = tz;
                }
              }

              const stHex = FACTIONS[st.faction]?.hex ?? 0x38bdf8;
              this.turretPosVec.set(bestX, vis.group.position.y + 0.13, bestZ);
              this.stationPosVec.set(
                this.fleetPosVec.x + (Math.random() - 0.5) * 1.4,
                this.fleetPosVec.y + (Math.random() - 0.5) * 1.1,
                this.fleetPosVec.z + (Math.random() - 0.5) * 1.4,
              );
              this.spawnBeam(this.turretPosVec, this.stationPosVec, stHex, 0.2);
              this.spawnBurst(
                this.fleetPosVec.x,
                this.fleetPosVec.y,
                this.fleetPosVec.z,
                5,
                Math.random() < 0.55 ? 0xff9f43 : 0x38bdf8,
                10,
                0.48,
              );

              // Occasional return fire beam from the enemy fleet back at the Defense Station
              if (Math.random() < 0.38) {
                const fHex = FACTIONS[f.faction]?.hex ?? 0xfb7185;
                this.stationPosVec.set(
                  vis.group.position.x + (Math.random() - 0.5) * 1.4,
                  vis.group.position.y + (Math.random() - 0.5) * 0.8,
                  vis.group.position.z + (Math.random() - 0.5) * 1.4,
                );
                this.spawnBeam(this.fleetPosVec, this.stationPosVec, fHex, 0.22);
                this.spawnBurst(this.stationPosVec.x, this.stationPosVec.y, this.stationPosVec.z, 3, 0xffa94d, 7, 0.38);
              }
            }
          }
        }
      }
    }
    for (const id of this.fleetPosMap.keys()) {
      if (!this.activeFleetIds.has(id)) this.fleetPosMap.delete(id);
    }
    if (this.stationFireCd.size > 64) {
      for (const [k, t0] of this.stationFireCd) {
        if (this.time - t0 > 2.0) this.stationFireCd.delete(k);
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

    // When in Planet Surface View, render ONLY the dedicated full-scale PlanetSurfaceScene (zero double-vision!)
    if (mode === 'play' && this.surfacePlanetId >= 0) {
      const ps = sim.planets[this.surfacePlanetId];
      if (ps) {
        this.surfaceScene.update(sim, ps, dt, this.calm);
        this.renderActiveScene(this.surfaceScene.scene, this.surfaceScene.cam, true);
        return;
      }
    }

    // Camera modes
    if (mode === 'title') {
      if (this.shipCamFleetId >= 0) this.exitShipCam();
      const a = this.time * 0.05;
      this.cam.position.set(Math.sin(a) * 620, 320 + Math.sin(a * 1.4) * 35, Math.cos(a) * 620);
      this.cam.lookAt(0, 0, 0);
    } else {
      let inShipCam = false;
      if (this.shipCamFleetId >= 0) {
        const tracked = this.fleetPosMap.get(this.shipCamFleetId);
        let approachingDest = false;
        let approachDestPos: T.Vector3 | null = null;
        if (tracked && shipCamFleet) {
          const destPos = this.planetLivePos[shipCamFleet.toPlanet];
          const destR = sim.blueprints[shipCamFleet.toPlanet]?.radius ?? 2.4;
          const prog = sim.fleetProgress(shipCamFleet);
          if (destPos && (tracked.pos.distanceTo(destPos) <= destR * 3.2 + 5.5 || prog >= 0.91)) {
            approachingDest = true;
            approachDestPos = destPos;
          }
        }
        if (!tracked || approachingDest) {
          this.exitShipCam();
          if (approachDestPos) {
            this.focusPoint(approachDestPos.x, approachDestPos.y, approachDestPos.z, 130);
          }
        } else {
          inShipCam = true;
          this.shipBridgeGroup.visible = true;
          const lookK = 1 - Math.exp(-dt * 14);
          this.shipGoalYaw = T.MathUtils.clamp(this.shipGoalYaw, -1.15, 1.15);
          this.shipGoalPitch = T.MathUtils.clamp(this.shipGoalPitch, -0.48, 0.52);
          this.shipLookYaw = T.MathUtils.clamp(
            this.shipLookYaw + (this.shipGoalYaw - this.shipLookYaw) * lookK,
            -1.15,
            1.15,
          );
          this.shipLookPitch = T.MathUtils.clamp(
            this.shipLookPitch + (this.shipGoalPitch - this.shipLookPitch) * lookK,
            -0.48,
            0.52,
          );

          // Position camera right at the lead starship's commander bridge
          this.cam.position.copy(tracked.pos).addScaledVector(upY, 0.45);
          if (this.shake > 0.005 && !this.calm) {
            this.cam.position.x += (Math.random() - 0.5) * this.shake * 0.35;
            this.cam.position.y += (Math.random() - 0.5) * this.shake * 0.35;
            this.shake *= Math.exp(-dt * 8);
          } else {
            this.shake = 0;
          }

          // Orient forward along flight tangent `dir`, then apply user bridge look offset
          const useUp = Math.abs(tracked.dir.y) > 0.985 ? shipAltUp : upY;
          m4.lookAt(shipZero, tracked.dir, useUp);
          qShip.setFromRotationMatrix(m4);
          shipEuler.set(this.shipLookPitch, this.shipLookYaw, 0, 'YXZ');
          qLook.setFromEuler(shipEuler);
          this.cam.quaternion.copy(qShip).multiply(qLook);

          // Keep cockpit anchored to the ship heading so dragging lets commander look out side/top windows
          this.shipBridgeGroup.quaternion.copy(qLook).invert();

          // Animate subtle holographic trim pulse, amber telemetry, radar sweep & yoke feel
          const holoPulse = 0.52 + 0.09 * Math.sin(this.time * 3.1);
          this.bridgeHoloTrimMat.opacity = holoPulse;
          this.bridgeAmberTrimMat.opacity = 0.50 + 0.10 * Math.sin(this.time * 2.3 + 1.3);
          this.bridgeRadarSweep.rotation.z -= dt * (this.calm ? 0.25 : 1.45);
          this.bridgeYokeGroup.rotation.z = this.calm
            ? 0
            : Math.sin(this.time * 1.4) * 0.012 - this.shipLookYaw * 0.025;
          this.bridgeYokeGroup.rotation.x = this.calm
            ? 0
            : Math.cos(this.time * 1.8) * 0.008;
          if (shipCamFleet) {
            const beaconHex =
              shipCamFleet.isStealth && !shipCamFleet.revealed
                ? 0xc084fc
                : shipCamFleet.mission === 1
                  ? 0x38bdf8
                  : FACTIONS[shipCamFleet.faction]?.hex ?? 0x38bdf8;
            this.bridgeBeaconMat.color.setHex(beaconHex);
            col.setHex(beaconHex);
            this.bridgeHoloGlobeMat.color.copy(col).lerp(HOLO_CYAN_TINT, 0.25);
            this.bridgeHoloCoreMat.color.copy(col);
            this.bridgeHoloRingMat.color.copy(col).lerp(HOLO_WHITE_TINT, 0.35);
            this.bridgeHoloScanMat.color.copy(col).lerp(HOLO_WHITE_TINT, 0.45);
          }

          // Animate floating 3D holographic target-planet projector above center console
          if (this.bridgeHoloGlobe && this.bridgeHoloOrbitRing && this.bridgeHoloScanRing) {
            const holoSpin = this.calm ? 0.15 : 1.0;
            this.bridgeHoloGlobe.rotation.y += dt * 0.68 * holoSpin;
            this.bridgeHoloOrbitRing.rotation.y -= dt * 0.94 * holoSpin;
            const scanY = (this.calm ? 0 : Math.sin(this.time * 2.15)) * 0.064;
            this.bridgeHoloScanRing.position.y = scanY;
            const scanR = Math.sqrt(Math.max(0.18, 1.0 - (scanY / 0.074) * (scanY / 0.074)));
            this.bridgeHoloScanRing.scale.set(scanR, 1, scanR);
          }

          // Animate glowing console status LEDs organically during flight
          if (this.bridgeLedMesh && this.bridgeLedsData.length > 0) {
            for (let i = 0; i < this.bridgeLedsData.length; i++) {
              const led = this.bridgeLedsData[i];
              const pulse = this.calm
                ? 0.68
                : 0.32 + 0.42 * (0.5 + 0.5 * Math.sin(this.time * led.speed + led.phase));
              col.copy(led.baseCol).multiplyScalar(pulse);
              this.bridgeLedMesh.setColorAt(i, col);
            }
            if (this.bridgeLedMesh.instanceColor) {
              this.bridgeLedMesh.instanceColor.needsUpdate = true;
            }
          }

          // Stream warp-dust star streaks past the canopy (-z -> +z)
          const dustPos = this.warpDustLines.geometry.attributes.position as T.BufferAttribute;
          const speedMult = this.calm ? 0.25 : 1.0;
          for (let i = 0; i < this.warpDustData.length; i++) {
            const s = this.warpDustData[i];
            s.z += s.speed * speedMult * dt;
            if (s.z > 6) {
              s.z = -48 - (i % 7) * 1.8;
            }
            const base = i * 2;
            dustPos.setXYZ(base, s.x, s.y, s.z);
            dustPos.setXYZ(base + 1, s.x, s.y, s.z - s.len);
          }
          dustPos.needsUpdate = true;
        }
      }

      if (!inShipCam) {
        this.shipBridgeGroup.visible = false;
        this.cam.up.set(0, 1, 0);
        const k = 1 - Math.exp(-dt * 11);
        if (this.followPlanetId >= 0 && this.surfacePlanetId < 0 && this.shipCamFleetId < 0) {
          const bp = sim.blueprints[this.followPlanetId];
          const sys = bp ? sim.systems[bp.systemId] : undefined;
          if (bp && sys) {
            getPlanetOrbitPos(bp, sys, this.elapsedSec, _followPos, sim.blackHoles);
            this.camGoal.copy(_followPos);
            this.camTarget.lerp(_followPos, 1 - Math.exp(-dt * 12));
          } else {
            this.followPlanetId = -1;
            this.camTarget.lerp(this.camGoal, k);
          }
        } else {
          this.camTarget.lerp(this.camGoal, k);
        }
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
        if (this.shipCamExitBlend > 0.001) {
          this.shipCamExitBlend *= Math.exp(-dt * 7.5);
          if (this.shipCamExitBlend < 0.002) this.shipCamExitBlend = 0;
          this.cam.position.lerp(this.shipCamExitPos, this.shipCamExitBlend);
          this.cam.quaternion.slerp(this.shipCamExitQuat, this.shipCamExitBlend);
        }
        if (this.shake > 0.005 && !this.calm) {
          this.cam.position.x += (Math.random() - 0.5) * this.shake * 4.0;
          this.cam.position.y += (Math.random() - 0.5) * this.shake * 4.0;
          this.shake *= Math.exp(-dt * 8);
        } else this.shake = 0;
      }
    }

    // Keep sky dome and black hole lensing billboards locked to final camera pose with zero 1-frame lag
    if (sky) sky.position.copy(this.cam.position);
    for (let i = 0; i < this.blackHoleVis.length; i++) {
      this.blackHoleVis[i].halo.quaternion.copy(this.cam.quaternion);
    }

    this.renderActiveScene(this.scene, this.cam, false);
  }

  fleetScreenPos(sim: Sim, f: FleetSim): { x: number; y: number; visible: boolean } {
    const t = sim.fleetProgress(f);
    this.curvePoint(f.fromPlanet, f.toPlanet, t, v1, this.resolveFleetOrigin(sim, f));
    return this.project(v1.x, v1.y + 2.4, v1.z);
  }
}
