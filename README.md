# SentinelForge — Autonomous Production Incident & Rollback Commander

Built for **Code Relay 5.0 (IIT Bhubaneswar)** · **Web2 Track: Agentic AI & Automation (TrueFoundry / TrueForge)**.

## What It Solves
On-call engineers lose 30–60 minutes at 2 AM correlating thousands of log lines, recent commits, metrics, and past runbooks before deciding whether to roll back or patch. **SentinelForge** automates the entire 6-step investigation, verifies the fix in an isolated sandbox, **pauses for compulsory Human Tool Approval** before any irreversible production mutation, and outputs a **<2-minute executive incident report**.

## TrueForge Capabilities Implemented (6 / 6)
1. **Tool Approval (Compulsory):** Hard pause (`AWAITING_APPROVAL`) before any irreversible action (`git_revert_and_rollout`, `patch_env_and_restart`, `enable_circuit_breaker`) with blast radius & rollback plan.
2. **Context Engineering:** Compacts 5,200+ raw log lines (`~360 KB`) into deduplicated error signatures (`~99%` reduction) before reasoning.
3. **Sub-Agents:** Parallel `LogForensics`, `CodeDiff`, and `MemoryRunbook` sub-agents.
4. **Memory:** Persists resolved incidents to `memory/incidents.json` so recurring incidents immediately boost confidence and surface prior human decisions.
5. **MCP Tools & Failure Recovery:** Simulates `metrics-mcp` `503` timeout and recovers automatically via `log-stream-mcp` fallback + backoff.
6. **Sandboxed Code Execution:** Runs `sandbox/verify_repro.js` in an isolated child process to verify reproduction and patch health before requesting approval.

## Quickstart (Zero Paid Keys Needed)
```bash
node server.js
# Open http://localhost:3456
```

Run automated verification:
```bash
npm test
```
