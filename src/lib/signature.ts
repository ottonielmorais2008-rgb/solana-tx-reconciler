// Base58 decoding and validation for Solana transaction signatures and public keys.

const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const MAP = new Map<string, number>([...ALPHABET].map((c, i) => [c, i]));

/** Decodes a Base58 string to raw bytes, or returns null if invalid. */
export function decodeBase58(input: string): Uint8Array | null {
  if (!input) return null;
  const bytes: number[] = [0];
  for (const ch of input) {
    const val = MAP.get(ch);
    if (val === undefined) return null;
    let carry = val;
    for (let i = 0; i < bytes.length; i++) {
      carry += bytes[i] * 58;
      bytes[i] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }
  let leadingZeros = 0;
  for (const ch of input) {
    if (ch === "1") leadingZeros++;
    else break;
  }
  const out = new Uint8Array(leadingZeros + bytes.length);
  // Strip single trailing zero byte if input was all '1's
  if (bytes.length === 1 && bytes[0] === 0 && leadingZeros === input.length) {
    return new Uint8Array(leadingZeros);
  }
  for (let i = 0; i < bytes.length; i++) {
    out[out.length - 1 - i] = bytes[i];
  }
  return out;
}

export function isValidPubkey(input: string): boolean {
  const trimmed = input.trim();
  if (trimmed.length < 32 || trimmed.length > 44) return false;
  const bytes = decodeBase58(trimmed);
  return bytes !== null && bytes.length === 32;
}

export type SignatureResult =
  | { ok: true; signature: string }
  | { ok: false; error: string };

/**
 * Extracts and validates a Solana transaction signature.
 * Accepts a raw Base58 signature or a Solscan / Solana Explorer / SolanaFM URL.
 */
export function normaliseSignature(raw: string): SignatureResult {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: "Enter a Solana transaction signature." };
  }

  let candidate = trimmed;
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const url = new URL(trimmed);
      const match = url.pathname.match(/\/tx\/([^/?#]+)/i);
      if (match && match[1]) {
        candidate = match[1];
      } else {
        return {
          ok: false,
          error: "Could not find a transaction signature in that URL. Paste the signature or a /tx/ explorer link.",
        };
      }
    } catch {
      return { ok: false, error: "Enter a valid Solana transaction signature or explorer URL." };
    }
  }

  if (/\s/.test(candidate)) {
    return { ok: false, error: "A Solana transaction signature cannot contain spaces." };
  }

  const decoded = decodeBase58(candidate);
  if (!decoded) {
    return {
      ok: false,
      error: "That signature contains characters outside Base58 (0, O, I and l are not used).",
    };
  }
  if (decoded.length !== 64) {
    return {
      ok: false,
      error: `A Solana transaction signature must decode to 64 bytes (got ${decoded.length}).`,
    };
  }
  return { ok: true, signature: candidate };
}
