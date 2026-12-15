# tests/crypto

`crypto`'s own cryptography (`crypto.aes`, `crypto.x25519`, `crypto.ed25519`, `crypto.mlkem768`,
`crypto.argon2id`, `crypto.pow`, the SHA-3 and BLAKE2b of `crypto.hash`) held to published
vectors, and to RSPM v1's, in a page, in a worker (an `off fn`) and on the back end.

- `checks.mote`: every check, as fns that take their vectors and say what they found. RSPM's
  constructions (its blocks, key derivation, locators, hybrid KEM and proof of work) are written
  here as Mote code, from `PROTOCOL.md` of RSPM.
- `app.mote`: a page that runs them on the page, in a worker and through a `server fn`
  (`tests/all.sh real_crypto`, driven by `tests/crypto.real.mjs`), and `test` blocks that run them
  on the back end (`mote test tests/crypto/app.mote`, `tests/all.sh real_crypto_vectors`).
- `vectors/`: the requester's own files, copied as they are from RSPM's `test/vectors/`
  (commit of 2026-10-29), so that the suite does not depend on that repository: `rspm.json`
  (every derivation of the protocol), `argon2id.json` and `blake2b.json` (made with
  `golang.org/x/crypto`), `mlkem768-acvp.json` (NIST's ACVP-Server, at the commit the file
  names), `mlkem768.json` and `sha3.json` (made with Go's `crypto/mlkem` and `crypto/sha3`).
  `compiler/src/tests_crypto.rs` holds the batteries' Rust to the same files natively.
- The RFCs' own vectors are written out in `checks.mote`: RFC 7748 (5.2 and 6.1), RFC 8032
  (7.1: tests 1, 2, 3 and SHA(abc)), RFC 9106 (5.3), and the AES-256-GCM cases 13, 14 and 16 of
  McGrew and Viega's GCM specification.
