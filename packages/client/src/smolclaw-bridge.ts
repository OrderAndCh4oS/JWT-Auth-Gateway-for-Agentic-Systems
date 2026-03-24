import WebSocket from "ws";
import { randomUUID } from "crypto";

export interface SmolClawBridgeOptions {
  url: string;
  token?: string;
  sessionKey?: string;
  origin?: string;
  onAgentMessage: (content: string) => void;
  onError: (error: Error) => void;
  onClose: () => void;
  onDebugEvent?: (event: BridgeDebugEvent) => void;
  onRunState?: (event: RunStateEvent) => void;
  /** Called for agent.activity events (LLM/tool usage tracking) */
  onActivityEvent?: (payload: Record<string, unknown>) => void;
  /** Called for streaming text chunks (token-by-token LLM output) */
  onStreamChunk?: (content: string, runId: string) => void;
}

export interface BridgeDebugEvent {
  timestamp: number;
  direction: "in" | "out" | "local";
  kind: string;
  details?: string;
}

export interface RunStateEvent {
  runId: string;
  sessionKey: string;
  phase: "start" | "end" | "error";
  /** Usage summary included in lifecycle end events */
  usage?: Record<string, unknown>;
}

/**
 * WebSocket client that connects to SmolClaw's gateway API.
 * Implements the SmolClaw gateway protocol (challenge-response auth).
 */
export class SmolClawBridge {
  private ws: WebSocket | null = null;
  private options: SmolClawBridgeOptions;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private connected = false;
  private authenticated = false;
  private requestId = 0;
  private pending = new Map<string, { method: string }>();
  private activeRunBySession = new Map<string, string>();

  constructor(options: SmolClawBridgeOptions) {
    this.options = options;
  }

  private nextId(): string {
    return `req-${++this.requestId}`;
  }

  private preview(value: unknown, max = 260): string {
    if (value == null) return "";
    const text = typeof value === "string" ? value : JSON.stringify(value);
    if (!text) return "";
    return text.length > max ? `${text.slice(0, max)}...` : text;
  }

  private emitDebug(direction: "in" | "out" | "local", kind: string, details?: string): void {
    this.options.onDebugEvent?.({
      timestamp: Date.now(),
      direction,
      kind,
      details,
    });
  }

  private textFromUnknown(value: unknown): string {
    if (typeof value === "string") return value;
    if (Array.isArray(value)) {
      return value
        .map((item) => {
          if (typeof item === "string") return item;
          if (item && typeof item === "object" && "text" in item && typeof (item as any).text === "string") {
            return (item as any).text;
          }
          return "";
        })
        .filter(Boolean)
        .join("\n")
        .trim();
    }
    if (value && typeof value === "object") {
      const obj = value as Record<string, unknown>;
      if (typeof obj.content === "string") return obj.content;
      if (typeof obj.text === "string") return obj.text;
      if (Array.isArray(obj.content)) return this.textFromUnknown(obj.content);
    }
    return "";
  }

  connect(): void {
    if (this.ws) return;

    console.log(`[smolclaw] Connecting to ${this.options.url}...`);
    this.emitDebug("local", "connect.attempt", this.options.url);

    this.ws = new WebSocket(this.options.url, {
      headers: {
        Origin: this.options.origin ?? "http://smolclaw:18789",
      },
    });
    this.authenticated = false;

    this.ws.on("open", () => {
      console.log("[smolclaw] WebSocket open, waiting for challenge...");
      this.emitDebug("local", "ws.open");
    });

    this.ws.on("message", (data) => {
      try {
        const msg = JSON.parse(data.toString());
        // Suppress debug for streaming tokens — they're collated in the UI
        const isStreamToken = msg?.event === "agent.message" && msg?.payload?.streaming === true;
        if (!isStreamToken) {
          this.emitDebug(
            "in",
            msg?.event ?? msg?.method ?? msg?.type ?? "message",
            this.preview(msg?.payload ?? msg?.error ?? msg)
          );
        }
        this.handleMessage(msg);
      } catch {
        this.emitDebug("in", "text", this.preview(data.toString()));
        this.options.onAgentMessage(data.toString());
      }
    });

    this.ws.on("error", (err) => {
      console.error("[smolclaw] WebSocket error:", err.message);
      this.emitDebug("local", "ws.error", err.message);
      this.options.onError(err);
    });

    this.ws.on("close", () => {
      console.log("[smolclaw] Disconnected");
      this.emitDebug("local", "ws.close");
      this.connected = false;
      this.authenticated = false;
      this.ws = null;
      this.options.onClose();
      this.scheduleReconnect();
    });
  }

  private handleMessage(msg: any): void {
    // Handle challenge-response auth
    if (msg.type === "event" && msg.event === "connect.challenge") {
      console.log("[smolclaw] Received challenge, authenticating...");
      this.sendConnect(msg.payload?.nonce);
      return;
    }

    // Handle connect response
    if (msg.type === "res" && msg.ok === true && msg.payload?.type === "hello-ok") {
      console.log("[smolclaw] Authenticated successfully");
      this.connected = true;
      this.authenticated = true;
      return;
    }

    // Handle response errors
    if (msg.type === "res" && msg.ok === false) {
      const reqId = typeof msg.id === "string" ? msg.id : "";
      const pending = reqId ? this.pending.get(reqId) : undefined;
      if (pending) {
        this.pending.delete(reqId);
      }
      const errText =
        msg.payload?.error?.message ??
        msg.payload?.error ??
        msg.error?.message ??
        msg.error ??
        JSON.stringify(msg.payload ?? msg);
      if (pending?.method === "connect") {
        console.error("[smolclaw] Auth failed:", errText);
        this.emitDebug("local", "connect.error", String(errText));
      } else {
        console.error(`[smolclaw] ${pending?.method ?? "request"} failed:`, errText);
        this.emitDebug("local", `${pending?.method ?? "request"}.error`, String(errText));
        this.options.onAgentMessage(
          `[gateway error] ${pending?.method ?? "request"} failed: ${errText}`
        );
      }
      return;
    }

    // Handle agent messages
    if (!this.authenticated) return;

    // Handle agent.activity events (usage tracking)
    if (msg.type === "event" && msg.event === "agent.activity") {
      this.options.onActivityEvent?.(msg.payload ?? {});
    }

    if (msg.type === "event" && msg.event === "agent") {
      const payload = msg.payload ?? {};
      const runId = typeof payload.runId === "string" ? payload.runId : "";
      const sessionKey = typeof payload.sessionKey === "string"
        ? payload.sessionKey
        : `agent:${this.options.sessionKey ?? "main"}:main`;
      const stream = payload.stream;
      const phase = payload.data?.phase;
      if (stream === "lifecycle" && runId && (phase === "start" || phase === "end" || phase === "error")) {
        if (phase === "start") {
          this.activeRunBySession.set(sessionKey, runId);
        } else {
          this.activeRunBySession.delete(sessionKey);
        }
        this.options.onRunState?.({
          runId,
          sessionKey,
          phase,
          usage: phase === "end" ? payload.data?.usage : undefined,
        });
      }
    }

    if (msg.type === "event" && msg.event === "agent.message") {
      const content = msg.payload?.content ?? msg.payload?.text ?? JSON.stringify(msg.payload);
      const runId = msg.payload?.runId ?? "";
      if (msg.payload?.streaming === true && this.options.onStreamChunk) {
        this.options.onStreamChunk(content, runId);
      } else {
        this.options.onAgentMessage(content);
      }
    } else if (msg.type === "event" && msg.event === "agent.response") {
      this.options.onAgentMessage(msg.payload?.content ?? msg.payload?.text ?? JSON.stringify(msg.payload));
    } else if (msg.type === "event" && msg.event === "chat") {
      const text = this.textFromUnknown(msg.payload?.message) || this.textFromUnknown(msg.payload);
      if (text) this.options.onAgentMessage(text);
    } else if (msg.type === "res" && msg.ok === true && msg.payload?.content) {
      this.options.onAgentMessage(msg.payload.content);
    } else if (msg.type === "event") {
      // Log other events for debugging
      console.log(`[smolclaw] Event: ${msg.event}`);
    }
  }

  private sendConnect(nonce?: string): void {
    const clientId = "smolclaw-auth-ui";
    const clientMode = "ui";
    const scopes = ["operator.read", "operator.write", "operator.approvals"];
    const reqId = this.nextId();
    const connectMsg = {
      type: "req",
      id: reqId,
      method: "connect",
      params: {
        minProtocol: 3,
        maxProtocol: 3,
        client: {
          id: clientId,
          version: "0.1.0",
          platform: "node",
          mode: clientMode,
        },
        role: "operator",
        scopes,
        auth: {
          token: this.options.token ?? "",
        },
      },
    };

    this.pending.set(reqId, { method: "connect" });
    this.emitDebug("out", "connect", this.preview(connectMsg.params));
    this.ws?.send(JSON.stringify(connectMsg));
  }

  sendChat(message: string): void {
    if (!this.ws || !this.authenticated) {
      console.error("[smolclaw] Not authenticated, cannot send");
      return;
    }

    const reqId = this.nextId();
    this.pending.set(reqId, { method: "chat.send" });
    this.emitDebug("out", "chat.send", this.preview({
      sessionKey: this.options.sessionKey ?? "main",
      message,
    }));
    this.ws.send(
      JSON.stringify({
        type: "req",
        id: reqId,
        method: "chat.send",
        params: {
          sessionKey: this.options.sessionKey ?? "main",
          message,
          idempotencyKey: randomUUID(),
        },
      })
    );
  }

  abortActiveRun(sessionKey?: string): void {
    if (!this.ws || !this.authenticated) return;
    const key = sessionKey ?? `agent:${this.options.sessionKey ?? "main"}:main`;
    const runId = this.activeRunBySession.get(key);
    if (!runId) {
      this.emitDebug("local", "chat.abort.skip", `no active run for ${key}`);
      return;
    }

    const params = {
      runId,
      sessionKey: key,
      idempotencyKey: randomUUID(),
    };
    this.sendRawRequest("chat.abort", params);

    // Fallback: force a reconnect if abort is unsupported or ignored.
    setTimeout(() => {
      if (this.activeRunBySession.get(key) === runId) {
        this.emitDebug("local", "chat.abort.fallback", `reconnect for run ${runId}`);
        this.disconnect();
        this.connect();
      }
    }, 1200);
  }

  private sendRawRequest(method: string, params: Record<string, unknown>): void {
    if (!this.ws || !this.authenticated) return;
    const reqId = this.nextId();
    this.pending.set(reqId, { method });
    this.emitDebug("out", method, this.preview(params));
    this.ws.send(
      JSON.stringify({
        type: "req",
        id: reqId,
        method,
        params,
      })
    );
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      console.log("[smolclaw] Attempting reconnect...");
      this.connect();
    }, 5000);
  }

  disconnect(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }

  get isConnected(): boolean {
    return this.connected && this.authenticated;
  }
}
