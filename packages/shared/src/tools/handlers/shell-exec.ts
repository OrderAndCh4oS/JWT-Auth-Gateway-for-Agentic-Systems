import { exec } from "child_process";
import { resolve } from "path";
import { ToolDefinition } from "../../protocol/types.js";

export interface ShellExecOptions {
  /** Default timeout in ms (default 30000, max 120000) */
  defaultTimeoutMs?: number;
  /** Max buffer size in bytes (default 1MB) */
  maxBuffer?: number;
}

export function createShellExecTool(
  sandboxDir: string,
  options?: ShellExecOptions
): ToolDefinition {
  const resolvedSandbox = resolve(sandboxDir);
  const defaultTimeout = Math.min(options?.defaultTimeoutMs ?? 30_000, 120_000);
  const maxBuffer = options?.maxBuffer ?? 1_048_576;

  return {
    name: "shell-exec",
    description:
      "Executes a shell command in the sandboxed directory (requires approval)",
    riskLevel: "approve",
    paramSchema: {
      type: "object",
      properties: {
        command: { type: "string", description: "Shell command to execute" },
        timeout_ms: {
          type: "number",
          description: "Timeout in milliseconds (default 30000, max 120000)",
        },
      },
      required: ["command"],
    },
    handler: async (params) => {
      const command = String(params.command);
      const timeoutMs = Math.min(
        Number(params.timeout_ms) || defaultTimeout,
        120_000
      );

      return new Promise<unknown>((res) => {
        const child = exec(
          command,
          {
            cwd: resolvedSandbox,
            timeout: timeoutMs,
            maxBuffer,
            env: { ...process.env, HOME: resolvedSandbox },
          },
          (error, stdout, stderr) => {
            const timedOut = error?.killed === true;
            const exitCode = timedOut
              ? null
              : error
                ? (error as NodeJS.ErrnoException & { code?: number }).code ??
                  error.code ??
                  1
                : 0;

            res({
              command,
              exit_code: exitCode,
              stdout: stdout ?? "",
              stderr: stderr ?? "",
              timed_out: timedOut,
              cwd: resolvedSandbox,
            });
          }
        );

        // Safety: ensure we always resolve even if child is null
        if (!child) {
          res({
            command,
            exit_code: 1,
            stdout: "",
            stderr: "Failed to spawn process",
            timed_out: false,
            cwd: resolvedSandbox,
          });
        }
      });
    },
  };
}
