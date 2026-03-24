// --- WebSocket Connection ---
const wsUrl = `ws://${location.host}/ws`;
let ws = null;
let reconnectTimer = null;
let currentPolicy = {
  enforceMcpOnly: true,
  highRiskTokenPolicy: "single-use-only",
  denyBehavior: "hard-stop",
  approvalAcceptanceMode: "inject-and-return",
};

function connect() {
  ws = new WebSocket(wsUrl);

  ws.onopen = () => {
    setStatus(true);
    addSystemMessage("Connected to server");
  };

  ws.onclose = () => {
    setStatus(false);
    scheduleReconnect();
  };

  ws.onerror = () => {
    ws.close();
  };

  ws.onmessage = (event) => {
    const msg = JSON.parse(event.data);
    handleMessage(msg);
  };
}

function scheduleReconnect() {
  if (reconnectTimer) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connect();
  }, 3000);
}

function setStatus(connected) {
  const el = document.getElementById("status");
  el.textContent = connected ? "Connected" : "Disconnected";
  el.className = "status " + (connected ? "connected" : "disconnected");
}

// --- Chat Elements ---
const messagesEl = document.getElementById("messages");
const chatForm = document.getElementById("chat-form");
const chatInput = document.getElementById("chat-input");

// --- Activity Status ---
const activityEl = document.getElementById("activity-status");
const activityTextEl = activityEl.querySelector(".activity-text");
const activitySpinnerEl = activityEl.querySelector(".activity-spinner");
let activityClearTimer = null;

function showActivity(text, spinning = true) {
  if (activityClearTimer) { clearTimeout(activityClearTimer); activityClearTimer = null; }
  activityTextEl.textContent = text;
  activitySpinnerEl.style.display = spinning ? "" : "none";
  activityEl.className = "activity-status visible";
  messagesEl.scrollTop = messagesEl.scrollHeight;
}

function showActivityBrief(text, className, durationMs = 2000) {
  if (activityClearTimer) { clearTimeout(activityClearTimer); activityClearTimer = null; }
  activityTextEl.textContent = text;
  activitySpinnerEl.style.display = "none";
  activityEl.className = `activity-status visible ${className}`;
  activityClearTimer = setTimeout(hideActivity, durationMs);
}

function hideActivity() {
  if (activityClearTimer) { clearTimeout(activityClearTimer); activityClearTimer = null; }
  activityEl.className = "activity-status";
}

function handleActivityEvent(msg) {
  const actType = msg.activityType; // "llm" or "tool"
  const phase = msg.phase;

  if (actType === "llm" || msg.model) {
    if (phase === "start") {
      showActivity("Thinking...");
    } else if (phase === "end") {
      const tokens = msg.total_tokens;
      const dur = msg.duration_ms ? (msg.duration_ms / 1000).toFixed(1) : null;
      const detail = tokens ? `${tokens} tokens${dur ? ` (${dur}s)` : ""}` : "";
      showActivityBrief(`Thought: ${detail}`, "completed", 2000);
    }
  } else if (actType === "tool" || msg.name) {
    if (phase === "start") {
      showActivity(`Running ${msg.name || "tool"}...`);
    } else if (phase === "end") {
      const ok = msg.ok !== false;
      const label = ok ? "completed" : "failed";
      showActivityBrief(`${msg.name || "tool"} ${label}`, ok ? "completed" : "failed", 2000);
    }
  }
}

// --- Streaming ---
let streamingBubble = null; // current streaming message element
let streamDebugLine = null; // collated debug line for streaming chunks

function handleStreamChunk(content) {
  hideActivity();
  if (!streamingBubble) {
    streamingBubble = document.createElement("div");
    streamingBubble.className = "message agent streaming";
    messagesEl.appendChild(streamingBubble);
  }
  streamingBubble.textContent += content;
  messagesEl.scrollTop = messagesEl.scrollHeight;

  // Collate in debug stream
  if (!streamDebugLine) {
    streamDebugLine = addDebugEventReturning({
      timestamp: Date.now(),
      direction: "in",
      kind: "stream",
    });
  }
  const detailsEl = streamDebugLine.querySelector(".debug-details");
  if (detailsEl) {
    detailsEl.textContent += content;
  }
}

function finalizeStream() {
  if (streamingBubble) {
    streamingBubble.classList.remove("streaming");
    streamingBubble = null;
  }
  if (streamDebugLine) {
    // Truncate the debug line to a reasonable length
    const detailsEl = streamDebugLine.querySelector(".debug-details");
    if (detailsEl && detailsEl.textContent.length > 200) {
      detailsEl.textContent = detailsEl.textContent.slice(0, 200) + "...";
    }
    streamDebugLine = null;
  }
}

// --- Message Handling ---
function handleMessage(msg) {
  switch (msg.type) {
    case "stream_chunk":
      handleStreamChunk(msg.content);
      break;
    case "chat_message":
      if (msg.role === "agent" && streamingBubble) {
        // Final message replaces streamed content
        streamingBubble.textContent = msg.content;
        finalizeStream();
      } else {
        finalizeStream();
        addChatMessage(msg.role, msg.content);
      }
      hideActivity();
      break;
    case "approval_request":
      addApprovalCard(msg);
      showActivity("Waiting for approval...");
      break;
    case "tool_execution_result":
      updateApprovalCard(msg);
      break;
    case "debug_event":
      addDebugEvent(msg);
      if (msg.kind === "run.start") showActivity("Starting...");
      if (msg.kind === "run.end") { finalizeStream(); hideActivity(); streamDebugLine = null; }
      break;
    case "agent_activity":
      handleActivityEvent(msg);
      addDebugEvent({
        timestamp: msg.timestamp,
        direction: "in",
        kind: `${msg.activityType}:${msg.phase}`,
        details: msg.name || msg.model || "",
      });
      break;
    case "usage_summary":
      hideActivity();
      addDebugEvent({
        timestamp: msg.timestamp,
        direction: "local",
        kind: "usage",
        details: `${msg.usage?.totals?.total_tokens ?? 0} tokens, ${msg.usage?.totals?.llm_calls ?? 0} calls`,
      });
      break;
  }
}

// --- Chat ---

chatForm.addEventListener("submit", (e) => {
  e.preventDefault();
  const content = chatInput.value.trim();
  if (!content || !ws || ws.readyState !== WebSocket.OPEN) return;

  ws.send(JSON.stringify({ type: "chat_message", content }));
  chatInput.value = "";
});

function addChatMessage(role, content) {
  const last = messagesEl.lastElementChild;
  if (
    role === "agent" &&
    last &&
    last.classList.contains("message") &&
    last.classList.contains("agent")
  ) {
    const previous = last.textContent ?? "";
    if (content.startsWith(previous) || previous.startsWith(content)) {
      last.textContent = content;
      messagesEl.scrollTop = messagesEl.scrollHeight;
      return;
    }
  }

  const div = document.createElement("div");
  div.className = `message ${role}`;
  div.textContent = content;
  messagesEl.appendChild(div);
  messagesEl.scrollTop = messagesEl.scrollHeight;
}

function addSystemMessage(content) {
  addChatMessage("system", content);
}

// --- Debug Stream ---
const debugEl = document.getElementById("debug-stream");
const MAX_DEBUG_LINES = 250;

function addDebugEvent(evt) {
  if (!debugEl) return;

  const empty = debugEl.querySelector(".empty-state");
  if (empty) empty.remove();

  const div = document.createElement("div");
  div.className = `debug-line ${evt.direction || "local"}`;

  const ts = document.createElement("span");
  ts.className = "ts";
  ts.textContent = new Date(evt.timestamp || Date.now()).toLocaleTimeString();

  const dir = document.createElement("span");
  dir.className = "dir";
  dir.textContent = `[${evt.direction || "local"}]`;

  const kind = document.createElement("span");
  kind.className = "kind";
  kind.textContent = evt.kind || "event";

  const details = document.createElement("span");
  details.className = "debug-details";
  details.textContent = evt.details ? ` ${evt.details}` : "";

  div.appendChild(ts);
  div.appendChild(dir);
  div.appendChild(kind);
  div.appendChild(details);

  debugEl.prepend(div);

  while (debugEl.children.length > MAX_DEBUG_LINES) {
    debugEl.removeChild(debugEl.lastElementChild);
  }
}

/** Like addDebugEvent but returns the DOM element for later updates. */
function addDebugEventReturning(evt) {
  addDebugEvent(evt);
  return debugEl.firstElementChild;
}

// --- Approval Cards ---
const approvalsEl = document.getElementById("approvals");
const activeApprovals = new Map();

// --- Policy Settings ---
const policyEnforceMcpEl = document.getElementById("policy-enforce-mcp");
const policyTokenPolicyEl = document.getElementById("policy-token-policy");
const policyDenyBehaviorEl = document.getElementById("policy-deny-behavior");
const policyAcceptanceModeEl = document.getElementById("policy-acceptance-mode");
const policySaveEl = document.getElementById("policy-save");

async function loadPolicy() {
  const res = await fetch("/api/policy");
  if (!res.ok) throw new Error(`Policy load failed: ${res.status}`);
  currentPolicy = await res.json();
  policyEnforceMcpEl.checked = !!currentPolicy.enforceMcpOnly;
  policyTokenPolicyEl.value = currentPolicy.highRiskTokenPolicy;
  policyDenyBehaviorEl.value = currentPolicy.denyBehavior;
  policyAcceptanceModeEl.value = currentPolicy.approvalAcceptanceMode;
}

async function savePolicy() {
  const payload = {
    enforceMcpOnly: policyEnforceMcpEl.checked,
    highRiskTokenPolicy: policyTokenPolicyEl.value,
    denyBehavior: policyDenyBehaviorEl.value,
    approvalAcceptanceMode: policyAcceptanceModeEl.value,
  };
  const res = await fetch("/api/policy", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    addSystemMessage(`Policy save failed (${res.status})`);
    return;
  }
  currentPolicy = await res.json();
  addSystemMessage("Policy updated");
}

policySaveEl.addEventListener("click", () => {
  savePolicy().catch((err) => addSystemMessage(String(err)));
});

function addApprovalCard(req) {
  const empty = approvalsEl.querySelector(".empty-state");
  if (empty) empty.remove();

  const card = document.createElement("div");
  card.className = "approval-card";
  card.id = `approval-${req.id}`;

  const scopeSection = document.createElement("div");
  scopeSection.className = "card-scope";

  const scopeLabel = document.createElement("div");
  scopeLabel.className = "scope-label";
  scopeLabel.textContent = "REQUESTED SCOPE";

  const header = document.createElement("div");
  header.className = "card-header";

  const toolName = document.createElement("span");
  toolName.className = "tool-name";
  toolName.textContent = req.tool;

  const badge = document.createElement("span");
  badge.className = `risk-badge ${req.riskLevel}`;
  badge.textContent = req.riskLevel;

  header.appendChild(toolName);
  header.appendChild(badge);

  const toolDesc = document.createElement("div");
  toolDesc.className = "tool-description";
  toolDesc.textContent = req.toolDescription;

  scopeSection.appendChild(scopeLabel);
  scopeSection.appendChild(header);
  scopeSection.appendChild(toolDesc);

  const commandSection = document.createElement("div");
  commandSection.className = "card-command";

  const commandLabel = document.createElement("div");
  commandLabel.className = "command-label";
  commandLabel.textContent = "EXACT COMMAND";

  const commandCode = document.createElement("div");
  commandCode.className = "command-code";
  commandCode.textContent = `${req.tool}(${JSON.stringify(req.params, null, 2)})`;

  commandSection.appendChild(commandLabel);
  commandSection.appendChild(commandCode);

  const params = document.createElement("div");
  params.className = "card-params";

  for (const [key, value] of Object.entries(req.params)) {
    const row = document.createElement("div");
    row.className = "param-row";

    const keyEl = document.createElement("span");
    keyEl.className = "param-key";
    keyEl.textContent = key + ":";

    const valueEl = document.createElement("span");
    valueEl.className = "param-value";
    const valueStr = typeof value === "string" ? value : JSON.stringify(value);

    if (valueStr.length > 80) {
      valueEl.textContent = valueStr.slice(0, 80) + "...";
      valueEl.classList.add("truncated");
      valueEl.dataset.full = valueStr;
      valueEl.addEventListener("click", () => {
        if (valueEl.classList.contains("truncated")) {
          valueEl.textContent = valueEl.dataset.full;
          valueEl.classList.remove("truncated");
          valueEl.classList.add("expanded");
        } else {
          valueEl.textContent = valueStr.slice(0, 80) + "...";
          valueEl.classList.remove("expanded");
          valueEl.classList.add("truncated");
        }
      });
    } else {
      valueEl.textContent = valueStr;
    }

    row.appendChild(keyEl);
    row.appendChild(valueEl);
    params.appendChild(row);
  }

  const scopesSection = document.createElement("div");
  scopesSection.className = "card-jwt-scopes";

  const scopesLabel2 = document.createElement("div");
  scopesLabel2.className = "scope-label";
  scopesLabel2.textContent = "JWT TOKEN SCOPES";

  const scopesList = document.createElement("div");
  scopesList.className = "jwt-scopes-list";

  const policyTokenMode = req.highRiskTokenPolicy || currentPolicy.highRiskTokenPolicy;
  let selectedType = "single-use";

  const durations = [
    { label: "30s", value: 30 },
    { label: "1 min", value: 60 },
    { label: "5 min", value: 300 },
    { label: "15 min", value: 900 },
    { label: "1 hour", value: 3600 },
  ];

  const durationSelect = document.createElement("select");
  durationSelect.className = "duration-select";
  for (const d of durations) {
    const opt = document.createElement("option");
    opt.value = d.value;
    opt.textContent = d.label;
    if (d.value === 300) opt.selected = true;
    durationSelect.appendChild(opt);
  }

  function updateScopesPreview() {
    scopesList.innerHTML = "";
    const rows = [
      { label: "tool", value: req.tool },
      { label: "usage", value: selectedType },
      { label: "aud", value: "tool-gateway" },
      { label: "iss", value: "client" },
    ];
    if (selectedType === "single-use") {
      rows.push({ label: "params_hash", value: "sha256 of exact params (bound)" });
      rows.push({ label: "nonce", value: "single-use (replay-protected)" });
      rows.push({ label: "exp", value: "30s from issue" });
    } else {
      const dur = parseInt(durationSelect.value, 10);
      const durLabel = durations.find(d => d.value === dur)?.label ?? dur + "s";
      rows.push({ label: "params_hash", value: "none (any params allowed)" });
      rows.push({ label: "nonce", value: "not enforced (reusable)" });
      rows.push({ label: "exp", value: durLabel + " from issue" });
    }
    for (const row of rows) {
      const el = document.createElement("div");
      el.className = "jwt-scope-row";
      const k = document.createElement("span");
      k.className = "jwt-scope-key";
      k.textContent = row.label;
      const v = document.createElement("span");
      v.className = "jwt-scope-value";
      v.textContent = row.value;
      el.appendChild(k);
      el.appendChild(v);
      scopesList.appendChild(el);
    }
  }

  scopesSection.appendChild(scopesLabel2);
  scopesSection.appendChild(scopesList);

  const tokenSection = document.createElement("div");
  tokenSection.className = "card-token-options";

  const tokenLabel = document.createElement("div");
  tokenLabel.className = "token-label";
  tokenLabel.textContent = "TOKEN TYPE";

  const tokenToggle = document.createElement("div");
  tokenToggle.className = "token-toggle";

  const singleBtn = document.createElement("button");
  singleBtn.className = "token-btn active";
  singleBtn.textContent = "Single-use";

  const reusableBtn = document.createElement("button");
  reusableBtn.className = "token-btn";
  reusableBtn.textContent = "Reusable";

  const durationRow = document.createElement("div");
  durationRow.className = "duration-row";
  durationRow.style.display = "none";

  singleBtn.addEventListener("click", () => {
    if (policyTokenMode === "single-use-only") return;
    selectedType = "single-use";
    singleBtn.classList.add("active");
    reusableBtn.classList.remove("active");
    durationRow.style.display = "none";
    updateScopesPreview();
  });

  reusableBtn.addEventListener("click", () => {
    if (policyTokenMode === "single-use-only") return;
    selectedType = "reusable";
    reusableBtn.classList.add("active");
    singleBtn.classList.remove("active");
    durationRow.style.display = "flex";
    updateScopesPreview();
  });

  tokenToggle.appendChild(singleBtn);
  tokenToggle.appendChild(reusableBtn);

  if (policyTokenMode === "single-use-only") {
    reusableBtn.disabled = true;
    reusableBtn.title = "Disabled by policy";
  }

  const durationLabel = document.createElement("span");
  durationLabel.textContent = "Duration:";

  durationSelect.addEventListener("change", updateScopesPreview);

  durationRow.appendChild(durationLabel);
  durationRow.appendChild(durationSelect);

  tokenSection.appendChild(tokenLabel);
  tokenSection.appendChild(tokenToggle);
  tokenSection.appendChild(durationRow);

  updateScopesPreview();

  const actions = document.createElement("div");
  actions.className = "card-actions";

  const approveBtn = document.createElement("button");
  approveBtn.className = "btn-approve";
  approveBtn.textContent = "Approve";
  approveBtn.addEventListener("click", () => {
    const typeToSend = policyTokenMode === "single-use-only" ? "single-use" : selectedType;
    const duration = typeToSend === "reusable" ? parseInt(durationSelect.value, 10) : 30;
    respondApproval(req.id, true, typeToSend, duration);
  });

  const denyBtn = document.createElement("button");
  denyBtn.className = "btn-deny";
  denyBtn.textContent = "Deny";
  denyBtn.addEventListener("click", () => {
    respondApproval(req.id, false, "single-use", 30);
  });

  actions.appendChild(approveBtn);
  actions.appendChild(denyBtn);

  const countdown = document.createElement("div");
  countdown.className = "countdown";

  card.appendChild(scopeSection);
  card.appendChild(commandSection);
  card.appendChild(params);
  card.appendChild(scopesSection);
  card.appendChild(tokenSection);
  card.appendChild(actions);
  card.appendChild(countdown);

  approvalsEl.prepend(card);

  const deadline = req.timestamp + req.timeoutMs;
  const timerId = setInterval(() => {
    const remaining = Math.max(0, deadline - Date.now());
    const secs = Math.ceil(remaining / 1000);
    countdown.textContent = `Auto-deny in ${secs}s`;
    if (remaining <= 0) {
      clearInterval(timerId);
      card.classList.add("resolved");
      countdown.textContent = "Timed out";
      removeActions(card);
    }
  }, 1000);

  activeApprovals.set(req.id, { card, timerId });
  addSystemMessage(`Token request: ${req.tool} [${req.riskLevel}] — waiting for approval`);
}

function respondApproval(id, approved, tokenType, durationSeconds) {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;

  ws.send(JSON.stringify({
    type: "approval_response",
    id,
    approved,
    tokenType,
    durationSeconds,
  }));

  const entry = activeApprovals.get(id);
  if (entry) {
    clearInterval(entry.timerId);
    entry.card.classList.add("resolved");
    removeActions(entry.card);
    const cd = entry.card.querySelector(".countdown");
    if (cd) {
      if (approved) {
        cd.textContent = `Approved (${tokenType}, ${durationSeconds}s)`;
        cd.style.color = "#3fb950";
      } else {
        cd.textContent = "Denied";
        cd.style.color = "#f85149";
      }
    }
  }
}

function updateApprovalCard(result) {
  const entry = activeApprovals.get(result.approvalId);
  if (!entry) return;

  const resultEl = document.createElement("div");
  resultEl.className = `card-result ${result.success ? "success" : "error"}`;
  resultEl.textContent = result.success
    ? `Result: ${JSON.stringify(result.result).slice(0, 200)}`
    : `Error: ${result.error}`;

  entry.card.appendChild(resultEl);
}

function removeActions(card) {
  for (const sel of [".card-actions", ".card-token-options"]) {
    const el = card.querySelector(sel);
    if (el) el.remove();
  }
}

// --- Init ---
loadPolicy().catch((err) => addSystemMessage(`Policy unavailable: ${err.message}`));
connect();
