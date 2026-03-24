import { ToolDefinition, RiskLevel } from "../protocol/types.js";
import { createEchoTool } from "./handlers/echo.js";
import { createFileReadTool } from "./handlers/file-read.js";
import { createFileWriteTool } from "./handlers/file-write.js";
import { createEditFileTool } from "./handlers/edit-file.js";
import { createListDirTool } from "./handlers/list-dir.js";
import { createShellExecTool } from "./handlers/shell-exec.js";
import { createHttpFetchTool } from "./handlers/http-fetch.js";
import { createWebSearchTool } from "./handlers/web-search.js";
import { createRunCodeTool } from "./handlers/run-code.js";

export interface RegistryOptions {
  braveApiKey?: string;
}

export class ToolRegistry {
  private tools = new Map<string, ToolDefinition>();

  register(tool: ToolDefinition): void {
    this.tools.set(tool.name, tool);
  }

  get(name: string): ToolDefinition | undefined {
    return this.tools.get(name);
  }

  getRiskLevel(name: string): RiskLevel | undefined {
    return this.tools.get(name)?.riskLevel;
  }

  list(): ToolDefinition[] {
    return Array.from(this.tools.values());
  }

  async execute(
    name: string,
    params: Record<string, unknown>
  ): Promise<unknown> {
    const tool = this.tools.get(name);
    if (!tool) {
      throw new Error(`Unknown tool: ${name}`);
    }
    return tool.handler(params);
  }
}

export function createSmolClawRegistry(
  sandboxDir: string,
  options?: RegistryOptions
): ToolRegistry {
  const registry = new ToolRegistry();
  registry.register(createEchoTool());
  registry.register(createFileReadTool(sandboxDir));
  registry.register(createFileWriteTool(sandboxDir));
  registry.register(createEditFileTool(sandboxDir));
  registry.register(createListDirTool(sandboxDir));
  registry.register(createShellExecTool(sandboxDir));
  registry.register(createHttpFetchTool());
  registry.register(createWebSearchTool({ apiKey: options?.braveApiKey }));
  registry.register(createRunCodeTool(sandboxDir));
  return registry;
}
