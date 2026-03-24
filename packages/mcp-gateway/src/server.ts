import express from "express";
import { randomUUID } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { KeyLike } from "jose";
import {
  NonceStore,
  createSmolClawRegistry,
  validateCapabilityToken,
} from "@smolclaw-auth/shared";
import { createJWTAuthMiddleware } from "./jwt-auth.js";
import { registerTools } from "./mcp-tools.js";

export interface GatewayServerOptions {
  publicKey: KeyLike;
  nonceStore: NonceStore;
  sandboxDir: string;
  port?: number;
  braveApiKey?: string;
}

export function createGatewayServer(options: GatewayServerOptions) {
  const { publicKey, nonceStore, sandboxDir, port = 3200, braveApiKey } = options;

  const app = express();
  app.use(express.json());

  // Shared tool registry for the direct endpoint
  const registry = createSmolClawRegistry(sandboxDir, { braveApiKey });

  // --- Direct tool-call endpoint for SmolClaw's McpClient ---
  // SmolClaw's McpClient sends JSON-RPC tools/call without MCP session init
  // and uses Authorization: Bearer header. This bypasses the MCP SDK transport.
  app.post("/mcp", async (req, res, next) => {
    const body = req.body;

    // Only intercept tools/call without a session ID (SmolClaw McpClient pattern)
    const hasSession = !!req.headers["mcp-session-id"];
    if (hasSession || body?.method !== "tools/call") {
      next();
      return;
    }

    const toolName = body.params?.name;
    const toolArgs = body.params?.arguments ?? {};

    // Extract token from Bearer header or _token arg
    const authHeader = req.headers.authorization;
    const bearerToken = authHeader?.startsWith("Bearer ") ? authHeader.slice(7) : undefined;
    const token = toolArgs._token ?? bearerToken;

    if (!toolName) {
      res.status(400).json({
        jsonrpc: "2.0",
        id: body.id,
        error: { code: -32602, message: "Missing tool name" },
      });
      return;
    }

    if (!token || typeof token !== "string") {
      res.status(401).json({
        jsonrpc: "2.0",
        id: body.id,
        error: { code: -32001, message: "Missing capability token" },
      });
      return;
    }

    // Strip _token from args for validation
    const { _token: _, ...cleanArgs } = toolArgs;

    const validation = await validateCapabilityToken({
      publicKey,
      nonceStore,
      token,
      expectedTool: toolName,
      actualParams: cleanArgs,
    });

    if (!validation.valid) {
      const status = validation.error?.includes("expired") ? 401 : 403;
      res.status(status).json({
        jsonrpc: "2.0",
        id: body.id,
        error: { code: -32001, message: `Token validation failed: ${validation.error}` },
      });
      return;
    }

    try {
      const result = await registry.execute(toolName, cleanArgs);
      res.json({
        jsonrpc: "2.0",
        id: body.id,
        result: {
          content: [{ type: "text", text: JSON.stringify(result) }],
        },
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      res.json({
        jsonrpc: "2.0",
        id: body.id,
        result: {
          content: [{ type: "text", text: message }],
          isError: true,
        },
      });
    }
  });

  // --- MCP SDK session-based endpoint (for full MCP clients) ---

  // Ensure Accept header includes required MIME types for MCP SDK
  app.use("/mcp", (req, _res, next) => {
    const accept = req.headers.accept ?? "";
    if (!accept.includes("text/event-stream")) {
      req.headers.accept = "application/json, text/event-stream";
    }
    next();
  });

  // JWT auth middleware for session-based tools/call
  app.use("/mcp", createJWTAuthMiddleware({ publicKey, nonceStore }));

  // Track transports by session ID for stateful sessions
  const transports = new Map<string, StreamableHTTPServerTransport>();

  app.all("/mcp", async (req, res) => {
    const sessionId = req.headers["mcp-session-id"] as string | undefined;

    if (sessionId && transports.has(sessionId)) {
      const transport = transports.get(sessionId)!;
      await transport.handleRequest(req, res, req.body);
      return;
    }

    if (sessionId && !transports.has(sessionId)) {
      res.status(404).json({
        jsonrpc: "2.0",
        error: { code: -32001, message: "Session not found" },
      });
      return;
    }

    // New session
    const server = new McpServer(
      { name: "smolclaw-gateway", version: "0.1.0" },
      { capabilities: { tools: {} } }
    );

    registerTools(server, sandboxDir, { braveApiKey });

    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (sid) => {
        transports.set(sid, transport);
        console.log(`[gateway] Session created: ${sid}`);
      },
    });

    transport.onclose = () => {
      const sid = transport.sessionId;
      if (sid) {
        transports.delete(sid);
        console.log(`[gateway] Session closed: ${sid}`);
      }
    };

    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  });

  app.get("/health", (_req, res) => {
    res.json({
      status: "ok",
      sessions: transports.size,
    });
  });

  const start = (): Promise<ReturnType<typeof app.listen>> => {
    return new Promise((resolve) => {
      const server = app.listen(port, "0.0.0.0", () => {
        console.log(`[gateway] MCP Gateway listening on http://0.0.0.0:${port}/mcp`);
        resolve(server);
      });
    });
  };

  return { app, start };
}
