import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { bytesToUtf8 } from '@noble/ciphers/utils.js';
import { argon2idAsync } from '@noble/hashes/argon2.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, concatBytes, randomBytes, utf8ToBytes } from '@noble/hashes/utils.js';

/** Client-side encryption. The server stores only ciphertext and the KDF salt; it never sees passphrase or key. */

/** OWASP's Argon2id floor (19 MiB, t=2). Pure JS on Hermes takes ~1–3 s, so derive once and cache the key on-device. */
export const KDF = { t: 2, m: 19 * 1024, p: 1, dkLen: 32 } as const;
const NONCE = 24;

export interface Keys {
  /** XChaCha20-Poly1305 key. */
  enc: Uint8Array;
  /** HMAC key that blinds row keys in Strict E2EE mode, so the server cannot read canonical ids. */
  blind: Uint8Array;
  /** Separate XChaCha20-Poly1305 key for named client-sealed user secrets. */
  secrets: Uint8Array;
}

export const newSalt = (): Uint8Array => randomBytes(16);

/** The 32-byte master key; persisted (SecureStore / sessionStorage) so the passphrase is asked once per device. */
export function deriveMaster(passphrase: string, salt: Uint8Array): Promise<Uint8Array> {
  return argon2idAsync(passphrase, salt, KDF);
}

export async function deriveKeys(passphrase: string, salt: Uint8Array): Promise<Keys> {
  return keysFromMaster(await deriveMaster(passphrase, salt));
}

export function keysFromMaster(master: Uint8Array): Keys {
  return {
    enc: hkdf(sha256, master, undefined, utf8ToBytes('scrosync/enc'), 32),
    blind: hkdf(sha256, master, undefined, utf8ToBytes('scrosync/blind'), 32),
    secrets: hkdf(sha256, master, undefined, utf8ToBytes('scrosync/secrets'), 32),
  };
}

/** base64(nonce || ciphertext+tag). */
export function seal(keys: Keys, plaintext: string): string {
  const nonce = randomBytes(NONCE);
  return toBase64(concatBytes(nonce, xchacha20poly1305(keys.enc, nonce).encrypt(utf8ToBytes(plaintext))));
}

/** Throws if the ciphertext was tampered with or the key is wrong. */
export function open(keys: Keys, sealed: string): string {
  const all = fromBase64(sealed);
  return bytesToUtf8(xchacha20poly1305(keys.enc, all.subarray(0, NONCE)).decrypt(all.subarray(NONCE)));
}

export const blind = (keys: Keys, value: string): string => bytesToHex(hmac(sha256, keys.blind, utf8ToBytes(value)));

/** Named client secret: separate HKDF subkey + AAD binding so a blob cannot be swapped between fields. */
const secretAad = (name: string) => utf8ToBytes(`scrosync/secret/v1/${name}`);

export function sealSecret(keys: Keys, name: string, plaintext: string): string {
  const nonce = randomBytes(NONCE);
  return toBase64(concatBytes(nonce, xchacha20poly1305(keys.secrets, nonce, secretAad(name)).encrypt(utf8ToBytes(plaintext))));
}

export function openSecret(keys: Keys, name: string, sealed: string): string {
  const all = fromBase64(sealed);
  return bytesToUtf8(xchacha20poly1305(keys.secrets, all.subarray(0, NONCE), secretAad(name)).decrypt(all.subarray(NONCE)));
}

export function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

export function fromBase64(b64: string): Uint8Array {
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}
