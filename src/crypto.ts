/**
 * Client-side SHA-256 Commit-Reveal cryptography for ZK-ready Fog-of-War Stealth Fleets.
 * Exact binary layout matches Soroban `reveal_stealth_fleet`:
 *   commit_hash = sha256(ships_u32_le || salt_32_bytes)
 */

export function randomSaltHex(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function hexToBytes(hex: string): Uint8Array {
  const clean = hex.startsWith('0x') ? hex.slice(2) : hex;
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function bytesToHex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function computeFleetCommitment(ships: number, saltHex: string): Promise<string> {
  const salt = hexToBytes(saltHex);
  const preimage = new Uint8Array(4 + salt.length);
  const view = new DataView(preimage.buffer);
  view.setUint32(0, ships >>> 0, true); // little-endian u32 matching Rust `ships.to_le_bytes()`
  preimage.set(salt, 4);

  const digest = await crypto.subtle.digest('SHA-256', preimage);
  return bytesToHex(new Uint8Array(digest));
}

export async function verifyFleetCommitment(
  ships: number,
  saltHex: string,
  expectedHashHex: string,
): Promise<boolean> {
  const computed = await computeFleetCommitment(ships, saltHex);
  return computed.toLowerCase() === expectedHashHex.toLowerCase();
}
