import type Sodium from "libsodium-wrappers-sumo";
import { ml_kem768_x25519 as xwing } from "@noble/post-quantum/hybrid.js";
import { ml_dsa65 as signing } from "@noble/post-quantum/ml-dsa.js";

const publicPrefix = "veli1.public.";
const privatePrefix = "veli1.private.";
const checkBytes = 16;
const seedBytes = 64;
export const kemPublicBytes = 1216;
const publicBytes = kemPublicBytes + 1952;

export function concat(...parts: Uint8Array[]): Uint8Array {
  const bytes = new Uint8Array(parts.reduce((n, part) => n + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.length;
  }
  return bytes;
}

function encode(sodium: typeof Sodium, prefix: string, payload: Uint8Array) {
  const bytes = concat(payload, sodium.crypto_generichash(checkBytes, payload, null));
  try {
    return prefix + sodium.to_base64(bytes, sodium.base64_variants.URLSAFE_NO_PADDING);
  } finally {
    sodium.memzero(bytes);
  }
}

function decode(sodium: typeof Sodium, text: string | undefined, prefix: string, size: number) {
  if (!text?.startsWith(prefix) || text.length !== prefix.length + Math.ceil((size + checkBytes) * 4 / 3)) {
    throw new Error("Wrong key type or length");
  }
  const variant = sodium.base64_variants.URLSAFE_NO_PADDING;
  const value = text.slice(prefix.length);
  const bytes = sodium.from_base64(value, variant);
  try {
    const payload = bytes.subarray(0, size);
    if (bytes.length !== size + checkBytes || sodium.to_base64(bytes, variant) !== value ||
        !sodium.memcmp(bytes.subarray(size), sodium.crypto_generichash(checkBytes, payload, null))) {
      throw new Error("Invalid key encoding");
    }
    return payload.slice();
  } finally {
    sodium.memzero(bytes);
  }
}

export function publicBytesFromText(sodium: typeof Sodium, text?: string) {
  return decode(sodium, text, publicPrefix, publicBytes);
}

export function readIdentity(sodium: typeof Sodium, text?: string) {
  const seeds = decode(sodium, text, privatePrefix, seedBytes);
  try {
    const kem = seeds.subarray(0, 32);
    const signer = signing.keygen(seeds.subarray(32));
    try {
      return {
        publicKey: concat(xwing.getPublicKey(kem), signer.publicKey),
        kemSeed: kem.slice(),
        signingKey: signer.secretKey,
      };
    } catch (error) {
      sodium.memzero(signer.secretKey);
      throw error;
    }
  } finally {
    sodium.memzero(seeds);
  }
}

export function exportPublicKey(sodium: typeof Sodium, privateKey: string) {
  const identity = readIdentity(sodium, privateKey);
  try {
    return encode(sodium, publicPrefix, identity.publicKey);
  } finally {
    sodium.memzero(identity.kemSeed);
    sodium.memzero(identity.signingKey);
  }
}

export function generateIdentity(sodium: typeof Sodium) {
  const seeds = sodium.randombytes_buf(seedBytes);
  try {
    const privateKey = encode(sodium, privatePrefix, seeds);
    return { privateKey, publicKey: exportPublicKey(sodium, privateKey) };
  } finally {
    sodium.memzero(seeds);
  }
}
