import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { INCIDENTS, ensureSyntheticLogs } from './data/incidents.js';
import { TrueForgeOrchestrator, LIVE_INCIDENT_META } from './agent/trueforge_orchestrator.js';
import { LiveTargetManager } from './agent/live_target_manager.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 3456;

ensureSyntheticLogs(__dirname);
const liveTarget = new LiveTargetManager(__dirname, 3457);
await liveTarget.initBuggyRepo();

const orchestrator = new TrueForgeOrchestrator(__dirname, liveTarget);

function sendJson(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

function parseBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch (e) {
        reject(e);
      }
    });
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);

  try {
    if (req.method === 'GET' && url.pathname === '/') {
      const html = fs.readFileSync(path.join(__dirname, 'public', 'index.html'), 'utf8');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(html);
    }

    if (req.method === 'GET' && url.pathname === '/api/incidents') {
      const liveState = await liveTarget.getRepoState();
      return sendJson(res, 200, {
        incidents: [LIVE_INCIDENT_META, ...Object.values(INCIDENTS)],
        liveState,
        memory: orchestrator.readMemory()
      });
    }

    if (req.method === 'POST' && url.pathname === '/api/live/reset') {
      const liveState = await liveTarget.initBuggyRepo();
      return sendJson(res, 200, { ok: true, liveState });
    }

    if (req.method === 'POST' && url.pathname === '/api/runs') {
      const body = await parseBody(req);
      const run = await orchestrator.startRun({
        incidentId: body.incidentId || 'INC-LIVE',
        simulateFailure: Boolean(body.simulateFailure)
      });
      return sendJson(res, 201, run);
    }

    if (req.method === 'GET' && url.pathname.startsWith('/api/runs/')) {
      const runId = url.pathname.split('/')[3];
      const run = orchestrator.getRun(runId);
      if (!run) return sendJson(res, 404, { error: 'Run not found' });
      return sendJson(res, 200, run);
    }

    if (req.method === 'POST' && url.pathname.match(/^\/api\/runs\/[^/]+\/approve$/)) {
      const runId = url.pathname.split('/')[3];
      const body = await parseBody(req);
      const run = await orchestrator.resolveApproval(runId, body);
      const liveState = await liveTarget.getRepoState();
      return sendJson(res, 200, { ...run, liveState });
    }

    if (req.method === 'POST' && url.pathname === '/api/memory/reset') {
      return sendJson(res, 200, orchestrator.resetMemory());
    }

    sendJson(res, 404, { error: 'Not found' });
  } catch (err) {
    sendJson(res, 500, { error: err.message });
  }
});

process.on('SIGINT', () => { liveTarget.stopService(); process.exit(0); });
process.on('SIGTERM', () => { liveTarget.stopService(); process.exit(0); });

server.listen(PORT, () => {
  console.log(`SentinelForge Incident Commander running at http://localhost:${PORT}`);
  console.log(`Live Target Service running at http://localhost:3457 (Groq keys loaded: ${orchestrator.groq.keys.length})`);
});
