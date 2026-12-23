/** Deterministic FNV-1a string hash, Mulberry32 PRNG, and 3D value noise. */

export function hash(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  }
  return h >>> 0;
}

export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const lat = (x: number, y: number, z: number, s: number): number => {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(z, 2147483647) ^ s;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};

const smooth = (t: number) => t * t * (3 - 2 * t);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/** Smooth 3D value noise in [-1, 1] for spherical planet terrain sculpting. */
export function noise3D(x: number, y: number, z: number, s: number): number {
  const X = Math.floor(x);
  const Y = Math.floor(y);
  const Z = Math.floor(z);
  const u = smooth(x - X);
  const v = smooth(y - Y);
  const w = smooth(z - Z);
  return (
    mix(
      mix(
        mix(lat(X, Y, Z, s), lat(X + 1, Y, Z, s), u),
        mix(lat(X, Y + 1, Z, s), lat(X + 1, Y + 1, Z, s), u),
        v,
      ),
      mix(
        mix(lat(X, Y, Z + 1, s), lat(X + 1, Y, Z + 1, s), u),
        mix(lat(X, Y + 1, Z + 1, s), lat(X + 1, Y + 1, Z + 1, s), u),
        v,
      ),
      w,
    ) *
      2 -
    1
  );
}
