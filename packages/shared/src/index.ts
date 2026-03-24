// Crypto
export {
  generateSigningKeyPair,
  exportKeyPair,
  importKeyPairFromJWK,
  importPublicKeyFromJWK,
} from "./crypto/keys.js";
export type { KeyPairJWK } from "./crypto/keys.js";

export {
  mintCapabilityToken,
  computeParamsHash,
} from "./crypto/token.js";
export type { MintTokenOptions } from "./crypto/token.js";

export { validateCapabilityToken } from "./crypto/validator.js";
export type { ValidationResult, ValidateOptions } from "./crypto/validator.js";

// Nonce
export { NonceStore } from "./nonce/store.js";

// Protocol
export type {
  ToolRequest,
  ToolResult,
  ToolDenied,
  AgentMessage,
  Plan,
  AgentOutbound,
  ClientOutbound,
  ProtocolMessage,
  RiskLevel,
  ToolDefinition,
  TokenUsage,
  HighRiskTokenPolicy,
  DenyBehavior,
  ApprovalAcceptanceMode,
  PolicyConfig,
  JWTClaims,
  ApprovalRequest,
  ApprovalResponse,
  ChatMessage,
  ToolExecutionResult,
  BrowserMessage,
} from "./protocol/types.js";

// Tools
export { ToolRegistry, createSmolClawRegistry } from "./tools/registry.js";
export type { RegistryOptions } from "./tools/registry.js";
export { createEchoTool } from "./tools/handlers/echo.js";
export { createFileReadTool } from "./tools/handlers/file-read.js";
export { createFileWriteTool } from "./tools/handlers/file-write.js";
export { createEditFileTool } from "./tools/handlers/edit-file.js";
export { createListDirTool } from "./tools/handlers/list-dir.js";
export { createShellExecTool } from "./tools/handlers/shell-exec.js";
export type { ShellExecOptions } from "./tools/handlers/shell-exec.js";
export { createHttpFetchTool } from "./tools/handlers/http-fetch.js";
export type { HttpFetchOptions } from "./tools/handlers/http-fetch.js";
export { createWebSearchTool } from "./tools/handlers/web-search.js";
export type { WebSearchOptions } from "./tools/handlers/web-search.js";
export { createRunCodeTool } from "./tools/handlers/run-code.js";
export type { RunCodeOptions } from "./tools/handlers/run-code.js";
