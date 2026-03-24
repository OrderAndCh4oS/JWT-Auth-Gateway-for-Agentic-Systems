import { describe, it, expect, beforeAll, beforeEach } from "vitest";
import {
  generateSigningKeyPair,
  mintCapabilityToken,
  validateCapabilityToken,
  computeParamsHash,
  NonceStore,
} from "../src/index.js";

describe("computeParamsHash", () => {
  it("is deterministic for same input", () => {
    const a = computeParamsHash({ message: "hello" });
    const b = computeParamsHash({ message: "hello" });
    expect(a).toBe(b);
    expect(a).toMatch(/^sha256:[0-9a-f]{64}$/);
  });

  it("is independent of key ordering", () => {
    const a = computeParamsHash({ b: 2, a: 1 });
    const b = computeParamsHash({ a: 1, b: 2 });
    expect(a).toBe(b);
  });
});

describe("single-use tokens", () => {
  let publicKey: CryptoKey;
  let privateKey: CryptoKey;
  let nonceStore: NonceStore;

  beforeAll(async () => {
    const keys = await generateSigningKeyPair();
    publicKey = keys.publicKey as unknown as CryptoKey;
    privateKey = keys.privateKey as unknown as CryptoKey;
  });

  beforeEach(() => {
    nonceStore = new NonceStore();
  });

  it("mint + validate round-trip", async () => {
    const token = await mintCapabilityToken({
      privateKey,
      sessionId: "sess-1",
      tool: "echo",
      params: { message: "hi" },
    });

    const result = await validateCapabilityToken({
      publicKey,
      nonceStore,
      token,
      expectedTool: "echo",
      actualParams: { message: "hi" },
    });

    expect(result.valid).toBe(true);
    expect(result.claims).toBeDefined();
    expect(result.claims!.iss).toBe("client");
    expect(result.claims!.aud).toBe("tool-gateway");
    expect(result.claims!.tool).toBe("echo");
    expect(result.claims!.usage).toBe("single-use");
    expect(result.claims!.sub).toBe("sess-1");
  });

  it("replay rejected", async () => {
    const token = await mintCapabilityToken({
      privateKey,
      sessionId: "sess-1",
      tool: "echo",
      params: { message: "hi" },
    });

    const first = await validateCapabilityToken({
      publicKey,
      nonceStore,
      token,
      expectedTool: "echo",
      actualParams: { message: "hi" },
    });
    expect(first.valid).toBe(true);

    const second = await validateCapabilityToken({
      publicKey,
      nonceStore,
      token,
      expectedTool: "echo",
      actualParams: { message: "hi" },
    });
    expect(second.valid).toBe(false);
    expect(second.error).toContain("replay detected");
  });

  it("expired token rejected", async () => {
    const token = await mintCapabilityToken({
      privateKey,
      sessionId: "sess-1",
      tool: "echo",
      params: { message: "hi" },
      expirySeconds: -1,
    });

    const result = await validateCapabilityToken({
      publicKey,
      nonceStore,
      token,
      expectedTool: "echo",
      actualParams: { message: "hi" },
    });
    expect(result.valid).toBe(false);
    expect(result.error).toContain("expired");
  });

  it("tool scope mismatch rejected", async () => {
    const token = await mintCapabilityToken({
      privateKey,
      sessionId: "sess-1",
      tool: "echo",
      params: { message: "hi" },
    });

    const result = await validateCapabilityToken({
      publicKey,
      nonceStore,
      token,
      expectedTool: "file-write",
      actualParams: { message: "hi" },
    });
    expect(result.valid).toBe(false);
    expect(result.error).toContain("Tool mismatch");
  });

  it("params tampered rejected", async () => {
    const token = await mintCapabilityToken({
      privateKey,
      sessionId: "sess-1",
      tool: "echo",
      params: { message: "original" },
    });

    const result = await validateCapabilityToken({
      publicKey,
      nonceStore,
      token,
      expectedTool: "echo",
      actualParams: { message: "tampered" },
    });
    expect(result.valid).toBe(false);
    expect(result.error).toContain("Parameter hash mismatch");
  });

  it("wrong signing key rejected", async () => {
    const otherKeys = await generateSigningKeyPair();

    const token = await mintCapabilityToken({
      privateKey: otherKeys.privateKey,
      sessionId: "sess-1",
      tool: "echo",
      params: { message: "hi" },
    });

    const result = await validateCapabilityToken({
      publicKey,
      nonceStore,
      token,
      expectedTool: "echo",
      actualParams: { message: "hi" },
    });
    expect(result.valid).toBe(false);
    expect(result.error).toContain("invalid");
  });
});

describe("reusable tokens", () => {
  let publicKey: CryptoKey;
  let privateKey: CryptoKey;
  let nonceStore: NonceStore;

  beforeAll(async () => {
    const keys = await generateSigningKeyPair();
    publicKey = keys.publicKey as unknown as CryptoKey;
    privateKey = keys.privateKey as unknown as CryptoKey;
  });

  beforeEach(() => {
    nonceStore = new NonceStore();
  });

  it("mint + validate round-trip", async () => {
    const token = await mintCapabilityToken({
      privateKey,
      sessionId: "sess-1",
      tool: "echo",
      usage: "reusable",
    });

    const result = await validateCapabilityToken({
      publicKey,
      nonceStore,
      token,
      expectedTool: "echo",
    });

    expect(result.valid).toBe(true);
    expect(result.claims!.usage).toBe("reusable");
  });

  it("can be used multiple times", async () => {
    const token = await mintCapabilityToken({
      privateKey,
      sessionId: "sess-1",
      tool: "echo",
      usage: "reusable",
    });

    const first = await validateCapabilityToken({
      publicKey,
      nonceStore,
      token,
      expectedTool: "echo",
    });
    expect(first.valid).toBe(true);

    const second = await validateCapabilityToken({
      publicKey,
      nonceStore,
      token,
      expectedTool: "echo",
    });
    expect(second.valid).toBe(true);
  });

  it("allows different params each time", async () => {
    const token = await mintCapabilityToken({
      privateKey,
      sessionId: "sess-1",
      tool: "echo",
      usage: "reusable",
    });

    const first = await validateCapabilityToken({
      publicKey,
      nonceStore,
      token,
      expectedTool: "echo",
      actualParams: { message: "hello" },
    });
    expect(first.valid).toBe(true);

    const second = await validateCapabilityToken({
      publicKey,
      nonceStore,
      token,
      expectedTool: "echo",
      actualParams: { message: "world" },
    });
    expect(second.valid).toBe(true);
  });

  it("still checks tool scope", async () => {
    const token = await mintCapabilityToken({
      privateKey,
      sessionId: "sess-1",
      tool: "echo",
      usage: "reusable",
    });

    const result = await validateCapabilityToken({
      publicKey,
      nonceStore,
      token,
      expectedTool: "file-write",
    });
    expect(result.valid).toBe(false);
    expect(result.error).toContain("Tool mismatch");
  });

  it("still checks expiry", async () => {
    const token = await mintCapabilityToken({
      privateKey,
      sessionId: "sess-1",
      tool: "echo",
      usage: "reusable",
      expirySeconds: -1,
    });

    const result = await validateCapabilityToken({
      publicKey,
      nonceStore,
      token,
      expectedTool: "echo",
    });
    expect(result.valid).toBe(false);
    expect(result.error).toContain("expired");
  });

  it("still checks signature", async () => {
    const otherKeys = await generateSigningKeyPair();

    const token = await mintCapabilityToken({
      privateKey: otherKeys.privateKey,
      sessionId: "sess-1",
      tool: "echo",
      usage: "reusable",
    });

    const result = await validateCapabilityToken({
      publicKey,
      nonceStore,
      token,
      expectedTool: "echo",
    });
    expect(result.valid).toBe(false);
    expect(result.error).toContain("invalid");
  });
});
