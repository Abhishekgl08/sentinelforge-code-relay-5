---
name: incident-triage
description: Autonomous production incident triage, log compaction, sandboxed reproduction, and human-gated git rollback.
---

# Incident Triage Skill (TrueForge)

## Workflow
1. **Context Engineering:** Compact raw service logs (>5,000 lines) by deduplicating healthy `/health` noise and grouping repeating `ERROR` signatures.
2. **Parallel Sub-Agents:**
   - `LogForensics`: Extract primary error signature and blast radius.
   - `CodeDiff`: Run `git show HEAD` / `git diff` to identify suspect commits.
   - `MemoryRunbook`: Query `memory/incidents.json` for recurring patterns.
3. **Failure Recovery:** If `metrics-mcp` returns `503`, fall back to `log-stream-mcp` with backoff.
4. **Sandbox Check:** Execute `sandbox/verify_repro.js` in an isolated subprocess before proposing remediation.
5. **Compulsory Tool Approval:** Pause in `AWAITING_APPROVAL` before executing any irreversible action (`git revert`, `k8s patch`, `circuit breaker`).
6. **Report & Memory:** Verify `/health` returns `200 OK`, generate `<2-min` Markdown report, and persist outcome to Memory.
