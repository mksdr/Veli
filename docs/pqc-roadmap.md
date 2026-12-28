# PQC migration roadmap

The application release number, encrypted file format, key encoding and page/worker protocol are separate versions. A change to any one needs an explicit compatibility decision.

## Baseline

At `91c4ab5` (Veli 3.3.1), the first 11 ASCII bytes select the hat.sh v2 mode.
The byte offsets below are zero-based. End offsets are exclusive.

| Magic | Key material | Stream header | Body starts |
| --- | --- | --- | ---: |
| `zDKO6XYXioc` | Salt [11,27), Argon2id 1.3, ops 2, memory 64 MiB | [27,51) | 51 |
| `hTWKbfoikeg` | X25519 crypto_kx, sender TX = recipient RX | [11,35) | 35 |

Both modes use libsodium secretstream XChaCha20-Poly1305 with a 32-byte key, 64 MiB plaintext chunks and 17 bytes of overhead per chunk. Empty files have a single authenticated final record. The first chunk is a credential check. Only the complete stream ending in FINAL constitutes success. The v1 marker is recognized for error reporting only.

## Decisions and deliverables

| Stage | Status | Acceptance evidence |
| --- | --- | --- |
| 1. Compatibility | Agreed | Preserve v2 passwords, make v2 public keys read-only and require new keys for new public-key encryption. See the [reader and writer matrix](pqc-format.md#compatibility). |
| 2. Identity and file layout | Implemented for review | One versioned key pair per person, X-Wing draft 11 per file and ML-DSA-65 per record. The [specification](pqc-format.md) fixes all sizes, signature input and key roles. |
| 3. Processing paths | Implemented | `fileFormat.ts` owns framing. `fileCrypto.ts` serves both the streaming worker and buffered panels. Worker protocol 2 keeps a new page in buffered mode when an old worker is still active. |
| 4. Migration UX | Implemented | New key generation, private backups, public export and copy, fingerprint comparison, legacy decryption notice, English and Korean help. A 3168-byte public payload alone encodes to 4224 Base64url characters before adding the checksum and prefix. It exceeds single-QR capacity. |
| 5. Automated verification | In repository | `npm run test:security` covers the X-Wing vector, independent OpenSSL signature verification, cross-path round trips, old fixtures, bad inputs and real 64 MiB boundaries. `npm run test:browser` exercises the production export, offline processing, key backup and recovery. |
| 6. Release review | Open | Complete the gates below before a production rollout. |

## Release gates

- [ ] Have an independent reviewer check the format, sender and recipient binding, KEM and signature implementation, randomness, state cleanup and error handling. The pinned library reports no independent audit. Matching test vectors do not settle these questions.
- [ ] Recheck library provenance, npm audit results, the pinned X-Wing draft and known-answer tests before each cryptographic dependency update. Do not silently change `Veli-PQC-01` if an upstream implementation changes wire behavior.
- [ ] Run the README verification matrix on the exact release commit. Measure peak memory and first-record latency on physical iPhone, iPad and desktop devices for empty, 64 MiB and multi-chunk files, including offline relaunch. Confirm a cancelled update cannot replace an active stream.
- [ ] Have two people test migration with disposable keys, using an older v2 fixture, the new file and independently verified public-key fingerprints. Verify the new copy and retain access to both sets of credentials.
- [ ] Use a breaking Conventional Commit such as `feat(crypto)!: sign public-key files with ML-DSA-65 and encrypt with X-Wing`. Include migration steps in the release notes. Let Release Please update the application version and changelog.
- [ ] Keep a trusted build capable of reading Veli-PQC-01 available during rollback. Reverting to the old writer alone would strand new files. Inform users which reader to use and let existing service-worker sessions finish before updating.

## Migration runbook

These steps apply only to v2 public-key files. Password files remain compatible with v2 and need no migration.

1. Retain existing backups and verify the original sender's public key. Open each v2 public-key file with that public key and the original recipient's private key. Wait for complete verification.
2. Both people generate a new identity. Protect each unencrypted `veli1.private` file. Exchange only `veli1.public` files or their full text and compare fingerprints over a trusted channel.
3. Encrypt the verified plaintext for the intended recipient. The new signer is whoever performs this step. To retain the original sender's identity, that person must sign the new copy.
4. Open the new copy with the new recipient private key and the new sender public key. Compare contents with the original. Secure any plaintext exports. Migration does not retroactively protect previously distributed copies.
