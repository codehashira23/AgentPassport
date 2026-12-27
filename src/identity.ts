import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomUUID, sign, verify } from 'node:crypto';
import type { Envelope, KeyPair } from './types.ts';

export function createKeys(): KeyPair {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return {
    publicKey: publicKey.export({ format: 'der', type: 'spki' }).toString('base64url'),
    privateKey: privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64url'),
  };
}

export const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

// An ID is a hash of the public key, so copying a name can never copy an ID.
const idFrom = (prefix: string, publicKey: string) => `${prefix}_${sha256(publicKey).slice(0, 20)}`;
export const agentIdOf = (publicKey: string) => idFrom('agent', publicKey);
export const ownerIdOf = (publicKey: string) => idFrom('owner', publicKey);

/** JSON with sorted keys, so both sides sign exactly the same bytes. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : 1));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

export function signData(data: unknown, privateKey: string): string {
  const key = createPrivateKey({ key: Buffer.from(privateKey, 'base64url'), format: 'der', type: 'pkcs8' });
  return sign(null, Buffer.from(canonical(data)), key).toString('base64url');
}

export function isSignedBy(data: unknown, signature: string, publicKey: string): boolean {
  try {
    const key = createPublicKey({ key: Buffer.from(publicKey, 'base64url'), format: 'der', type: 'spki' });
    if (key.asymmetricKeyType !== 'ed25519') return false;
    return verify(null, Buffer.from(canonical(data)), key, Buffer.from(signature, 'base64url'));
  } catch {
    return false; // A malformed key or signature is simply not a valid signature.
  }
}

export function createEnvelope(
  senderId: string,
  keys: KeyPair,
  action: string,
  payload: Record<string, unknown> = {},
  timestamp = Date.now(),
): Envelope {
  const unsigned = { senderId, publicKey: keys.publicKey, action, payload, timestamp, nonce: randomUUID() };
  return { ...unsigned, signature: signData(unsigned, keys.privateKey) };
}
