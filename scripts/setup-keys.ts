/**
 * Generates an Ed25519 key pair for the SmolClaw JWT auth system.
 *
 * - Writes the full key pair (private + public) to keys.json
 * - Prints the public key JWK for use in docker/.env (PUBLIC_KEY_JWK)
 */
import { resolve } from "path";
import { writeFile } from "fs/promises";
import { generateSigningKeyPair, exportKeyPair } from "@smolclaw-auth/shared";

const KEY_FILE = resolve(process.cwd(), "keys.json");

async function main() {
  console.log("Generating Ed25519 key pair...\n");

  const keys = await generateSigningKeyPair();
  const jwk = await exportKeyPair(keys);

  // Write full key pair for the client
  await writeFile(KEY_FILE, JSON.stringify(jwk, null, 2));
  console.log(`Key pair written to: ${KEY_FILE}`);

  // Print public key for .env
  const publicKeyStr = JSON.stringify(jwk.publicKey);
  console.log(`\nAdd this to docker/.env:\n`);
  console.log(`PUBLIC_KEY_JWK=${publicKeyStr}`);
  console.log(`\nSet KEY_FILE=${KEY_FILE} when running the client.`);
}

main().catch((err) => {
  console.error("Error:", err);
  process.exit(1);
});
