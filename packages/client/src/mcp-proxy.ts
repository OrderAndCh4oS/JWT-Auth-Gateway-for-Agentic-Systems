import { Router, Request, Response } from "express";
import { v4 as uuidv4 } from "uuid";
import { createSmolClawRegistry } from "@smolclaw-auth/shared";
import type { PolicyConfig, TokenUsage } from "@smolclaw-auth/shared";
import { ApprovalManager } from "./approval-manager.js";
import { TokenSigner } from "./token-signer.js";

export interface TokenIssuerOptions {
  approvalManager: ApprovalManager;
  tokenSigner: TokenSigner;
  sandboxDir: string;
  gatewayUrl: string;
  getPolicy: () => PolicyConfig;
  onApprovalResolved?: (event: {
    approved: boolean;
    tool: string;
    riskLevel: "auto-approve" | "notify" | "approve";
  }) => void;
}

/**
 * MCP server that the agent calls to obtain capability tokens.
 *
 * Exposes a single tool: `request_capability_token`
 * - Agent calls it with the tool name and params it intends to use
 * - Client shows the request to the human (scopes + exact commands)
 * - Human approves -> returns a JWT the agent can use on the gateway
 * - Human denies -> returns an error
 */
export function createTokenIssuer(options: TokenIssuerOptions): Router {
  const { approvalManager, tokenSigner, sandboxDir, gatewayUrl, getPolicy, onApprovalResolved } = options;
  const router = Router();
  const registry = createSmolClawRegistry(sandboxDir);

  router.post("/", async (req: Request, res: Response) => {
    const body = req.body;

    if (!body || !body.method) {
      if (body?.jsonrpc && !body.method) {
        res.status(202).send();
        return;
      }
      res.status(400).json({
        jsonrpc: "2.0",
        error: { code: -32600, message: "Invalid Request" },
      });
      return;
    }

    switch (body.method) {
      case "initialize":
        handleInitialize(body, res);
        break;
      case "notifications/initialized":
        res.status(202).send();
        break;
      case "tools/list":
        handleToolsList(body, res);
        break;
      case "tools/call":
        await handleToolsCall(body, res, registry, approvalManager, tokenSigner, getPolicy, onApprovalResolved);
        break;
      // SmolClaw McpClient compat: simplified token request
      case "request_token":
        await handleRequestToken(body, res, registry, approvalManager, tokenSigner, gatewayUrl, getPolicy, onApprovalResolved);
        break;
      default:
        res.json({
          jsonrpc: "2.0",
          id: body.id,
          error: { code: -32601, message: `Method not found: ${body.method}` },
        });
    }
  });

  router.delete("/", (_req: Request, res: Response) => {
    res.status(200).send();
  });

  router.get("/", (_req: Request, res: Response) => {
    res.status(405).json({
      jsonrpc: "2.0",
      error: { code: -32001, message: "SSE not supported on token issuer" },
    });
  });

  return router;
}

function handleInitialize(body: Record<string, unknown>, res: Response): void {
  const sessionId = uuidv4();
  res.setHeader("mcp-session-id", sessionId);
  res.json({
    jsonrpc: "2.0",
    id: body.id,
    result: {
      protocolVersion: "2025-03-26",
      capabilities: {
        tools: { listChanged: false },
      },
      serverInfo: {
        name: "smolclaw-token-issuer",
        version: "0.1.0",
      },
    },
  });
}

function handleToolsList(body: Record<string, unknown>, res: Response): void {
  res.json({
    jsonrpc: "2.0",
    id: body.id,
    result: {
      tools: [
        {
          name: "request_capability_token",
          description:
            "Request a capability token to authorize a tool call on the gateway. " +
            "You must call this BEFORE calling any tool on the gateway. " +
            "The human will see the exact tool name and parameters you intend to use " +
            "and must approve the request. The returned token should be passed as " +
            "the Authorization: Bearer header when calling the gateway tool.",
          inputSchema: {
            type: "object",
            properties: {
              tool: {
                type: "string",
                description: "The name of the gateway tool you want to call (e.g. 'file-write', 'echo')",
              },
              params: {
                type: "object",
                description: "The exact parameters you intend to pass to the tool",
                additionalProperties: true,
              },
            },
            required: ["tool", "params"],
          },
        },
      ],
    },
  });
}

async function handleToolsCall(
  body: Record<string, unknown>,
  res: Response,
  registry: ReturnType<typeof createSmolClawRegistry>,
  approvalManager: ApprovalManager,
  tokenSigner: TokenSigner,
  getPolicy: () => PolicyConfig,
  onApprovalResolved?: (event: {
    approved: boolean;
    tool: string;
    riskLevel: "auto-approve" | "notify" | "approve";
  }) => void
): Promise<void> {
  const callParams = body.params as { name?: string; arguments?: Record<string, unknown> } | undefined;

  if (callParams?.name !== "request_capability_token") {
    res.json({
      jsonrpc: "2.0",
      id: body.id,
      error: {
        code: -32602,
        message: `Unknown tool: ${callParams?.name}. This server only provides 'request_capability_token'.`,
      },
    });
    return;
  }

  const args = callParams.arguments ?? {};
  const targetTool = normalizeToolName(args.tool as string | undefined);
  const targetParams = (args.params as Record<string, unknown>) ?? {};

  await issueToken(body, res, targetTool, targetParams, registry, approvalManager, tokenSigner, getPolicy, onApprovalResolved);
}

/**
 * Execute a tool call via the gateway using a JWT token.
 * The token is minted and consumed internally — never returned to the agent.
 */
async function executeViaGateway(
  gatewayUrl: string,
  tool: string,
  params: Record<string, unknown>,
  token: string
): Promise<Record<string, unknown>> {
  const payload = {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name: tool, arguments: params },
  };

  // Force IPv4 to avoid ::1 connection refused when gateway binds 0.0.0.0
  const resolvedUrl = gatewayUrl.replace("localhost", "127.0.0.1");

  const response = await fetch(resolvedUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });

  const text = await response.text();
  let result: Record<string, unknown>;
  try {
    result = JSON.parse(text);
  } catch {
    // Gateway may return SSE format: "event: message\ndata: {...}"
    const dataLine = text.split("\n").find(l => l.startsWith("data: "));
    if (dataLine) {
      result = JSON.parse(dataLine.slice(6));
    } else {
      throw new Error(`Unexpected gateway response: ${text.slice(0, 200)}`);
    }
  }

  if (result.error) {
    throw new Error((result.error as Record<string, unknown>).message as string || "Gateway execution failed");
  }

  return result.result as Record<string, unknown>;
}

/**
 * SmolClaw McpClient compatibility handler — PROXY EXECUTION MODEL.
 * The agent sends a tool request. We approve, mint a token, execute via gateway,
 * and return only the result. The agent never sees the JWT.
 *
 * Accepts: {"method": "request_token", "params": {"tool": "...", "arguments": {...}}}
 * Returns: {"result": {content: [{type, text}]}} or {"error": {...}}
 */
async function handleRequestToken(
  body: Record<string, unknown>,
  res: Response,
  registry: ReturnType<typeof createSmolClawRegistry>,
  approvalManager: ApprovalManager,
  tokenSigner: TokenSigner,
  gatewayUrl: string,
  getPolicy: () => PolicyConfig,
  onApprovalResolved?: (event: {
    approved: boolean;
    tool: string;
    riskLevel: "auto-approve" | "notify" | "approve";
  }) => void
): Promise<void> {
  const params = body.params as { tool?: string; arguments?: Record<string, unknown> } | undefined;
  const targetTool = normalizeToolName(params?.tool);
  const targetParams = params?.arguments ?? {};

  if (!targetTool) {
    res.json({
      jsonrpc: "2.0",
      id: body.id,
      error: { code: -32602, message: "'tool' parameter is required" },
    });
    return;
  }

  // Look up tool definition for risk level
  const toolDef = registry.get(targetTool);
  const riskLevel = toolDef?.riskLevel ?? "approve";
  const toolDescription = toolDef?.description ?? "Unknown tool";
  const policy = getPolicy();

  let token: string;

  // Auto-approve low-risk tools
  if (riskLevel === "auto-approve" || riskLevel === "notify") {
    token = await tokenSigner.signForTool(targetTool, {
      usage: "single-use",
      params: targetParams,
    });
    onApprovalResolved?.({ approved: true, tool: targetTool, riskLevel });
  } else {
    // Requires human approval
    const approval = await approvalManager.request(targetTool, targetParams, riskLevel, toolDescription, {
      highRiskTokenPolicy: policy.highRiskTokenPolicy,
    });

    if (!approval.approved) {
      onApprovalResolved?.({ approved: false, tool: targetTool, riskLevel });
      res.json({
        jsonrpc: "2.0",
        id: body.id,
        error: { code: -32001, message: `Human declined authorization for '${targetTool}'.` },
      });
      return;
    }

    const forcedSingleUse = riskLevel === "approve" && policy.highRiskTokenPolicy === "single-use-only";
    const usage: TokenUsage = forcedSingleUse ? "single-use" : approval.tokenType;
    const durationSeconds = forcedSingleUse ? 30 : approval.durationSeconds;
    token = await tokenSigner.signForTool(targetTool, {
      usage,
      params: usage === "single-use" ? targetParams : undefined,
      expirySeconds: durationSeconds,
    });
    onApprovalResolved?.({ approved: true, tool: targetTool, riskLevel });
  }

  // Execute via gateway — token never leaves this process
  try {
    const result = await executeViaGateway(gatewayUrl, targetTool, targetParams, token);
    res.json({
      jsonrpc: "2.0",
      id: body.id,
      result,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    res.json({
      jsonrpc: "2.0",
      id: body.id,
      error: { code: -32001, message: `Tool execution failed: ${message}` },
    });
  }
}

async function issueToken(
  body: Record<string, unknown>,
  res: Response,
  targetTool: string,
  targetParams: Record<string, unknown>,
  registry: ReturnType<typeof createSmolClawRegistry>,
  approvalManager: ApprovalManager,
  tokenSigner: TokenSigner,
  getPolicy: () => PolicyConfig,
  onApprovalResolved?: (event: {
    approved: boolean;
    tool: string;
    riskLevel: "auto-approve" | "notify" | "approve";
  }) => void
): Promise<void> {
  if (!targetTool) {
    res.json({
      jsonrpc: "2.0",
      id: body.id,
      result: {
        content: [{ type: "text", text: "Error: 'tool' argument is required. Specify which gateway tool you want to authorize." }],
        isError: true,
      },
    });
    return;
  }

  const toolDef = registry.get(targetTool);
  const riskLevel = toolDef?.riskLevel ?? "approve";
  const toolDescription = toolDef?.description ?? "Unknown tool";
  const policy = getPolicy();

  // Auto-approve low-risk tools without human intervention
  if (riskLevel === "auto-approve" || riskLevel === "notify") {
    console.log(`[token-issuer] Auto-approving token for: ${targetTool}`);
    const token = await tokenSigner.signForTool(targetTool, {
      usage: "single-use",
      params: targetParams,
    });
    onApprovalResolved?.({ approved: true, tool: targetTool, riskLevel });

    const expiresAt = new Date(Date.now() + 30_000).toISOString();
    res.json({
      jsonrpc: "2.0",
      id: body.id,
      result: {
        content: [{
          type: "text",
          text: JSON.stringify(buildApprovedResponse({
            token,
            tool: targetTool,
            usage: "single-use",
            expiresAt,
            acceptanceMode: policy.approvalAcceptanceMode,
            reusable: false,
          })),
        }],
      },
    });
    return;
  }

  // Requires human approval
  console.log(`[token-issuer] Requesting approval for: ${targetTool}`);
  const approval = await approvalManager.request(targetTool, targetParams, riskLevel, toolDescription, {
    highRiskTokenPolicy: policy.highRiskTokenPolicy,
  });

  if (!approval.approved) {
    onApprovalResolved?.({ approved: false, tool: targetTool, riskLevel });
    res.json({
      jsonrpc: "2.0",
      id: body.id,
      result: {
        content: [{
          type: "text",
          text: JSON.stringify({
            status: "denied",
            tool: targetTool,
            stop_required: true,
            reason: `Human declined authorization for '${targetTool}'.`,
            next_action: "Do not call the tool. Stop this run immediately.",
          }),
        }],
        isError: true,
      },
    });
    return;
  }

  const forcedSingleUse = riskLevel === "approve" && policy.highRiskTokenPolicy === "single-use-only";
  const usage: TokenUsage = forcedSingleUse ? "single-use" : approval.tokenType;
  const durationSeconds = forcedSingleUse ? 30 : approval.durationSeconds;
  const token = await tokenSigner.signForTool(targetTool, {
    usage,
    params: usage === "single-use" ? targetParams : undefined,
    expirySeconds: durationSeconds,
  });
  onApprovalResolved?.({ approved: true, tool: targetTool, riskLevel });

  const expiresAt = new Date(Date.now() + durationSeconds * 1000).toISOString();
  res.json({
    jsonrpc: "2.0",
    id: body.id,
    result: {
      content: [{
        type: "text",
        text: JSON.stringify(buildApprovedResponse({
          token,
          tool: targetTool,
          usage,
          expiresAt,
          acceptanceMode: policy.approvalAcceptanceMode,
          reusable: usage === "reusable",
        })),
      }],
    },
  });
}

function normalizeToolName(value: string | undefined): string {
  if (!value) return "";
  return String(value)
    .trim()
    .replace(/\s*-\s*/g, "-")
    .replace(/\s+/g, " ");
}

function buildApprovedResponse(input: {
  token: string;
  tool: string;
  usage: TokenUsage;
  expiresAt: string;
  acceptanceMode: "inject-and-return" | "return-only";
  reusable: boolean;
}): Record<string, unknown> {
  return {
    status: "approved",
    tool: input.tool,
    token: input.token,
    usage: input.usage,
    expires_at: input.expiresAt,
    scope: {
      usage: input.usage,
      params_bound: input.usage === "single-use",
      expires_at: input.expiresAt,
    },
    note: input.reusable
      ? `Token can be reused for '${input.tool}' until expiry.`
      : "Token is single-use and bound to exact approved params.",
    acceptance_prompt: input.acceptanceMode === "inject-and-return"
      ? "Approval granted. Call the gateway tool now with exactly the approved params and include the token as Authorization: Bearer header."
      : "Approval granted.",
    next_action: "Call the gateway tool once with the approved params and Authorization: Bearer header.",
  };
}
