import { readdir, stat } from "fs/promises";
import { resolve, join } from "path";
import { ToolDefinition } from "../../protocol/types.js";

export function createListDirTool(sandboxDir: string): ToolDefinition {
  const resolvedSandbox = resolve(sandboxDir);

  return {
    name: "list-dir",
    description: "Lists the contents of a directory within the sandbox",
    riskLevel: "auto-approve",
    paramSchema: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description: "Relative path within sandbox (default: root)",
        },
      },
      required: [],
    },
    handler: async (params) => {
      const dirPath = String(params.path ?? ".");
      const resolved = resolve(resolvedSandbox, dirPath);

      if (!resolved.startsWith(resolvedSandbox)) {
        throw new Error("Path traversal detected: access denied");
      }

      const entries = await readdir(resolved);
      const results = await Promise.all(
        entries.sort().map(async (name) => {
          const fullPath = join(resolved, name);
          const info = await stat(fullPath);
          return {
            name,
            type: info.isDirectory() ? "directory" : "file",
            size: info.isFile() ? info.size : undefined,
          };
        })
      );

      return { path: dirPath, entries: results };
    },
  };
}
