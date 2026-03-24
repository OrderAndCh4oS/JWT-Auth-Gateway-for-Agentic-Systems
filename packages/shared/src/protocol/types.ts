export interface ToolRequest {
  type: "tool_request";
  request_id: string;
  tool: string;
  params: Record<string, unknown>;
}

export interface ToolResult {
  type: "tool_result";
  request_id: string;
  result: unknown;
}

export interface ToolDenied {
  type: "tool_denied";
  request_id: string;
  reason: string;
}

export interface AgentMessage {
  type: "message";
  content: string;
}

export interface Plan {
  type: "plan";
  steps: Array<{ tool: string; params: Record<string, unknown> }>;
}

export type AgentOutbound = ToolRequest | AgentMessage | Plan;
export type ClientOutbound = ToolResult | ToolDenied | AgentMessage;
export type ProtocolMessage = AgentOutbound | ClientOutbound;

export type RiskLevel = "auto-approve" | "notify" | "approve";

export type TokenUsage = "single-use" | "reusable";
export type HighRiskTokenPolicy = "single-use-only" | "operator-choice";
export type DenyBehavior = "hard-stop" | "continue";
export type ApprovalAcceptanceMode = "inject-and-return" | "return-only";

export interface PolicyConfig {
  enforceMcpOnly: boolean;
  highRiskTokenPolicy: HighRiskTokenPolicy;
  denyBehavior: DenyBehavior;
  approvalAcceptanceMode: ApprovalAcceptanceMode;
}

export interface ToolDefinition {
  name: string;
  description: string;
  riskLevel: RiskLevel;
  paramSchema?: Record<string, unknown>;
  handler: (params: Record<string, unknown>) => Promise<unknown>;
}

export interface JWTClaims {
  iss: string;
  sub: string;
  aud: string;
  iat: number;
  exp: number;
  jti: string;
  tool: string;
  usage: TokenUsage;
  params_hash?: string;
  constraints?: Record<string, unknown>;
}

// --- Approval types for browser <-> Express communication ---

export interface ApprovalRequest {
  type: "approval_request";
  id: string;
  tool: string;
  params: Record<string, unknown>;
  riskLevel: RiskLevel;
  toolDescription: string;
  timestamp: number;
  timeoutMs: number;
  highRiskTokenPolicy?: HighRiskTokenPolicy;
}

export interface ApprovalResponse {
  type: "approval_response";
  id: string;
  approved: boolean;
  tokenType: TokenUsage;
  durationSeconds: number;
}

// --- WebSocket message types for browser <-> Express ---

export interface ChatMessage {
  type: "chat_message";
  role: "user" | "agent" | "system";
  content: string;
  timestamp: number;
}

export interface ToolExecutionResult {
  type: "tool_execution_result";
  approvalId: string;
  tool: string;
  success: boolean;
  result?: unknown;
  error?: string;
}

export type BrowserMessage =
  | ChatMessage
  | ApprovalRequest
  | ApprovalResponse
  | ToolExecutionResult;
