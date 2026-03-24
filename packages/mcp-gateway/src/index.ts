import { resolve } from "path";
import { importPublicKeyFromJWK, NonceStore } from "@smolclaw-auth/shared";
import { createGatewayServer } from "./server.js";

const PORT = parseInt(process.env.PORT ?? "3200", 10);
const SANDBOX_DIR = resolve(process.env.SANDBOX_DIR ?? "/app/sandbox");

async function main() {
  // Read public key from env
  const publicKeyJwk = process.env.PUBLIC_KEY_JWK;
  if (!publicKeyJwk) {
    console.error("[gateway] ERROR: PUBLIC_KEY_JWK env var is required");
    process.exit(1);
  }

  const publicKey = await importPublicKeyFromJWK(JSON.parse(publicKeyJwk));
  console.log("[gateway] Public key loaded from env");

  const nonceStore = new NonceStore();
  nonceStore.start();

  const gateway = createGatewayServer({
    publicKey,
    nonceStore,
    sandboxDir: SANDBOX_DIR,
    port: PORT,
    braveApiKey: process.env.BRAVE_API_KEY || process.env.BRAVE_SEARCH_API_KEY,
  });

  await gateway.start();
}

main().catch((err) => {
  console.error("[gateway] Fatal error:", err);
  process.exit(1);
});
