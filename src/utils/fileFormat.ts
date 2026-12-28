// These are file format identifiers, independent of package.json and the worker protocol.
export const SIGNATURES = {
  pqc: "Veli-PQC-01",
  v1: "Encrypted Using Hat.sh",
  v2_symmetric: "zDKO6XYXioc",
  v2_asymmetric: "hTWKbfoikeg",
} as const;

export const CHUNK_SIZE = 64 * 1024 * 1024;
export const KEM_BYTES = 1120;
export const SIGNATURE_BYTES = 3309;

const MAGIC_BYTES = 11;
const STREAM_HEADER_BYTES = 24;
const SALT_BYTES = 16;
export const bodyOffset = {
  pqc: MAGIC_BYTES + KEM_BYTES + STREAM_HEADER_BYTES,
  v2_symmetric: MAGIC_BYTES + SALT_BYTES + STREAM_HEADER_BYTES,
  v2_asymmetric: MAGIC_BYTES + STREAM_HEADER_BYTES,
} as const;

export type FileFormat = keyof typeof bodyOffset;

export function encryptedChunkSize(format: FileFormat, chunkSize = CHUNK_SIZE) {
  return chunkSize + 17 + (format === "pqc" ? SIGNATURE_BYTES : 0);
}

const decoder = new TextDecoder("utf-8", { ignoreBOM: true });

export async function identifyFile(file: Blob): Promise<FileFormat | "v1" | null> {
  const prefix = await file.slice(0, SIGNATURES.v1.length).arrayBuffer();
  const magic = decoder.decode(prefix.slice(0, MAGIC_BYTES));
  if (magic === SIGNATURES.pqc) return "pqc";
  if (magic === SIGNATURES.v2_symmetric) return "v2_symmetric";
  if (magic === SIGNATURES.v2_asymmetric) return "v2_asymmetric";
  return decoder.decode(prefix) === SIGNATURES.v1 ? "v1" : null;
}

export async function readHeader(file: Blob, format: FileFormat) {
  const end = bodyOffset[format];
  const bytes = await file.slice(0, end).arrayBuffer();
  const signature = bytes.slice(0, MAGIC_BYTES);
  if (bytes.byteLength !== end || decoder.decode(signature) !== SIGNATURES[format]) {
    throw new Error("Invalid encrypted file header");
  }
  return {
    signature,
    encapsulation: format === "pqc" ? bytes.slice(MAGIC_BYTES, end - STREAM_HEADER_BYTES) : undefined,
    salt: format === "v2_symmetric" ? bytes.slice(MAGIC_BYTES, end - STREAM_HEADER_BYTES) : undefined,
    header: bytes.slice(end - STREAM_HEADER_BYTES),
  };
}
