# Transparent HTTP Proxy for Code Execution Containers

## Status: Deferred

## Background

Cloudflare's Dynamic Workers ([blog post](https://blog.cloudflare.com/dynamic-workers/)) use a `globalOutbound` callback that intercepts every HTTP request an agent-generated code snippet makes. The agent's code writes normal `fetch("https://api.example.com")` calls. The runtime transparently routes them through an outbound proxy that can inspect, rewrite, inject credentials, or block requests. The agent code never knows the proxy exists.

This is the gold standard for sandboxed code execution with controlled network access.

## What we have today

Our `run-code` tool executes agent-generated Python or Node.js code in ephemeral Docker containers. Currently these run with `--network none` — complete network isolation. The agent can read files from the sandbox (`/data`) and write output (`/output`), but cannot make HTTP requests.

For network-capable tool calls (web search, HTTP fetch), the agent uses separate tools (`web-search`, `http-fetch`) that go through the JWT auth proxy. This works but means the agent can't write a Python script that fetches a URL — it has to use the tools separately, then pass data in via files.

## The gap

If a code snippet needs to fetch external data (e.g., download a document, call an API), it currently can't. The options considered:

### Option 1: Inject AUTH_PROXY_URL env var (rejected)

Give the container a proxy URL and expect agent-generated code to POST JSON-RPC to it. Rejected because the LLM would need to understand our auth protocol to write functioning code. Normal `requests.get()` calls wouldn't work.

### Option 2: Pre-installed helper library (rejected)

Bundle a `smolclaw_fetch` Python/Node module in the runtime images that wraps the auth proxy. The agent writes `from smolclaw_fetch import fetch`. Rejected because it couples agent code to our framework — code isn't portable, and the LLM needs to know about a non-standard library.

### Option 3: Transparent HTTP CONNECT proxy (future)

Set `HTTP_PROXY` / `HTTPS_PROXY` env vars in the container pointing to a proxy on the gateway. The proxy handles TLS, JWT auth, credential injection, and domain filtering. Agent code writes standard `requests.get("https://example.com")` and it just works.

This is the Cloudflare approach. It requires:

1. An HTTP CONNECT proxy server on the gateway (handles both HTTP and HTTPS tunneling)
2. JWT auth integrated into the proxy — each outbound request triggers a token issuance internally
3. Domain allow/blocklist and credential injection rules (the outbound rules engine)
4. TLS interception for HTTPS inspection (or trust-based passthrough)

This is the correct solution but a significant addition. The proxy needs to handle CONNECT tunneling, TLS, and integrate with the approval flow (should a human approve each outbound domain the first time?).

## Current recommendation

Ship `run-code` with `--network none` for now. Agents that need network access use the existing `http-fetch` and `web-search` tools to retrieve data, then pass it to `run-code` via the sandbox filesystem:

```
1. Agent calls http-fetch("https://example.com/data.json") → result saved to sandbox
2. Agent calls run-code(code="import json; data = json.load(open('/data/data.json')); ...")
```

This is two tool calls instead of one, but maintains the security model and doesn't require the LLM to understand any custom libraries.

## When to revisit

Implement the transparent proxy when:
- Agents regularly need to write code that fetches external data inline
- We add the outbound rules engine (domain allow/block, per-domain credential injection)
- Multi-tenant deployment requires per-tenant network policies

The runtime abstraction interface (`CodeExecutor`) already supports a `networkAccess` boolean — the flag is there, we just need the proxy behind it.

## References

- [Cloudflare Dynamic Workers](https://blog.cloudflare.com/dynamic-workers/) — `globalOutbound` pattern for intercepting agent HTTP requests
- [HTTP CONNECT proxy](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Methods/CONNECT) — tunneling protocol needed for HTTPS interception
- [Firecracker microVMs](https://firecracker-microvm.github.io/) — future runtime alternative with stronger isolation
