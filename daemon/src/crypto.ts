import { createCipheriv, createDecipheriv, createHmac, createHash, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes, sign, verify, type KeyObject } from "node:crypto";

/**
 * PROTOCOL §9: Unified os-daemon identity, pairing, and E2EE frame transport.
 * Used identically by code.os.software and climb.os.software so OS relays only ever see
 * opaque ciphertext frames (sizes and timing only).
 */

const B32 = "abcdefghijklmnopqrstuvwxyz234567";

export function b32Encode(buf: Uint8Array): string {
  let out = "";
  let bits = 0;
  let val = 0;
  for (const b of buf) {
    val = (val << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += B32[(val >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(val << (5 - bits)) & 31];
  return out;
}

export function sha256(...parts: (Uint8Array | string)[]): Buffer {
  const h = createHash("sha256");
  for (const p of parts) h.update(typeof p === "string" ? Buffer.from(p, "utf8") : p);
  return h.digest();
}

export interface DaemonIdentity {
  signPublic: KeyObject;
  signPrivate: KeyObject;
  xPublic: KeyObject;
  xPrivate: KeyObject;
  signPkRaw: Buffer;
  xPkRaw: Buffer;
  daemonId: string;
}

export function generateDaemonIdentity(): DaemonIdentity {
  const ed = generateKeyPairSync("ed25519");
  const x = generateKeyPairSync("x25519");
  const signPkRaw = Buffer.from(ed.publicKey.export({ type: "spki", format: "der" }).subarray(-32));
  const xPkRaw = Buffer.from(x.publicKey.export({ type: "spki", format: "der" }).subarray(-32));
  const daemonId = b32Encode(sha256(signPkRaw).subarray(0, 16));
  return { signPublic: ed.publicKey, signPrivate: ed.privateKey, xPublic: x.publicKey, xPrivate: x.privateKey, signPkRaw, xPkRaw, daemonId };
}

export interface PairingBundle {
  secretCode: string; // 16-char base32 in groups of 4: abcd-efgh-ijkl-mnop
  pairId: string;
  tagHex: string;
  name: string;
  signPkB64u: string;
  xPkB64u: string;
}

export function createPairing(id: DaemonIdentity, name: string): PairingBundle {
  const rawSecret = randomBytes(10); // 80 bits -> 16 base32 chars
  const code = b32Encode(rawSecret);
  const formatted = `${code.slice(0, 4)}-${code.slice(4, 8)}-${code.slice(8, 12)}-${code.slice(12, 16)}`;
  const pairId = b32Encode(sha256("os/v1/daemon-pair", rawSecret).subarray(0, 16));
  const mac = createHmac("sha256", rawSecret)
    .update("os/v1/daemon-pair")
    .update(id.signPkRaw)
    .update(id.xPkRaw)
    .update(Buffer.from(name, "utf8"))
    .digest("hex");
  return {
    secretCode: formatted,
    pairId,
    tagHex: mac,
    name,
    signPkB64u: id.signPkRaw.toString("base64url"),
    xPkB64u: id.xPkRaw.toString("base64url"),
  };
}

export function verifyPairingTag(rawSecret: Uint8Array, signPkRaw: Uint8Array, xPkRaw: Uint8Array, name: string, tagHex: string): boolean {
  const expected = createHmac("sha256", rawSecret)
    .update("os/v1/daemon-pair")
    .update(signPkRaw)
    .update(xPkRaw)
    .update(Buffer.from(name, "utf8"))
    .digest("hex");
  return expected === tagHex;
}

/**
 * Directional AES-256-GCM frame channel with monotonic 96-bit counter nonces.
 * Any reordered, replayed, or tampered frame fails authentication and terminates the session.
 */
export class FrameChannel {
  private sendSeq = 0n;
  private recvSeq = 0n;
  private readonly aad: Buffer;

  constructor(
    private readonly sendKey: Buffer,
    private readonly recvKey: Buffer,
    daemonId: string,
  ) {
    this.aad = Buffer.from(daemonId, "utf8");
  }

  static fromSharedSecret(shared: Buffer, daemonId: string, ephClientPk: Buffer, ephDaemonPk: Buffer, role: "client" | "daemon"): FrameChannel {
    const info = Buffer.concat([Buffer.from("daemon-frames", "utf8"), ephClientPk, ephDaemonPk]);
    const okm = Buffer.from(hkdfSync("sha256", shared, Buffer.from("os/v1", "utf8"), info, 64));
    const c2d = okm.subarray(0, 32);
    const d2c = okm.subarray(32, 64);
    return role === "client" ? new FrameChannel(c2d, d2c, daemonId) : new FrameChannel(d2c, c2d, daemonId);
  }

  private nonceFor(seq: bigint): Buffer {
    const n = Buffer.alloc(12);
    n.writeBigUInt64BE(seq, 4);
    return n;
  }

  seal(payload: unknown): Buffer {
    const seq = this.sendSeq++;
    const nonce = this.nonceFor(seq);
    const cipher = createCipheriv("aes-256-gcm", this.sendKey, nonce);
    cipher.setAAD(this.aad);
    const plain = Buffer.from(JSON.stringify(payload), "utf8");
    const ct = Buffer.concat([cipher.update(plain), cipher.final()]);
    const tag = cipher.getAuthTag();
    return Buffer.concat([nonce, ct, tag]);
  }

  open<T = unknown>(frame: Buffer): T {
    if (frame.length < 28) throw new Error("frame too short");
    const expectedNonce = this.nonceFor(this.recvSeq);
    const gotNonce = frame.subarray(0, 12);
    if (!gotNonce.equals(expectedNonce)) {
      throw new Error("frame out of order or replayed");
    }
    const ct = frame.subarray(12, frame.length - 16);
    const tag = frame.subarray(frame.length - 16);
    const decipher = createDecipheriv("aes-256-gcm", this.recvKey, gotNonce);
    decipher.setAAD(this.aad);
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(ct), decipher.final()]);
    this.recvSeq++;
    return JSON.parse(plain.toString("utf8")) as T;
  }
}

export function ephemeralHandshake(role: "client" | "daemon", daemonId: string, mySignPriv: KeyObject, peerSignPub: KeyObject, peerEphPub: KeyObject, peerSig: Buffer, myEph: { publicKey: KeyObject; privateKey: KeyObject }, connNonce: Buffer): { channel: FrameChannel; mySig: Buffer } {
  const myEphRaw = Buffer.from(myEph.publicKey.export({ type: "spki", format: "der" }).subarray(-32));
  const peerEphRaw = Buffer.from(peerEphPub.export({ type: "spki", format: "der" }).subarray(-32));
  const peerRole = role === "client" ? "daemon" : "client";
  const peerMsg = Buffer.concat([Buffer.from(`os/v1/daemon-hello|${peerRole}|${daemonId}|`, "utf8"), peerEphRaw, connNonce]);
  if (!verify(null, peerMsg, peerSignPub, peerSig)) {
    throw new Error("peer hello signature failed verification");
  }
  const myMsg = Buffer.concat([Buffer.from(`os/v1/daemon-hello|${role}|${daemonId}|`, "utf8"), myEphRaw, connNonce]);
  const mySig = sign(null, myMsg, mySignPriv);
  const shared = diffieHellman({ privateKey: myEph.privateKey, publicKey: peerEphPub });
  const cPk = role === "client" ? myEphRaw : peerEphRaw;
  const dPk = role === "daemon" ? myEphRaw : peerEphRaw;
  return { channel: FrameChannel.fromSharedSecret(shared, daemonId, cPk, dPk, role), mySig };
}

const X25519_SPKI_PREFIX = Buffer.from("302a300506032b656e032100", "hex");

function rawToX25519Public(raw32: Buffer): KeyObject {
  if (raw32.length !== 32) throw new Error("X25519 public key must be 32 bytes");
  return createPublicKey({ key: Buffer.concat([X25519_SPKI_PREFIX, raw32]), format: "der", type: "spki" });
}

function deriveRpcKeys(shared: Buffer, daemonId: string, ephPubRaw: Buffer): { reqKey: Buffer; resKey: Buffer } {
  const info = Buffer.concat([Buffer.from(daemonId, "utf8"), ephPubRaw]);
  const okm = Buffer.from(hkdfSync("sha256", shared, Buffer.from("os/v1/daemon-rpc", "utf8"), info, 64));
  return { reqKey: okm.subarray(0, 32), resKey: okm.subarray(32, 64) };
}

/**
 * Stateless per-RPC forward-secret E2EE envelope (`os/v1/daemon-rpc`):
 *   c2d frame = ephClientX25519Pub(32) || nonce(12) || aes256gcm(reqJson, reqKey, aad="c2d|<daemonId>")
 *   d2c frame = ephClientX25519Pub(32) || nonce(12) || aes256gcm(resJson, resKey, aad="d2c|<daemonId>")
 */
export function sealRpcRequest(daemonId: string, daemonXPkRaw: Buffer, req: unknown): { frame: Buffer; ephPubRaw: Buffer; resKey: Buffer } {
  const eph = generateKeyPairSync("x25519");
  const ephPubRaw = Buffer.from(eph.publicKey.export({ type: "spki", format: "der" }).subarray(-32));
  const shared = diffieHellman({ privateKey: eph.privateKey, publicKey: rawToX25519Public(daemonXPkRaw) });
  const { reqKey, resKey } = deriveRpcKeys(shared, daemonId, ephPubRaw);
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", reqKey, nonce);
  cipher.setAAD(Buffer.from(`c2d|${daemonId}`, "utf8"));
  const plain = Buffer.from(JSON.stringify(req), "utf8");
  const ct = Buffer.concat([cipher.update(plain), cipher.final()]);
  const tag = cipher.getAuthTag();
  return { frame: Buffer.concat([ephPubRaw, nonce, ct, tag]), ephPubRaw, resKey };
}

export function openRpcRequest<T = unknown>(id: DaemonIdentity, frame: Buffer): { req: T; sealReply: (res: unknown) => Buffer } {
  if (frame.length < 60) throw new Error("RPC frame too short");
  const ephPubRaw = frame.subarray(0, 32);
  const nonce = frame.subarray(32, 44);
  const ct = frame.subarray(44, frame.length - 16);
  const tag = frame.subarray(frame.length - 16);
  const shared = diffieHellman({ privateKey: id.xPrivate, publicKey: rawToX25519Public(ephPubRaw) });
  const { reqKey, resKey } = deriveRpcKeys(shared, id.daemonId, ephPubRaw);
  const decipher = createDecipheriv("aes-256-gcm", reqKey, nonce);
  decipher.setAAD(Buffer.from(`c2d|${id.daemonId}`, "utf8"));
  decipher.setAuthTag(tag);
  const plain = Buffer.concat([decipher.update(ct), decipher.final()]);
  const req = JSON.parse(plain.toString("utf8")) as T;
  const sealReply = (res: unknown): Buffer => {
    const rNonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", resKey, rNonce);
    cipher.setAAD(Buffer.from(`d2c|${id.daemonId}`, "utf8"));
    const rPlain = Buffer.from(JSON.stringify(res), "utf8");
    const rCt = Buffer.concat([cipher.update(rPlain), cipher.final()]);
    const rTag = cipher.getAuthTag();
    return Buffer.concat([ephPubRaw, rNonce, rCt, rTag]);
  };
  return { req, sealReply };
}

export function openRpcReply<T = unknown>(daemonId: string, ephPubRaw: Buffer, resKey: Buffer, frame: Buffer): T | null {
  if (frame.length < 60 || !frame.subarray(0, 32).equals(ephPubRaw)) return null;
  const nonce = frame.subarray(32, 44);
  const ct = frame.subarray(44, frame.length - 16);
  const tag = frame.subarray(frame.length - 16);
  const decipher = createDecipheriv("aes-256-gcm", resKey, nonce);
  decipher.setAAD(Buffer.from(`d2c|${daemonId}`, "utf8"));
  decipher.setAuthTag(tag);
  const plain = Buffer.concat([decipher.update(ct), decipher.final()]);
  return JSON.parse(plain.toString("utf8")) as T;
}
