import { createHash, randomBytes, type JsonWebKey } from 'node:crypto';

export interface EcPublicJwk {
  readonly kty: 'EC';
  readonly crv: 'P-256';
  readonly x: string;
  readonly y: string;
}

export interface DpopKey {
  readonly privateKey: CryptoKey;
  readonly publicJwk: EcPublicJwk;
  readonly privateJwk: Record<string, unknown>;
}

export interface DpopProofOptions {
  readonly jti: string;
  readonly nonce?: string;
  readonly iat?: number;
}

function base64url(value: string | Uint8Array): string {
  return Buffer.from(value).toString('base64url');
}

function jsonBase64url(value: unknown): string {
  return base64url(JSON.stringify(value));
}

function publicJwkOf(jwk: Record<string, unknown>): EcPublicJwk {
  if (typeof jwk['x'] !== 'string' || typeof jwk['y'] !== 'string') {
    throw new TypeError('DPoP key is not an EC P-256 key');
  }
  return { kty: 'EC', crv: 'P-256', x: jwk['x'], y: jwk['y'] };
}

export async function createDpopKey(): Promise<DpopKey> {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ]);
  const privateJwk = (await crypto.subtle.exportKey('jwk', pair.privateKey)) as Record<
    string,
    unknown
  >;
  return {
    privateKey: pair.privateKey,
    publicJwk: publicJwkOf(privateJwk),
    privateJwk,
  };
}

export async function importDpopKey(privateJwk: Record<string, unknown>): Promise<DpopKey> {
  const publicJwk = publicJwkOf(privateJwk);
  const key = await crypto.subtle.importKey(
    'jwk',
    privateJwk as JsonWebKey,
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign'],
  );
  return { privateKey: key, publicJwk, privateJwk };
}

export async function dpopProof(
  key: DpopKey,
  url: string,
  options: DpopProofOptions,
): Promise<string> {
  const header = { typ: 'dpop+jwt', alg: 'ES256', jwk: key.publicJwk };
  const payload = {
    htm: 'POST',
    htu: url,
    iat: options.iat ?? Math.floor(Date.now() / 1000),
    jti: options.jti,
    ...(options.nonce === undefined ? {} : { nonce: options.nonce }),
  };
  const signingInput = `${jsonBase64url(header)}.${jsonBase64url(payload)}`;
  const signature = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    key.privateKey,
    new TextEncoder().encode(signingInput),
  );
  return `${signingInput}.${base64url(new Uint8Array(signature))}`;
}

export function dpopJtiForCode(code: string): string {
  return base64url(createHash('sha256').update(code).digest());
}

export function randomDpopJti(): string {
  return randomBytes(24).toString('base64url');
}
