import { ToolDefinition } from "../../protocol/types.js";

export interface WebSearchOptions {
  /** Brave Search API key. If not set, calls will return an error. */
  apiKey?: string;
  /** Default timeout in ms (default 15000, max 30000) */
  defaultTimeoutMs?: number;
  /** Max results to return (default 5, max 20) */
  defaultCount?: number;
}

export function createWebSearchTool(options?: WebSearchOptions): ToolDefinition {
  const apiKey = options?.apiKey;
  const defaultTimeout = Math.min(options?.defaultTimeoutMs ?? 15_000, 30_000);
  const defaultCount = Math.min(options?.defaultCount ?? 5, 20);

  return {
    name: "web-search",
    description:
      "Searches the web using Brave Search and returns results (requires approval)",
    riskLevel: "notify",
    paramSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Search query" },
        count: {
          type: "number",
          description: `Number of results to return (default ${defaultCount}, max 20)`,
        },
        timeout_ms: {
          type: "number",
          description: "Timeout in milliseconds (default 15000, max 30000)",
        },
      },
      required: ["query"],
    },
    handler: async (params) => {
      if (!apiKey) {
        throw new Error(
          "web-search is not configured: BRAVE_API_KEY is not set on the gateway"
        );
      }

      const query = String(params.query);
      if (!query.trim()) {
        throw new Error("Search query cannot be empty");
      }

      const count = Math.min(Number(params.count) || defaultCount, 20);
      const timeoutMs = Math.min(
        Number(params.timeout_ms) || defaultTimeout,
        30_000
      );

      const url = new URL("https://api.search.brave.com/res/v1/web/search");
      url.searchParams.set("q", query);
      url.searchParams.set("count", String(count));

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);

      try {
        const response = await fetch(url.toString(), {
          headers: {
            Accept: "application/json",
            "Accept-Encoding": "gzip",
            "X-Subscription-Token": apiKey,
          },
          signal: controller.signal,
        });

        if (!response.ok) {
          throw new Error(
            `Brave Search API error: ${response.status} ${response.statusText}`
          );
        }

        const data = (await response.json()) as {
          web?: {
            results?: Array<{
              title?: string;
              url?: string;
              description?: string;
              age?: string;
            }>;
          };
          query?: { original?: string };
        };

        const results = (data.web?.results ?? []).map((r) => ({
          title: r.title ?? "",
          url: r.url ?? "",
          description: r.description ?? "",
          age: r.age,
        }));

        return {
          query,
          result_count: results.length,
          results,
        };
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") {
          throw new Error(`Search timed out after ${timeoutMs}ms`);
        }
        throw err;
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
