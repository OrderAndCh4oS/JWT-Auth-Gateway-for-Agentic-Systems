import express from "express";
import cookieParser from "cookie-parser";
import { createServer } from "http";
import { Readable } from "node:stream";
import { resolve } from "path";
import { readFile, writeFile, mkdir } from "fs/promises";
import { fileURLToPath } from "url";
import { dirname } from "path";
import { v4 as uuidv4 } from "uuid";
import {
  generateSigningKeyPair,
  exportKeyPair,
  importKeyPairFromJWK,
  type KeyPairJWK,
  type PolicyConfig,
} from "@smolclaw-auth/shared";
import { ApprovalManager } from "./approval-manager.js";
import { TokenSigner } from "./token-signer.js";
import { createTokenIssuer } from "./mcp-proxy.js";
import { BrowserWS } from "./browser-ws.js";
import { SmolClawBridge } from "./smolclaw-bridge.js";
import { initAuth, requireAuth, handleLogin, handleLogout, validateWsSession } from "./auth.js";

const __dirname = dirname(fileURLToPath(import.meta.url));

const PORT = parseInt(process.env.PORT ?? "3000", 10);
const SMOLCLAW_WS_URL = process.env.SMOLCLAW_WS_URL ?? "ws://localhost:18789";
const SMOLCLAW_TOKEN = process.env.SMOLCLAW_TOKEN ?? "smolclaw-dev-token";
const SMOLCLAW_SESSION_KEY = process.env.SMOLCLAW_SESSION_KEY ?? "main";
const SANDBOX_DIR = resolve(process.env.SANDBOX_DIR ?? resolve(__dirname, "../../sandbox"));
const KEY_FILE = process.env.KEY_FILE ?? resolve(__dirname, "../../keys.json");
const MODEL_PROXY_BASE_URL = process.env.MODEL_PROXY_BASE_URL ?? "https://api.openai.com";
const MODEL_PROXY_API_KEY =
  process.env.MODEL_PROXY_OPENAI_API_KEY ??
  process.env.OPENAI_API_KEY ??
  "";
const POLICY_FILE = process.env.POLICY_FILE ?? resolve(SANDBOX_DIR, "policy.json");
const GATEWAY_URL = process.env.GATEWAY_URL ?? "http://localhost:3200/mcp";
const AUTH_DB = process.env.AUTH_DB ?? resolve(__dirname, "../../auth.db");
const AUTH_PASSWORD = process.env.AUTH_PASSWORD;

function parseBool(value: string | undefined, fallback: boolean): boolean {
  if (value == null) return fallback;
  const normalized = value.trim().toLowerCase();
  if (normalized === "1" || normalized === "true" || normalized === "yes" || normalized === "on") return true;
  if (normalized === "0" || normalized === "false" || normalized === "no" || normalized === "off") return false;
  return fallback;
}

const DEFAULT_POLICY: PolicyConfig = {
  enforceMcpOnly: parseBool(process.env.SMOLCLAW_ENFORCE_MCP_ONLY, true),
  highRiskTokenPolicy: process.env.SMOLCLAW_HIGH_RISK_TOKEN_POLICY === "operator-choice"
    ? "operator-choice"
    : "single-use-only",
  denyBehavior: process.env.SMOLCLAW_DENY_BEHAVIOR === "continue" ? "continue" : "hard-stop",
  approvalAcceptanceMode: process.env.SMOLCLAW_APPROVAL_ACCEPTANCE_MODE === "return-only"
    ? "return-only"
    : "inject-and-return",
};

function sanitizePolicy(input: Partial<PolicyConfig>): PolicyConfig {
  return {
    enforceMcpOnly: typeof input.enforceMcpOnly === "boolean"
      ? input.enforceMcpOnly
      : DEFAULT_POLICY.enforceMcpOnly,
    highRiskTokenPolicy: input.highRiskTokenPolicy === "operator-choice"
      ? "operator-choice"
      : "single-use-only",
    denyBehavior: input.denyBehavior === "continue" ? "continue" : "hard-stop",
    approvalAcceptanceMode: input.approvalAcceptanceMode === "return-only"
      ? "return-only"
      : "inject-and-return",
  };
}

async function main() {
  console.log("===========================================");
  console.log("  SmolClaw JWT Auth Client");
  console.log("===========================================\n");

  // --- Auth ---
  await initAuth(AUTH_DB, AUTH_PASSWORD);

  // --- Key Management ---
  let keyPairJwk: KeyPairJWK;
  try {
    const raw = await readFile(KEY_FILE, "utf-8");
    keyPairJwk = JSON.parse(raw);
    console.log("[init] Loaded existing key pair from", KEY_FILE);
  } catch {
    console.log("[init] Generating new Ed25519 key pair...");
    const keys = await generateSigningKeyPair();
    keyPairJwk = await exportKeyPair(keys);
    await writeFile(KEY_FILE, JSON.stringify(keyPairJwk, null, 2));
    console.log("[init] Key pair saved to", KEY_FILE);
  }

  const { privateKey } = await importKeyPairFromJWK(keyPairJwk);
  const sessionId = uuidv4();
  console.log(`[init] Session ID: ${sessionId}`);
  console.log(`[init] Public key (share with gateway): ${JSON.stringify(keyPairJwk.publicKey)}`);

  // --- Components ---
  const tokenSigner = new TokenSigner(privateKey, sessionId);
  const approvalManager = new ApprovalManager();
  let policy: PolicyConfig = DEFAULT_POLICY;
  try {
    const raw = await readFile(POLICY_FILE, "utf-8");
    policy = sanitizePolicy(JSON.parse(raw) as Partial<PolicyConfig>);
    console.log(`[init] Loaded policy from ${POLICY_FILE}`);
  } catch {
    await mkdir(dirname(POLICY_FILE), { recursive: true });
    await writeFile(POLICY_FILE, JSON.stringify(policy, null, 2));
    console.log(`[init] Using default policy and wrote ${POLICY_FILE}`);
  }

  const getPolicy = () => policy;
  const setPolicy = async (next: Partial<PolicyConfig>) => {
    policy = sanitizePolicy(next);
    await writeFile(POLICY_FILE, JSON.stringify(policy, null, 2));
  };
  let lastApprovedHighRiskAt = 0;
  const APPROVAL_WINDOW_MS = 30_000;
  // Track tools that were issued JWT tokens (approved through our gateway)
  const recentlyApprovedTools = new Set<string>();
  // Tools that mutate state and must go through JWT auth
  const WRITE_TOOLS = new Set(["write_file", "edit_file", "exec", "file-write", "edit-file", "shell-exec"]);

  // --- Express App ---
  const app = express();
  app.use(express.json());
  app.use(cookieParser());

  // Login/logout routes (before auth middleware)
  app.get("/login", (_req, res) => {
    res.sendFile(resolve(__dirname, "../public/login.html"));
  });
  app.post("/api/login", handleLogin);
  app.post("/api/logout", handleLogout);

  // OpenAI-compatible proxy endpoint for SmolClaw (before auth middleware).
  // SmolClaw calls this internal endpoint; the client injects the real upstream API key.
  // Safe to exempt from session auth — only reachable from the internal Docker network.
  app.all("/openai/*", async (req, res) => {
    if (!MODEL_PROXY_API_KEY) {
      res.status(503).json({
        error: "Model proxy is not configured (missing OPENAI_API_KEY).",
      });
      return;
    }

    const upstreamPath = req.originalUrl.replace(/^\/openai/, "") || "/";
    const upstreamUrl = `${MODEL_PROXY_BASE_URL}${upstreamPath}`;
    const headers = new Headers();

    for (const [name, value] of Object.entries(req.headers)) {
      if (!value) continue;
      const lower = name.toLowerCase();
      if (lower === "host" || lower === "authorization" || lower === "content-length" || lower === "connection") {
        continue;
      }
      const rendered = Array.isArray(value) ? value.join(", ") : value;
      headers.set(name, rendered);
    }
    headers.set("authorization", `Bearer ${MODEL_PROXY_API_KEY}`);

    const hasBody = req.method !== "GET" && req.method !== "HEAD";
    const body = hasBody ? JSON.stringify(req.body ?? {}) : undefined;

    try {
      const upstream = await fetch(upstreamUrl, {
        method: req.method,
        headers,
        body,
      });

      res.status(upstream.status);
      upstream.headers.forEach((value, name) => {
        const lower = name.toLowerCase();
        if (lower === "content-length" || lower === "connection" || lower === "content-encoding" || lower === "transfer-encoding") return;
        res.setHeader(name, value);
      });

      if (!upstream.body) {
        res.end();
        return;
      }

      Readable.fromWeb(upstream.body as any).pipe(res);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown proxy error";
      console.error("[model-proxy] Request failed:", message);
      res.status(502).json({ error: `Upstream model request failed: ${message}` });
    }
  });

  // Auth middleware — protects all routes below
  app.use(requireAuth);

  // Serve static files
  const publicDir = resolve(__dirname, "../public");
  app.use(express.static(publicDir));

  // Token issuer MCP endpoint (agent calls this to get capability tokens)
  const tokenIssuer = createTokenIssuer({
    approvalManager,
    tokenSigner,
    sandboxDir: SANDBOX_DIR,
    gatewayUrl: GATEWAY_URL,
    getPolicy,
    onApprovalResolved: ({ approved, tool, riskLevel }) => {
      if (approved) {
        if (riskLevel === "approve") {
          lastApprovedHighRiskAt = Date.now();
        }
        // Track that this tool was approved through our JWT flow
        recentlyApprovedTools.add(tool);
        setTimeout(() => recentlyApprovedTools.delete(tool), APPROVAL_WINDOW_MS);
        return;
      }
      // Denied
      if (getPolicy().denyBehavior !== "hard-stop") return;
      smolclawBridge.abortActiveRun();
      browserWS.sendChatMessage("system", "Approval denied. Active run was stopped.");
    },
  });
  app.use("/mcp-tokens", tokenIssuer);

  // Policy API
  app.get("/api/policy", (_req, res) => {
    res.json(getPolicy());
  });
  app.put("/api/policy", async (req, res) => {
    const body = req.body as Partial<PolicyConfig> | undefined;
    if (!body || typeof body !== "object") {
      res.status(400).json({ error: "Invalid policy payload" });
      return;
    }
    await setPolicy({
      enforceMcpOnly: body.enforceMcpOnly,
      highRiskTokenPolicy: body.highRiskTokenPolicy,
      denyBehavior: body.denyBehavior,
      approvalAcceptanceMode: body.approvalAcceptanceMode,
    });
    res.json(getPolicy());
  });

  // Health endpoint
  app.get("/health", (_req, res) => {
    res.json({
      status: "ok",
      smolclawConnected: smolclawBridge.isConnected,
      browserClients: browserWS.clientCount,
      pendingApprovals: approvalManager.size,
    });
  });

  // --- HTTP Server + WebSocket ---
  const httpServer = createServer(app);

  const browserWS = new BrowserWS({
    server: httpServer,
    path: "/ws",
    validateSession: validateWsSession,
    onChatMessage: (content) => {
      console.log(`[chat] User: ${content}`);
      browserWS.sendChatMessage("user", content);
      smolclawBridge.sendChat(content);
    },
    onApprovalResponse: (response) => {
      approvalManager.respond(response);
    },
  });

  // Wire approval manager to browser WS
  approvalManager.setRequestHandler((req) => {
    browserWS.sendApprovalRequest(req);
  });

  // --- SmolClaw Bridge ---
  const smolclawBridge = new SmolClawBridge({
    url: SMOLCLAW_WS_URL,
    token: SMOLCLAW_TOKEN,
    sessionKey: SMOLCLAW_SESSION_KEY,
    onAgentMessage: (content) => {
      console.log(`[chat] Agent: ${content.slice(0, 100)}...`);
      browserWS.sendChatMessage("agent", content);
    },
    onError: () => {
      browserWS.sendChatMessage("system", "SmolClaw connection error — retrying...");
    },
    onClose: () => {
      browserWS.sendChatMessage("system", "SmolClaw disconnected — will retry in 5s");
    },
    onDebugEvent: (event) => {
      browserWS.sendDebugEvent(event);
    },
    onRunState: (event) => {
      // Relay usage data to browser on run end
      if (event.usage) {
        browserWS.broadcastRaw({
          type: "usage_summary",
          runId: event.runId,
          sessionKey: event.sessionKey,
          usage: event.usage,
          timestamp: Date.now(),
        });
      }
      browserWS.sendDebugEvent({
        timestamp: Date.now(),
        direction: "local",
        kind: `run.${event.phase}`,
        details: `${event.sessionKey} ${event.runId}`,
      });
    },
    onActivityEvent: (payload) => {
      // Check for write tools that bypassed the JWT gateway
      if (
        getPolicy().enforceMcpOnly &&
        payload.type === "tool" &&
        payload.phase === "end" &&
        payload.ok === true &&
        typeof payload.name === "string" &&
        WRITE_TOOLS.has(payload.name) &&
        !recentlyApprovedTools.has(payload.name)
      ) {
        console.log(`[policy] Native write detected: ${payload.name} executed without JWT approval`);
        browserWS.sendChatMessage(
          "system",
          `Policy violation: '${payload.name}' executed without JWT authorization. Run stopped.`
        );
        if (getPolicy().denyBehavior === "hard-stop") {
          smolclawBridge.abortActiveRun();
        }
      }

      // Relay agent.activity events to browser
      // Preserve payload's "type" field as "activityType" to avoid clobbering
      browserWS.broadcastRaw({
        type: "agent_activity",
        activityType: payload.type,
        ...payload,
        timestamp: Date.now(),
      });
    },
    onStreamChunk: (content, runId) => {
      browserWS.broadcastRaw({
        type: "stream_chunk",
        content,
        runId,
        timestamp: Date.now(),
      });
    },
  });

  // --- Start ---
  httpServer.listen(PORT, () => {
    console.log(`\n[init] Client server:  http://localhost:${PORT}`);
    console.log(`[init] Token issuer:   http://localhost:${PORT}/mcp-tokens`);
    console.log(`[init] SmolClaw WS:    ${SMOLCLAW_WS_URL}`);
    console.log(`[init] Session key:    ${SMOLCLAW_SESSION_KEY}`);
    console.log(`[init] Sandbox:        ${SANDBOX_DIR}\n`);
  });

  smolclawBridge.connect();
}

main().catch((err) => {
  console.error("Fatal error:", err);
  process.exit(1);
});
