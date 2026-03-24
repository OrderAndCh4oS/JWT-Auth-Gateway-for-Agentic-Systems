import { jwtVerify, KeyLike } from "jose";
import { JWTClaims, TokenUsage } from "../protocol/types.js";
import { computeParamsHash } from "./token.js";
import { NonceStore } from "../nonce/store.js";

export interface ValidationResult {
  valid: boolean;
  claims?: JWTClaims;
  error?: string;
}

export interface ValidateOptions {
  publicKey: KeyLike;
  nonceStore: NonceStore;
  token: string;
  expectedTool: string;
  /** Required for single-use tokens. Not checked for reusable. */
  actualParams?: Record<string, unknown>;
}

export async function validateCapabilityToken(
  options: ValidateOptions
): Promise<ValidationResult> {
  const { publicKey, nonceStore, token, expectedTool, actualParams } = options;

  // Verify signature and expiry
  let payload: Record<string, unknown>;
  try {
    const result = await jwtVerify(token, publicKey, {
      issuer: "client",
      audience: "tool-gateway",
    });
    payload = result.payload as Record<string, unknown>;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (message.includes("expired") || message.includes('"exp" claim')) {
      return { valid: false, error: "Token expired" };
    }
    return { valid: false, error: `Signature/format invalid: ${message}` };
  }

  const claims = payload as unknown as JWTClaims;
  const usage: TokenUsage = claims.usage ?? "single-use";

  // Check tool scope (always enforced)
  if (claims.tool !== expectedTool) {
    return {
      valid: false,
      error: `Tool mismatch: token authorizes '${claims.tool}', request is for '${expectedTool}'`,
    };
  }

  if (usage === "single-use") {
    // Single-use: enforce nonce + params_hash
    const nonce = claims.jti;
    if (!nonce) {
      return { valid: false, error: "Missing nonce (jti)" };
    }
    if (nonceStore.hasBeenUsed(nonce)) {
      return { valid: false, error: "Nonce already used (replay detected)" };
    }
    nonceStore.markUsed(nonce);

    if (claims.params_hash && actualParams) {
      const expectedHash = computeParamsHash(actualParams);
      if (claims.params_hash !== expectedHash) {
        return {
          valid: false,
          error: "Parameter hash mismatch (params were modified after approval)",
        };
      }
    }
  }
  // Reusable tokens: signature + expiry + tool scope are sufficient.
  // No nonce check (can be reused), no params_hash check (different params allowed).

  return { valid: true, claims };
}
