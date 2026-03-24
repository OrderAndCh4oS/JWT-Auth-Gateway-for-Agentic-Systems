import { ToolDefinition } from "../../protocol/types.js";

export interface HttpFetchOptions {
  /** Allowed domains. If set, only these domains are permitted. */
  allowedDomains?: string[];
  /** Default timeout in ms (default 30000, max 60000) */
  defaultTimeoutMs?: number;
  /** Max response body size in bytes (default 1MB) */
  maxBodyBytes?: number;
}

export function createHttpFetchTool(options?: HttpFetchOptions): ToolDefinition {
  const defaultTimeout = Math.min(options?.defaultTimeoutMs ?? 30_000, 60_000);
  const maxBodyBytes = options?.maxBodyBytes ?? 1_048_576;
  const allowedDomains = options?.allowedDomains;

  return {
    name: "http-fetch",
    description:
      "Fetches a URL over HTTP/HTTPS and returns the response (requires approval)",
    riskLevel: "notify",
    paramSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "URL to fetch (http or https)" },
        method: {
          type: "string",
          description: "HTTP method (default GET)",
        },
        headers: {
          type: "object",
          description: "Request headers as key-value pairs",
        },
        body: { type: "string", description: "Request body (for POST/PUT)" },
        timeout_ms: {
          type: "number",
          description: "Timeout in milliseconds (default 30000, max 60000)",
        },
      },
      required: ["url"],
    },
    handler: async (params) => {
      const urlStr = String(params.url);
      const method = String(params.method || "GET").toUpperCase();
      const headers = (params.headers as Record<string, string>) ?? {};
      const body = params.body != null ? String(params.body) : undefined;
      const timeoutMs = Math.min(
        Number(params.timeout_ms) || defaultTimeout,
        60_000
      );

      // Validate URL
      let parsedUrl: URL;
      try {
        parsedUrl = new URL(urlStr);
      } catch {
        throw new Error(`Invalid URL: ${urlStr}`);
      }

      // Protocol check
      if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
        throw new Error(
          `Protocol not allowed: ${parsedUrl.protocol} (only http: and https: are permitted)`
        );
      }

      // Domain allowlist
      if (allowedDomains && allowedDomains.length > 0) {
        if (!allowedDomains.includes(parsedUrl.hostname)) {
          throw new Error(
            `Domain not allowed: ${parsedUrl.hostname} (allowed: ${allowedDomains.join(", ")})`
          );
        }
      }

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);

      try {
        const response = await fetch(urlStr, {
          method,
          headers,
          body: body && method !== "GET" && method !== "HEAD" ? body : undefined,
          signal: controller.signal,
        });

        // Stream body with size cap
        const reader = response.body?.getReader();
        const chunks: Uint8Array[] = [];
        let totalBytes = 0;
        let truncated = false;

        if (reader) {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (totalBytes + value.byteLength > maxBodyBytes) {
              const remaining = maxBodyBytes - totalBytes;
              if (remaining > 0) {
                chunks.push(value.slice(0, remaining));
                totalBytes += remaining;
              }
              truncated = true;
              await reader.cancel();
              break;
            }
            chunks.push(value);
            totalBytes += value.byteLength;
          }
        }

        const bodyBuffer = new Uint8Array(totalBytes);
        let offset = 0;
        for (const chunk of chunks) {
          bodyBuffer.set(chunk, offset);
          offset += chunk.byteLength;
        }
        const bodyText = new TextDecoder().decode(bodyBuffer);

        // Collect response headers
        const responseHeaders: Record<string, string> = {};
        response.headers.forEach((value, key) => {
          responseHeaders[key] = value;
        });

        return {
          url: urlStr,
          method,
          status: response.status,
          status_text: response.statusText,
          headers: responseHeaders,
          body: bodyText,
          truncated,
          body_bytes: totalBytes,
        };
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") {
          throw new Error(`Request timed out after ${timeoutMs}ms`);
        }
        throw err;
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
