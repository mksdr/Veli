import type Sodium from "libsodium-wrappers-sumo";
import type { StateAddress } from "libsodium-wrappers-sumo";
import { ml_kem768_x25519 as xwing } from "@noble/post-quantum/hybrid.js";
import { ml_dsa65 as signing } from "@noble/post-quantum/ml-dsa.js";
import { concat, kemPublicBytes, publicBytesFromText, readIdentity } from "./pqcKeys.ts";
import { pullChunk } from "./secretstream.ts";
import { KEM_BYTES, SIGNATURE_BYTES, SIGNATURES } from "./fileFormat.ts";

export type Credentials =
  | { method: "secretKey"; password?: string }
  | { method: "publicKey"; privateKey?: string; publicKey?: string };

export interface HeaderFields {
  encapsulation?: ArrayBuffer | ArrayLike<number>;
  signature?: BufferSource;
  salt?: ArrayBuffer | ArrayLike<number>;
  header?: ArrayBuffer | ArrayLike<number>;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });

function passwordKey(sodium: typeof Sodium, password: string | undefined, salt: Uint8Array) {
  if (typeof password !== "string" || salt.length !== sodium.crypto_pwhash_SALTBYTES) {
    throw new Error("Invalid password or salt");
  }
  return sodium.crypto_pwhash(
    sodium.crypto_secretstream_xchacha20poly1305_KEYBYTES, password, salt,
    sodium.crypto_pwhash_OPSLIMIT_INTERACTIVE, sodium.crypto_pwhash_MEMLIMIT_INTERACTIVE,
    sodium.crypto_pwhash_ALG_ARGON2ID13,
  );
}

function legacySessionKey(sodium: typeof Sodium, privateKey: string | undefined, publicKey: string | undefined) {
  if (!privateKey || !publicKey) throw new Error("Missing keys");
  const secret = sodium.from_base64(privateKey);
  try {
    const peer = sodium.from_base64(publicKey);
    if (secret.length !== sodium.crypto_kx_SECRETKEYBYTES ||
        peer.length !== sodium.crypto_kx_PUBLICKEYBYTES) throw new Error("Invalid keys");
    const own = sodium.crypto_scalarmult_base(secret);
    if (sodium.memcmp(own, peer)) throw new Error("Same key pair");
    const pair = sodium.crypto_kx_server_session_keys(own, secret, peer);
    sodium.memzero(pair.sharedTx);
    return pair.sharedRx;
  } finally {
    sodium.memzero(secret);
  }
}

function participants(sodium: typeof Sodium, privateKey?: string, publicKey?: string) {
  const peer = publicBytesFromText(sodium, publicKey);
  const own = readIdentity(sodium, privateKey);
  if (sodium.memcmp(peer.subarray(0, kemPublicBytes), own.publicKey.subarray(0, kemPublicBytes)) ||
      sodium.memcmp(peer.subarray(kemPublicBytes), own.publicKey.subarray(kemPublicBytes))) {
    sodium.memzero(own.kemSeed);
    sodium.memzero(own.signingKey);
    throw new Error("Same key pair");
  }
  return { peer, own };
}

export function validateEncryptionKeys(sodium: typeof Sodium, privateKey?: string, publicKey?: string) {
  const { own, peer } = participants(sodium, privateKey, publicKey);
  sodium.memzero(own.kemSeed);
  sodium.memzero(own.signingKey);
  // Validate the recipient KEM key before review. Never reuse this encapsulation.
  sodium.memzero(xwing.encapsulate(peer.subarray(0, kemPublicBytes)).sharedSecret);
}

interface SignatureState {
  binding: Uint8Array;
  index: bigint;
  key: Uint8Array;
}

export interface Encryption {
  state: StateAddress;
  prefix: Uint8Array;
  signer?: SignatureState;
}
export interface Decryption {
  state: StateAddress;
  verifier?: SignatureState;
}

export function startEncryption(sodium: typeof Sodium, credentials: Credentials): Encryption {
  if (credentials.method === "secretKey") {
    const salt = sodium.randombytes_buf(sodium.crypto_pwhash_SALTBYTES);
    const key = passwordKey(sodium, credentials.password, salt);
    try {
      const { state, header } = sodium.crypto_secretstream_xchacha20poly1305_init_push(key);
      return { state, prefix: concat(encoder.encode(SIGNATURES.v2_symmetric), salt, header) };
    } finally {
      sodium.memzero(key);
    }
  }

  const { peer, own } = participants(sodium, credentials.privateKey, credentials.publicKey);
  sodium.memzero(own.kemSeed);
  try {
    const { cipherText, sharedSecret } = xwing.encapsulate(peer.subarray(0, kemPublicBytes));
    try {
      const { state, header } = sodium.crypto_secretstream_xchacha20poly1305_init_push(sharedSecret);
      const prefix = concat(encoder.encode(SIGNATURES.pqc), cipherText, header);
      const signer = { binding: concat(own.publicKey, peer, prefix), key: own.signingKey, index: 0n };
      return { state, prefix, signer };
    } finally {
      sodium.memzero(sharedSecret);
    }
  } catch (error) {
    sodium.memzero(own.signingKey);
    throw error;
  }
}

export function startDecryption(sodium: typeof Sodium, credentials: Credentials, fields: HeaderFields): Decryption {
  if (!fields.signature || !fields.header) throw new Error("Missing file header");
  const magic = decoder.decode(fields.signature);
  const header = new Uint8Array(fields.header);
  if (header.length !== sodium.crypto_secretstream_xchacha20poly1305_HEADERBYTES) throw new Error("Invalid stream header");
  let key: Uint8Array;
  let verifier: SignatureState | undefined;
  if (credentials.method === "secretKey" && magic === SIGNATURES.v2_symmetric && fields.salt) {
    key = passwordKey(sodium, credentials.password, new Uint8Array(fields.salt));
  } else if (credentials.method === "publicKey" && magic === SIGNATURES.v2_asymmetric) {
    key = legacySessionKey(sodium, credentials.privateKey, credentials.publicKey);
  } else if (credentials.method === "publicKey" && magic === SIGNATURES.pqc && fields.encapsulation) {
    const ciphertext = new Uint8Array(fields.encapsulation);
    if (ciphertext.length !== KEM_BYTES) throw new Error("Invalid encapsulation");
    const { peer, own } = participants(sodium, credentials.privateKey, credentials.publicKey);
    sodium.memzero(own.signingKey);
    try {
      verifier = {
        binding: concat(peer, own.publicKey, encoder.encode(magic), ciphertext, header),
        key: peer.subarray(kemPublicBytes), index: 0n,
      };
      key = xwing.decapsulate(ciphertext, own.kemSeed);
    } finally {
      sodium.memzero(own.kemSeed);
    }
  } else {
    throw new Error("Unsupported format or credentials");
  }
  try {
    return { state: sodium.crypto_secretstream_xchacha20poly1305_init_pull(header, key), verifier };
  } finally {
    sodium.memzero(key);
  }
}

// Both full identities, the exact file header and the record number are signed.
// A recipient knows the AEAD key, so signing only the header would be insufficient.
const options = { context: encoder.encode("Veli-PQC-01/record") };
function signatureMessage(sodium: typeof Sodium, auth: SignatureState, ciphertext: Uint8Array) {
  const counter = new Uint8Array(8);
  new DataView(counter.buffer).setBigUint64(0, auth.index, false);
  return concat(auth.binding, counter, sodium.crypto_generichash(64, ciphertext, null));
}

export function encryptChunk(sodium: typeof Sodium, stream: Encryption, chunk: Uint8Array, last: boolean) {
  const tag = last ? sodium.crypto_secretstream_xchacha20poly1305_TAG_FINAL : sodium.crypto_secretstream_xchacha20poly1305_TAG_MESSAGE;
  const ciphertext = sodium.crypto_secretstream_xchacha20poly1305_push(stream.state, chunk, null, tag);
  const { signer } = stream;
  if (!signer) return ciphertext;
  const signature = signing.sign(signatureMessage(sodium, signer, ciphertext), signer.key, options);
  signer.index++;
  return concat(ciphertext, signature);
}

function verifyRecord(sodium: typeof Sodium, stream: Decryption, record: Uint8Array) {
  const { verifier } = stream;
  if (!verifier) return record;
  if (record.length < SIGNATURE_BYTES + sodium.crypto_secretstream_xchacha20poly1305_ABYTES) {
    throw new Error("Incomplete signed record");
  }
  const ciphertext = record.subarray(0, -SIGNATURE_BYTES);
  const signature = record.subarray(-SIGNATURE_BYTES);
  if (!signing.verify(signature, signatureMessage(sodium, verifier, ciphertext), verifier.key, options)) {
    throw new Error("Invalid sender signature");
  }
  verifier.index++;
  return ciphertext;
}

export function decryptChunk(sodium: typeof Sodium, stream: Decryption, record: Uint8Array, last: boolean) {
  return pullChunk(sodium, stream.state, verifyRecord(sodium, stream, record), last);
}

// The credential check consumes a temporary state. Only the full pass checks FINAL.
export function checkFirstChunk(sodium: typeof Sodium, credentials: Credentials, fields: HeaderFields,
  chunk: ArrayBuffer | ArrayLike<number>) {
  const stream = startDecryption(sodium, credentials, fields);
  const ciphertext = verifyRecord(sodium, stream, new Uint8Array(chunk));
  const result = sodium.crypto_secretstream_xchacha20poly1305_pull(stream.state, ciphertext, null);
  if (!result) return false;
  sodium.memzero(result.message);
  return true;
}
