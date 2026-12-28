import { WORKER_PROTOCOL } from "../src/utils/workerProtocol.ts";
import type Sodium from "libsodium-wrappers-sumo";
import {
  checkFirstChunk, decryptChunk, encryptChunk, startDecryption, startEncryption, validateEncryptionKeys,
  type Credentials, type Decryption, type Encryption, type HeaderFields,
} from "../src/utils/fileCrypto.ts";

export interface WorkerClient {
  id: string;
  postMessage(message: Record<string, unknown>): void;
}

export interface WorkerExtendableEvent {
  waitUntil(promise: Promise<unknown>): void;
}

export interface WorkerFetchEvent {
  request: Request;
  respondWith(response: Response | Promise<Response>): void;
}

export type WorkerCommand =
  | "getProtocolVersion"
  | "pingSW"
  | "prepareFileNameEnc"
  | "prepareFileNameDec"
  | "requestTestDecryption"
  | "requestEncKeyPair"
  | "requestDecKeyPair"
  | "requestEncryption"
  | "requestDecryption"
  | "encryptFirstChunk"
  | "asymmetricEncryptFirstChunk"
  | "encryptRestOfChunks"
  | "decryptFirstChunk"
  | "decryptRestOfChunks"
  | "cancelOperation";

export interface WorkerMessageData extends HeaderFields {
  cmd: WorkerCommand;
  operationId?: string;
  requestId?: string;
  fileName?: unknown;
  mode?: "test" | "derive";
  password?: string;
  privateKey?: string;
  publicKey?: string;
  decFileBuff?: ArrayBuffer | ArrayLike<number>;
  chunk?: ArrayBuffer | Uint8Array;
  last?: boolean;
}

export interface WorkerMessageEvent extends WorkerExtendableEvent {
  source?: WorkerClient | null;
  data?: WorkerMessageData | null;
  ports?: readonly { postMessage(message: unknown): void }[];
}

export interface WorkerScope {
  location: { origin: string };
  clients: { claim(): Promise<unknown> };
  addEventListener(type: "activate", listener: (event: WorkerExtendableEvent) => void): void;
  addEventListener(type: "fetch", listener: (event: WorkerFetchEvent) => void): void;
  addEventListener(type: "message", listener: (event: WorkerMessageEvent) => void): void;
}

interface WorkerJob {
  id: string;
  client: WorkerClient;
  kind: "encryption" | "decryption";
  fileName: string;
  started: boolean;
  failed?: boolean;
  controller?: ReadableStreamDefaultController<Uint8Array>;
  streamReady: Promise<void>;
  resolveStream: () => void;
  rejectStream: (reason?: unknown) => void;
  resume?: (() => void) | null;
  timer?: ReturnType<typeof setTimeout>;
  encryption?: Encryption;
  decryption?: Decryption;
  queue?: Promise<void>;
}

function credentials(data: WorkerMessageData): Credentials {
  return data.cmd === "requestEncKeyPair" || data.cmd === "requestDecKeyPair"
    ? { method: "publicKey", privateKey: data.privateKey, publicKey: data.publicKey }
    : { method: "secretKey", password: data.password };
}

export function installWorker(
  scope: WorkerScope,
  sodium: typeof Sodium,
  streamTimeoutMs = 30000,
): void {
  const jobs = new Map<string, WorkerJob>();
  const reply = (client: WorkerClient, data: Record<string, unknown>, job?: WorkerJob) =>
    client.postMessage({
      ...data,
      ...(job ? { operationId: job.id, kind: job.kind } : {}),
    });
  const release = (job: WorkerJob) => {
    clearTimeout(job.timer);
    jobs.delete(job.id);
    if (job.encryption?.signer) sodium.memzero(job.encryption.signer.key);
    job.encryption = undefined;
    job.decryption = undefined;
  };
  const fail = (job: WorkerJob) => {
    if (!jobs.has(job.id)) return;
    job.failed = true;
    if (job.controller) job.controller.error(new Error("File processing failed"));
    job.rejectStream(new Error("Download unavailable"));
    if (job.resume) job.resume();
    reply(job.client, { reply: "operationError" }, job);
    release(job);
  };

  // An update must not replace the worker during an active download.
  scope.addEventListener("activate", event => event.waitUntil(scope.clients.claim()));

  scope.addEventListener("fetch", event => {
    const url = new URL(event.request.url);
    if (url.origin !== scope.location.origin || url.pathname !== "/file") return;
    const jobId = url.searchParams.get("id");
    const job = jobId ? jobs.get(jobId) : undefined;
    if (event.request.method !== "GET" || !job || job.controller) {
      event.respondWith(new Response("Download unavailable", { status: 404 }));
      return;
    }
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        job.controller = controller;
        clearTimeout(job.timer);
        job.resolveStream();
      },
      pull() {
        if (job.resume) {
          const resume = job.resume;
          job.resume = null;
          resume();
        }
      },
      cancel() { fail(job); },
    });
    const name = job.fileName.replace(/[\r\n"\\/]/g, "_");
    const asciiName = name.replace(/[^\x20-\x7e]/g, "_");
    event.respondWith(new Response(stream, { headers: {
      "Content-Type": "application/octet-stream",
      "Content-Disposition": `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(name).replace(/'/g, "%27")}`,
      "Cache-Control": "no-store",
    } }));
  });

  async function write(job: WorkerJob, bytes: Uint8Array): Promise<void> {
    await job.streamReady;
    while (!job.failed && (job.controller?.desiredSize ?? 0) <= 0) {
      await new Promise<void>(resolve => { job.resume = resolve; });
    }
    if (job.failed || !job.controller) throw new Error("Download cancelled");
    job.controller.enqueue(bytes);
  }

  function prepare(client: WorkerClient, data: WorkerMessageData): void {
    const kind = data.cmd === "prepareFileNameEnc" ? "encryption" : "decryption";
    for (const job of jobs.values()) {
      if (job.client.id === client.id && job.kind === kind) fail(job);
    }
    const id = sodium.to_hex(sodium.randombytes_buf(24));
    let resolveStream!: () => void;
    let rejectStream!: (reason?: unknown) => void;
    const streamReady = new Promise<void>((resolve, reject) => {
      resolveStream = resolve;
      rejectStream = reject;
    });
    streamReady.catch(() => {});
    const job: WorkerJob = {
      id,
      client,
      kind,
      fileName: String(data.fileName),
      started: false,
      streamReady,
      resolveStream,
      rejectStream,
    };
    jobs.set(id, job);
    job.timer = setTimeout(() => fail(job), streamTimeoutMs);
    reply(client, {
      reply: kind === "encryption" ? "filePreparedEnc" : "filePreparedDec",
      downloadUrl: `/file?id=${id}`,
      requestId: data.requestId,
    }, job);
  }

  function validate(client: WorkerClient, data: WorkerMessageData): void {
    try {
      if (data.cmd === "requestEncKeyPair") {
        validateEncryptionKeys(sodium, data.privateKey, data.publicKey);
        reply(client, { reply: "goodKeyPair" });
      } else {
        if (!data.decFileBuff) throw new Error("Missing encrypted payload");
        const ok = checkFirstChunk(sodium, credentials(data), data, data.decFileBuff);
        reply(client, { reply: ok ? "readyToDecrypt"
          : data.cmd === "requestTestDecryption" ? "wrongPassword" : "wrongDecKeys" });
      }
    } catch {
      reply(client, { reply: data.cmd === "requestEncKeyPair" ? "wrongKeyInput"
        : data.cmd === "requestTestDecryption" ? "wrongPassword" : "wrongDecKeyInput" });
    }
  }

  async function process(job: WorkerJob, data: WorkerMessageData): Promise<void> {
    const client = job.client;
    if (data.cmd === "requestEncryption" || data.cmd === "requestEncKeyPair") {
      if (job.kind !== "encryption" || job.encryption) throw new Error("Invalid operation");
      job.encryption = startEncryption(sodium, credentials(data));
      reply(client, { reply: data.cmd === "requestEncKeyPair" ? "keyPairReady" : "keysGenerated" }, job);
      return;
    }
    if (data.cmd === "requestDecryption" || data.cmd === "requestDecKeyPair") {
      if (job.kind !== "decryption" || job.decryption) throw new Error("Invalid operation");
      job.decryption = startDecryption(sodium, credentials(data), data);
      reply(client, { reply: data.cmd === "requestDecKeyPair" ? "decKeyPairGenerated" : "decKeysGenerated" }, job);
      return;
    }
    if (typeof data.last !== "boolean" || !data.chunk) throw new Error("Invalid operation");
    const first = data.cmd.endsWith("FirstChunk");
    if (first === job.started) throw new Error("Invalid chunk order");
    job.started = true;
    if (job.encryption && ["encryptFirstChunk", "asymmetricEncryptFirstChunk", "encryptRestOfChunks"].includes(data.cmd)) {
      if (first) await write(job, job.encryption.prefix);
      await write(job, encryptChunk(sodium, job.encryption, new Uint8Array(data.chunk), data.last));
    } else if (job.decryption && ["decryptFirstChunk", "decryptRestOfChunks"].includes(data.cmd)) {
      await write(job, decryptChunk(sodium, job.decryption, new Uint8Array(data.chunk), data.last));
    } else {
      throw new Error("Invalid operation");
    }
    if (data.last) {
      if (!job.controller) throw new Error("Download cancelled");
      job.controller.close();
      reply(client, { reply: `${job.kind}Finished` }, job);
      release(job);
    } else {
      reply(client, { reply: job.kind === "encryption" ? "continueEncryption" : "continueDecryption" }, job);
    }
  }

  scope.addEventListener("message", event => {
    const task = (async () => {
      await sodium.ready;
      const client = event.source;
      const data = event.data;
      if (!client?.id || !data || typeof data.cmd !== "string") return;
      if (data.cmd === "getProtocolVersion") {
        event.ports?.[0]?.postMessage({ version: WORKER_PROTOCOL });
        return;
      }
      if (data.cmd === "pingSW") return;
      if (["prepareFileNameEnc", "prepareFileNameDec"].includes(data.cmd)) {
        prepare(client, data);
        return;
      }
      if (data.cmd === "requestTestDecryption" ||
          (["requestEncKeyPair", "requestDecKeyPair"].includes(data.cmd) && data.mode === "test")) {
        validate(client, data);
        return;
      }
      const job = data.operationId ? jobs.get(data.operationId) : undefined;
      if (!job || job.client.id !== client.id) return;
      if (data.cmd === "cancelOperation") { fail(job); return; }
      job.queue = (job.queue || Promise.resolve())
        .then(() => { if (!job.failed) return process(job, data); })
        .catch(() => fail(job));
      await job.queue;
    })().catch(() => {
      if (event.source?.id) reply(event.source, { reply: "operationError" });
    });
    event.waitUntil(task);
  });
}
