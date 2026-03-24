import { exec } from "child_process";
import { writeFile, readdir, readFile, mkdtemp, rm } from "fs/promises";
import { join } from "path";
import { tmpdir } from "os";
import { ToolDefinition } from "../../protocol/types.js";

export interface RunCodeOptions {
  /** Default timeout in ms (default 30000, max 120000) */
  defaultTimeoutMs?: number;
  /** Max memory for container (default "256m") */
  maxMemory?: string;
  /** Max CPUs for container (default "1") */
  maxCpus?: string;
  /** Allow network access (default false) */
  networkAccess?: boolean;
}

const RUNTIME_IMAGES: Record<string, { image: string; command: string; ext: string }> = {
  python: { image: "smolclaw-runtime-python", command: "python", ext: "py" },
  node: { image: "smolclaw-runtime-node", command: "node", ext: "js" },
};

/**
 * Sandboxed code execution tool.
 *
 * Runs agent-generated code in an ephemeral Docker container with:
 * - Memory and CPU limits
 * - No network by default (or routed through gateway proxy)
 * - Read-only sandbox access at /data
 * - Writable output directory at /output
 * - Enforced timeout with container kill
 *
 * The interface is designed so Firecracker microVMs can replace Docker
 * without changing the tool contract.
 */
export function createRunCodeTool(
  sandboxDir: string,
  options?: RunCodeOptions
): ToolDefinition {
  const defaultTimeout = Math.min(options?.defaultTimeoutMs ?? 30_000, 120_000);
  const maxMemory = options?.maxMemory ?? "256m";
  const maxCpus = options?.maxCpus ?? "1";
  const networkAccess = options?.networkAccess ?? false;

  return {
    name: "run-code",
    description:
      "Executes code in a sandboxed Docker container (requires approval). " +
      "Supports Python and Node.js. The container has no network access by default, " +
      "limited memory/CPU, and is destroyed after execution. " +
      "Read sandbox files via /data, write output to /output.",
    riskLevel: "approve",
    paramSchema: {
      type: "object",
      properties: {
        language: {
          type: "string",
          description: "Runtime language: 'python' or 'node'",
          enum: ["python", "node"],
        },
        code: {
          type: "string",
          description: "The code to execute",
        },
        timeout_ms: {
          type: "number",
          description: `Timeout in milliseconds (default ${defaultTimeout}, max 120000)`,
        },
      },
      required: ["language", "code"],
    },
    handler: async (params) => {
      const language = String(params.language);
      const code = String(params.code);
      const timeoutMs = Math.min(
        Number(params.timeout_ms) || defaultTimeout,
        120_000
      );

      const runtime = RUNTIME_IMAGES[language];
      if (!runtime) {
        throw new Error(
          `Unsupported language: ${language}. Supported: ${Object.keys(RUNTIME_IMAGES).join(", ")}`
        );
      }

      // Create temp directories for code and output
      const tmpDir = await mkdtemp(join(tmpdir(), "smolclaw-code-"));
      const outputDir = join(tmpDir, "output");
      const codeFile = join(tmpDir, `script.${runtime.ext}`);

      try {
        await writeFile(codeFile, code, "utf-8");
        await exec_promise(`mkdir -p ${outputDir}`);

        // Build docker run command
        const dockerArgs = [
          "docker", "run", "--rm",
          "--memory", maxMemory,
          "--cpus", maxCpus,
          "--network", networkAccess ? "bridge" : "none",
          "--read-only",
          "--tmpfs", "/tmp:rw,noexec,nosuid,size=64m",
          "-v", `${codeFile}:/home/runner/script.${runtime.ext}:ro`,
          "-v", `${sandboxDir}:/data:ro`,
          "-v", `${outputDir}:/output`,
          "--workdir", "/home/runner",
          runtime.image,
          runtime.command, `script.${runtime.ext}`,
        ];

        const command = dockerArgs.map(a => a.includes(" ") ? `"${a}"` : a).join(" ");

        const result = await execWithTimeout(command, timeoutMs);

        // Collect output files
        let outputFiles: string[] = [];
        try {
          const entries = await readdir(outputDir);
          outputFiles = entries.sort();
        } catch {
          // No output files
        }

        return {
          language,
          exit_code: result.exitCode,
          stdout: result.stdout,
          stderr: result.stderr,
          timed_out: result.timedOut,
          output_files: outputFiles,
        };
      } finally {
        // Cleanup temp directory
        await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
      }
    },
  };
}

function exec_promise(command: string): Promise<void> {
  return new Promise((resolve, reject) => {
    exec(command, (err) => {
      if (err) reject(err);
      else resolve();
    });
  });
}

interface ExecResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  timedOut: boolean;
}

function execWithTimeout(command: string, timeoutMs: number): Promise<ExecResult> {
  return new Promise((resolve) => {
    const child = exec(
      command,
      {
        timeout: timeoutMs,
        maxBuffer: 2 * 1024 * 1024, // 2MB
        env: { ...process.env },
      },
      (error, stdout, stderr) => {
        const timedOut = error?.killed === true;
        const exitCode = timedOut
          ? null
          : error
            ? (error as any).code ?? 1
            : 0;

        resolve({
          stdout: stdout ?? "",
          stderr: stderr ?? "",
          exitCode,
          timedOut,
        });
      }
    );

    if (!child) {
      resolve({
        stdout: "",
        stderr: "Failed to spawn docker process",
        exitCode: 1,
        timedOut: false,
      });
    }
  });
}
