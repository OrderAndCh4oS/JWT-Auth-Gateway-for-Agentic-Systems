import { SignJWT, KeyLike } from "jose";
import { v4 as uuidv4 } from "uuid";
import { createHash } from "crypto";
import { JWTClaims, TokenUsage } from "../protocol/types.js";

const DEFAULT_SINGLE_USE_EXPIRY = 30;
const DEFAULT_REUSABLE_EXPIRY = 300;

export function computeParamsHash(
  params: Record<string, unknown>
): string {
  const canonical = JSON.stringify(params, Object.keys(params).sort());
  const hash = createHash("sha256").update(canonical).digest("hex");
  return `sha256:${hash}`;
}

export interface MintTokenOptions {
  privateKey: KeyLike;
  sessionId: string;
  tool: string;
  usage?: TokenUsage;
  /** Required for single-use tokens. Ignored for reusable. */
  params?: Record<string, unknown>;
  constraints?: Record<string, unknown>;
  expirySeconds?: number;
}

export async function mintCapabilityToken(
  options: MintTokenOptions
): Promise<string> {
  const {
    privateKey,
    sessionId,
    tool,
    usage = "single-use",
    params,
    constraints,
    expirySeconds = usage === "reusable"
      ? DEFAULT_REUSABLE_EXPIRY
      : DEFAULT_SINGLE_USE_EXPIRY,
  } = options;

  const nonce = uuidv4();
  const now = Math.floor(Date.now() / 1000);

  const claims: Record<string, unknown> = {
    iss: "client",
    sub: sessionId,
    aud: "tool-gateway",
    jti: nonce,
    tool,
    usage,
  };

  // Single-use tokens bind to exact params
  if (usage === "single-use" && params) {
    claims.params_hash = computeParamsHash(params);
  }

  if (constraints) {
    claims.constraints = constraints;
  }

  const jwt = await new SignJWT(claims)
    .setProtectedHeader({ alg: "EdDSA" })
    .setIssuedAt(now)
    .setExpirationTime(now + expirySeconds)
    .sign(privateKey);

  return jwt;
}
