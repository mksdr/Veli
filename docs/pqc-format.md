# Veli-PQC-01 file and key format

**Implementation candidate for review.** The file format is specific to Veli. The algorithm names describe the primitives. They do not imply a FIPS-validated module or an independent audit of the composition.

## Compatibility

| Input | Read | Write | Credentials |
| --- | --- | --- | --- |
| hat.sh v1 | No | No | Recognized for an error message |
| hat.sh v2 password | Yes | Yes | Original password, unchanged Argon2id parameters |
| hat.sh v2 public key | Yes | No | Original sender X25519 public key and recipient X25519 private key |
| Veli-PQC-01 | Yes | Yes | Sender private and recipient public to write, sender public and recipient private to read |

All formats use the existing `.enc` suffix. Select the reader solely by exact magic bytes. Reject unknown versions, mismatched credentials and mixed-format batches. Never retry a failed PQC operation using X25519 alone. Application SemVer, worker protocol 2 and file magic identify different things.

## Algorithms and scope

- Use [X-Wing draft 11](https://www.ietf.org/archive/id/draft-connolly-cfrg-xwing-kem-11.html) as a single KEM, including its combiner. The implementation is `ml_kem768_x25519` in `@noble/post-quantum` 0.8.1. It combines [ML-KEM-768](https://doi.org/10.6028/NIST.FIPS.203) and X25519. The draft may change. Changes to encoding or algorithm behavior require a new compatibility review.
- Use [ML-DSA-65](https://doi.org/10.6028/NIST.FIPS.204) with fresh signing randomness and the context defined below. Signatures are publicly verifiable by holders of both public identities. They bind encrypted data to a key. Verifying that the key belongs to a person requires a separate trusted channel.
- Use [libsodium secretstream XChaCha20-Poly1305](https://doc.libsodium.org/secret-key_cryptography/secretstream) for the file body. Use unkeyed BLAKE2b with the specified **output length** for each hash. A 16-byte BLAKE2b output differs from the first 16 bytes of a 64-byte output.
- Generate randomness locally using the libraries' cryptographic random sources. A random source failure stops the operation. Never reuse an encapsulation, header or stream state, including across a batch.

## Identities and backups

Each person has a single versioned identity with independent KEM and signing keys. Generate 64 random bytes. The first 32 are an X-Wing private seed and the next 32 are an ML-DSA-65 KeyGen seed. Concatenation is written as `||`. All labels and prefixes are ASCII, case-sensitive, without terminators.

| Text prefix | Raw payload | Payload bytes | Total text characters |
| --- | --- | ---: | ---: |
| `veli1.private.` | X-Wing seed \|\| ML-DSA-65 seed | 64 | 121 |
| `veli1.public.` | X-Wing public key (1216) \|\| ML-DSA-65 verification key (1952) | 3168 | 4259 |

Append the 16-byte BLAKE2b checksum of the payload to the payload itself. Encode the result using canonical unpadded Base64url, then prepend the text prefix. A key file stores this text in UTF-8. The file picker trims surrounding whitespace. Check the role, prefix, length, canonical encoding and checksum before use. The checksum catches transcription mistakes. It cannot authenticate a key. Reject an identity sharing either public component with the other party.

Display the 32-byte BLAKE2b digest of the raw public payload as lowercase hexadecimal in eight groups of eight characters. Compare the whole fingerprint using a separate trusted channel. A private backup is **unencrypted**. Its holder can recover the public key, open files addressed to this identity and sign as this identity. Previous X25519 private keys cannot recover these seeds.

## File layout

All lengths below are bytes. Offsets start at zero. There are no optional fields or variable length integers.

| Offset | Length | Field |
| ---: | ---: | --- |
| 0 | 11 | ASCII `Veli-PQC-01` |
| 11 | 1120 | X-Wing ciphertext encapsulated for the recipient |
| 1131 | 24 | Secretstream header |
| 1155 | remainder | One or more signed records |

Use the fresh 32-byte X-Wing shared secret directly as the secretstream key, exclusively for this file. The first 1155 bytes are `prefix`. Do not embed identities or names. A record is `C_i || S_i`, where `C_i` is a secretstream ciphertext (17 bytes of overhead, no additional data) and `S_i` is a 3309-byte ML-DSA-65 signature.

Each plaintext chunk is 67,108,864 bytes except the final one, which may be shorter. The writer emits one empty FINAL record for an empty file. A nonempty file ending on a chunk boundary ends with its last full chunk. Every full record occupies 67,112,190 bytes. The smallest complete file is 4481 bytes. For plaintext size N the writer produces `1155 + N + 3326 * max(1, ceil(N / 67108864))` bytes.

For each record, use pure ML-DSA-65 with context `Veli-PQC-01/record`. Its message is the following concatenation, with the 64-byte digest calculated over the exact stored ciphertext including the encrypted secretstream tag and authenticator.

```text
sender raw public payload     (3168)
|| recipient raw public payload (3168)
|| prefix                       (1155)
|| uint64_be(i)                    (8)
|| BLAKE2b-512(C_i)               (64)
```

The record index starts at zero. This is an application message containing a digest, using the pure signature interface. Verify the signature **before** releasing that record's plaintext. Validate the secretstream authenticator and require MESSAGE for all non-final records and FINAL exactly at EOF. Fail the whole operation on any error. A credential check on the first record uses a separate state and never establishes complete file validity.

## Operational limits

- Signatures cover the two identities, file header, record order and ciphertext. The original filename, external metadata, time and human identity are outside that scope. Size is visible. Anyone holding a valid file can replay it.
- Long-term recipient key compromise can expose past files. Protect backups and retain old credentials until all migrated files are independently verified. Re-encryption cannot change copies already shared.
- Discard temporary secrets on success, cancellation and failure where the APIs permit. JavaScript strings, browser memory and library internals cannot be guaranteed erased. An untrusted app origin, compromised device or extension can access plaintext.
- A late streaming error can leave a partial download. Only use the result after completion. Buffered processing retains the existing 1 GiB input ceiling, so a file encrypted just below the limit can exceed it after overhead. Open such files on a streaming-capable desktop.
- See the [migration roadmap](pqc-roadmap.md) for release gates and [tests](../tests/pqc.test.js) for executable checks.

## Interoperability fixture

[`tests/fixtures/veli-pqc-01.json`](../tests/fixtures/veli-pqc-01.json) contains public **test-only** material. Never use these seeds for real files. The fixture was constructed outside Veli's writer.

- The recipient KEM seed, public key, ciphertext and shared secret are vector 1 of X-Wing draft 11 Appendix C. The sender KEM public key comes from vector 2.
- The recipient ML-DSA seed is the byte sequence 0 through 31 and the sender seed is 32 through 63. OpenSSL 3.5.10 generated the verification keys and signed the sole record through Node.js 26.15.1. The signing context is the ASCII label above.
- libsodium-wrappers 0.7.10 produced the secretstream header and one FINAL ciphertext from the UTF-8 plaintext including its trailing newline. The file is standard padded Base64 in the JSON fixture. The keys use the versioned text encoding above.
- A separate test uses Node's BLAKE2b-512 and OpenSSL to verify the first and second signatures from the production writer. A third party can check individual signatures, but only a party with the file key can verify the encrypted FINAL tag and confirm completion.
