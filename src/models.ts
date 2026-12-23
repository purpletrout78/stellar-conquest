import * as T from 'three';
import { BIOMES, FACTIONS } from './defs';
import { samplePlanetTerrain, type PlanetBlueprint } from './galaxy';

export interface PlanetVisual {
  root: T.Group;
  body: T.Mesh;
  hitSphere: T.Mesh;
  halo: T.Mesh;
  selectRing: T.Mesh;
  extractorGroup: T.Group;
  shipyardRing: T.Group;
  shieldDome: T.Mesh;
  warpBeacon: T.Group;
  pulsePhase: number;
}

/** Merge multiple BufferGeometries with vertex colors into one crisp low-poly mesh. */
function mergeParts(parts: { geo: T.BufferGeometry; color: number }[]): T.BufferGeometry {
  const nonIndexed = parts.map(({ geo, color }) => {
    const g = geo.index ? geo.toNonIndexed() : geo.clone();
    const count = g.attributes.position.count;
    const col = new T.Color(color);
    const cols = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      cols[i * 3] = col.r;
      cols[i * 3 + 1] = col.g;
      cols[i * 3 + 2] = col.b;
    }
    g.setAttribute('color', new T.BufferAttribute(cols, 3));
    g.computeVertexNormals();
    return g;
  });

  const totalVerts = nonIndexed.reduce((s, g) => s + g.attributes.position.count, 0);
  const pos = new Float32Array(totalVerts * 3);
  const norm = new Float32Array(totalVerts * 3);
  const cols = new Float32Array(totalVerts * 3);
  let offset = 0;

  for (const g of nonIndexed) {
    const p = g.attributes.position.array as Float32Array;
    const n = g.attributes.normal.array as Float32Array;
    const c = g.attributes.color.array as Float32Array;
    pos.set(p, offset * 3);
    norm.set(n, offset * 3);
    cols.set(c, offset * 3);
    offset += g.attributes.position.count;
    g.dispose();
  }

  const out = new T.BufferGeometry();
  out.setAttribute('position', new T.BufferAttribute(pos, 3));
  out.setAttribute('normal', new T.BufferAttribute(norm, 3));
  out.setAttribute('color', new T.BufferAttribute(cols, 3));
  return out;
}

/** Sleek angular starfighter/cruiser geometry pointing along +Z for instanced fleet squadrons. */
export function buildShipGeometry(): T.BufferGeometry {
  const hull = new T.ConeGeometry(0.65, 2.8, 5).rotateX(Math.PI / 2);
  const wings = new T.BoxGeometry(2.8, 0.14, 0.95).translate(0, -0.05, -0.45);
  const fin = new T.BoxGeometry(0.14, 0.72, 0.85).translate(0, 0.32, -0.6);
  const engine = new T.CylinderGeometry(0.32, 0.42, 0.5, 6).rotateX(Math.PI / 2).translate(0, 0, -1.35);
  return mergeParts([
    { geo: hull, color: 0xeaf4ff },
    { geo: wings, color: 0xcbd5e1 },
    { geo: fin, color: 0xffffff },
    { geo: engine, color: 0x38bdf8 },
  ]);
}

/** Sculpted 3D spherical planet with terrain elevation, ocean, fresnel atmosphere, and structures. */
export function buildPlanetVisual(bp: PlanetBlueprint): PlanetVisual {
  const root = new T.Group();
  root.position.set(bp.x, bp.y, bp.z);

  const pal = BIOMES[bp.biome].palette;
  const r = bp.radius;

  // 1. Sculpted terrain icosahedron (ported from nostrPlanet)
  const rawGeo = new T.IcosahedronGeometry(1, 4);
  const geo = rawGeo.index ? rawGeo.toNonIndexed() : rawGeo;
  const pos = geo.attributes.position;
  const cols = new Float32Array(pos.count * 3);
  const v = new T.Vector3();
  const cA = new T.Color();
  const cB = new T.Color();

  for (let i = 0; i < pos.count; i += 3) {
    let avgH = 0;
    for (let j = 0; j < 3; j++) {
      v.fromBufferAttribute(pos, i + j).normalize();
      const h = samplePlanetTerrain(v.x, v.y, v.z, bp.seed, bp.biome);
      avgH += h / 3;
      const rad = r * (1 + h);
      pos.setXYZ(i + j, v.x * rad, v.y * rad, v.z * rad);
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

  const bodyMat = new T.MeshStandardMaterial({
    vertexColors: true,
    roughness: bp.biome === 2 || bp.biome === 3 ? 0.45 : 0.78,
    metalness: bp.biome === 4 ? 0.28 : 0.06,
    flatShading: true,
  });
  const body = new T.Mesh(geo, bodyMat);
  body.rotation.z = bp.tilt;
  root.add(body);

  // 2. Ocean / Magma shell
  const waterMat = new T.MeshStandardMaterial({
    color: pal.water,
    emissive: bp.biome === 1 ? 0xaa2800 : 0x000000,
    emissiveIntensity: bp.biome === 1 ? 0.65 : 0,
    roughness: bp.biome === 1 ? 0.4 : 0.18,
    metalness: 0.15,
    transparent: bp.biome !== 1,
    opacity: bp.biome === 1 ? 1 : 0.84,
    flatShading: true,
  });
  const ocean = new T.Mesh(new T.IcosahedronGeometry(r * 0.995, 3), waterMat);
  body.add(ocean);

  // 3. Fresnel Atmosphere glow shell
  const atmoMat = new T.ShaderMaterial({
    side: T.BackSide,
    transparent: true,
    depthWrite: false,
    blending: T.AdditiveBlending,
    uniforms: {
      uCol: { value: new T.Color(pal.atmo) },
    },
    vertexShader: `
      varying vec3 vN, vV;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vN = normalize(normalMatrix * normal);
        vV = normalize(-mv.xyz);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: `
      uniform vec3 uCol;
      varying vec3 vN, vV;
      void main() {
        float fresnel = pow(max(0.0, -dot(vN, vV)), 2.4);
        gl_FragColor = vec4(uCol, fresnel * 0.88);
      }
    `,
  });
  const atmo = new T.Mesh(new T.IcosahedronGeometry(r * 1.24, 3), atmoMat);
  root.add(atmo);

  // 4. Optional planetary ring
  if (bp.ring) {
    const ringMat = new T.MeshBasicMaterial({
      color: pal.atmo,
      transparent: true,
      opacity: 0.32,
      side: T.DoubleSide,
      depthWrite: false,
    });
    const ring = new T.Mesh(new T.RingGeometry(r * 1.48, r * 2.05, 48).rotateX(Math.PI / 2), ringMat);
    ring.rotation.x = 0.28;
    ring.rotation.z = bp.tilt;
    root.add(ring);
  }

  // 5. Faction Territory Halo (equatorial indicator)
  const haloMat = new T.MeshBasicMaterial({
    color: FACTIONS[0].hex,
    transparent: true,
    opacity: 0.72,
    side: T.DoubleSide,
    depthWrite: false,
  });
  const halo = new T.Mesh(new T.RingGeometry(r * 1.32, r * 1.44, 48).rotateX(-Math.PI / 2), haloMat);
  root.add(halo);

  // 6. Selection / Hover Reticle Ring
  const selMat = new T.MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.92,
    side: T.DoubleSide,
    depthWrite: false,
  });
  const selectRing = new T.Mesh(new T.RingGeometry(r * 1.56, r * 1.72, 48).rotateX(-Math.PI / 2), selMat);
  selectRing.visible = false;
  root.add(selectRing);

  // 7. Upgrade Structures (hidden until built)
  // 7a. Extractor Crystal Spires
  const extractorGroup = new T.Group();
  const spireGeo = new T.OctahedronGeometry(r * 0.18, 0);
  const spireMat = new T.MeshStandardMaterial({
    color: pal.gem,
    emissive: pal.gem,
    emissiveIntensity: 0.9,
    roughness: 0.25,
  });
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2;
    const sp = new T.Mesh(spireGeo, spireMat);
    sp.position.set(Math.cos(a) * r * 1.12, r * 0.25, Math.sin(a) * r * 1.12);
    sp.scale.set(0.8, 1.9, 0.8);
    sp.visible = false;
    extractorGroup.add(sp);
  }
  body.add(extractorGroup);

  // 7b. Orbital Shipyard Ring
  const shipyardRing = new T.Group();
  const dockRing = new T.Mesh(
    new T.TorusGeometry(r * 1.38, r * 0.045, 6, 36).rotateX(Math.PI / 2),
    new T.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.55, roughness: 0.35 }),
  );
  shipyardRing.add(dockRing);
  const bayGeo = new T.BoxGeometry(r * 0.22, r * 0.14, r * 0.42);
  const bayMat = new T.MeshStandardMaterial({
    color: 0x38bdf8,
    emissive: 0x38bdf8,
    emissiveIntensity: 0.85,
  });
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2;
    const bay = new T.Mesh(bayGeo, bayMat);
    bay.position.set(Math.cos(a) * r * 1.38, 0, Math.sin(a) * r * 1.38);
    bay.rotation.y = -a;
    shipyardRing.add(bay);
  }
  shipyardRing.visible = false;
  root.add(shipyardRing);

  // 7c. Aegis Shield Dome
  const shieldDome = new T.Mesh(
    new T.IcosahedronGeometry(r * 1.33, 2),
    new T.MeshBasicMaterial({
      color: 0x67e8f9,
      wireframe: true,
      transparent: true,
      opacity: 0.38,
      blending: T.AdditiveBlending,
      depthWrite: false,
    }),
  );
  shieldDome.visible = false;
  root.add(shieldDome);

  // 7d. Warp Gate Subspace Beacon (inspired by nostrPlanet relays!)
  const warpBeacon = new T.Group();
  const pylon = new T.Mesh(
    new T.CylinderGeometry(r * 0.08, r * 0.16, r * 0.9, 6),
    new T.MeshStandardMaterial({ color: 0xf8fafc, metalness: 0.4, roughness: 0.35 }),
  );
  pylon.position.y = r * 1.25;
  const beam = new T.Mesh(
    new T.CylinderGeometry(r * 0.07, r * 0.22, 34, 8, 1, true).translate(0, 17, 0),
    new T.MeshBasicMaterial({
      color: 0x7df0ff,
      transparent: true,
      opacity: 0.32,
      blending: T.AdditiveBlending,
      depthWrite: false,
      side: T.DoubleSide,
    }),
  );
  beam.position.y = r * 1.35;
  warpBeacon.add(pylon, beam);
  warpBeacon.visible = false;
  root.add(warpBeacon);

  // 8. Enlarged invisible hit-sphere for effortless point-and-click selection
  const hitSphere = new T.Mesh(
    new T.SphereGeometry(r * 1.55, 12, 10),
    new T.MeshBasicMaterial({ visible: false }),
  );
  hitSphere.userData.planetId = bp.id;
  root.add(hitSphere);

  return {
    root,
    body,
    hitSphere,
    halo,
    selectRing,
    extractorGroup,
    shipyardRing,
    shieldDome,
    warpBeacon,
    pulsePhase: (bp.seed % 1000) / 100,
  };
}
