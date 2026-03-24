import { readFile, writeFile } from "fs/promises";
import { resolve } from "path";
import { ToolDefinition } from "../../protocol/types.js";

export function createEditFileTool(sandboxDir: string): ToolDefinition {
  const resolvedSandbox = resolve(sandboxDir);

  return {
    name: "edit-file",
    description:
      "Replaces the first occurrence of old_text with new_text in a file (requires approval)",
    riskLevel: "approve",
    paramSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Relative path within sandbox" },
        old_text: { type: "string", description: "Text to find and replace" },
        new_text: { type: "string", description: "Replacement text" },
      },
      required: ["path", "old_text", "new_text"],
    },
    handler: async (params) => {
      const filePath = String(params.path);
      const oldText = String(params.old_text);
      const newText = String(params.new_text);
      const resolved = resolve(resolvedSandbox, filePath);

      if (!resolved.startsWith(resolvedSandbox)) {
        throw new Error("Path traversal detected: access denied");
      }

      const content = await readFile(resolved, "utf-8");
      if (!content.includes(oldText)) {
        throw new Error(`old_text not found in ${filePath}`);
      }

      const updated = content.replace(oldText, newText);
      await writeFile(resolved, updated, "utf-8");
      return { path: filePath, edited: true };
    },
  };
}
