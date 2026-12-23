import * as T from 'three';
import { BIOMES, FACTIONS } from './defs';
import { samplePlanetTerrain, type PlanetBlueprint, type StarSystemBlueprint } from './galaxy';
import { buildShipGeometry } from './models';
import { rng } from './rng';
import type { PlanetSim, Sim } from './sim';

const SURFACE_R = 48; // Full-scale globe radius so aerial flight feels vast and crisp (zero clipping!)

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

const m4 = new T.Matrix4();
const q4 = new T.Quaternion();
const v1 = new T.Vector3();
const v2 = new T.Vector3();
const v3 = new T.Vector3();
const upY = new T.Vector3(0, 1, 0);
const fwdZ = new T.Vector3(0, 0, 1);
const col = new T.Color();

/**
 * Dedicated Three.js Scene rendered EXCLUSIVELY when inspecting a planet.
 * Eliminates all galaxy bleed-through / double-vision and renders a lush 48-unit living world.
 */
export class PlanetSurfaceScene {
  scene = new T.Scene();
  cam = new T.PerspectiveCamera(56, 1, 0.3, 1200);

  planetId = -1;
  walkNormal = new T.Vector3(0.24, 0.9, 0.36).normalize();
  walkYaw = 0.25;
  walkPitch = -0.3;
  aerialAlt = 1.38; // [1.22 .. 1.95] * SURFACE_R — always well above mountains & trees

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
  private clouds!: T.InstancedMesh;
  private cloudDirs: { d: T.Vector3; axis: T.Vector3; s: number }[] = [];

  private patrolTroops!: T.InstancedMesh;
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
    // Opaque atmospheric sky dome with glowing parent Sun & high-altitude starfield
    this.skyMat = new T.ShaderMaterial({
      side: T.BackSide,
      depthWrite: false,
      uniforms: {
        uTop: { value: new T.Color(0x164e8f) },
        uHor: { value: new T.Color(0x9ce2f8) },
        uSunDir: { value: new T.Vector3(0.55, 0.42, -0.72).normalize() },
        uSunCol: { value: new T.Color(0xfff1bf) },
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
        uniform vec3 uTop, uHor, uSunDir, uSunCol;
        uniform float uTime;
        float hash3(vec3 p) { return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453); }
        void main() {
          vec3 d = normalize(vDir);
          float h = smoothstep(-0.35, 0.55, d.y);
          vec3 c = mix(uHor, uTop, h);
          // Warm horizon atmospheric scattering
          float sd = dot(d, uSunDir);
          float disc = smoothstep(0.992, 0.995, sd);
          c += uSunCol * (pow(max(0.0, sd), 36.0) * 0.55 + pow(max(0.0, sd), 6.0) * 0.16) + disc * uSunCol * 2.6;
          // Crisp high-altitude stars visible near zenith
          vec3 g = d * 165.0;
          float r = hash3(floor(g));
          float st = step(0.988, r) * smoothstep(0.32, 0.0, length(fract(g) - 0.5));
          c += st * smoothstep(0.15, 0.75, d.y) * (0.65 + 0.35 * sin(uTime * 1.6 + r * 600.0)) * (1.0 - disc);
          gl_FragColor = vec4(c, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    });
    const sky = new T.Mesh(new T.SphereGeometry(900, 32, 20), this.skyMat);
    sky.name = 'surface-sky';
    this.scene.add(sky);

    this.hemiLight = new T.HemisphereLight(0xd4ebff, 0x3b3348, 1.15);
    this.sunLight = new T.DirectionalLight(0xfff3d4, 2.2);
    this.sunLight.position.set(160, 130, -210);
    this.scene.add(this.hemiLight, this.sunLight, this.worldGroup);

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

    const pal = BIOMES[bp.biome].palette;
    const rr = rng(bp.seed + 777);

    // Update sky & sunlight to match the planet's biome & parent Sun spectral class
    this.skyMat.uniforms.uTop.value.setHex(pal.skyTop);
    this.skyMat.uniforms.uHor.value.setHex(pal.skyHorizon);
    this.skyMat.uniforms.uSunCol.value.setHex(sys.color);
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
      // Leave clear landing plaza around the North Pole Command Citadel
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

    // 4. Illuminated Command Citadel at the North Pole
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
          emissiveIntensity: 0.45,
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

    // 5. Three Secondary Colony Outposts around the hemisphere
    const outMat = this.keepMat(
      new T.MeshStandardMaterial({
        color: 0xdbeafe,
        emissive: pal.atmo,
        emissiveIntensity: 0.35,
        metalness: 0.45,
        roughness: 0.35,
      }),
    );
    const outGeo = this.keepGeo(new T.BoxGeometry(3.4, 2.0, 3.4));
    const outDirs = [
      new T.Vector3(0.72, 0.58, 0.38).normalize(),
      new T.Vector3(-0.7, 0.55, 0.45).normalize(),
      new T.Vector3(0.16, 0.52, -0.84).normalize(),
    ];
    const outNames = ['Mining Relay', 'Defense Pylon', 'Landing Bay'];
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
      new T.MeshLambertMaterial({ color: 0xffffff, transparent: true, opacity: 0.62, flatShading: true }),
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

    // 8. Animated Ground Patrol Troops & Orbiting Defense Starfighters
    const troopGeo = this.keepGeo(new T.BoxGeometry(1.1, 0.65, 1.7));
    const troopMat = this.keepMat(
      new T.MeshStandardMaterial({ color: 0xffffff, emissive: 0x38bdf8, emissiveIntensity: 0.55, roughness: 0.4 }),
    );
    this.patrolTroops = new T.InstancedMesh(troopGeo, troopMat, 28);
    this.patrolTroops.frustumCulled = false;
    this.patrolTroops.setColorAt(0, col.setHex(0x38bdf8));
    this.worldGroup.add(this.patrolTroops);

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

    const spd = 0.58 * dt;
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

    // Animate living ground patrol troops
    const troopCount = Math.min(28, Math.max(ps.ships > 0 ? 5 : 0, Math.round(ps.ships / 2)));
    this.patrolTroops.count = troopCount;
    for (let i = 0; i < troopCount; i++) {
      const ring = i % 2 === 0 ? 0.56 : 0.36;
      const ang = (i / Math.max(1, troopCount)) * Math.PI * 2 + this.time * (i % 2 === 0 ? 0.25 : -0.2);
      v1.set(Math.cos(ang) * ring, 1 - ring * 0.38, Math.sin(ang) * ring).normalize();
      const h = Math.max(0, samplePlanetTerrain(v1.x, v1.y, v1.z, ps.def.seed, ps.def.biome));
      v2.copy(v1).multiplyScalar(SURFACE_R * (1 + h * 0.72) + 0.75);
      q4.setFromUnitVectors(upY, v1);
      m4.compose(v2, q4, v3.set(1, 1, 1));
      this.patrolTroops.setMatrixAt(i, m4);
      this.patrolTroops.setColorAt(i, col.setHex(fHex));
    }
    this.patrolTroops.instanceMatrix.needsUpdate = true;
    if (this.patrolTroops.instanceColor) this.patrolTroops.instanceColor.needsUpdate = true;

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

  /** Project live scanner labels for colony buildings, patrolling troops, and defense fighters. */
  getObjectLabels(ps: PlanetSim): { label: string; kind: 'poi' | 'troop' | 'ship'; x: number; y: number }[] {
    const out: { label: string; kind: 'poi' | 'troop' | 'ship'; x: number; y: number }[] = [];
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
      const a = this.time * 0.25;
      const tp = proj(v2.set(Math.cos(a) * 0.56, 0.78, Math.sin(a) * 0.56).normalize().multiplyScalar(SURFACE_R + 3.5));
      if (tp.ok && tp.x > 20 && tp.x < innerWidth - 20 && tp.y > 40 && tp.y < innerHeight - 105) {
        out.push({ label: `Garrison Patrol (${ps.ships} troops)`, kind: 'troop', x: tp.x, y: tp.y });
      }
      const sa = -this.time * 0.42;
      const sp = proj(v2.set(Math.cos(sa) * SURFACE_R * 1.26, SURFACE_R * 0.38, Math.sin(sa) * SURFACE_R * 1.26));
      if (sp.ok && sp.x > 20 && sp.x < innerWidth - 20 && sp.y > 40 && sp.y < innerHeight - 105) {
        out.push({ label: 'Orbital Defense Wing', kind: 'ship', x: sp.x, y: sp.y });
      }
    }
    return out;
  }
}
