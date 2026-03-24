import { v4 as uuidv4 } from "uuid";
import type {
  RiskLevel,
  ApprovalRequest,
  ApprovalResponse,
  TokenUsage,
  HighRiskTokenPolicy,
} from "@smolclaw-auth/shared";

const DEFAULT_TIMEOUT_MS = 120_000;
const DEFAULT_SINGLE_USE_EXPIRY = 30;

export interface ApprovalResult {
  approved: boolean;
  tokenType: TokenUsage;
  durationSeconds: number;
}

export interface PendingApproval {
  id: string;
  tool: string;
  params: Record<string, unknown>;
  riskLevel: RiskLevel;
  toolDescription: string;
  timestamp: number;
  timeoutMs: number;
  highRiskTokenPolicy?: HighRiskTokenPolicy;
  resolve: (result: ApprovalResult) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class ApprovalManager {
  private pending = new Map<string, PendingApproval>();
  private onRequest?: (req: ApprovalRequest) => void;

  constructor(private timeoutMs: number = DEFAULT_TIMEOUT_MS) {}

  setRequestHandler(handler: (req: ApprovalRequest) => void): void {
    this.onRequest = handler;
  }

  /**
   * Creates a pending approval and returns a promise that resolves
   * when the human approves/denies, or auto-denies on timeout.
   */
  request(
    tool: string,
    params: Record<string, unknown>,
    riskLevel: RiskLevel,
    toolDescription: string,
    options?: { highRiskTokenPolicy?: HighRiskTokenPolicy }
  ): Promise<ApprovalResult> {
    return new Promise<ApprovalResult>((resolve) => {
      const id = uuidv4();
      const timestamp = Date.now();

      const timer = setTimeout(() => {
        this.pending.delete(id);
        console.log(`[approval] Timeout: ${id} (${tool})`);
        resolve({ approved: false, tokenType: "single-use", durationSeconds: DEFAULT_SINGLE_USE_EXPIRY });
      }, this.timeoutMs);

      const pending: PendingApproval = {
        id,
        tool,
        params,
        riskLevel,
        toolDescription,
        timestamp,
        timeoutMs: this.timeoutMs,
        highRiskTokenPolicy: options?.highRiskTokenPolicy,
        resolve,
        timer,
      };

      this.pending.set(id, pending);

      const approvalReq: ApprovalRequest = {
        type: "approval_request",
        id,
        tool,
        params,
        riskLevel,
        toolDescription,
        timestamp,
        timeoutMs: this.timeoutMs,
        highRiskTokenPolicy: options?.highRiskTokenPolicy,
      };

      console.log(`[approval] Pending: ${id} (${tool})`);
      this.onRequest?.(approvalReq);
    });
  }

  /**
   * Called when the human responds via the browser.
   */
  respond(response: ApprovalResponse): boolean {
    const pending = this.pending.get(response.id);
    if (!pending) return false;

    clearTimeout(pending.timer);
    this.pending.delete(response.id);

    const label = response.approved
      ? `Approved (${response.tokenType}, ${response.durationSeconds}s)`
      : "Denied";
    console.log(`[approval] ${label}: ${response.id} (${pending.tool})`);

    pending.resolve({
      approved: response.approved,
      tokenType: response.tokenType,
      durationSeconds: response.durationSeconds,
    });
    return true;
  }

  getPending(): PendingApproval[] {
    return Array.from(this.pending.values());
  }

  get size(): number {
    return this.pending.size;
  }
}
