# SmolClaw JWT Auth System

Cryptographic capability-gated tool authorization for [SmolClaw](https://github.com/orderandchaos/smol-claw). Agents cannot execute tools without human-approved, short-lived, unforgeable JWT tokens.

## Why This Exists

SmolClaw is an agentic assistant with tools for filesystem access, shell execution, web requests, and persistent memory. By default, any agent can execute any tool without restriction. This project wraps SmolClaw's tool execution in a JWT authorization layer that makes it **cryptographically impossible** for an agent to:

- Execute tools without human approval
- Replay a previously approved token (single-use nonces)
- Use a token after it expires (30s for single-use, 300s for reusable)
- Forge or tamper with a token (Ed25519 signatures)
- Use a token approved for one tool on a different tool (scoped claims)
- Modify parameters after approval (SHA-256 params hash binding)

## Architecture

```
Browser (approval UI) <--WS--> Client (Express :3000)
                                    |
                                    +-> SmolClaw (Python WS :18789)
                                    |
Agent (inside SmolClaw) -> Token Issuer (:3000/api/request-token)
                        -> JWT Gateway  (:3200/mcp) [Bearer token]
                                    |
                                    +-> Sandboxed tool execution
```

**Three services:**

| Service | Port | Role |
|---------|------|------|
| **Client** | 3000 | Token issuer, approval manager, browser UI, SmolClaw bridge |
| **MCP Gateway** | 3200 | JWT validation, tool execution in sandbox |
| **SmolClaw** | 18789 | Agent runtime with memory (unchanged, runs in MCP mode) |

**Token flow:**
1. Agent requests a capability token from the Client for a specific tool + params
2. Client checks the tool's risk level and approval policy
3. Low-risk tools (read_file, list_dir) are auto-approved; high-risk tools (exec, write_file) require human approval via the browser UI
4. Client mints an Ed25519-signed JWT with tool scope, nonce, params hash, and expiry
5. Agent sends the JWT as a Bearer token when calling the tool on the Gateway
6. Gateway validates signature, expiry, nonce (single-use), tool scope, and params hash
7. If valid, Gateway executes the tool in the sandbox and returns the result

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

## SmolClaw Integration

SmolClaw requires **zero code changes**. Its existing `McpClient` (`app/mcp_client.py`) already:
1. Requests tokens via `POST /mcp-tokens` with JSON-RPC
2. Calls tools via `POST /mcp` with `Authorization: Bearer <token>`
3. Handles denied/error responses

When SmolClaw runs with `mode="mcp"` in its tool factory, filesystem/shell/web tools automatically delegate through the JWT auth system. Memory tools remain direct (internal to SmolClaw's process).

## Network Isolation (Docker)

```
auth-control-net (internal):  smolclaw <-> client <-> mcp-gateway
auth-egress-net  (external):  client, mcp-gateway (web tools, model proxy)
```

SmolClaw has no direct internet access. All external requests must go through JWT-authorized tool calls on the gateway.

## License

MIT
