import fs from 'node:fs';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const CLEAN_APP_CODE = `import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LOG_FILE = path.join(__dirname, 'service.log');
const PORT = process.env.TARGET_PORT || 3457;

function log(level, msg) {
  fs.appendFileSync(LOG_FILE, \`\${new Date().toISOString()} \${level} [checkout-live] \${msg}\\n\`);
}

let activeConnections = 2;
const MAX_POOL = 50;

const server = http.createServer((req, res) => {
  if (req.url === '/health') {
    log('INFO', 'GET /health status=200 active_pool=' + activeConnections + '/' + MAX_POOL);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ status: 'ok', version: 'v1.0.0-clean', activeConnections, maxPool: MAX_POOL }));
  }
  if (req.url === '/api/checkout') {
    activeConnections = Math.min(activeConnections + 1, 8);
    try {
      log('INFO', 'POST /api/checkout status=200 duration_ms=14');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: true, orderId: 'ord_' + Date.now() }));
    } finally {
      activeConnections = Math.max(2, activeConnections - 1);
    }
  }
  res.writeHead(404);
  res.end('Not found');
});

server.listen(PORT, () => {
  log('INFO', 'checkout-live v1.0.0 listening on port ' + PORT);
});
`;

const BUGGY_APP_CODE = `import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LOG_FILE = path.join(__dirname, 'service.log');
const PORT = process.env.TARGET_PORT || 3457;

function log(level, msg) {
  fs.appendFileSync(LOG_FILE, \`\${new Date().toISOString()} \${level} [checkout-live] \${msg}\\n\`);
}

let activeConnections = 50;
const MAX_POOL = 50;

const server = http.createServer((req, res) => {
  if (req.url === '/health') {
    log('WARN', 'GET /health degraded status=503 active_pool=' + activeConnections + '/' + MAX_POOL);
    res.writeHead(503, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ status: 'degraded', error: 'DBPoolExhausted', activeConnections, maxPool: MAX_POOL }));
  }
  if (req.url === '/api/checkout') {
    log('ERROR', 'TimeoutError: PG Pool exhausted (active=50/50, waiting=142) at checkoutPool.js:24');
    res.writeHead(500, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ error: 'TimeoutError: PG Pool exhausted (active=50/50)' }));
  }
  res.writeHead(404);
  res.end('Not found');
});

server.listen(PORT, () => {
  log('WARN', 'checkout-live v1.1.0-buggy listening on port ' + PORT);
});
`;

export class LiveTargetManager {
  constructor(baseDir, port = 3457) {
    this.repoDir = path.join(baseDir, 'target-service');
    this.port = port;
    this.proc = null;
  }

  async git(...args) {
    const { stdout } = await execFileAsync('git', args, { cwd: this.repoDir });
    return stdout.trim();
  }

  async initBuggyRepo() {
    this.stopService();
    fs.rmSync(this.repoDir, { recursive: true, force: true });
    fs.mkdirSync(this.repoDir, { recursive: true });

    await this.git('init');
    await this.git('config', 'user.name', 'SentinelForge CI');
    await this.git('config', 'user.email', 'ci@sentinelforge.local');

    fs.writeFileSync(path.join(this.repoDir, 'app.js'), CLEAN_APP_CODE, 'utf8');
    await this.git('add', 'app.js');
    await this.git('commit', '-m', 'chore(checkout): baseline v1.0.0 with safe pool.release()');

    fs.writeFileSync(path.join(this.repoDir, 'app.js'), BUGGY_APP_CODE, 'utf8');
    await this.git('add', 'app.js');
    await this.git('commit', '-m', 'feat(checkout): add order enrichment query (drops finally release)');

    const logPath = path.join(this.repoDir, 'service.log');
    const seedLines = [];
    for (let i = 0; i < 4800; i++) {
      seedLines.push(`${new Date(Date.now() - (4800 - i) * 300).toISOString()} INFO [checkout-live] GET /health status=200 duration_ms=${5 + (i % 8)}`);
    }
    fs.writeFileSync(logPath, seedLines.join('\n') + '\n', 'utf8');

    await this.startService();
    await this.generateErrorTraffic(25);

    return this.getRepoState();
  }

  async startService() {
    this.stopService();
    this.proc = spawn('node', ['app.js'], {
      cwd: this.repoDir,
      env: { ...process.env, TARGET_PORT: String(this.port) },
      stdio: 'ignore'
    });
    for (let i = 0; i < 20; i++) {
      try {
        await fetch(`http://localhost:${this.port}/health`, { signal: AbortSignal.timeout(500) });
        return true;
      } catch {
        await new Promise((r) => setTimeout(r, 100));
      }
    }
    return false;
  }

  stopService() {
    if (this.proc) {
      try { this.proc.kill('SIGTERM'); } catch {}
      this.proc = null;
    }
  }

  async generateErrorTraffic(count = 20) {
    for (let i = 0; i < count; i++) {
      try {
        await fetch(`http://localhost:${this.port}/api/checkout`, { signal: AbortSignal.timeout(500) });
      } catch {}
    }
  }

  async checkHealth() {
    try {
      const res = await fetch(`http://localhost:${this.port}/health`, { signal: AbortSignal.timeout(1000) });
      const body = await res.json();
      return { httpStatus: res.status, ...body };
    } catch (err) {
      return { httpStatus: 0, status: 'unreachable', error: err.message };
    }
  }

  async getRepoState() {
    const headHash = await this.git('rev-parse', '--short', 'HEAD');
    const headMsg = await this.git('log', '-1', '--pretty=%s');
    const diff = await this.git('show', 'HEAD', '--stat');
    const patch = await this.git('diff', 'HEAD~1', 'HEAD', '--', 'app.js');
    const health = await this.checkHealth();
    return { headHash, headMsg, diff, patch, health };
  }

  async revertHeadAndRestart() {
    await this.git('revert', '--no-edit', 'HEAD');
    await this.startService();
    return this.getRepoState();
  }
}
