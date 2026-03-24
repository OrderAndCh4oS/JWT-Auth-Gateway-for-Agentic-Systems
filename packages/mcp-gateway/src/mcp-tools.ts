import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { createSmolClawRegistry, RegistryOptions } from "@smolclaw-auth/shared";

interface JsonSchema {
  type?: string;
  description?: string;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  additionalProperties?: boolean | JsonSchema;
}

/** Recursively convert a JSON Schema node to a Zod type. */
function jsonSchemaToZod(schema: JsonSchema): z.ZodTypeAny {
  switch (schema.type) {
    case "number":
      return z.number();
    case "boolean":
      return z.boolean();
    case "array": {
      const itemSchema = schema.items
        ? jsonSchemaToZod(schema.items)
        : z.unknown();
      return z.array(itemSchema);
    }
    case "object": {
      if (schema.properties) {
        const shape: Record<string, z.ZodTypeAny> = {};
        for (const [key, propSchema] of Object.entries(schema.properties)) {
          let field = jsonSchemaToZod(propSchema);
          if (propSchema.description) {
            field = field.describe(propSchema.description);
          }
          if (!schema.required?.includes(key)) {
            field = field.optional() as unknown as z.ZodTypeAny;
          }
          shape[key] = field;
        }
        return z.object(shape);
      }
      return z.record(z.string(), z.unknown());
    }
    default:
      return z.string();
  }
}

/**
 * Registers all SmolClaw tools on the MCP server.
 *
 * The `_token` argument is handled by the JWT auth middleware,
 * which validates and strips it from arguments BEFORE the MCP transport
 * processes the request. Tool schemas here include `_token` as optional
 * so the agent knows it must provide one.
 */
export function registerTools(
  server: McpServer,
  sandboxDir: string,
  registryOptions?: RegistryOptions
): void {
  const registry = createSmolClawRegistry(sandboxDir, registryOptions);

  for (const tool of registry.list()) {
    const inputSchema: Record<string, import("zod").ZodTypeAny> = {};

    if (tool.paramSchema && typeof tool.paramSchema === "object") {
      const props = (tool.paramSchema as Record<string, unknown>).properties as
        | Record<string, JsonSchema>
        | undefined;
      const required = (tool.paramSchema as Record<string, unknown>).required as
        | string[]
        | undefined;

      if (props) {
        for (const [key, schema] of Object.entries(props)) {
          let zodType = jsonSchemaToZod(schema);
          if (schema.description) {
            zodType = zodType.describe(schema.description);
          }
          if (!required?.includes(key)) {
            zodType = zodType.optional() as unknown as import("zod").ZodTypeAny;
          }
          inputSchema[key] = zodType;
        }
      }
    }

    // _token is validated and stripped by JWT middleware before the SDK sees it.
    // Mark it optional in Zod so the SDK doesn't reject it in either direction.
    inputSchema._token = z
      .string()
      .optional()
      .describe(
        "Required. A capability token obtained by calling request_capability_token " +
        "on the token-issuer MCP server. You MUST obtain a token before calling this tool."
      ) as unknown as import("zod").ZodTypeAny;

    const toolName = tool.name;

    server.registerTool(
      toolName,
      {
        description: tool.description,
        inputSchema,
        annotations: {
          readOnlyHint: tool.riskLevel === "auto-approve",
          destructiveHint: tool.riskLevel === "approve",
        },
      },
      async (args) => {
        try {
          const result = await registry.execute(toolName, args as Record<string, unknown>);
          return {
            content: [{ type: "text" as const, text: JSON.stringify(result) }],
          };
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          return {
            content: [{ type: "text" as const, text: message }],
            isError: true,
          };
        }
      }
    );
  }
}
