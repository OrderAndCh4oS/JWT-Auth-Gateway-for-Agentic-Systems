import { Request, Response, NextFunction } from "express";
import { KeyLike } from "jose";
import { validateCapabilityToken, NonceStore } from "@smolclaw-auth/shared";

export interface JWTAuthOptions {
  publicKey: KeyLike;
  nonceStore: NonceStore;
}

/**
 * Express middleware that validates JWT capability tokens on tools/call requests.
 *
 * Accepts tokens from two sources (for SmolClaw McpClient compatibility):
 * 1. `Authorization: Bearer <token>` header
 * 2. `_token` argument inside tool call params
 *
 * The header approach is preferred by SmolClaw's Python McpClient.
 * The _token argument approach is the original openclaw protocol.
 */
export function createJWTAuthMiddleware(options: JWTAuthOptions) {
  const { publicKey, nonceStore } = options;

  return async (req: Request, res: Response, next: NextFunction) => {
    if (req.method !== "POST") {
      next();
      return;
    }

    const body = req.body;
    const messages = Array.isArray(body) ? body : [body];

    // Check for Bearer token in Authorization header
    const authHeader = req.headers.authorization;
    const bearerToken =
      authHeader?.startsWith("Bearer ") ? authHeader.slice(7) : undefined;

    for (const msg of messages) {
      if (msg.method !== "tools/call") {
        continue;
      }

      const toolName = msg.params?.name;
      const toolArgs = msg.params?.arguments ?? {};

      // Token from _token argument takes precedence, then Bearer header
      const token = toolArgs._token ?? bearerToken;

      if (!toolName) {
        res.status(400).json({
          jsonrpc: "2.0",
          id: msg.id,
          error: {
            code: -32602,
            message: "Missing tool name in tools/call params",
          },
        });
        return;
      }

      if (!token || typeof token !== "string") {
        res.status(401).json({
          jsonrpc: "2.0",
          id: msg.id,
          error: {
            code: -32001,
            message:
              "Missing capability token. Provide via Authorization: Bearer header or _token argument.",
          },
        });
        return;
      }

      // Build clean args (without _token) for params_hash validation
      const { _token: _, ...cleanArgs } = toolArgs;

      const result = await validateCapabilityToken({
        publicKey,
        nonceStore,
        token,
        expectedTool: toolName,
        actualParams: cleanArgs,
      });

      if (!result.valid) {
        const status = result.error?.includes("expired") ? 401 : 403;
        res.status(status).json({
          jsonrpc: "2.0",
          id: msg.id,
          error: {
            code: -32001,
            message: `Token validation failed: ${result.error}`,
          },
        });
        return;
      }

      // Strip _token from arguments so the MCP transport never sees it
      msg.params.arguments = cleanArgs;
    }

    next();
  };
}
