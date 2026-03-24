import { readFile } from "fs/promises";
import { resolve } from "path";
import { ToolDefinition } from "../../protocol/types.js";

export function createFileReadTool(sandboxDir: string): ToolDefinition {
  const resolvedSandbox = resolve(sandboxDir);

  return {
    name: "file-read",
    description: "Reads a file from the sandboxed directory",
    riskLevel: "auto-approve",
    paramSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Relative path within sandbox" },
      },
      required: ["path"],
    },
    handler: async (params) => {
      const filePath = String(params.path);
      const resolved = resolve(resolvedSandbox, filePath);

      if (!resolved.startsWith(resolvedSandbox)) {
        throw new Error("Path traversal detected: access denied");
      }

      const content = await readFile(resolved, "utf-8");
      return { path: filePath, content };
    },
  };
}
