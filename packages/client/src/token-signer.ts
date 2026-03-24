import { KeyLike } from "jose";
import { mintCapabilityToken } from "@smolclaw-auth/shared";
import type { TokenUsage } from "@smolclaw-auth/shared";

export interface SignOptions {
  usage?: TokenUsage;
  params?: Record<string, unknown>;
  expirySeconds?: number;
}

export class TokenSigner {
  constructor(
    private privateKey: KeyLike,
    private sessionId: string
  ) {}

  async signForTool(
    tool: string,
    options: SignOptions = {}
  ): Promise<string> {
    return mintCapabilityToken({
      privateKey: this.privateKey,
      sessionId: this.sessionId,
      tool,
      usage: options.usage ?? "single-use",
      params: options.params,
      expirySeconds: options.expirySeconds,
    });
  }
}
