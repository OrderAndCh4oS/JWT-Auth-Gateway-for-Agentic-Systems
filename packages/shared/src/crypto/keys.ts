import { generateKeyPair, exportJWK, importJWK, KeyLike, JWK } from "jose";

export interface KeyPairJWK {
  publicKey: JWK;
  privateKey: JWK;
}

const ALGORITHM = "EdDSA";
const CURVE = "Ed25519";

export async function generateSigningKeyPair(): Promise<{
  publicKey: KeyLike;
  privateKey: KeyLike;
}> {
  const { publicKey, privateKey } = await generateKeyPair(ALGORITHM, {
    crv: CURVE,
  });
  return { publicKey, privateKey };
}

export async function exportKeyPair(keys: {
  publicKey: KeyLike;
  privateKey: KeyLike;
}): Promise<KeyPairJWK> {
  const publicKey = await exportJWK(keys.publicKey);
  const privateKey = await exportJWK(keys.privateKey);
  return { publicKey, privateKey };
}

export async function importKeyPairFromJWK(
  jwk: KeyPairJWK
): Promise<{ publicKey: KeyLike; privateKey: KeyLike }> {
  const publicKey = (await importJWK(jwk.publicKey, ALGORITHM)) as KeyLike;
  const privateKey = (await importJWK(jwk.privateKey, ALGORITHM)) as KeyLike;
  return { publicKey, privateKey };
}

export async function importPublicKeyFromJWK(jwk: JWK): Promise<KeyLike> {
  return (await importJWK(jwk, ALGORITHM)) as KeyLike;
}
