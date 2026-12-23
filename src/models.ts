import * as T from 'three';
import { BIOMES, FACTIONS } from './defs';
import { samplePlanetTerrain, type PlanetBlueprint } from './galaxy';
import { rng } from './rng';

export interface PlanetVisual {
  root: T.Group;
  body: T.Mesh;
  hitSphere: T.Mesh;
  halo: T.Mesh;
  selectRing: T.Mesh;
  alertRing: T.Mesh;
  extractorGroup: T.Group;
  shipyardRing: T.Group;
  shieldDome: T.Mesh;
  warpBeacon: T.Group;
  surfaceProps: T.Group;
  pulsePhase: number;
}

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
    pos.set(g.attributes.position.array as Float32Array, offset * 3);
    norm.set(g.attributes.normal.array as Float32Array, offset * 3);
    cols.set(g.attributes.color.array as Float32Array, offset * 3);
    offset += g.attributes.position.count;
    g.dispose();
  }

  const out = new T.BufferGeometry();
  out.setAttribute('position', new T.BufferAttribute(pos, 3));
  out.setAttribute('normal', new T.BufferAttribute(norm, 3));
  out.setAttribute('color', new T.BufferAttribute(cols, 3));
  return out;
}

export function buildShipGeometry(): T.BufferGeometry {
  const hull = new T.ConeGeometry(0.62, 2.9, 5).rotateX(Math.PI / 2);
  const wings = new T.BoxGeometry(2.9, 0.14, 0.95).translate(0, -0.05, -0.45);
  const fin = new T.BoxGeometry(0.14, 0.72, 0.85).translate(0, 0.32, -0.6);
  const engine = new T.CylinderGeometry(0.3, 0.42, 0.55, 6).rotateX(Math.PI / 2).translate(0, 0, -1.4);
  return mergeParts([
    { geo: hull, color: 0xeef6ff },
    { geo: wings, color: 0xcbd5e1 },
    { geo: fin, color: 0xffffff },
    { geo: engine, color: 0x38bdf8 },
  ]);
}

/** Build detailed planetary surface props (trees, crystal spires, rock formations, colony domes) for Surface View. */
function buildSurfaceProps(bp: PlanetBlueprint): T.Group {
  const group = new T.Group();
  const r = bp.radius;
  const rr = rng(bp.seed + 999);
  const pal = BIOMES[bp.biome].palette;

  const propGeo =
    bp.biome === 0
      ? new T.ConeGeometry(0.28, 0.95, 5).translate(0, 0.45, 0)
      : bp.biome === 2
        ? new T.OctahedronGeometry(0.26, 0).scale(0.8, 2.4, 0.8).translate(0, 0.45, 0)
        : bp.biome === 4
          ? new T.BoxGeometry(0.24, 1.15, 0.24).translate(0, 0.55, 0)
          : new T.DodecahedronGeometry(0.34, 0).scale(1.0, 1.5, 1.0).translate(0, 0.3, 0);

  const propMat = new T.MeshStandardMaterial({
    color: bp.biome === 0 ? 0x2f8f4e : bp.biome === 2 ? pal.gem : bp.biome === 4 ? 0xffd166 : pal.high,
    emissive: bp.biome === 2 || bp.biome === 4 ? pal.gem : 0x000000,
    emissiveIntensity: bp.biome === 2 || bp.biome === 4 ? 0.55 : 0,
    roughness: bp.biome === 2 ? 0.25 : 0.72,
    flatShading: true,
  });

  const count = 90;
  const inst = new T.InstancedMesh(propGeo, propMat, count);
  const m = new T.Matrix4();
  const q = new T.Quaternion();
  const up = new T.Vector3(0, 1, 0);
  const pos = new T.Vector3();
  const scl = new T.Vector3();

  let n = 0;
  for (let i = 0; i < count * 3 && n < count; i++) {
    // Cluster slightly toward the upper hemisphere where the surface camera lands
    const theta = rr() * Math.PI * 2;
    const phi = Math.acos(0.15 + rr() * 0.85);
    const nx = Math.sin(phi) * Math.cos(theta);
    const ny = Math.cos(phi);
    const nz = Math.sin(phi) * Math.sin(theta);
    const h = samplePlanetTerrain(nx, ny, nz, bp.seed, bp.biome);
    if (h < -0.02) continue;
    const rad = r * (1 + h);
    pos.set(nx * rad, ny * rad, nz * rad);
    q.setFromUnitVectors(up, new T.Vector3(nx, ny, nz));
    const s = (0.55 + rr() * 0.9) * (r / 6.5);
    scl.set(s, s * (0.85 + rr() * 0.5), s);
    m.compose(pos, q, scl);
    inst.setMatrixAt(n++, m);
  }
  inst.count = n;
  inst.instanceMatrix.needsUpdate = true;
  group.add(inst);

  // Colony landing dome near the North Pole (where surface camera looks across the vista)
  const poleH = samplePlanetTerrain(0, 1, 0, bp.seed, bp.biome);
  const dome = new T.Mesh(
    new T.SphereGeometry(r * 0.14, 12, 8, 0, Math.PI * 2, 0, Math.PI / 2),
    new T.MeshStandardMaterial({
      color: 0xeaf6ff,
      emissive: pal.atmo,
      emissiveIntensity: 0.35,
      roughness: 0.25,
      metalness: 0.4,
    }),
  );
  dome.position.set(0, r * (1 + Math.max(0, poleH)) - 0.05, 0);
  group.add(dome);

  group.visible = false;
  return group;
}

export function buildPlanetVisual(bp: PlanetBlueprint): PlanetVisual {
  const root = new T.Group();
  root.position.set(bp.x, bp.y, bp.z);

  const pal = BIOMES[bp.biome].palette;
  const r = bp.radius;

  // 1. Sculpted terrain icosahedron (higher detail for close-up planetary surface view)
  const rawGeo = new T.IcosahedronGeometry(1, 5);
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

  const body = new T.Mesh(
    geo,
    new T.MeshStandardMaterial({
      vertexColors: true,
      roughness: bp.biome === 2 || bp.biome === 3 ? 0.42 : 0.78,
      metalness: bp.biome === 4 ? 0.28 : 0.05,
      flatShading: true,
    }),
  );
  body.rotation.z = bp.tilt;
  root.add(body);

  // 2. Ocean / Magma shell
  const ocean = new T.Mesh(
    new T.IcosahedronGeometry(r * 0.992, 4),
    new T.MeshStandardMaterial({
      color: pal.water,
      emissive: bp.biome === 1 ? 0xb82e00 : 0x000000,
      emissiveIntensity: bp.biome === 1 ? 0.65 : 0,
      roughness: bp.biome === 1 ? 0.35 : 0.16,
      metalness: 0.18,
      transparent: bp.biome !== 1,
      opacity: bp.biome === 1 ? 1 : 0.86,
      flatShading: true,
    }),
  );
  body.add(ocean);

  // 3. Surface props (visible when zoomed in to planetary surface)
  const surfaceProps = buildSurfaceProps(bp);
  body.add(surfaceProps);

  // 4. Fresnel Atmosphere glow
  const atmo = new T.Mesh(
    new T.IcosahedronGeometry(r * 1.28, 3),
    new T.ShaderMaterial({
      side: T.BackSide,
      transparent: true,
      depthWrite: false,
      blending: T.AdditiveBlending,
      uniforms: { uCol: { value: new T.Color(pal.atmo) } },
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
          float f = pow(max(0.0, -dot(vN, vV)), 2.3);
          gl_FragColor = vec4(uCol, f * 0.92);
        }
      `,
    }),
  );
  root.add(atmo);

  // 5. Optional planetary ring
  if (bp.ring) {
    const ring = new T.Mesh(
      new T.RingGeometry(r * 1.5, r * 2.15, 48).rotateX(Math.PI / 2),
      new T.MeshBasicMaterial({
        color: pal.atmo,
        transparent: true,
        opacity: 0.3,
        side: T.DoubleSide,
        depthWrite: false,
      }),
    );
    ring.rotation.x = 0.28;
    ring.rotation.z = bp.tilt;
    root.add(ring);
  }

  // 6. Faction Territory Halo
  const halo = new T.Mesh(
    new T.RingGeometry(r * 1.32, r * 1.48, 48).rotateX(-Math.PI / 2),
    new T.MeshBasicMaterial({
      color: FACTIONS[0].hex,
      transparent: true,
      opacity: 0.72,
      side: T.DoubleSide,
      depthWrite: false,
    }),
  );
  root.add(halo);

  // 7. Selection / Hover Ring
  const selectRing = new T.Mesh(
    new T.RingGeometry(r * 1.62, r * 1.82, 48).rotateX(-Math.PI / 2),
    new T.MeshBasicMaterial({
      color: 0xffe066,
      transparent: true,
      opacity: 0.95,
      side: T.DoubleSide,
      depthWrite: false,
    }),
  );
  selectRing.visible = false;
  root.add(selectRing);

  // 8. Incoming Fleet / Exploration Alert Radar Ring
  const alertRing = new T.Mesh(
    new T.RingGeometry(r * 2.0, r * 2.28, 48).rotateX(-Math.PI / 2),
    new T.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.85,
      side: T.DoubleSide,
      blending: T.AdditiveBlending,
      depthWrite: false,
    }),
  );
  alertRing.visible = false;
  root.add(alertRing);

  // 9. Infrastructure
  const extractorGroup = new T.Group();
  const spireGeo = new T.OctahedronGeometry(r * 0.2, 0);
  const spireMat = new T.MeshStandardMaterial({
    color: pal.gem,
    emissive: pal.gem,
    emissiveIntensity: 0.95,
    roughness: 0.25,
  });
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2;
    const sp = new T.Mesh(spireGeo, spireMat);
    sp.position.set(Math.cos(a) * r * 1.12, r * 0.25, Math.sin(a) * r * 1.12);
    sp.scale.set(0.8, 2.0, 0.8);
    sp.visible = false;
    extractorGroup.add(sp);
  }
  body.add(extractorGroup);

  const shipyardRing = new T.Group();
  shipyardRing.add(
    new T.Mesh(
      new T.TorusGeometry(r * 1.42, r * 0.048, 6, 36).rotateX(Math.PI / 2),
      new T.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.55, roughness: 0.35 }),
    ),
  );
  shipyardRing.visible = false;
  root.add(shipyardRing);

  const shieldDome = new T.Mesh(
    new T.IcosahedronGeometry(r * 1.34, 2),
    new T.MeshBasicMaterial({
      color: 0x67e8f9,
      wireframe: true,
      transparent: true,
      opacity: 0.35,
      blending: T.AdditiveBlending,
      depthWrite: false,
    }),
  );
  shieldDome.visible = false;
  root.add(shieldDome);

  const warpBeacon = new T.Group();
  const beam = new T.Mesh(
    new T.CylinderGeometry(r * 0.08, r * 0.26, 42, 8, 1, true).translate(0, 21, 0),
    new T.MeshBasicMaterial({
      color: 0x7df0ff,
      transparent: true,
      opacity: 0.34,
      blending: T.AdditiveBlending,
      depthWrite: false,
      side: T.DoubleSide,
    }),
  );
  beam.position.y = r * 1.25;
  warpBeacon.add(beam);
  warpBeacon.visible = false;
  root.add(warpBeacon);

  // Invisible generous hit-sphere for easy clicking across the wide spiral galaxy
  const hitSphere = new T.Mesh(
    new T.SphereGeometry(r * 1.95, 10, 8),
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
    alertRing,
    extractorGroup,
    shipyardRing,
    shieldDome,
    warpBeacon,
    surfaceProps,
    pulsePhase: (bp.seed % 1000) / 100,
  };
}
