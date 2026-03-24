import { writeFile, mkdir } from "fs/promises";
import { resolve, dirname } from "path";
import { ToolDefinition } from "../../protocol/types.js";

export function createFileWriteTool(sandboxDir: string): ToolDefinition {
  const resolvedSandbox = resolve(sandboxDir);

  return {
    name: "file-write",
    description: "Writes a file to the sandboxed directory (requires approval)",
    riskLevel: "approve",
    paramSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Relative path within sandbox" },
        content: { type: "string", description: "Content to write" },
      },
      required: ["path", "content"],
    },
    handler: async (params) => {
      const filePath = String(params.path);
      const content = String(params.content);
      const resolved = resolve(resolvedSandbox, filePath);

      if (!resolved.startsWith(resolvedSandbox)) {
        throw new Error("Path traversal detected: access denied");
      }

      await mkdir(dirname(resolved), { recursive: true });
      await writeFile(resolved, content, "utf-8");
      return { path: filePath, written: true, bytes: content.length };
    },
  };
}
