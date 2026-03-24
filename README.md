# JWT Auth Gateway for Agentic Systems

Cryptographic capability-gated tool authorization for AI agents. Agents cannot execute tools without human-approved, short-lived, unforgeable JWT tokens. The agent never sees or handles the token — the proxy mints, injects, and validates credentials transparently.

Currently integrated with [SmolClaw](https://github.com/orderandchaos/smol-claw), but any agentic system supporting the JSON-RPC protocol can be dropped in as a replacement.

## Why This Exists

AI agents with tool access (filesystem, shell, web) can execute any operation without restriction. This project wraps tool execution in a JWT authorization layer that makes it **cryptographically impossible** for an agent to:

- Execute tools without human approval
- See, leak, or misuse credentials (proxy-execution model)
- Replay a previously approved token (single-use nonces)
- Use a token after it expires (30s for single-use, 300s for reusable)
- Forge or tamper with a token (Ed25519 signatures)
- Use a token approved for one tool on a different tool (scoped claims)
- Modify parameters after approval (SHA-256 params hash binding)

## Architecture

```mermaid
graph TB
    subgraph Browser
        UI[Approval UI]
    end

    subgraph Client["Auth Proxy (Express :3000)"]
        TI[Token Issuer]
        AM[Approval Manager]
        TS[Token Signer<br/>Ed25519]
        BR[Agent Bridge<br/>WebSocket]
    end

    subgraph Gateway["MCP Gateway (Express :3200)"]
        JW[JWT Validator]
        TR[Tool Registry]
        SB[Sandbox]
    end

    subgraph Agent["Agent Runtime (e.g. SmolClaw :18789)"]
        AL[Agent Loop]
        MC[MCP Client]
        MT[Memory Tools<br/>direct, no JWT]
    end

    UI <-->|WebSocket<br/>approvals + streaming| Client
    BR <-->|WebSocket<br/>chat + activity events| Agent

    MC -->|"1. POST {tool, params}<br/>single request"| TI
    TI --> AM
    AM -->|high-risk| UI
    AM -->|low-risk<br/>auto-approve| TS
    UI -->|approve/deny| AM
    AM --> TS
    TS -->|"2. mint JWT<br/>(internal, never exposed)"| JW
    JW -->|"3. validate sig, expiry,<br/>nonce, scope, params_hash"| TR
    TR --> SB
    SB -->|"4. tool result"| TI
    TI -->|"5. result only<br/>(no token)"| MC

    style Client fill:#1f3a5f,stroke:#58a6ff,color:#e1e4e8
    style Gateway fill:#0d4429,stroke:#3fb950,color:#e1e4e8
    style Agent fill:#1c2333,stroke:#30363d,color:#e1e4e8
    style Browser fill:#3d2e00,stroke:#d29922,color:#e1e4e8
```

**Three services:**

| Service | Port | Role |
|---------|------|------|
| **Auth Proxy** | 3000 | Token issuer, approval manager, browser UI, agent bridge |
| **MCP Gateway** | 3200 | JWT validation, sandboxed tool execution |
| **Agent Runtime** | 18789 | AI agent (SmolClaw or any compatible system) |

**Proxy-execution flow (agent never sees tokens):**
1. Agent sends a tool request to the Auth Proxy: `{tool: "web-search", params: {query: "..."}}`
2. Proxy checks the tool's risk level — auto-approves low-risk, shows approval card for high-risk
3. Proxy mints an Ed25519-signed JWT internally (tool scope, nonce, params hash, 30s expiry)
4. Proxy calls the Gateway with the JWT as a Bearer token — the token never leaves the proxy process
5. Gateway validates signature, expiry, nonce, tool scope, and params hash
6. Gateway executes the tool in the sandbox and returns the result through the proxy to the agent

The agent receives only the tool result. No token, no credentials, no signing key. Like [Cloudflare's dynamic workers](https://blog.cloudflare.com/dynamic-workers/) pattern — credential injection that's invisible to the caller.

## Tool Risk Levels

| Tool | Gateway Name | Risk | Approval |
|------|-------------|------|----------|
| `read_file` | `file-read` | Low | Auto-approved |
| `list_dir` | `list-dir` | Low | Auto-approved |
| `write_file` | `file-write` | High | Human approval required |
| `edit_file` | `edit-file` | High | Human approval required |
| `exec` | `shell-exec` | High | Human approval required |
| `web_search` | `web-search` | Medium | Auto-approved + notification |
| `web_fetch` | `http-fetch` | Medium | Auto-approved + notification |
| `echo` | `echo` | Low | Auto-approved |

Memory tools (`memory_search`, `memory_store`, etc.) bypass the gateway entirely — they operate within SmolClaw's internal knowledge graph.

## Packages

| Package | Description |
|---------|------------|
| `@smolclaw-auth/shared` | Ed25519 crypto, JWT minting/validation, nonce store, tool registry |
| `@smolclaw-auth/client` | Express server: token issuer, approval manager, browser UI, SmolClaw bridge |
| `@smolclaw-auth/gateway` | Express + MCP server: JWT middleware, sandboxed tool execution |

## Quick Start

### Prerequisites
- Node.js 20+
- Docker & Docker Compose (for full stack)
- SmolClaw repo at `../smol-claw`

### Setup

```bash
# Install dependencies
npm install

# Generate Ed25519 signing keypair
npm run setup-keys

# Copy environment template
cp docker/.env.example docker/.env
# Edit docker/.env — set your API keys and paste the PUBLIC_KEY_JWK from setup-keys output
```

### Development (local)

```bash
# Build all packages
npm run build

# Run tests
npm test

# Start gateway (terminal 1)
cd packages/mcp-gateway && npm start

# Start client (terminal 2)
cd packages/client && npm start
```

### Production (Docker)

```bash
docker compose -f docker/docker-compose.yml up -d

# Services:
#   http://localhost:3000  — Client (approval UI + token issuer)
#   http://localhost:3200  — MCP Gateway
#   ws://localhost:18789   — SmolClaw agent
```

## Cryptographic Properties

| Property | Mechanism |
|----------|-----------|
| **Unforgeable tokens** | Ed25519 (EdDSA) signatures via `jose` library |
| **Replay prevention** | Single-use nonces tracked in NonceStore with TTL |
| **Time-bounded** | 30s expiry for single-use, 300s for reusable tokens |
| **Tool-scoped** | JWT `tool` claim must match requested tool |
| **Parameter-bound** | SHA-256 hash of canonical params embedded in token |
| **Non-repudiable** | Ed25519 signatures prove which key authorized each action |

## Token Binding Modes

| Mode | JWT Claims | Use Case |
|------|-----------|----------|
| **Coarse** | `{tool: "file-write"}` | Approve tool, any params |
| **Constrained** | `{tool: "file-write", constraints: {path: "/safe/"}}` | Approve tool with param restrictions |
| **Exact** | `{tool: "file-write", params_hash: "sha256:..."}` | Approve exact params only |

## Agent Integration Protocol

Any agentic system can integrate by implementing a simple JSON-RPC client that sends tool requests to the Auth Proxy:

```
POST /mcp-tokens
Content-Type: application/json

{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "request_token",
  "params": {
    "tool": "web-search",
    "arguments": {"query": "example"}
  }
}
```

The proxy handles approval, JWT minting, gateway execution, and returns the tool result:

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "result": {
    "content": [{"type": "text", "text": "{\"query\": \"example\", \"results\": [...]}"}]
  }
}
```

The agent never sees credentials. Any system that can POST JSON-RPC and parse the response works — SmolClaw, OpenClaw, custom agents, or any MCP-compatible runtime.

### SmolClaw Integration

SmolClaw uses this system via its `McpClient` (`app/mcp_client.py`). When running with `mode="mcp"` in its tool factory, filesystem/shell/web tools automatically delegate through the auth proxy. Memory tools remain direct (internal to SmolClaw's process).

## Network Isolation (Docker)

```
auth-control-net (internal):  agent <-> client <-> mcp-gateway
auth-egress-net  (external):  client, mcp-gateway (web tools, model proxy)
```

The agent has no direct internet access. All external requests must go through JWT-authorized tool calls on the gateway.

## License

MIT
