const { test, before } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const sodium = require("libsodium-wrappers-sumo");
const { ml_kem768_x25519: xwing } = require("@noble/post-quantum/hybrid.js");
const { generateIdentity, exportPublicKey } = require("../src/utils/pqcKeys.ts");
const { identifyFile, readHeader, encryptedChunkSize } = require("../src/utils/fileFormat.ts");
const {
  validateEncryptionKeys, startEncryption, encryptChunk, startDecryption, decryptChunk,
} = require("../src/utils/fileCrypto.ts");
const { decryptFile } = require("../src/utils/decryptFile.ts");
const { participants } = require("./helpers/pqc");

before(async () => { await sodium.ready; });

test("X-Wing matches draft-connolly-cfrg-xwing-kem-11 Appendix C, vector 1", () => {
  // SHA-256 checksums of the full pk and ct in the draft.
  const sha256 = bytes => crypto.hash("sha256", bytes);
  const seed = Buffer.from("7f9c2ba4e88f827d616045507605853ed73b8093f6efbc88eb1a6eacfa66ef26", "hex");
  const coins = Buffer.from("3cb1eea988004b93103cfb0aeefd2a686e01fa4a58e8a3639ca8a1e3f9ae57e2" +
    "35b8cc873c23dc62b8d260169afa2f75ab916a58d974918835d25e6a435085b2", "hex");
  const { publicKey, secretKey } = xwing.keygen(seed);
  const { cipherText, sharedSecret } = xwing.encapsulate(publicKey, coins);
  assert.equal(sha256(publicKey), "2e816deebcd76c5c80d0cd2d174478871658e8e2ff42bc9d4a6e486372e856bb");
  assert.equal(sha256(cipherText), "17cd532d657e44c897ca6583e548a5424fc70bf54f99515a4d2bcf99e3469f33");
  assert.equal(Buffer.from(sharedSecret).toString("hex"), "d2df0522128f09dd8e2c92b1e905c793d8f57a54c3da25861f10bf4ca613e384");
  assert.deepEqual(xwing.decapsulate(cipherText, secretKey), sharedSecret);
});

test("key roles, exact encoding, checksum, recovery and old-key rejection", async () => {
  const { encKeys, decKeys } = await participants();
  assert.match(encKeys.publicKey, /^veli1\.public\.[A-Za-z0-9_-]{4246}$/);
  assert.match(encKeys.privateKey, /^veli1\.private\.[A-Za-z0-9_-]{107}$/);
  assert.equal(exportPublicKey(sodium, decKeys.privateKey), encKeys.publicKey);
  validateEncryptionKeys(sodium, encKeys.privateKey, encKeys.publicKey);
  const bad = key => [
    key.slice(0, -1), key + "=", key.replace("veli1", "veli2"),
    key.slice(0, 19) + (key[19] === "A" ? "B" : "A") + key.slice(20),
    sodium.to_base64(sodium.randombytes_buf(32)),
  ];
  for (const key of [...bad(encKeys.privateKey), encKeys.publicKey, decKeys.privateKey]) {
    assert.throws(() => validateEncryptionKeys(sodium, key, encKeys.publicKey));
  }
  for (const key of [...bad(encKeys.publicKey), encKeys.privateKey, decKeys.publicKey]) {
    assert.throws(() => validateEncryptionKeys(sodium, encKeys.privateKey, key));
  }
});

function seal(encKeys, messages) {
  const writer = startEncryption(sodium, { method: "publicKey", ...encKeys });
  try {
    const records = messages.map((m, i) => encryptChunk(sodium, writer, m, i === messages.length - 1));
    return new Blob([writer.prefix, ...records]);
  } finally {
    sodium.memzero(writer.signer.key);
  }
}

async function open(file, keys, size) {
  const fields = await readHeader(file, "pqc");
  const reader = startDecryption(sodium, { method: "publicKey", ...keys }, fields);
  return decryptFile(sodium, file, reader, 1155, size);
}

test("PQC covers empty files, complete records, multiple chunks and fresh per-file encapsulation", async () => {
  const { encKeys, decKeys } = await participants();
  const full = new Uint8Array(1024).fill(5);
  for (const messages of [[new Uint8Array()], [full], [full, full, Uint8Array.of(8)]]) {
    const file = seal(encKeys, messages);
    assert.equal(await identifyFile(file), "pqc");
    assert.equal(file.size, 1155 + messages.reduce((n, m) => n + m.length + 17 + 3309, 0));
    assert.deepEqual(await open(file, decKeys, 1024), messages);
    const other = seal(encKeys, messages);
    assert.notDeepEqual((await readHeader(file, "pqc")).encapsulation, (await readHeader(other, "pqc")).encapsulation);
  }
});

test("PQC rejects wrong identities, header changes, corrupt and reordered records, truncation and appended data", async () => {
  const { encKeys, decKeys } = await participants();
  const file = seal(encKeys, [new Uint8Array(9), new Uint8Array(9).fill(1)]);
  const third = generateIdentity(sodium);
  for (const keys of [{ ...decKeys, privateKey: third.privateKey }, { ...decKeys, publicKey: third.publicKey }, encKeys]) {
    await assert.rejects(open(file, keys, 9));
  }
  const boundary = 1155 + encryptedChunkSize("pqc", 9);
  const bytes = new Uint8Array(await file.arrayBuffer());
  for (const index of [0, 10, 11, 1130, 1131, 1154, 1155, boundary - 1, boundary, file.size - 1]) {
    const altered = bytes.slice();
    altered[index] ^= 1;
    await assert.rejects(open(new Blob([altered]), decKeys, 9));
  }
  for (const end of [0, 11, 1154, 1155, boundary - 1, boundary, file.size - 1]) {
    await assert.rejects(open(file.slice(0, end), decKeys, 9));
  }
  await assert.rejects(open(new Blob([file, "x"]), decKeys, 9));
  await assert.rejects(open(new Blob([file.slice(0, 1155), file.slice(boundary), file.slice(1155, boundary)]), decKeys, 9));
  const header = await readHeader(file, "pqc");
  for (const fields of [{ ...header, encapsulation: undefined }, { ...header, encapsulation: new Uint8Array(1119) },
    { ...header, signature: Buffer.from("hTWKbfoikeg") }, { ...header, signature: Buffer.from("Veli-PQC-02") }]) {
    assert.throws(() => startDecryption(sodium, { method: "publicKey", ...decKeys }, fields));
  }
});

test("OpenSSL verifies the signed wire representation using only public data", async () => {
  const { encKeys, decKeys } = await participants();
  const file = seal(encKeys, [Uint8Array.of(1), Uint8Array.of(2)]);
  const bytes = Buffer.from(await file.arrayBuffer());
  const raw = text => Buffer.from(text.split(".")[2], "base64url").subarray(0, 3168);
  const sender = raw(decKeys.publicKey), recipient = raw(encKeys.publicKey);
  // DER SubjectPublicKeyInfo prefix for id-ml-dsa-65 (2.16.840.1.101.3.4.3.18).
  const key = crypto.createPublicKey({
    key: Buffer.concat([Buffer.from("308207b2300b0609608648016503040312038207a100", "hex"), sender.subarray(1216)]),
    type: "spki", format: "der",
  });
  const context = Buffer.from("Veli-PQC-01/record");
  for (const i of [0, 1]) {
    const offset = 1155 + i * (1 + 17 + 3309);
    const digest = crypto.hash("blake2b512", bytes.subarray(offset, offset + 18), "buffer");
    const signature = bytes.subarray(offset + 18, offset + 18 + 3309);
    const index = Buffer.alloc(8);
    index.writeBigUInt64BE(BigInt(i));
    const message = Buffer.concat([sender, recipient, bytes.subarray(0, 1155), index, digest]);
    assert(crypto.verify(null, message, { key, context }, signature));
  }
});

test("PQC handles a real 64 MiB boundary followed by a final record", async () => {
  const { encKeys, decKeys } = await participants();
  const full = new Uint8Array(64 * 1024 * 1024);
  full[full.length - 1] = 99;
  const writer = startEncryption(sodium, { method: "publicKey", ...encKeys });
  const fields = await readHeader(new Blob([writer.prefix]), "pqc");
  const reader = startDecryption(sodium, { method: "publicKey", ...decKeys }, fields);
  const record = encryptChunk(sodium, writer, full, false);
  assert.equal(record.length, encryptedChunkSize("pqc"));
  assert.deepEqual(decryptChunk(sodium, reader, record, false), full);
  const last = encryptChunk(sodium, writer, Uint8Array.of(17), true);
  sodium.memzero(writer.signer.key);
  assert.deepEqual(decryptChunk(sodium, reader, last, true), Uint8Array.of(17));
});

test("reads the independent X-Wing draft / libsodium 0.7.10 / OpenSSL fixture", async () => {
  const fixture = require("./fixtures/veli-pqc-01.json");
  const file = new Blob([Buffer.from(fixture.fileBase64, "base64")]);
  const chunks = await open(file, { privateKey: fixture.recipientPrivate, publicKey: fixture.senderPublic });
  assert.deepEqual(Buffer.concat(chunks), Buffer.from(fixture.plaintext));
});
