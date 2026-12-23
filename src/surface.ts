import * as T from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { BIOMES, FACTIONS } from './defs';
import { samplePlanetTerrain, type PlanetBlueprint, type StarSystemBlueprint } from './galaxy';
import { buildShipGeometry } from './models';
import { rng } from './rng';
import type { PlanetSim, Sim } from './sim';

const SURFACE_R = 48; // Full-scale globe radius so aerial flight feels vast and crisp (zero clipping!)
const HP = Math.PI / 2;

type V3 = [number, number, number];

/** PlasticJungle-inspired procedural part builder with vertex colors for crisp articulated rigs. */
function part(
  g: T.BufferGeometry,
  c: string | number,
  p: V3 = [0, 0, 0],
  r: V3 = [0, 0, 0],
  s: V3 | number = 1,
): T.BufferGeometry {
  const geo = g.index ? g.toNonIndexed() : g;
  geo.deleteAttribute('uv');
  geo.applyMatrix4(
    new T.Matrix4().compose(
      new T.Vector3(...p),
      new T.Quaternion().setFromEuler(new T.Euler(...r)),
      typeof s === 'number' ? new T.Vector3(s, s, s) : new T.Vector3(...s),
    ),
  );
  const col = new T.Color(c);
  const n = geo.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) a.set([col.r, col.g, col.b], i * 3);
  geo.setAttribute('color', new T.BufferAttribute(a, 3));
  return geo;
}

const joinGeos = (...gs: T.BufferGeometry[]) => mergeGeometries(gs)!;
const ball = (r: number, d = 10) => new T.SphereGeometry(r, d, Math.ceil(d * 0.7));
const caps = (r: number, l: number) => new T.CapsuleGeometry(r, l, 4, 8);
const tube = (a: number, b: number, h: number, n = 8) => new T.CylinderGeometry(a, b, h, n);
const box = (x: number, y: number, z: number) => new T.BoxGeometry(x, y, z);

/** Articulated Space Trooper upper body (tinted by faction color via instanceColor). */
function buildTrooperBodyGeo(): T.BufferGeometry {
  const A = '#ffffff';
  const B = '#cbd5e1';
  const D = '#64748b';
  const VISOR = '#7dd3fc';
  return joinGeos(
    // Armored torso & belt
    part(caps(0.32, 0.42), A, [0, 1.3, 0], [0, 0, 0], [1.12, 1, 0.85]),
    part(box(0.7, 0.16, 0.54), D, [0, 0.98, 0]),
    // Life-support backpack & antenna
    part(box(0.46, 0.52, 0.24), B, [0, 1.34, -0.34]),
    part(tube(0.025, 0.025, 0.9, 5), D, [-0.16, 1.88, -0.38], [-0.14, 0, 0]),
    // Helmet dome + glowing visor
    part(ball(0.27, 12), A, [0, 1.88, 0.02]),
    part(ball(0.22, 10), VISOR, [0, 1.88, 0.14], [0, 0, 0], [1.05, 0.62, 0.7]),
    // Shoulder pauldrons
    part(ball(0.17, 8), B, [0.38, 1.56, 0]),
    part(ball(0.17, 8), B, [-0.38, 1.56, 0]),
    // Arms holding forward plasma rifle
    part(caps(0.1, 0.44), A, [0.24, 1.32, 0.28], [1.15, 0, -0.35]),
    part(caps(0.1, 0.44), A, [-0.18, 1.3, 0.22], [1.1, 0, 0.3]),
    // Plasma rifle + muzzle
    part(box(0.11, 0.16, 0.85), D, [-0.04, 1.24, 0.56]),
    part(tube(0.045, 0.045, 0.55, 6), VISOR, [-0.04, 1.26, 1.06], [HP, 0, 0]),
  );
}

/** Articulated Trooper Leg (pivots at hip y=0). */
function buildTrooperLegGeo(): T.BufferGeometry {
  return joinGeos(
    part(caps(0.13, 0.3), '#e2e8f0', [0, -0.22, 0]),
    part(caps(0.11, 0.28), '#94a3b8', [0, -0.58, 0]),
    part(box(0.22, 0.18, 0.4), '#475569', [0, -0.84, 0.08]),
  );
}

/** PlasticJungle-inspired Alien Beetle / Strider Wildlife (biome-colored carapace + glowing eyes + horns). */
function buildWildlifeBodyGeo(biome: number): T.BufferGeometry {
  const palettes: [string, string, string, string][] = [
    ['#2b8a62', '#174d3b', '#5fe0a5', '#ffd36b'], // Terran: Emerald Jungle Beetle
    ['#a3341f', '#52150d', '#f97316', '#fde047'], // Volcanic: Magma Scorpion
    ['#38bdf8', '#1e3a8a', '#bae6fd', '#f472b6'], // Crystal: Frost Strider
    ['#8b5cf6', '#3b0764', '#d8b4fe', '#38bdf8'], // Nebula: Void Stalker
    ['#eab308', '#713f12', '#fef08a', '#38bdf8'], // Relic: Golden Scarab
  ];
  const [main, dark, hi, eye] = palettes[biome % palettes.length];
  return joinGeos(
    // Segmented abdomen + dorsal ridge
    part(ball(0.85, 14), main, [0, 0.92, -0.45], [0, 0, 0], [1.02, 0.72, 1.38]),
    part(box(0.08, 0.14, 2.0), dark, [0, 1.54, -0.45]),
    // Thorax + head
    part(ball(0.66, 12), hi, [0, 0.92, 0.68], [0, 0, 0], [1.08, 0.72, 0.68]),
    part(ball(0.4, 10), dark, [0, 0.8, 1.24], [0, 0, 0], [1.05, 0.82, 0.95]),
    // Glowing alien eyes
    part(ball(0.11, 6), eye, [0.32, 0.94, 1.42]),
    part(ball(0.11, 6), eye, [-0.32, 0.94, 1.42]),
    // Curved horn / mandibles
    part(new T.ConeGeometry(0.18, 1.25, 7), dark, [0, 1.28, 1.76], [0.85, 0, 0]),
    part(new T.ConeGeometry(0.1, 0.55, 6), hi, [0, 1.44, 1.05], [0.4, 0, 0]),
  );
}

/** Alternating 3-leg tripod set for alien ground wildlife (PlasticJungle insect gait). */
function buildWildlifeLegsGeo(biome: number, sideFlip: number): T.BufferGeometry {
  const darks = ['#174d3b', '#52150d', '#1e3a8a', '#3b0764', '#713f12'];
  const c = darks[biome % darks.length];
  const specs: [number, number, number][] = [
    [sideFlip, 0.62, 0.48],
    [-sideFlip, 0.0, 0.0],
    [sideFlip, -0.62, -0.48],
  ];
  const gs: T.BufferGeometry[] = [];
  for (const [s, z, fan] of specs) {
    const a = new T.Vector3(s * 0.18, 0.68, z);
    const k = new T.Vector3(s * 0.88, 1.18, z + fan * 0.45);
    const f = new T.Vector3(s * 1.45, 0.05, z + fan);
    for (const [p, q, r] of [
      [a, k, 0.11] as const,
      [k, f, 0.08] as const,
    ]) {
      const m = p.clone().add(q).multiplyScalar(0.5);
      const e = new T.Euler().setFromQuaternion(
        new T.Quaternion().setFromUnitVectors(new T.Vector3(0, 1, 0), q.clone().sub(p).normalize()),
      );
      gs.push(part(new T.CylinderGeometry(r * 0.65, r, p.distanceTo(q), 5), c, [m.x, m.y, m.z], [e.x, e.y, e.z]));
    }
  }
  return joinGeos(...gs);
}

/** Alien Sky Flyer body & flapping wing. */
function buildFlyerBodyGeo(biome: number): T.BufferGeometry {
  const cols = ['#38bdf8', '#fb923c', '#a78bfa', '#f472b6', '#fde047'];
  const hi = cols[biome % cols.length];
  return joinGeos(
    part(ball(0.32, 10), '#1e293b', [0, 0, 0.15], [0, 0, 0], [0.9, 0.85, 1.4]),
    part(ball(0.24, 8), hi, [0, 0.04, 0.62]),
    part(new T.ConeGeometry(0.14, 0.9, 6), hi, [0, -0.05, -0.82], [-HP, 0, 0]),
  );
}

function buildFlyerWingGeo(biome: number, side: number): T.BufferGeometry {
  const cols = ['#bae6fd', '#fed7aa', '#e9d5ff', '#fbcfe8', '#fef08a'];
  const c = cols[biome % cols.length];
  return part(ball(0.55, 8), c, [side * 0.85, 0, 0], [0, -side * 0.25, 0], [1.45, 0.04, 0.55]);
}

interface SurfacePoi {
  label: string;
  dir: T.Vector3;
  height: number;
}

interface SurfaceBeam {
  a: T.Vector3;
  b: T.Vector3;
  t: number;
  max: number;
  c: T.Color;
}

interface SurfaceSpark {
  p: T.Vector3;
  v: T.Vector3;
  life: number;
  max: number;
  size: number;
  c: T.Color;
}

interface CritterState {
  dir: T.Vector3;
  axis: T.Vector3;
  speed: number;
  phase: number;
  scale: number;
}

const m4 = new T.Matrix4();
const m4b = new T.Matrix4();
const q4 = new T.Quaternion();
const q4b = new T.Quaternion();
const v1 = new T.Vector3();
const v2 = new T.Vector3();
const v3 = new T.Vector3();
const v4 = new T.Vector3();
const upY = new T.Vector3(0, 1, 0);
const fwdZ = new T.Vector3(0, 0, 1);
const col = new T.Color();

/**
 * Dedicated Three.js Scene rendered EXCLUSIVELY when inspecting a planet.
 * Features:
 * - True spherical Day / Twilight / Night sky (opposite side of Sun reveals stars, Milky Way nebula & moons!)
 * - PlasticJungle-inspired articulated Space Troopers with animated walking legs
 * - Biome-matched roaming Alien Wildlife & flapping Sky Flyers
 */
export class PlanetSurfaceScene {
  scene = new T.Scene();
  cam = new T.PerspectiveCamera(56, 1, 0.3, 1400);

  planetId = -1;
  walkNormal = new T.Vector3(0.24, 0.9, 0.36).normalize();
  walkYaw = 0.25;
  walkPitch = -0.3;
  aerialAlt = 1.38; // [1.22 .. 1.95] * SURFACE_R — always well above mountains & trees

  private sunDir = new T.Vector3(0.55, 0.45, -0.7).normalize();
  private dayFactor = 1;
  private walkVelF = 0;
  private walkVelR = 0;
  private time = 0;
  private battleTimer = 0;
  private shake = 0;

  private worldGroup = new T.Group();
  private disposableGeos: T.BufferGeometry[] = [];
  private disposableMats: T.Material[] = [];

  private skyMat!: T.ShaderMaterial;
  private sunLight!: T.DirectionalLight;
  private hemiLight!: T.HemisphereLight;
  private nightFill!: T.DirectionalLight;
  private clouds!: T.InstancedMesh;
  private cloudDirs: { d: T.Vector3; axis: T.Vector3; s: number }[] = [];

  // Articulated Troops (body + left leg + right leg)
  private troopBodies!: T.InstancedMesh;
  private troopLegsL!: T.InstancedMesh;
  private troopLegsR!: T.InstancedMesh;

  // Alien Ground Wildlife (body + alternating tripod legs A/B)
  private wildBodies!: T.InstancedMesh;
  private wildLegsA!: T.InstancedMesh;
  private wildLegsB!: T.InstancedMesh;
  private critters: CritterState[] = [];

  // Alien Sky Flyers (body + flapping left/right wings)
  private flyerBodies!: T.InstancedMesh;
  private flyerWingsL!: T.InstancedMesh;
  private flyerWingsR!: T.InstancedMesh;
  private flyers: CritterState[] = [];

  private orbitShuttles!: T.InstancedMesh;
  private shieldDome!: T.Mesh;
  private warpBeam!: T.Mesh;
  private shipyardRing!: T.Group;
  private pois: SurfacePoi[] = [];

  private beams!: T.InstancedMesh;
  private sparks!: T.InstancedMesh;
  private beamList: SurfaceBeam[] = [];
  private sparkList: SurfaceSpark[] = [];

  constructor() {
    // Realistic spherical Day / Twilight / Night atmospheric + cosmic sky dome
    this.skyMat = new T.ShaderMaterial({
      side: T.BackSide,
      depthWrite: false,
      uniforms: {
        uTop: { value: new T.Color(0x164e8f) },
        uHor: { value: new T.Color(0x9ce2f8) },
        uSunDir: { value: this.sunDir.clone() },
        uSunCol: { value: new T.Color(0xfff1bf) },
        uLocalUp: { value: new T.Vector3(0, 1, 0) },
        uDay: { value: 1.0 },
        uTime: { value: 0 },
      },
      vertexShader: `
        varying vec3 vDir;
        void main() {
          vDir = normalize(position);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        varying vec3 vDir;
        uniform vec3 uTop, uHor, uSunDir, uSunCol, uLocalUp;
        uniform float uDay, uTime;

        float hash3(vec3 p) { return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453); }

        void main() {
          vec3 d = normalize(vDir);
          float elev = dot(d, normalize(uLocalUp));
          float h = smoothstep(-0.28, 0.52, elev);

          // Day sky gradient
          vec3 daySky = mix(uHor, uTop, h);

          // Deep cosmic night sky (visible on the dark side of the planet!)
          vec3 nightSky = mix(vec3(0.025, 0.04, 0.11), vec3(0.008, 0.012, 0.038), h);

          // Milky Way galactic nebula band arching across the night sky
          float band = exp(-pow(dot(d, normalize(vec3(0.45, 0.72, 0.52))) * 3.8, 2.0));
          float nebNoise = 0.5 + 0.5 * sin(d.x * 9.0 + d.z * 7.0) * cos(d.y * 8.0 - d.x * 5.0);
          vec3 milkyWay = mix(vec3(0.09, 0.18, 0.42), vec3(0.32, 0.14, 0.46), nebNoise) * band * 0.72;

          // Twilight sunset glow near the day/night terminator
          float twilight = exp(-pow((uDay - 0.35) * 3.8, 2.0)) * smoothstep(0.45, -0.1, elev);
          vec3 sunsetCol = vec3(0.95, 0.36, 0.18) * twilight * 0.75;

          vec3 c = mix(nightSky + milkyWay, daySky, uDay) + sunsetCol;

          // Sun disc & corona (fades naturally as the sun dips behind the planet horizon)
          float sd = dot(d, normalize(uSunDir));
          float sunVis = smoothstep(-0.18, 0.12, elev + 0.25) * smoothstep(0.05, 0.38, uDay);
          float disc = smoothstep(0.992, 0.995, sd) * sunVis;
          c += uSunCol * (pow(max(0.0, sd), 36.0) * 0.55 + pow(max(0.0, sd), 6.0) * 0.16) * sunVis + disc * uSunCol * 2.5;

          // Distant sister moon / ringed gas giant visible in the night sky
          vec3 moonDir = normalize(-uSunDir * 0.65 + vec3(0.5, 0.55, 0.25));
          float md = dot(d, moonDir);
          float moonDisc = smoothstep(0.9945, 0.9958, md);
          float moonLit = smoothstep(-0.2, 0.5, dot(normalize(d - moonDir * md), uSunDir) + 0.35);
          c += vec3(0.75, 0.85, 1.0) * moonDisc * (0.25 + 0.75 * moonLit) * (1.0 - uDay * 0.65);

          // Multi-layer starfield: bright & crisp on the night side, subtle at zenith during day
          float starVis = mix(1.0, smoothstep(0.2, 0.82, elev) * 0.45, uDay);
          vec3 g1 = d * 155.0;
          float r1 = hash3(floor(g1));
          float s1 = step(0.985, r1) * smoothstep(0.36, 0.0, length(fract(g1) - 0.5));
          vec3 g2 = d * 280.0;
          float r2 = hash3(floor(g2));
          float s2 = step(0.989, r2) * smoothstep(0.32, 0.0, length(fract(g2) - 0.5));
          float twk = 0.68 + 0.32 * sin(uTime * 1.9 + r1 * 620.0);
          vec3 starCol = mix(vec3(0.75, 0.88, 1.0), vec3(1.0, 0.9, 0.72), fract(r1 * 17.3));
          c += starCol * (s1 * twk * 1.35 + s2 * 0.75) * starVis * (1.0 - disc);

          gl_FragColor = vec4(c, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    });
    const sky = new T.Mesh(new T.SphereGeometry(980, 36, 24), this.skyMat);
    sky.name = 'surface-sky';
    this.scene.add(sky);

    this.hemiLight = new T.HemisphereLight(0xd4ebff, 0x3b3348, 1.15);
    this.sunLight = new T.DirectionalLight(0xfff3d4, 2.3);
    this.sunLight.position.copy(this.sunDir).multiplyScalar(280);
    // Soft cool moonlight / starlight fill on the night side so landmarks & wildlife stay readable
    this.nightFill = new T.DirectionalLight(0x6088d8, 0.42);
    this.nightFill.position.copy(this.sunDir).multiplyScalar(-220);
    this.scene.add(this.hemiLight, this.sunLight, this.nightFill, this.worldGroup);

    // Battle VFX pools (dedicated to Surface Scene)
    this.beams = new T.InstancedMesh(
      new T.CylinderGeometry(0.28, 0.28, 1, 5).translate(0, 0.5, 0),
      new T.MeshBasicMaterial({ transparent: true, blending: T.AdditiveBlending, depthWrite: false, toneMapped: false }),
      96,
    );
    this.beams.frustumCulled = false;
    this.beams.count = 0;
    this.beams.setColorAt(0, col.setHex(0xffffff));
    this.scene.add(this.beams);

    this.sparks = new T.InstancedMesh(
      new T.OctahedronGeometry(0.75, 0),
      new T.MeshBasicMaterial({ toneMapped: false }),
      420,
    );
    this.sparks.frustumCulled = false;
    this.sparks.count = 0;
    this.sparks.setColorAt(0, col.setHex(0xffffff));
    this.scene.add(this.sparks);
  }

  getDayPhase(): '☀ Day Side' | '◐ Twilight' | '✦ Night Side' {
    if (this.dayFactor > 0.62) return '☀ Day Side';
    if (this.dayFactor > 0.22) return '◐ Twilight';
    return '✦ Night Side';
  }

  resize(aspect: number): void {
    this.cam.aspect = aspect;
    this.cam.updateProjectionMatrix();
  }

  private clearWorld(): void {
    this.worldGroup.clear();
    for (const g of this.disposableGeos) g.dispose();
    for (const m of this.disposableMats) m.dispose();
    this.disposableGeos = [];
    this.disposableMats = [];
    this.pois = [];
    this.critters = [];
    this.flyers = [];
    this.beamList = [];
    this.sparkList = [];
  }

  private keepGeo<G extends T.BufferGeometry>(g: G): G {
    this.disposableGeos.push(g);
    return g;
  }

  private keepMat<M extends T.Material>(m: M): M {
    this.disposableMats.push(m);
    return m;
  }

  /** Build the lush full-scale 48-unit world for the selected planet. */
  loadPlanet(bp: PlanetBlueprint, sys: StarSystemBlueprint): void {
    this.clearWorld();
    this.planetId = bp.id;
    this.walkNormal.set(0.22, 0.91, 0.35).normalize();
    this.walkYaw = 0.28;
    this.walkPitch = -0.32;
    this.aerialAlt = 1.38;
    this.walkVelF = 0;
    this.walkVelR = 0;
    this.shake = 0;

    // Orient sun direction toward the star system's Sun (with gentle elevation tilt so day & night hemispheres are clear!)
    const toSunX = sys.x - bp.x;
    const toSunZ = sys.z - bp.z;
    const len = Math.hypot(toSunX, toSunZ) || 1;
    this.sunDir.set((toSunX / len) * 0.82, 0.56, (toSunZ / len) * 0.82).normalize();
    this.sunLight.position.copy(this.sunDir).multiplyScalar(280);
    this.nightFill.position.copy(this.sunDir).multiplyScalar(-220);

    const pal = BIOMES[bp.biome].palette;
    const rr = rng(bp.seed + 777);

    // Update sky & sunlight to match the planet's biome & parent Sun spectral class
    this.skyMat.uniforms.uTop.value.setHex(pal.skyTop);
    this.skyMat.uniforms.uHor.value.setHex(pal.skyHorizon);
    this.skyMat.uniforms.uSunCol.value.setHex(sys.color);
    this.skyMat.uniforms.uSunDir.value.copy(this.sunDir);
    this.sunLight.color.setHex(sys.color);

    // 1. High-detail sculpted 3D globe terrain (48-unit radius)
    const raw = new T.IcosahedronGeometry(1, 20);
    const geo = this.keepGeo(raw.index ? raw.toNonIndexed() : raw);
    const pos = geo.attributes.position;
    const cols = new Float32Array(pos.count * 3);
    const cA = new T.Color();
    const cB = new T.Color();

    for (let i = 0; i < pos.count; i += 3) {
      let avgH = 0;
      for (let j = 0; j < 3; j++) {
        v1.fromBufferAttribute(pos, i + j).normalize();
        const h = samplePlanetTerrain(v1.x, v1.y, v1.z, bp.seed, bp.biome);
        avgH += h / 3;
        const rad = SURFACE_R * (1 + h * 0.72);
        pos.setXYZ(i + j, v1.x * rad, v1.y * rad, v1.z * rad);
      }
      cA.setHex(pal.low)
        .lerp(cB.setHex(pal.mid), T.MathUtils.smoothstep(avgH, -0.04, 0.06))
        .lerp(cB.setHex(pal.high), T.MathUtils.smoothstep(avgH, 0.06, 0.14))
        .lerp(cB.setHex(pal.peak), T.MathUtils.smoothstep(avgH, 0.14, 0.21));
      for (let j = 0; j < 3; j++) {
        cols[(i + j) * 3] = cA.r;
        cols[(i + j) * 3 + 1] = cA.g;
        cols[(i + j) * 3 + 2] = cA.b;
      }
    }
    geo.setAttribute('color', new T.BufferAttribute(cols, 3));
    geo.computeVertexNormals();

    const groundMat = this.keepMat(
      new T.MeshStandardMaterial({
        vertexColors: true,
        roughness: bp.biome === 2 || bp.biome === 3 ? 0.48 : 0.82,
        metalness: bp.biome === 4 ? 0.22 : 0.04,
        flatShading: true,
      }),
    );
    this.worldGroup.add(new T.Mesh(geo, groundMat));

    // 2. Ocean / Lava sea shell
    const seaGeo = this.keepGeo(new T.IcosahedronGeometry(SURFACE_R * 0.996, 12));
    const seaMat = this.keepMat(
      new T.MeshStandardMaterial({
        color: pal.water,
        emissive: bp.biome === 1 ? 0xb82e00 : 0x000000,
        emissiveIntensity: bp.biome === 1 ? 0.7 : 0,
        roughness: bp.biome === 1 ? 0.35 : 0.16,
        metalness: 0.2,
        transparent: bp.biome !== 1,
        opacity: bp.biome === 1 ? 1 : 0.85,
        flatShading: true,
      }),
    );
    this.worldGroup.add(new T.Mesh(seaGeo, seaMat));

    // 3. Biome Flora / Crystal / Monolith Landmarks scattered across land continents
    const propGeo = this.keepGeo(
      bp.biome === 0
        ? new T.ConeGeometry(0.9, 3.2, 5).translate(0, 1.5, 0)
        : bp.biome === 2
          ? new T.OctahedronGeometry(0.85, 0).scale(0.8, 2.3, 0.8).translate(0, 1.6, 0)
          : bp.biome === 4
            ? new T.BoxGeometry(0.8, 3.6, 0.8).translate(0, 1.8, 0)
            : new T.DodecahedronGeometry(1.1, 0).scale(1.0, 1.35, 1.0).translate(0, 0.9, 0),
    );
    const propMat = this.keepMat(
      new T.MeshStandardMaterial({
        color: bp.biome === 0 ? 0x2f944e : bp.biome === 2 ? pal.gem : bp.biome === 4 ? 0xffd166 : pal.high,
        emissive: bp.biome === 2 || bp.biome === 4 ? pal.gem : 0x000000,
        emissiveIntensity: bp.biome === 2 || bp.biome === 4 ? 0.5 : 0,
        roughness: bp.biome === 2 ? 0.24 : 0.76,
        flatShading: true,
      }),
    );
    const propCount = 220;
    const props = new T.InstancedMesh(propGeo, propMat, propCount);
    let placed = 0;
    for (let i = 0; i < propCount * 4 && placed < propCount; i++) {
      const th = rr() * Math.PI * 2;
      const ph = Math.acos(rr() * 2 - 1);
      const nx = Math.sin(ph) * Math.cos(th);
      const ny = Math.cos(ph);
      const nz = Math.sin(ph) * Math.sin(th);
      const h = samplePlanetTerrain(nx, ny, nz, bp.seed, bp.biome);
      if (h < 0.005) continue;
      if (ny > 0.96) continue;
      const rad = SURFACE_R * (1 + h * 0.72);
      v1.set(nx * rad, ny * rad, nz * rad);
      q4.setFromUnitVectors(upY, v2.set(nx, ny, nz));
      const s = 0.65 + rr() * 0.95;
      m4.compose(v1, q4, v3.set(s, s * (0.85 + rr() * 0.45), s));
      props.setMatrixAt(placed++, m4);
    }
    props.count = placed;
    props.instanceMatrix.needsUpdate = true;
    this.worldGroup.add(props);

    // 4. Illuminated Command Citadel at the North Pole (glows brightly on the night side!)
    const poleH = Math.max(0, samplePlanetTerrain(0, 1, 0, bp.seed, bp.biome));
    const citadel = new T.Group();
    const pad = new T.Mesh(
      this.keepGeo(new T.CylinderGeometry(5.6, 6.4, 0.9, 20)),
      this.keepMat(new T.MeshStandardMaterial({ color: 0x1e293b, metalness: 0.6, roughness: 0.4 })),
    );
    const dome = new T.Mesh(
      this.keepGeo(new T.SphereGeometry(3.5, 16, 12, 0, Math.PI * 2, 0, Math.PI / 2)),
      this.keepMat(
        new T.MeshStandardMaterial({
          color: 0xeef6ff,
          emissive: pal.atmo,
          emissiveIntensity: 0.65,
          roughness: 0.22,
          metalness: 0.4,
        }),
      ),
    );
    dome.position.y = 0.35;
    const spire = new T.Mesh(
      this.keepGeo(new T.CylinderGeometry(0.28, 0.45, 7.5, 6)),
      this.keepMat(new T.MeshBasicMaterial({ color: pal.gem })),
    );
    spire.position.y = 4.2;
    citadel.add(pad, dome, spire);
    citadel.position.set(0, SURFACE_R * (1 + poleH * 0.72), 0);
    this.worldGroup.add(citadel);
    this.pois.push({ label: 'Command Citadel', dir: new T.Vector3(0, 1, 0), height: SURFACE_R + 7.5 });

    // 5. Three Secondary Colony Outposts (spanning both day & night hemispheres)
    const outMat = this.keepMat(
      new T.MeshStandardMaterial({
        color: 0xdbeafe,
        emissive: pal.atmo,
        emissiveIntensity: 0.55,
        metalness: 0.45,
        roughness: 0.35,
      }),
    );
    const outGeo = this.keepGeo(new T.BoxGeometry(3.4, 2.0, 3.4));
    const outDirs = [
      new T.Vector3(0.72, 0.58, 0.38).normalize(),
      new T.Vector3(-0.7, 0.55, 0.45).normalize(),
      new T.Vector3(0.16, -0.45, -0.88).normalize(), // Southern/Night-side Outpost!
    ];
    const outNames = ['Mining Relay', 'Defense Pylon', 'Nightside Observatory'];
    outDirs.forEach((dir, idx) => {
      const h = Math.max(0, samplePlanetTerrain(dir.x, dir.y, dir.z, bp.seed, bp.biome));
      const mesh = new T.Mesh(outGeo, outMat);
      mesh.position.copy(dir).multiplyScalar(SURFACE_R * (1 + h * 0.72) + 0.6);
      mesh.quaternion.setFromUnitVectors(upY, dir);
      this.worldGroup.add(mesh);
      this.pois.push({ label: outNames[idx], dir, height: SURFACE_R + 4.8 });
    });

    // 6. Soft drifting 3D cloud puffs
    const cloudGeo = this.keepGeo(new T.IcosahedronGeometry(3.4, 1));
    const cloudMat = this.keepMat(
      new T.MeshLambertMaterial({ color: 0xffffff, transparent: true, opacity: 0.58, flatShading: true }),
    );
    this.clouds = new T.InstancedMesh(cloudGeo, cloudMat, 22);
    this.cloudDirs = Array.from({ length: 22 }, () => {
      const d = new T.Vector3(rr() - 0.5, rr() - 0.5, rr() - 0.5).normalize();
      const axis = new T.Vector3(rr() - 0.5, rr() - 0.5, rr() - 0.5).normalize();
      return { d, axis, s: 0.8 + rr() * 1.1 };
    });
    this.worldGroup.add(this.clouds);

    // 7. Upgradeable Orbital Structures (Shield Dome, Shipyard Ring, Warp Beam)
    this.shieldDome = new T.Mesh(
      this.keepGeo(new T.IcosahedronGeometry(SURFACE_R * 1.16, 3)),
      this.keepMat(
        new T.MeshBasicMaterial({
          color: 0x67e8f9,
          wireframe: true,
          transparent: true,
          opacity: 0.22,
          blending: T.AdditiveBlending,
          depthWrite: false,
        }),
      ),
    );
    this.shieldDome.visible = false;
    this.worldGroup.add(this.shieldDome);

    this.shipyardRing = new T.Group();
    this.shipyardRing.add(
      new T.Mesh(
        this.keepGeo(new T.TorusGeometry(SURFACE_R * 1.52, 0.65, 8, 56).rotateX(Math.PI / 2)),
        this.keepMat(new T.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.55, roughness: 0.35 })),
      ),
    );
    this.shipyardRing.visible = false;
    this.worldGroup.add(this.shipyardRing);

    this.warpBeam = new T.Mesh(
      this.keepGeo(new T.CylinderGeometry(0.6, 1.8, 180, 10, 1, true).translate(0, 90, 0)),
      this.keepMat(
        new T.MeshBasicMaterial({
          color: 0x7df0ff,
          transparent: true,
          opacity: 0.3,
          blending: T.AdditiveBlending,
          depthWrite: false,
          side: T.DoubleSide,
        }),
      ),
    );
    this.warpBeam.position.y = SURFACE_R;
    this.warpBeam.visible = false;
    this.worldGroup.add(this.warpBeam);

    // 8. PlasticJungle-Inspired Articulated Space Troopers (Body + Left Leg + Right Leg)
    const troopMat = this.keepMat(
      new T.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.42,
        metalness: 0.22,
        emissive: 0x0f172a,
        emissiveIntensity: 0.25,
      }),
    );
    const tBodyGeo = this.keepGeo(buildTrooperBodyGeo());
    const tLegGeo = this.keepGeo(buildTrooperLegGeo());
    this.troopBodies = new T.InstancedMesh(tBodyGeo, troopMat, 28);
    this.troopLegsL = new T.InstancedMesh(tLegGeo, troopMat, 28);
    this.troopLegsR = new T.InstancedMesh(tLegGeo, troopMat, 28);
    for (const im of [this.troopBodies, this.troopLegsL, this.troopLegsR]) {
      im.frustumCulled = false;
      im.setColorAt(0, col.setHex(0x38bdf8));
      this.worldGroup.add(im);
    }

    // 9. PlasticJungle-Inspired Biome Alien Wildlife (Ground Beetles/Striders + Sky Flyers)
    const wildMat = this.keepMat(
      new T.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.38,
        metalness: 0.14,
        emissive: pal.gem,
        emissiveIntensity: 0.16,
      }),
    );
    const wBodyGeo = this.keepGeo(buildWildlifeBodyGeo(bp.biome));
    const wLegAGeo = this.keepGeo(buildWildlifeLegsGeo(bp.biome, 1));
    const wLegBGeo = this.keepGeo(buildWildlifeLegsGeo(bp.biome, -1));
    const wildCount = 18;
    this.wildBodies = new T.InstancedMesh(wBodyGeo, wildMat, wildCount);
    this.wildLegsA = new T.InstancedMesh(wLegAGeo, wildMat, wildCount);
    this.wildLegsB = new T.InstancedMesh(wLegBGeo, wildMat, wildCount);
    for (const im of [this.wildBodies, this.wildLegsA, this.wildLegsB]) {
      im.frustumCulled = false;
      this.worldGroup.add(im);
    }
    for (let i = 0; i < wildCount; i++) {
      const dir = new T.Vector3(rr() - 0.5, rr() - 0.5, rr() - 0.5).normalize();
      const axis = new T.Vector3(rr() - 0.5, rr() - 0.5, rr() - 0.5).cross(dir).normalize();
      this.critters.push({
        dir,
        axis: axis.lengthSq() > 0.01 ? axis : new T.Vector3(0, 1, 0),
        speed: 0.03 + rr() * 0.035,
        phase: rr() * Math.PI * 2,
        scale: 0.85 + rr() * 0.55,
      });
    }

    // Sky Flyers (flapping alien winged creatures)
    const flyerMat = this.keepMat(
      new T.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.35,
        emissive: pal.atmo,
        emissiveIntensity: 0.28,
      }),
    );
    const fBodyGeo = this.keepGeo(buildFlyerBodyGeo(bp.biome));
    const fWingLGeo = this.keepGeo(buildFlyerWingGeo(bp.biome, -1));
    const fWingRGeo = this.keepGeo(buildFlyerWingGeo(bp.biome, 1));
    const flyerCount = 14;
    this.flyerBodies = new T.InstancedMesh(fBodyGeo, flyerMat, flyerCount);
    this.flyerWingsL = new T.InstancedMesh(fWingLGeo, flyerMat, flyerCount);
    this.flyerWingsR = new T.InstancedMesh(fWingRGeo, flyerMat, flyerCount);
    for (const im of [this.flyerBodies, this.flyerWingsL, this.flyerWingsR]) {
      im.frustumCulled = false;
      this.worldGroup.add(im);
    }
    for (let i = 0; i < flyerCount; i++) {
      const dir = new T.Vector3(rr() - 0.5, rr() - 0.5, rr() - 0.5).normalize();
      const axis = new T.Vector3(rr() - 0.5, rr() - 0.5, rr() - 0.5).cross(dir).normalize();
      this.flyers.push({
        dir,
        axis: axis.lengthSq() > 0.01 ? axis : new T.Vector3(0, 1, 0),
        speed: 0.09 + rr() * 0.06,
        phase: rr() * Math.PI * 2,
        scale: 0.9 + rr() * 0.65,
      });
    }

    // 10. Orbiting Defense Starfighters
    const shuttleGeo = this.keepGeo(buildShipGeometry().scale(0.85, 0.85, 0.85));
    const shuttleMat = this.keepMat(
      new T.MeshStandardMaterial({ vertexColors: true, roughness: 0.28, metalness: 0.38, flatShading: true }),
    );
    this.orbitShuttles = new T.InstancedMesh(shuttleGeo, shuttleMat, 14);
    this.orbitShuttles.frustumCulled = false;
    this.orbitShuttles.setColorAt(0, col.setHex(0x38bdf8));
    this.worldGroup.add(this.orbitShuttles);
  }

  look(dx: number, dy: number): void {
    this.walkYaw -= dx * 0.0055;
    this.walkPitch = T.MathUtils.clamp(this.walkPitch - dy * 0.005, -1.22, 1.18);
  }

  fly(fwd: number, right: number, dt: number): void {
    const damp = 1 - Math.exp(-dt * 7.5);
    this.walkVelF += (fwd - this.walkVelF) * damp;
    this.walkVelR += (right - this.walkVelR) * damp;
    if (Math.abs(this.walkVelF) < 0.004 && Math.abs(this.walkVelR) < 0.004) return;

    const ref = Math.abs(this.walkNormal.y) > 0.92 ? new T.Vector3(1, 0, 0) : new T.Vector3(0, 1, 0);
    const east = new T.Vector3().crossVectors(ref, this.walkNormal).normalize();
    const north = new T.Vector3().crossVectors(this.walkNormal, east).normalize();
    const heading = new T.Vector3()
      .addScaledVector(north, Math.cos(this.walkYaw))
      .addScaledVector(east, Math.sin(this.walkYaw))
      .normalize();
    const strafe = new T.Vector3().crossVectors(heading, this.walkNormal).normalize();

    const spd = 0.62 * dt;
    this.walkNormal
      .addScaledVector(heading, this.walkVelF * spd)
      .addScaledVector(strafe, this.walkVelR * spd)
      .normalize();
  }

  /** Adjust altitude; returns true when scrolling out past max altitude to exit back to galaxy. */
  zoom(delta: number): boolean {
    if (delta > 0 && this.aerialAlt >= 1.9) return true;
    this.aerialAlt = T.MathUtils.clamp(this.aerialAlt + Math.sign(delta) * 0.1, 1.24, 1.95);
    return false;
  }

  update(sim: Sim, ps: PlanetSim, dt: number, calm: boolean): void {
    this.time += dt;
    this.skyMat.uniforms.uTime.value = this.time;

    // Real spherical Day / Twilight / Night lighting based on where you are relative to the Sun!
    const sunDot = this.walkNormal.dot(this.sunDir);
    this.dayFactor = T.MathUtils.smoothstep(sunDot, -0.24, 0.30);
    this.skyMat.uniforms.uLocalUp.value.copy(this.walkNormal);
    this.skyMat.uniforms.uDay.value = this.dayFactor;
    this.hemiLight.intensity = 0.28 + this.dayFactor * 0.92;
    this.sunLight.intensity = 0.45 + this.dayFactor * 1.95;

    // Update orbital structures to match planet's live on-chain state
    const fHex = FACTIONS[ps.faction].hex;
    this.shieldDome.visible = ps.shield > 0;
    if (this.shieldDome.visible) {
      this.shieldDome.rotation.y += dt * 0.12;
      (this.shieldDome.material as T.MeshBasicMaterial).color.setHex(fHex);
    }
    this.shipyardRing.visible = ps.shipyard > 0;
    if (this.shipyardRing.visible) this.shipyardRing.rotation.y -= dt * 0.18;
    this.warpBeam.visible = ps.warpGate > 0;

    // Drift 3D clouds smoothly above the atmosphere
    for (let i = 0; i < this.cloudDirs.length; i++) {
      const cd = this.cloudDirs[i];
      cd.d.applyAxisAngle(cd.axis, dt * 0.018);
      v1.copy(cd.d).multiplyScalar(SURFACE_R * 1.12);
      q4.setFromUnitVectors(upY, cd.d);
      m4.compose(v1, q4, v2.set(cd.s * 1.6, cd.s * 0.45, cd.s * 1.2));
      this.clouds.setMatrixAt(i, m4);
    }
    this.clouds.instanceMatrix.needsUpdate = true;

    // Animate Articulated Space Troopers with real walking leg strides!
    const troopCount = Math.min(28, Math.max(ps.ships > 0 ? 6 : 0, Math.round(ps.ships / 2)));
    this.troopBodies.count = troopCount;
    this.troopLegsL.count = troopCount;
    this.troopLegsR.count = troopCount;
    const troopScale = 1.05;
    for (let i = 0; i < troopCount; i++) {
      const ring = i % 2 === 0 ? 0.56 : 0.34;
      const dirSign = i % 2 === 0 ? 1 : -1;
      const ang = (i / Math.max(1, troopCount)) * Math.PI * 2 + this.time * (0.16 * dirSign);
      v1.set(Math.cos(ang) * ring, 1 - ring * 0.38, Math.sin(ang) * ring).normalize();
      const h = Math.max(0, samplePlanetTerrain(v1.x, v1.y, v1.z, ps.def.seed, ps.def.biome));
      const basePos = v2.copy(v1).multiplyScalar(SURFACE_R * (1 + h * 0.72));

      // Tangent heading along patrol circle
      const tangent = v3.set(-Math.sin(ang) * dirSign, 0, Math.cos(ang) * dirSign);
      tangent.addScaledVector(v1, -tangent.dot(v1)).normalize();
      const right = v4.crossVectors(v1, tangent).normalize();
      m4.makeBasis(right, v1, tangent);
      q4.setFromRotationMatrix(m4);

      const stride = Math.sin(this.time * 7.5 + i * 1.7);
      const bob = Math.abs(stride) * 0.1;

      // Body
      m4.compose(
        basePos.clone().addScaledVector(v1, bob),
        q4,
        v3.setScalar(troopScale),
      );
      this.troopBodies.setMatrixAt(i, m4);
      this.troopBodies.setColorAt(i, col.setHex(fHex));

      // Left leg (swings +stride)
      q4b.copy(q4).multiply(new T.Quaternion().setFromAxisAngle(new T.Vector3(1, 0, 0), stride * 0.55));
      m4b.compose(
        basePos.clone().addScaledVector(v1, 0.92 * troopScale).addScaledVector(right, 0.18 * troopScale),
        q4b,
        v3.setScalar(troopScale),
      );
      this.troopLegsL.setMatrixAt(i, m4b);
      this.troopLegsL.setColorAt(i, col.setHex(fHex));

      // Right leg (swings -stride)
      q4b.copy(q4).multiply(new T.Quaternion().setFromAxisAngle(new T.Vector3(1, 0, 0), -stride * 0.55));
      m4b.compose(
        basePos.clone().addScaledVector(v1, 0.92 * troopScale).addScaledVector(right, -0.18 * troopScale),
        q4b,
        v3.setScalar(troopScale),
      );
      this.troopLegsR.setMatrixAt(i, m4b);
      this.troopLegsR.setColorAt(i, col.setHex(fHex));
    }
    for (const im of [this.troopBodies, this.troopLegsL, this.troopLegsR]) {
      im.instanceMatrix.needsUpdate = true;
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
    }

    // Animate Biome-Matched Alien Ground Wildlife (PlasticJungle tripod gait)
    for (let i = 0; i < this.critters.length; i++) {
      const cr = this.critters[i];
      cr.dir.applyAxisAngle(cr.axis, dt * cr.speed).normalize();
      const h = Math.max(0, samplePlanetTerrain(cr.dir.x, cr.dir.y, cr.dir.z, ps.def.seed, ps.def.biome));
      const basePos = v2.copy(cr.dir).multiplyScalar(SURFACE_R * (1 + h * 0.72));
      const fwd = v3.crossVectors(cr.axis, cr.dir).normalize();
      const right = v4.crossVectors(cr.dir, fwd).normalize();
      m4.makeBasis(right, cr.dir, fwd);
      q4.setFromRotationMatrix(m4);

      const scuttle = Math.sin(this.time * 9.0 + cr.phase);
      m4.compose(basePos, q4, v1.setScalar(cr.scale));
      this.wildBodies.setMatrixAt(i, m4);

      // Tripod leg set A rocks forward/up while B rocks back/down
      q4b.copy(q4).multiply(new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 1, 0), scuttle * 0.18));
      m4b.compose(basePos.clone().addScaledVector(cr.dir, Math.max(0, scuttle) * 0.14), q4b, v1.setScalar(cr.scale));
      this.wildLegsA.setMatrixAt(i, m4b);

      q4b.copy(q4).multiply(new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 1, 0), -scuttle * 0.18));
      m4b.compose(basePos.clone().addScaledVector(cr.dir, Math.max(0, -scuttle) * 0.14), q4b, v1.setScalar(cr.scale));
      this.wildLegsB.setMatrixAt(i, m4b);
    }
    this.wildBodies.instanceMatrix.needsUpdate = true;
    this.wildLegsA.instanceMatrix.needsUpdate = true;
    this.wildLegsB.instanceMatrix.needsUpdate = true;

    // Animate Alien Sky Flyers with flapping wings!
    for (let i = 0; i < this.flyers.length; i++) {
      const fl = this.flyers[i];
      fl.dir.applyAxisAngle(fl.axis, dt * fl.speed).normalize();
      const alt = SURFACE_R * (1.13 + Math.sin(this.time * 1.4 + fl.phase) * 0.025);
      const pos = v2.copy(fl.dir).multiplyScalar(alt);
      const fwd = v3.crossVectors(fl.axis, fl.dir).normalize();
      const right = v4.crossVectors(fl.dir, fwd).normalize();
      m4.makeBasis(right, fl.dir, fwd);
      q4.setFromRotationMatrix(m4);

      const flap = Math.sin(this.time * 11.5 + fl.phase) * 0.65;
      m4.compose(pos, q4, v1.setScalar(fl.scale));
      this.flyerBodies.setMatrixAt(i, m4);

      q4b.copy(q4).multiply(new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 0, 1), flap));
      m4b.compose(pos, q4b, v1.setScalar(fl.scale));
      this.flyerWingsL.setMatrixAt(i, m4b);

      q4b.copy(q4).multiply(new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 0, 1), -flap));
      m4b.compose(pos, q4b, v1.setScalar(fl.scale));
      this.flyerWingsR.setMatrixAt(i, m4b);
    }
    this.flyerBodies.instanceMatrix.needsUpdate = true;
    this.flyerWingsL.instanceMatrix.needsUpdate = true;
    this.flyerWingsR.instanceMatrix.needsUpdate = true;

    // Animate orbiting defense fighters
    const shuttleCount = Math.min(12, Math.max(ps.ships > 0 ? 3 : 0, Math.ceil(ps.ships / 6)));
    this.orbitShuttles.count = shuttleCount;
    for (let i = 0; i < shuttleCount; i++) {
      const ang = (i / Math.max(1, shuttleCount)) * Math.PI * 2 - this.time * 0.42;
      const rad = SURFACE_R * (1.26 + (i % 2) * 0.1);
      const tilt = ((i % 3) - 1) * 0.22;
      v1.set(Math.cos(ang) * rad, SURFACE_R * 0.38 + Math.sin(ang) * rad * tilt, Math.sin(ang) * rad);
      v2.set(-Math.sin(ang), Math.cos(ang) * tilt, Math.cos(ang)).normalize();
      q4.setFromUnitVectors(fwdZ, v2);
      m4.compose(v1, q4, v3.set(1, 1, 1));
      this.orbitShuttles.setMatrixAt(i, m4);
      this.orbitShuttles.setColorAt(i, col.setHex(fHex));
    }
    this.orbitShuttles.instanceMatrix.needsUpdate = true;
    if (this.orbitShuttles.instanceColor) this.orbitShuttles.instanceColor.needsUpdate = true;

    // Update smooth Aerial Hover-Scout Camera
    const ref = Math.abs(this.walkNormal.y) > 0.92 ? new T.Vector3(1, 0, 0) : new T.Vector3(0, 1, 0);
    const east = new T.Vector3().crossVectors(ref, this.walkNormal).normalize();
    const north = new T.Vector3().crossVectors(this.walkNormal, east).normalize();
    const heading = new T.Vector3()
      .addScaledVector(north, Math.cos(this.walkYaw))
      .addScaledVector(east, Math.sin(this.walkYaw))
      .normalize();
    const lookDir = new T.Vector3()
      .addScaledVector(heading, Math.cos(this.walkPitch))
      .addScaledVector(this.walkNormal, Math.sin(this.walkPitch))
      .normalize();

    const eye = v1.copy(this.walkNormal).multiplyScalar(SURFACE_R * this.aerialAlt);
    const look = v2.copy(eye).addScaledVector(lookDir, 45);
    this.cam.up.copy(this.walkNormal);
    this.cam.position.lerp(eye, 1 - Math.exp(-dt * 9));
    this.cam.lookAt(look);
    this.scene.getObjectByName('surface-sky')?.position.copy(this.cam.position);

    // Live Orbital Battle VFX overhead & on the terrain whenever planet is contested or under attack!
    const underAttack =
      ps.contestedLedger >= sim.ledger - 2 ||
      sim.fleets.some(
        (f) => f.toPlanet === ps.id && f.owner !== ps.owner && f.mission === 0 && sim.fleetProgress(f) > 0.55,
      );
    if (underAttack) {
      this.battleTimer -= dt;
      if (this.battleTimer <= 0) {
        this.battleTimer = 0.2 + Math.random() * 0.25;
        const strikeDir = new T.Vector3()
          .copy(this.walkNormal)
          .addScaledVector(heading, 0.45 + (Math.random() - 0.5) * 0.5)
          .addScaledVector(east, (Math.random() - 0.5) * 0.6)
          .normalize();
        const impact = strikeDir.clone().multiplyScalar(SURFACE_R * 1.02);
        const skyOrigin = strikeDir.clone().multiplyScalar(SURFACE_R * 2.6).addScaledVector(heading, 24);
        if (this.beamList.length < 90) {
          this.beamList.push({
            a: skyOrigin,
            b: impact,
            t: 0,
            max: 0.35,
            c: new T.Color(Math.random() > 0.45 ? 0xfb7185 : 0x38bdf8),
          });
        }
        for (let k = 0; k < 10 && this.sparkList.length < 400; k++) {
          const sp = new T.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5)
            .normalize()
            .multiplyScalar(14 + Math.random() * 18);
          this.sparkList.push({
            p: impact.clone(),
            v: sp,
            life: 0.4 + Math.random() * 0.4,
            max: 0.8,
            size: 0.8 + Math.random() * 0.9,
            c: new T.Color(0xffa94d),
          });
        }
        if (!calm) this.shake = Math.min(0.6, this.shake + 0.16);
      }
      if (this.shake > 0.005 && !calm) {
        this.cam.position.addScaledVector(this.walkNormal, (Math.random() - 0.5) * this.shake * 0.7);
        this.shake *= Math.exp(-dt * 8);
      }
    }

    // Step battle beams & sparks
    let bIdx = 0;
    this.beamList = this.beamList.filter((bm) => {
      bm.t += dt;
      if (bm.t >= bm.max) return false;
      const d = bm.a.distanceTo(bm.b);
      if (d > 0.1 && bIdx < 94) {
        v1.copy(bm.b).sub(bm.a).divideScalar(d);
        q4.setFromUnitVectors(upY, v1);
        const w = 1 - bm.t / bm.max;
        m4.compose(bm.a, q4, v2.set(w, d, w));
        this.beams.setMatrixAt(bIdx, m4);
        this.beams.setColorAt(bIdx++, bm.c);
      }
      return true;
    });
    this.beams.count = bIdx;
    this.beams.instanceMatrix.needsUpdate = true;
    if (this.beams.instanceColor) this.beams.instanceColor.needsUpdate = true;

    let sIdx = 0;
    this.sparkList = this.sparkList.filter((sp) => {
      sp.life -= dt;
      if (sp.life <= 0) return false;
      sp.p.addScaledVector(sp.v, dt);
      sp.v.multiplyScalar(1 - dt * 2.2);
      if (sIdx < 418) {
        m4.compose(sp.p, q4.identity(), v1.setScalar(Math.max(0.1, sp.size * (sp.life / sp.max))));
        this.sparks.setMatrixAt(sIdx, m4);
        this.sparks.setColorAt(sIdx++, sp.c);
      }
      return true;
    });
    this.sparks.count = sIdx;
    this.sparks.instanceMatrix.needsUpdate = true;
    if (this.sparks.instanceColor) this.sparks.instanceColor.needsUpdate = true;
  }

  /** Project live scanner labels for colony buildings, patrolling troopers, alien wildlife, and defense fighters. */
  getObjectLabels(ps: PlanetSim): { label: string; kind: 'poi' | 'troop' | 'ship' | 'wild'; x: number; y: number }[] {
    const out: { label: string; kind: 'poi' | 'troop' | 'ship' | 'wild'; x: number; y: number }[] = [];
    const proj = (pt: T.Vector3) => {
      v1.copy(pt).project(this.cam);
      return {
        x: (v1.x * 0.5 + 0.5) * innerWidth,
        y: (0.5 - v1.y * 0.5) * innerHeight,
        ok: v1.z > -1 && v1.z < 1,
      };
    };

    for (const poi of this.pois) {
      const p = proj(v2.copy(poi.dir).multiplyScalar(poi.height));
      if (p.ok && p.x > 20 && p.x < innerWidth - 20 && p.y > 40 && p.y < innerHeight - 105) {
        out.push({ label: poi.label, kind: 'poi', x: p.x, y: p.y });
      }
    }

    if (ps.ships > 0) {
      const a = this.time * 0.16;
      const tp = proj(v2.set(Math.cos(a) * 0.56, 0.78, Math.sin(a) * 0.56).normalize().multiplyScalar(SURFACE_R + 3.8));
      if (tp.ok && tp.x > 20 && tp.x < innerWidth - 20 && tp.y > 40 && tp.y < innerHeight - 105) {
        out.push({ label: `Trooper Patrol (${ps.ships})`, kind: 'troop', x: tp.x, y: tp.y });
      }
      const sa = -this.time * 0.42;
      const sp = proj(v2.set(Math.cos(sa) * SURFACE_R * 1.26, SURFACE_R * 0.38, Math.sin(sa) * SURFACE_R * 1.26));
      if (sp.ok && sp.x > 20 && sp.x < innerWidth - 20 && sp.y > 40 && sp.y < innerHeight - 105) {
        out.push({ label: 'Orbital Defense Wing', kind: 'ship', x: sp.x, y: sp.y });
      }
    }

    // Tag nearest visible alien wildlife & sky flyer
    const wildNames = ['Emerald Beetle', 'Magma Scorpion', 'Frost Strider', 'Void Stalker', 'Relic Scarab'];
    if (this.critters.length > 0) {
      const c0 = this.critters[0];
      const wp = proj(v2.copy(c0.dir).multiplyScalar(SURFACE_R + 3.2));
      if (wp.ok && wp.x > 20 && wp.x < innerWidth - 20 && wp.y > 40 && wp.y < innerHeight - 105) {
        out.push({ label: `Wildlife: ${wildNames[ps.def.biome % wildNames.length]}`, kind: 'wild', x: wp.x, y: wp.y });
      }
    }
    if (this.flyers.length > 0) {
      const f0 = this.flyers[0];
      const fp = proj(v2.copy(f0.dir).multiplyScalar(SURFACE_R * 1.15));
      if (fp.ok && fp.x > 20 && fp.x < innerWidth - 20 && fp.y > 40 && fp.y < innerHeight - 105) {
        out.push({ label: 'Native Sky Flyers', kind: 'wild', x: fp.x, y: fp.y });
      }
    }
    return out;
  }
}
