import { WebSocketServer, WebSocket } from "ws";
import type { Server } from "http";
import type {
  ApprovalRequest,
  ApprovalResponse,
  ChatMessage,
  ToolExecutionResult,
} from "@smolclaw-auth/shared";

export interface BrowserWSOptions {
  server: Server;
  path?: string;
  onChatMessage: (content: string) => void;
  onApprovalResponse: (response: ApprovalResponse) => void;
  /** Optional session validator for cookie auth */
  validateSession?: (cookieHeader: string | undefined) => boolean;
}

export interface DebugEventMessage {
  type: "debug_event";
  timestamp: number;
  direction: "in" | "out" | "local";
  kind: string;
  details?: string;
}

/**
 * WebSocket server for browser clients.
 * Broadcasts agent messages and approval requests to all connected browsers.
 * Receives chat messages and approval responses.
 */
export class BrowserWS {
  private wss: WebSocketServer;
  private options: BrowserWSOptions;

  constructor(options: BrowserWSOptions) {
    this.options = options;

    this.wss = new WebSocketServer({
      server: options.server,
      path: options.path ?? "/ws",
      verifyClient: options.validateSession
        ? (info, cb) => {
            const valid = options.validateSession!(info.req.headers.cookie);
            if (!valid) {
              cb(false, 401, "Unauthorized");
              return;
            }
            cb(true);
          }
        : undefined,
    });

    this.wss.on("connection", (ws) => {
      console.log("[browser-ws] Client connected");

      ws.on("message", (data) => {
        try {
          const msg = JSON.parse(data.toString());
          this.handleBrowserMessage(msg);
        } catch (err) {
          console.error("[browser-ws] Invalid message:", err);
        }
      });

      ws.on("close", () => {
        console.log("[browser-ws] Client disconnected");
      });
    });
  }

  private handleBrowserMessage(msg: Record<string, unknown>): void {
    switch (msg.type) {
      case "chat_message":
        this.options.onChatMessage(msg.content as string);
        break;
      case "approval_response": {
        this.options.onApprovalResponse(msg as unknown as ApprovalResponse);
        break;
      }
      default:
        console.warn("[browser-ws] Unknown message type:", msg.type);
    }
  }

  /** Broadcast a chat message to all connected browsers */
  sendChatMessage(role: "user" | "agent" | "system", content: string): void {
    const msg: ChatMessage = {
      type: "chat_message",
      role,
      content,
      timestamp: Date.now(),
    };
    this.broadcast(msg);
  }

  /** Send an approval request to all connected browsers */
  sendApprovalRequest(req: ApprovalRequest): void {
    this.broadcast(req);
  }

  /** Send a tool execution result to all connected browsers */
  sendToolResult(result: ToolExecutionResult): void {
    this.broadcast(result);
  }

  /** Send an internal debug event to all connected browsers */
  sendDebugEvent(event: Omit<DebugEventMessage, "type">): void {
    this.broadcast({
      type: "debug_event",
      ...event,
    } satisfies DebugEventMessage);
  }

  /** Broadcast a raw object to all connected browsers */
  broadcastRaw(msg: unknown): void {
    this.broadcast(msg);
  }

  private broadcast(msg: unknown): void {
    const data = JSON.stringify(msg);
    for (const client of this.wss.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(data);
      }
    }
  }

  get clientCount(): number {
    return this.wss.clients.size;
  }
}
