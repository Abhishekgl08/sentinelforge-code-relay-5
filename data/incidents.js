import fs from 'node:fs';
import path from 'node:path';

export const INCIDENTS = {
  'INC-2041': {
    id: 'INC-2041',
    title: 'Checkout API 5xx Spike — DB Connection Pool Exhaustion',
    severity: 'SEV-1',
    service: 'checkout-service',
    alertSource: 'PagerDuty + Prometheus',
    summary: 'HTTP 503 error rate jumped from 0.08% to 18.4% on POST /api/v2/checkout after deploy v2.14.0.',
    affectedUsers: '~4,200 checkout requests/min failing',
    suspectCommit: {
      hash: 'a8f31c2',
      author: 'dev-bot / PR #418',
      message: 'feat(checkout): add order enrichment query before payment capture',
      timestamp: '18 mins ago',
      file: 'src/services/checkoutPool.js',
      diff: [
        '-  try {',
        '-    const rows = await client.query(ENRICH_SQL, [orderId]);',
        '-    return rows;',
        '-  } finally {',
        '-    client.release();',
        '-  }',
        '+  const rows = await client.query(ENRICH_SQL, [orderId]);',
        '+  if (!rows.length) throw new Error("OrderNotFound");',
        '+  client.release(); // BUG: leaked on thrown Error path!'
      ].join('\n')
    },
    proposedAction: {
      tool: 'deploy_mcp.git_revert_and_rollout',
      irreversible: true,
      description: 'Revert commit a8f31c2 and trigger rolling rollback to checkout-service v2.13.9',
      blastRadius: 'Restarts 6 checkout-service pods across us-east-1 (rolling, 0 downtime expected)',
      rollbackPlan: 'Re-apply v2.14.0 tag if error rate does not drop below 0.5% within 90s',
      args: {
        repo: 'org/checkout-service',
        revertCommit: 'a8f31c2',
        targetVersion: 'v2.13.9',
        namespace: 'prod-payments'
      }
    },
    errorSignature: 'TimeoutError: Knex/PG Pool exhausted (active=50/50, waiting=142) at checkoutPool.js:44',
    postFixMetrics: '5xx dropped 18.4% -> 0.05% | Pool active connections: 9/50 | p99 latency: 142ms'
  },
  'INC-2042': {
    id: 'INC-2042',
    title: 'Auth Service Latency & OOMKilled Pods — Unbounded JWT Cache',
    severity: 'SEV-1',
    service: 'auth-gateway',
    alertSource: 'Kubernetes Watchdog + Datadog',
    summary: 'auth-gateway pods are OOMKilling every 4 minutes; p99 token verification latency spiked from 12ms to 2,840ms.',
    affectedUsers: 'Login & session refresh degraded across web + mobile',
    suspectCommit: {
      hash: 'd91b04e',
      author: 'PR #902',
      message: 'perf(auth): cache decoded JWT claims in process memory',
      timestamp: '31 mins ago',
      file: 'src/middleware/tokenCache.js',
      diff: [
        '+ const jwtCache = new Map(); // BUG: unbounded growth, no TTL or max-size LRU',
        '+ export function cacheClaims(token, claims) {',
        '+   jwtCache.set(token, { claims, cachedAt: Date.now() });',
        '+ }'
      ].join('\n')
    },
    proposedAction: {
      tool: 'k8s_mcp.patch_env_and_restart',
      irreversible: true,
      description: 'Enable bounded LRU cache flag (JWT_CACHE_MAX_ITEMS=5000, TTL=300s) and drain OOM pods',
      blastRadius: 'Flushes in-memory token cache on 4 auth-gateway pods; ~120ms cold-verify spike for 10s',
      rollbackPlan: 'Set JWT_CACHE_ENABLED=false to bypass cache completely',
      args: {
        deployment: 'auth-gateway',
        namespace: 'prod-core',
        envPatch: { JWT_CACHE_MAX_ITEMS: '5000', JWT_CACHE_TTL_SEC: '300' }
      }
    },
    errorSignature: 'FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory (tokenCache.js:12)',
    postFixMetrics: 'Heap stabilized at 310MB / 1024MB | OOMKills: 0 | p99 latency: 18ms'
  },
  'INC-2043': {
    id: 'INC-2043',
    title: 'Payment Webhook 429 Retry Storm (Includes Live Tool Failure Recovery)',
    severity: 'SEV-2',
    service: 'webhook-dispatcher',
    alertSource: 'Stripe/Gateway Webhook Monitor',
    summary: 'Outbound payment webhook queue backed up to 48,000 events; upstream gateway returning HTTP 429 Too Many Requests.',
    affectedUsers: 'Merchant settlement notifications delayed by 14+ minutes',
    defaultSimulateFailure: true,
    suspectCommit: {
      hash: 'f44e89a',
      author: 'PR #511',
      message: 'chore(webhooks): bump worker concurrency from 5 to 50',
      timestamp: '22 mins ago',
      file: 'src/workers/dispatcherConfig.js',
      diff: [
        '- export const WORKER_CONCURRENCY = 5;',
        '- export const BACKOFF_MODE = "exponential";',
        '+ export const WORKER_CONCURRENCY = 50; // BUG: triggers gateway 429 storm',
        '+ export const BACKOFF_MODE = "fixed_100ms";'
      ].join('\n')
    },
    proposedAction: {
      tool: 'gateway_mcp.enable_circuit_breaker',
      irreversible: true,
      description: 'Throttle webhook worker concurrency to 5 and enable exponential backoff circuit breaker',
      blastRadius: 'Pauses new outbound webhook dispatches for 15s while draining burst queue',
      rollbackPlan: 'Restore concurrency=10 via gateway_mcp.set_concurrency',
      args: {
        workerGroup: 'webhook-dispatcher',
        concurrency: 5,
        backoff: 'exponential_jitter'
      }
    },
    errorSignature: 'GatewayRateLimitError: HTTP 429 Too Many Requests (retry-storm concurrency=50)',
    postFixMetrics: 'HTTP 429 rate: 64% -> 0% | Queue draining at 1,800 events/min | Backoff healthy'
  }
};

/**
 * Generates a realistic 5,200+ line synthetic production log file on disk
 * so Context Engineering genuinely compacts real file bytes & lines.
 */
export function ensureSyntheticLogs(baseDir) {
  const logsDir = path.join(baseDir, 'data', 'logs');
  fs.mkdirSync(logsDir, { recursive: true });

  for (const inc of Object.values(INCIDENTS)) {
    const logPath = path.join(logsDir, `${inc.id}.log`);
    if (fs.existsSync(logPath)) continue;

    const lines = [];
    const now = Date.now();
    for (let i = 0; i < 5200; i++) {
      const ts = new Date(now - (5200 - i) * 200).toISOString();
      if (i % 19 === 0 && i > 1800) {
        lines.push(`${ts} ERROR [${inc.service}] ${inc.errorSignature} req_id=req_${10000 + i}`);
      } else if (i % 47 === 0 && i > 1800) {
        lines.push(`${ts} WARN  [${inc.service}] healthcheck degraded latency_ms=${1800 + (i % 900)} commit=${inc.suspectCommit.hash}`);
      } else {
        lines.push(`${ts} INFO  [${inc.service}] GET /healthz status=200 duration_ms=${4 + (i % 11)} pod=${inc.service}-7f9b`);
      }
    }
    fs.writeFileSync(logPath, lines.join('\n'), 'utf8');
  }
}
