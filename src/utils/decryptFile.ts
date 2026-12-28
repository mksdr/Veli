import type Sodium from "libsodium-wrappers-sumo";
import { decryptChunk, type Decryption } from "./fileCrypto.ts";
import { CHUNK_SIZE, SIGNATURE_BYTES } from "./fileFormat.ts";

export async function decryptFile(
  sodium: typeof Sodium,
  file: Blob,
  stream: Decryption,
  start: number,
  chunkSize = CHUNK_SIZE,
): Promise<Uint8Array[]> {
  const chunks: Uint8Array[] = [];
  try {
    const overhead = sodium.crypto_secretstream_xchacha20poly1305_ABYTES + (stream.verifier ? SIGNATURE_BYTES : 0);
    if (file.size < start + overhead) {
      throw new Error("Incomplete encrypted file");
    }
    const encryptedChunkSize = chunkSize + overhead;
    for (let offset = start; offset < file.size; offset += encryptedChunkSize) {
      const end = Math.min(offset + encryptedChunkSize, file.size);
      const chunk = await file.slice(offset, end).arrayBuffer();
      chunks.push(decryptChunk(sodium, stream, new Uint8Array(chunk), end === file.size));
    }
    return chunks;
  } catch (error) {
    chunks.forEach(chunk => sodium.memzero(chunk));
    throw error;
  }
}
