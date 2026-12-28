const { test, before } = require("node:test");
const assert = require("node:assert/strict");
const sodium = require("libsodium-wrappers-sumo");
const { encryptLegacy, decryptLegacy, chunkSize } = require("./helpers/legacyCrypto");
const { pullChunk } = require("../src/utils/secretstream.ts");
const { decryptFile } = require("../src/utils/decryptFile.ts");
const { installWorker } = require("../service-worker/worker.ts");
const { registerWorker, waitForWorkerControl, watchWorkerProtocol } = require("../src/utils/workerSupport.ts");
const { getStoredValue, setStoredValue } = require("../src/utils/storage.ts");
const { formatName } = require("../src/helpers/formatName.ts");

before(async () => { await sodium.ready; });

test("retains the Argon2id parameters and file constants used by existing files", () => {
  assert.equal(sodium.crypto_pwhash_OPSLIMIT_INTERACTIVE, 2);
  assert.equal(sodium.crypto_pwhash_MEMLIMIT_INTERACTIVE, 67108864);
  assert.equal(sodium.crypto_pwhash_ALG_ARGON2ID13, 2);
  assert.equal(sodium.crypto_pwhash_SALTBYTES, 16);
  assert.equal(sodium.crypto_secretstream_xchacha20poly1305_KEYBYTES, 32);
  assert.equal(sodium.crypto_secretstream_xchacha20poly1305_HEADERBYTES, 24);
  assert.equal(sodium.crypto_secretstream_xchacha20poly1305_ABYTES, 17);
});

for (const mode of ["password", "public-key"]) {
  test(mode === "password" ? "password files retain two-way 0.7.10 compatibility" : "0.7.10 public keys are read-only", async () => {
    const password = "Legacy-password-한글-123!";
    const keys = mode === "public-key" ? { sender: sodium.crypto_kx_keypair(), receiver: sodium.crypto_kx_keypair() } : null;
    const cases = [Buffer.alloc(0), Buffer.from("Legacy file: 한글 🔐")];
    if (!keys) {
      const boundary = Buffer.alloc(chunkSize + 1);
      boundary[0] = 7;
      boundary[chunkSize - 1] = 9;
      boundary[chunkSize] = 11;
      cases.push(boundary);
    }
    for (const plaintext of cases) {
      const h = harness(), client = h.client("compatibility");
      const enc = await h.prepare(client);
      await h.send(client, keys ? {
        cmd: "requestEncKeyPair", privateKey: sodium.to_base64(keys.sender.privateKey),
        publicKey: sodium.to_base64(keys.receiver.publicKey), operationId: enc.operationId,
      } : { cmd: "requestEncryption", password, operationId: enc.operationId });
      if (keys) {
        assert.equal(client.messages.at(-1).reply, "operationError");
        assert.equal(h.fetch(enc.downloadUrl).status, 404);
      } else {
        assert.equal(client.messages.at(-1).reply, "keysGenerated");
        const encryptedBody = h.fetch(enc.downloadUrl).arrayBuffer();
        for (let offset = 0; offset < plaintext.length || offset === 0; offset += chunkSize) {
          const end = Math.min(offset + chunkSize, plaintext.length);
          await h.send(client, {
            cmd: offset === 0 ? "encryptFirstChunk" : "encryptRestOfChunks",
            chunk: plaintext.subarray(offset, end), last: end === plaintext.length, operationId: enc.operationId,
          });
        }
        assert.deepEqual(await decryptLegacy(new Uint8Array(await encryptedBody), password, keys), plaintext);
      }

      const legacy = await encryptLegacy(plaintext, password, keys);
      const dec = await h.prepare(client, "Dec");
      const start = keys ? 35 : 51;
      await h.send(client, {
        ...(keys ? { cmd: "requestDecKeyPair", privateKey: sodium.to_base64(keys.receiver.privateKey),
          publicKey: sodium.to_base64(keys.sender.publicKey), signature: legacy.subarray(0, 11) }
          : { cmd: "requestDecryption", password, salt: legacy.subarray(11, 27), signature: legacy.subarray(0, 11) }),
        header: legacy.subarray(start - 24, start), operationId: dec.operationId,
      });
      assert.equal(client.messages.at(-1).reply, keys ? "decKeyPairGenerated" : "decKeysGenerated");
      const decryptedBody = h.fetch(dec.downloadUrl).arrayBuffer();
      for (let offset = start; offset < legacy.length; offset += chunkSize + 17) {
        const end = Math.min(offset + chunkSize + 17, legacy.length);
        await h.send(client, { cmd: offset === start ? "decryptFirstChunk" : "decryptRestOfChunks",
          chunk: legacy.subarray(offset, end), last: end === legacy.length, operationId: dec.operationId });
      }
      assert.deepEqual(Buffer.from(await decryptedBody), plaintext);
      assert.equal(client.messages.at(-1).reply, "decryptionFinished");
    }
  });
}

function fixture(messages, tags) {
  const key = sodium.crypto_secretstream_xchacha20poly1305_keygen();
  const { state, header } = sodium.crypto_secretstream_xchacha20poly1305_init_push(key);
  const chunks = messages.map((message, i) => sodium.crypto_secretstream_xchacha20poly1305_push(
    state, message, null, tags ? tags[i] : i === messages.length - 1 ? 3 : 0
  ));
  return { key, header, chunks, state: () => sodium.crypto_secretstream_xchacha20poly1305_init_pull(header, key) };
}

test("authenticates complete files including empty files and exact chunk boundaries", async () => {
  for (const messages of [[new Uint8Array()], [new Uint8Array(1024)], [new Uint8Array(1024), new Uint8Array([7])]]) {
    const f = fixture(messages);
    const file = new Blob([f.header, ...f.chunks]);
    const result = await decryptFile(sodium, file, { state: f.state() }, f.header.length, 1024);
    assert.deepEqual(result, messages);
  }
});

test("rejects an authenticated prefix with its final chunk removed", async () => {
  const f = fixture([new Uint8Array(1024), new Uint8Array([8])]);
  assert.equal(sodium.crypto_secretstream_xchacha20poly1305_pull(f.state(), f.chunks[0]).tag, 0);
  assert.throws(() => pullChunk(sodium, f.state(), f.chunks[0], true));
  await assert.rejects(decryptFile(sodium, new Blob([f.header, f.chunks[0]]), { state: f.state() }, f.header.length, 1024));
});

test("preserves the existing 64 MiB chunk format across a real boundary", async () => {
  const first = new Uint8Array(64 * 1024 * 1024);
  first[0] = 7;
  first[first.length - 1] = 9;
  const f = fixture([first, new Uint8Array([11])]);
  const result = await decryptFile(sodium, new Blob([f.header, ...f.chunks]), { state: f.state() }, f.header.length);
  assert.equal(result.length, 2);
  assert.equal(result[0].length, first.length);
  assert.equal(result[0][0], 7);
  assert.equal(result[0][first.length - 1], 9);
  assert.deepEqual([...result[1]], [11]);
});

test("rejects early FINAL, trailing data, corrupted ciphertext and partial headers", async () => {
  const f = fixture([new Uint8Array(1024)], [3]);
  assert.throws(() => pullChunk(sodium, f.state(), f.chunks[0], false));
  await assert.rejects(decryptFile(sodium, new Blob([f.header, f.chunks[0], new Uint8Array([0])]), { state: f.state() }, f.header.length, 1024));
  const corrupted = f.chunks[0].slice();
  corrupted[10] ^= 1;
  await assert.rejects(decryptFile(sodium, new Blob([f.header, corrupted]), { state: f.state() }, f.header.length, 1024));
  await assert.rejects(decryptFile(sodium, new Blob([f.header]), { state: f.state() }, f.header.length));
});

test("erases decrypted chunks when a later chunk fails authentication", async () => {
  const f = fixture([new Uint8Array(1024).fill(7), new Uint8Array([8])]);
  const corrupted = f.chunks[1].slice();
  corrupted[0] ^= 1;
  const erased = [];
  const trackedSodium = {
    ...sodium,
    memzero(chunk) {
      erased.push(chunk);
      sodium.memzero(chunk);
    },
  };
  await assert.rejects(decryptFile(
    trackedSodium, new Blob([f.header, f.chunks[0], corrupted]), { state: f.state() }, f.header.length, 1024
  ));
  assert.equal(erased.length, 1);
  assert.deepEqual(erased[0], new Uint8Array(1024));
});

function harness(timeout = 30000, implementation = sodium) {
  const handlers = {};
  const scope = {
    location: { origin: "https://test.invalid" },
    clients: { claim: async () => {} },
    addEventListener: (name, fn) => { handlers[name] = fn; },
  };
  installWorker(scope, implementation, timeout);
  const client = id => ({ id, messages: [], postMessage(message) { this.messages.push(message); } });
  const send = (client, data) => {
    let task;
    handlers.message({ source: client, data, waitUntil: promise => { task = promise; } });
    return task;
  };
  const fetch = (url, method = "GET") => {
    let response;
    handlers.fetch({ request: new Request(new URL(url, scope.location.origin), { method }), respondWith: value => { response = value; } });
    return response;
  };
  const prepare = async (client, kind = "Enc", name = "file.enc") => {
    await send(client, { cmd: "prepareFileName" + kind, fileName: name });
    return client.messages.at(-1);
  };
  return { client, send, fetch, prepare };
}

async function initialize(h, client, prepared, password = "test-password-123") {
  await h.send(client, { cmd: "requestEncryption", password, operationId: prepared.operationId });
  const response = h.fetch(prepared.downloadUrl);
  const body = response.arrayBuffer();
  return { response, body };
}

test("isolates concurrent tabs and ignores commands from a foreign client", async () => {
  const h = harness(), a = h.client("a"), b = h.client("b");
  const pa = await h.prepare(a, "Enc", "한글.txt.enc"), pb = await h.prepare(b, "Enc", "B.txt.enc");
  assert.notEqual(pa.operationId, pb.operationId);
  assert.equal(new URL(pa.downloadUrl, "https://test.invalid/headless/").pathname, "/file");
  const ra = await initialize(h, a, pa), rb = await initialize(h, b, pb, "other-password-123");
  await h.send(b, { cmd: "cancelOperation", operationId: pa.operationId });
  await Promise.all([
    h.send(a, { cmd: "encryptFirstChunk", operationId: pa.operationId, chunk: new Uint8Array([1, 2]), last: true }),
    h.send(b, { cmd: "encryptFirstChunk", operationId: pb.operationId, chunk: new Uint8Array([3, 4]), last: true }),
  ]);
  assert.match(ra.response.headers.get("Content-Disposition"), /filename\*=UTF-8/);
  assert.match(rb.response.headers.get("Content-Disposition"), /B.txt.enc/);
  for (const [r, password, plaintext] of [[ra, "test-password-123", [1, 2]], [rb, "other-password-123", [3, 4]]]) {
    const bytes = new Uint8Array(await r.body);
    const key = sodium.crypto_pwhash(32, password, bytes.slice(11, 27),
      sodium.crypto_pwhash_OPSLIMIT_INTERACTIVE, sodium.crypto_pwhash_MEMLIMIT_INTERACTIVE, sodium.crypto_pwhash_ALG_ARGON2ID13);
    const state = sodium.crypto_secretstream_xchacha20poly1305_init_pull(bytes.slice(27, 51), key);
    assert.deepEqual([...pullChunk(sodium, state, bytes.slice(51), true)], plaintext);
  }
  assert.equal(a.messages.at(-1).reply, "encryptionFinished");
  assert.equal(b.messages.at(-1).reply, "encryptionFinished");
  assert.equal(h.fetch(pa.downloadUrl).status, 404);
  assert.equal(h.fetch("/file").status, 404);
  assert.equal(h.fetch("/file-other"), undefined);
});

test("waits for the download instead of relying on a fixed startup delay", async () => {
  const h = harness(), client = h.client("a"), p = await h.prepare(client);
  await h.send(client, { cmd: "requestEncryption", password: "test-password-123", operationId: p.operationId });
  const pending = h.send(client, { cmd: "encryptFirstChunk", chunk: new Uint8Array([1]), last: true, operationId: p.operationId });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(client.messages.at(-1).reply, "keysGenerated");
  const body = h.fetch(p.downloadUrl).arrayBuffer();
  await pending;
  assert.equal((await body).byteLength, 69);
});

test("errors the download stream and UI on truncated ciphertext", async () => {
  const h = harness(), client = h.client("a"), p = await h.prepare(client, "Dec", "file.txt");
  const sender = sodium.crypto_kx_keypair(), receiver = sodium.crypto_kx_keypair();
  const key = sodium.crypto_kx_client_session_keys(sender.publicKey, sender.privateKey, receiver.publicKey).sharedTx;
  const { state, header } = sodium.crypto_secretstream_xchacha20poly1305_init_push(key);
  const prefix = sodium.crypto_secretstream_xchacha20poly1305_push(state, new Uint8Array([7]), null, 0);
  await h.send(client, { cmd: "requestDecKeyPair", mode: "derive",
    privateKey: sodium.to_base64(receiver.privateKey), publicKey: sodium.to_base64(sender.publicKey),
    header, signature: Buffer.from("hTWKbfoikeg"), operationId: p.operationId });
  const body = h.fetch(p.downloadUrl).arrayBuffer();
  const rejected = assert.rejects(body);
  await h.send(client, { cmd: "decryptFirstChunk", chunk: prefix, last: true, operationId: p.operationId });
  await rejected;
  assert.equal(client.messages.at(-1).reply, "operationError");
  assert.equal(client.messages.some(message => message.reply === "decryptionFinished"), false);
});

test("cancellation wakes a job waiting for its download", async () => {
  const h = harness(), client = h.client("a"), p = await h.prepare(client);
  await h.send(client, { cmd: "requestEncryption", password: "test-password-123", operationId: p.operationId });
  const pending = h.send(client, { cmd: "encryptFirstChunk", chunk: new Uint8Array([1]), last: true, operationId: p.operationId });
  await h.send(client, { cmd: "cancelOperation", operationId: p.operationId });
  await pending;
  assert.equal(client.messages.at(-1).reply, "operationError");
  assert.equal(h.fetch(p.downloadUrl).status, 404);
});

test("preferences survive blocked localStorage without throwing", () => {
  global.window = { get localStorage() { throw new Error("SecurityError"); } };
  try {
    assert.equal(getStoredValue("missing"), null);
    setStoredValue("language", "en_US");
    assert.equal(getStoredValue("language"), "en_US");
  } finally { delete global.window; }
});

test("worker registration waits for control and times out without leaking listeners", async () => {
  let onChange, removed = 0;
  const sw = {
    controller: null, register: async () => ({}),
    addEventListener: (name, fn) => { onChange = fn; },
    removeEventListener: (name, fn) => { if (fn === onChange) removed++; },
  };
  const pending = registerWorker({ serviceWorker: sw }, 100);
  await new Promise(resolve => setImmediate(resolve));
  sw.controller = {};
  onChange();
  assert.equal(await pending, true);
  assert.equal(removed, 1);
  sw.controller = null;
  assert.equal(await registerWorker({ serviceWorker: sw }, 5), false);
  assert.equal(removed, 2);
  assert.equal(await registerWorker({ serviceWorker: { register: async () => { throw new Error("denied"); } } }, 5), false);
});

test("falls back from an older worker that does not implement the protocol", async () => {
  const { promise, resolve } = Promise.withResolvers();
  const stop = watchWorkerProtocol({ postMessage() {} }, resolve, 5);
  try { assert.equal(await promise, false); }
  finally { stop(); }

  for (const version of [1, 2, 3]) {
    const supported = await new Promise(resolve => watchWorkerProtocol({
      postMessage(data, ports) { ports[0].postMessage({ version }); },
    }, resolve));
    assert.equal(supported, version === 2);
  }
});

test("download setup echoes its request token and can be cancelled before fetching", async () => {
  const h = harness(), client = h.client("setup-cancellation");
  await h.send(client, { cmd: "prepareFileNameEnc", fileName: "sample.enc", requestId: "ui-request-123" });
  const prepared = client.messages.at(-1);
  assert.equal(prepared.requestId, "ui-request-123");
  assert.equal(prepared.reply, "filePreparedEnc");
  await h.send(client, { cmd: "cancelOperation", operationId: prepared.operationId });
  assert.equal(h.fetch(prepared.downloadUrl).status, 404);
});

test("formatName strips only the trailing .enc and numeric duplicate suffixes", () => {
  assert.equal(formatName("document.txt.enc"), "document.txt");
  assert.equal(formatName("archive.enc.tar.gz.enc"), "archive.enc.tar.gz");
  assert.equal(formatName("archive.enc.tar.gz"), "archive.enc.tar.gz");
  assert.equal(formatName("report (final).pdf.enc"), "report (final).pdf");
  assert.equal(formatName("report (2026).pdf.enc"), "report (2026).pdf");
  assert.equal(formatName("report (final).pdf (1).enc"), "report (final).pdf");
  assert.equal(formatName("report (final).pdf.enc (2)"), "report (final).pdf");
  assert.equal(formatName("Budget (2026).enc"), "Budget (2026)");
  assert.equal(formatName("Budget (2026).enc (1)"), "Budget (2026)");
  assert.equal(formatName("file.txt (1).enc (2)"), "file.txt");
  assert.equal(formatName("file.txt (1) (2).enc"), "file.txt");
});

test("worker rejects missing chunks and credentials instead of coercing undefined buffers", async () => {
  const h = harness(), client = h.client("missing-payload");

  const missingPassword = await h.prepare(client);
  await h.send(client, { cmd: "requestEncryption", operationId: missingPassword.operationId });
  assert.equal(client.messages.at(-1).reply, "operationError");
  assert.equal(h.fetch(missingPassword.downloadUrl).status, 404);

  const missingSalt = await h.prepare(client, "Dec");
  await h.send(client, {
    cmd: "requestDecryption",
    password: "test-password-123",
    signature: Buffer.from("zDKO6XYXioc"),
    operationId: missingSalt.operationId,
  });
  assert.equal(client.messages.at(-1).reply, "operationError");
  assert.equal(h.fetch(missingSalt.downloadUrl).status, 404);

  const missingHeader = await h.prepare(client, "Dec");
  await h.send(client, {
    cmd: "requestDecryption",
    password: "test-password-123",
    signature: Buffer.from("zDKO6XYXioc"),
    salt: new Uint8Array(sodium.crypto_pwhash_SALTBYTES),
    operationId: missingHeader.operationId,
  });
  assert.equal(client.messages.at(-1).reply, "operationError");
  assert.equal(h.fetch(missingHeader.downloadUrl).status, 404);

  const enc = await h.prepare(client);
  await h.send(client, { cmd: "requestEncryption", password: "test-password-123", operationId: enc.operationId });
  const body = h.fetch(enc.downloadUrl).arrayBuffer();
  const rejected = assert.rejects(body);
  await h.send(client, { cmd: "encryptFirstChunk", last: true, operationId: enc.operationId });
  await rejected;
  assert.equal(client.messages.at(-1).reply, "operationError");
});

test("a fulfilled null registration falls back before the next event-loop turn", async () => {
  let listeners = 0;
  const result = await Promise.race([
    waitForWorkerControl({ serviceWorker: {
      controller: null,
      addEventListener() { listeners++; },
    } }, 1000, async () => null),
    new Promise(resolve => setImmediate(() => resolve("still waiting"))),
  ]);
  assert.equal(result, false);
  assert.equal(listeners, 0);
});

for (const [slot, state] of [["installing", "installing"], ["waiting", "installed"], ["active", "activating"]]) {
  test(`redundancy in the ${slot} slot ends the control wait immediately`, async t => {
    const worker = Object.assign(new EventTarget(), { state });
    const serviceWorker = Object.assign(new EventTarget(), { controller: null });
    const removeWorkerListener = t.mock.method(worker, "removeEventListener");
    const removeControllerListener = t.mock.method(serviceWorker, "removeEventListener");
    const registration = { installing: null, waiting: null, active: null, [slot]: worker };
    const pending = waitForWorkerControl({ serviceWorker }, 1000, async () => registration);
    await new Promise(resolve => setImmediate(resolve));
    worker.state = "redundant";
    worker.dispatchEvent(new Event("statechange"));
    const result = await Promise.race([pending, new Promise(resolve => setImmediate(() => resolve("still waiting")))]);
    assert.equal(result, false);
    assert.equal(removeWorkerListener.mock.callCount(), 1);
    assert.equal(removeControllerListener.mock.callCount(), 1);
  });
}

test("a registration whose failed install was already cleared ends the control wait immediately", async () => {
  const serviceWorker = new EventTarget();
  const registration = { installing: null, waiting: null, active: null };
  const pending = waitForWorkerControl({ serviceWorker }, 1000, async () => registration);
  const result = await Promise.race([pending, new Promise(resolve => setImmediate(() => resolve("still waiting")))]);
  assert.equal(result, false);
});

test("shared header reader distinguishes exact file versions and rejects mismatched or short headers", async () => {
  const { bodyOffset, identifyFile, readHeader } = require("../src/utils/fileFormat.ts");
  for (const [format, magic, offset] of [
    ["pqc", "Veli-PQC-01", 1155],
    ["v2_symmetric", "zDKO6XYXioc", 51],
    ["v2_asymmetric", "hTWKbfoikeg", 35],
  ]) {
    const file = new Blob([magic, Buffer.alloc(offset - 11, 5), Buffer.from([42])]);
    assert.equal(await identifyFile(file), format);
    assert.equal(bodyOffset[format], offset);
    const fields = await readHeader(file, format);
    assert.equal(Buffer.from(fields.signature).toString(), magic);
    assert.deepEqual(Buffer.from(fields.header), Buffer.alloc(24, 5));
    assert.equal(fields.encapsulation?.byteLength, offset === 1155 ? 1120 : undefined);
    assert.equal(fields.salt?.byteLength, offset === 51 ? 16 : undefined);
    await assert.rejects(readHeader(file.slice(0, offset - 1), format));
    await assert.rejects(readHeader(file, offset === 51 ? "v2_asymmetric" : "v2_symmetric"));
    assert.equal(await identifyFile(new Blob(["\uFEFF", file])), null);
    assert.equal(await identifyFile(file.slice(0, 10)), null);
  }
  assert.equal(await identifyFile(new Blob(["Encrypted Using Hat.sh"])), "v1");
  assert.equal(await identifyFile(new Blob(["unknown"])), null);
});

test("current worker advertises the protocol required by the page", async () => {
  const scope = { addEventListener(name, fn) { this[name] = fn; } };
  installWorker(scope, sodium);
  const supported = await new Promise(resolve => watchWorkerProtocol({
    postMessage(data, ports) {
      scope.message({ data, source: { id: "protocol" }, ports, waitUntil() {} });
    },
  }, resolve));
  assert.equal(supported, true);
});

test("PQC worker and buffered readers interoperate and reject a bad signature", async () => {
  const { participants } = require("./helpers/pqc");
  const { startEncryption, encryptChunk, startDecryption } = require("../src/utils/fileCrypto.ts");
  const { readHeader } = require("../src/utils/fileFormat.ts");
  const { encKeys, decKeys } = await participants();
  const h = harness(), client = h.client("pqc");
  const plaintext = Buffer.from("cross-path 한글");
  const enc = await h.prepare(client);
  await h.send(client, { cmd: "requestEncKeyPair", ...encKeys, operationId: enc.operationId });
  assert.equal(client.messages.at(-1).reply, "keyPairReady");
  const body = h.fetch(enc.downloadUrl).arrayBuffer();
  await h.send(client, { cmd: "asymmetricEncryptFirstChunk", chunk: plaintext, last: true, operationId: enc.operationId });
  const file = new Blob([await body]);
  const fields = await readHeader(file, "pqc");
  const stream = startDecryption(sodium, { method: "publicKey", ...decKeys }, fields);
  const opened = await decryptFile(sodium, file, stream, 1155);
  assert.deepEqual(Buffer.concat(opened), plaintext);

  const writer = startEncryption(sodium, { method: "publicKey", ...encKeys });
  const record = encryptChunk(sodium, writer, plaintext, true);
  sodium.memzero(writer.signer.key);
  const header = await readHeader(new Blob([writer.prefix]), "pqc");
  for (const tampered of [false, true]) {
    if (tampered) record[record.length - 1] ^= 1;
    const dec = await h.prepare(client, "Dec");
    const request = { cmd: "requestDecKeyPair", ...decKeys, ...header };
    await h.send(client, { ...request, mode: "test", decFileBuff: record });
    assert.equal(client.messages.at(-1).reply, tampered ? "wrongDecKeyInput" : "readyToDecrypt");
    await h.send(client, { ...request, operationId: dec.operationId });
    const result = h.fetch(dec.downloadUrl).arrayBuffer();
    const outcome = tampered ? assert.rejects(result) : result;
    await h.send(client, { cmd: "decryptFirstChunk", chunk: record, last: true, operationId: dec.operationId });
    if (tampered) await outcome;
    else assert.deepEqual(Buffer.from(await outcome), plaintext);
    assert.equal(client.messages.at(-1).reply, tampered ? "operationError" : "decryptionFinished");
  }
});

test("worker clears the ML-DSA signing key on completion, failure and cancellation", async () => {
  const { encKeys } = await require("./helpers/pqc").participants();
  for (const action of ["finish", "fail", "cancel"]) {
    const erased = [];
    const h = harness(30000, {
      ...sodium,
      memzero(bytes) {
        if (bytes.length === 4032) erased.push(bytes);
        sodium.memzero(bytes);
      },
    });
    const client = h.client(action);
    const { operationId, downloadUrl } = await h.prepare(client);
    await h.send(client, { cmd: "requestEncKeyPair", ...encKeys, operationId });
    assert.equal(client.messages.at(-1).reply, "keyPairReady");
    assert.equal(erased.length, 0);
    if (action === "finish") {
      const body = h.fetch(downloadUrl).arrayBuffer();
      await h.send(client, { cmd: "asymmetricEncryptFirstChunk", chunk: new Uint8Array(), last: true, operationId });
      assert.equal((await body).byteLength, 4481);
    } else {
      await h.send(client, { cmd: action === "cancel" ? "cancelOperation" : "encryptRestOfChunks", operationId });
      assert.equal(h.fetch(downloadUrl).status, 404);
    }
    assert.equal(erased.length, 1);
    assert.deepEqual(erased[0], new Uint8Array(4032));
  }
});
