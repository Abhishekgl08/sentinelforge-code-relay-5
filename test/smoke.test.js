import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureSyntheticLogs } from '../data/incidents.js';
import { TrueForgeOrchestrator } from '../agent/trueforge_orchestrator.js';
import { LiveTargetManager } from '../agent/live_target_manager.js';

const baseDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
ensureSyntheticLogs(baseDir);

const liveTarget = new LiveTargetManager(baseDir, 3458);
try {
  // 1. Initialize real git repo + buggy live microservice
  const beforeState = await liveTarget.initBuggyRepo();
  assert.equal(beforeState.health.httpStatus, 503, 'Buggy live target must initially return HTTP 503');

  const orch = new TrueForgeOrchestrator(baseDir, liveTarget);
  orch.resetMemory();
  assert.ok(orch.groq.hasKeys(), 'Groq API keys must be loaded from .env');

  // 2. Run INC-LIVE with failure simulation enabled
  const run = await orch.startRun({ incidentId: 'INC-LIVE', simulateFailure: true });
  for (let i = 0; i < 120; i++) {
    if (run.status === 'AWAITING_APPROVAL' || run.status === 'FAILED') break;
    await new Promise((r) => setTimeout(r, 200));
  }

  assert.equal(run.status, 'AWAITING_APPROVAL', 'Run must pause at compulsory Human Approval Gate');
  assert.equal(run.capabilitiesUsed.length, 6, 'Must execute all 6 TrueForge capabilities');
  assert.ok(run.timeline.some((t) => t.stage === 'FAILURE_RECOVERY'), 'Must log 503 MCP failure recovery');
  assert.equal(run.llmAnalysis.provider, 'groq', 'Must execute real Groq LLM call');
  assert.ok(run.llmAnalysis.diagnosis.length > 20, 'Groq diagnosis must be non-empty');
  assert.ok(run.sandboxResult.patchVerified, 'Sandbox verification must pass');
  assert.ok(Number(run.contextStats.reductionPct) > 90, 'Context compaction must reduce log size >90%');

  // 3. Approve irreversible git revert + restart
  const completed = await orch.resolveApproval(run.runId, { approved: true, reviewer: 'E2E Test SRE' });
  assert.equal(completed.status, 'COMPLETED');

  // 4. Verify real target service flipped 503 -> 200 OK
  const afterHealth = await liveTarget.checkHealth();
  assert.equal(afterHealth.httpStatus, 200, 'Live target /health must return 200 OK after git revert');

  const mem = orch.readMemory();
  assert.equal(mem.history.length, 1);
  assert.equal(mem.history[0].incidentId, 'INC-LIVE');

  console.log('ALL FULL-FLEDGED E2E TESTS PASSED:', {
    runId: run.runId,
    groqModel: run.llmAnalysis.model,
    groqKeyUsed: `${run.llmAnalysis.keyIndexUsed}/${run.llmAnalysis.totalKeysInPool}`,
    compactionPct: `${run.contextStats.reductionPct}%`,
    beforeHttp: beforeState.health.httpStatus,
    afterHttp: afterHealth.httpStatus,
    capabilities: run.capabilitiesUsed.length
  });
} finally {
  liveTarget.stopService();
}
