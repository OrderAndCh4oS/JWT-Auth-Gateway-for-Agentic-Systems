import { ToolDefinition } from "../../protocol/types.js";

export function createEchoTool(): ToolDefinition {
  return {
    name: "echo",
    description: "Echoes back the input (for testing)",
    riskLevel: "auto-approve",
    paramSchema: {
      type: "object",
      properties: {
        message: { type: "string", description: "The message to echo back" },
      },
      required: ["message"],
    },
    handler: async (params) => {
      return { echoed: params.message ?? params };
    },
  };
}
