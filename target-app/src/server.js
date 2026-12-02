const express = require('express');
const cors = require('cors');
const path = require('path');
const os = require('os');
const net = require('net');
const dns = require('dns').promises;
const fs = require('fs');
const crypto = require('crypto');
const { MongoClient } = require('mongodb');

const app = express();
const PORT = process.env.PORT || 8080;
const APP_VERSION = process.env.APP_VERSION || 'v1.0.0-stable';

// -------------------------------------------------------------
// Fault & Chaos Simulation State
// -------------------------------------------------------------
let is5xxRegressionActive = process.env.SIMULATE_5XX_REGRESSION === 'true';
let regressionStatusCode = parseInt(process.env.SIMULATE_5XX_CODE || '500', 10) || 500;
let isFatalCrashActive = process.env.SIMULATE_FATAL_CRASH === 'true';
let isLivenessFailing = process.env.SIMULATE_LIVENESS_FAIL === 'true';
let isReadinessFailing = process.env.SIMULATE_READINESS_FAIL === 'true';
let probeDelayMs = parseInt(process.env.SIMULATE_PROBE_DELAY_MS || '0', 10) || 0;

let isDiskFullActive = false;
let simulatedDiskPercent = 12.0;

let dependencyFaultState = {
  enabled: false,
  mode: 'econnrefused', // 'econnrefused' | 'enotfound'
  targetHost: 'mongodb-0.mongodb-service.test-lab.svc.cluster.local',
  lastError: null,
};

let networkFaultState = {
  enabled: false,
  mode: 'packet_loss', // 'packet_loss' | 'cni_error'
  dropRate: 0.45,
  delayMs: 1200,
  lastError: null,
};

let dbCacheSimState = {
  enabled: false,
  wiredTigerCachePct: 95.4,
};

let simulatedCpuLoadPct = 0;

if (isFatalCrashActive) {
  console.error(`[FATAL CRASH SIMULATED] Version=${APP_VERSION} exiting with code 1 in 1200ms (CrashLoopBackOff test)`);
  setTimeout(() => process.exit(1), 1200);
}

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// -------------------------------------------------------------
// Rolling Request & Resource Metrics (5s / 10s Windows)
// -------------------------------------------------------------
let leakedMemoryBuffers = [];
let recentRequests = [];
const PRUNE_WINDOW_MS = 10000;
let concurrentActiveRequests = 0;
let blockedIpSet = new Set();

function recordRequest(statusCode, durationMs, sourceIp = 'cluster') {
  const now = Date.now();
  recentRequests.push({ timestamp: now, statusCode, durationMs, sourceIp });
  const cutoff = now - PRUNE_WINDOW_MS;
  while (recentRequests.length > 0 && recentRequests[0].timestamp < cutoff) {
    recentRequests.shift();
  }
}

function getMetrics() {
  const now = Date.now();
  const inWindow = recentRequests.filter((r) => r.timestamp >= now - 5000);
  const total = inWindow.length;
  const errors5xx = inWindow.filter((r) => r.statusCode >= 500 && r.statusCode < 600).length;
  const rps = Math.round((total / 5.0) * 100) / 100;
  const http5xxRate = total > 0 ? Math.round((errors5xx / total) * 10000) / 100 : 0.0;
  const avgLatency =
    total > 0
      ? Math.round(inWindow.reduce((acc, cur) => acc + (cur.durationMs || 0), 0) / total)
      : 0;

  const mem = process.memoryUsage();
  const leakedMb = Math.round(leakedMemoryBuffers.reduce((a, b) => a + b.length, 0) / 1024 / 1024);
  const isUnderAttack =
    rps >= 30 ||
    http5xxRate >= 5 ||
    avgLatency >= 400 ||
    leakedMb > 80 ||
    isDiskFullActive ||
    dependencyFaultState.enabled ||
    networkFaultState.enabled ||
    is5xxRegressionActive;

  return {
    rps,
    request_rate: rps,
    requestsInWindow: total,
    requestsLast5s: total,
    http5xxRate,
    http_5xx_rate: http5xxRate,
    avgLatencyMs: avgLatency,
    latency: avgLatency,
    errors5xxLast5s: errors5xx,
    concurrentActive: concurrentActiveRequests,
    memoryMb: Math.round((mem.rss / 1024 / 1024) * 100) / 100,
    leakedMemoryMb: leakedMb,
    simulatedCpuPercent: simulatedCpuLoadPct,
    isUnderAttack,
    uptimeSeconds: Math.round(process.uptime()),
    hostname: os.hostname(),
    version: APP_VERSION,
    is5xxRegressionActive,
    regressionStatusCode,
    isFatalCrashActive,
    isLivenessFailing,
    isReadinessFailing,
    probeDelayMs,
    isDiskFullActive,
    simulatedDiskPercent,
    diskPercent: simulatedDiskPercent,
    dependencyFault: dependencyFaultState,
    networkFault: networkFaultState,
    dbCacheSim: dbCacheSimState,
  };
}

// -------------------------------------------------------------
// Global Middleware (Health Checks bypass chaos injection)
// -------------------------------------------------------------
app.use(async (req, res, next) => {
  if (req.path === '/health' || req.path === '/api/health' || req.path === '/readiness' || req.path === '/metrics') {
    return next();
  }

  const clientIp = (req.headers['x-forwarded-for'] || req.ip || 'unknown').toString().split(',')[0].trim();
  if (blockedIpSet.has(clientIp)) {
    return res.status(403).json({ success: false, error: 'IP_BLOCKED_LOCALLY', ip: clientIp });
  }

  concurrentActiveRequests++;
  const start = Date.now();
  let decremented = false;
  const decrement = () => {
    if (!decremented) {
      decremented = true;
      concurrentActiveRequests = Math.max(0, concurrentActiveRequests - 1);
    }
  };

  if (
    is5xxRegressionActive &&
    req.path.startsWith('/api') &&
    !req.path.startsWith('/api/chaos') &&
    !req.path.startsWith('/api/metrics') &&
    !req.path.startsWith('/api/db')
  ) {
    decrement();
    const duration = 20;
    recordRequest(regressionStatusCode, duration, clientIp);
    console.error(`[HTTP ${regressionStatusCode} REGRESSION] ${req.method} ${req.url} ${regressionStatusCode} ${duration}ms - Version=${APP_VERSION}`);
    return res.status(regressionStatusCode).json({
      success: false,
      error: `DEPLOYMENT_${regressionStatusCode}_REGRESSION`,
      message: `Faulty release ${APP_VERSION} threw unhandled exception on ${req.path}`,
      version: APP_VERSION,
    });
  }

  if (
    networkFaultState.enabled &&
    req.path.startsWith('/api') &&
    !req.path.startsWith('/api/chaos') &&
    !req.path.startsWith('/api/metrics')
  ) {
    await new Promise((r) => setTimeout(r, networkFaultState.delayMs || 800));
    if (Math.random() < (networkFaultState.dropRate ?? 0.45)) {
      decrement();
      const duration = Date.now() - start;
      recordRequest(504, duration, clientIp);
      const netMsg =
        networkFaultState.mode === 'cni_error'
          ? 'CNI veth error: network is unreachable (ENETUNREACH) between cluster nodes'
          : 'K8s Pod network packet loss exceeded threshold: connect ENETUNREACH / host is unreachable';
      networkFaultState.lastError = netMsg;
      console.error(`[NETWORK_DEGRADATION] ${netMsg} (${duration}ms)`);
      return res.status(504).json({ success: false, error: 'NETWORK_DEGRADATION', message: netMsg });
    }
  }

  if (
    dependencyFaultState.enabled &&
    req.path.startsWith('/api') &&
    !req.path.startsWith('/api/chaos') &&
    !req.path.startsWith('/api/metrics')
  ) {
    const depErr = await triggerRealDependencyCheck(dependencyFaultState.mode);
    decrement();
    const duration = Date.now() - start;
    recordRequest(503, duration, clientIp);
    dependencyFaultState.lastError = depErr;
    console.error(`[DEPENDENCY_FAILURE] Upstream MongoDB connection error: ${depErr}`);
    return res.status(503).json({
      success: false,
      error: 'UPSTREAM_DEPENDENCY_FAILURE',
      mode: dependencyFaultState.mode,
      message: depErr,
    });
  }

  if (concurrentActiveRequests > 2000 && Math.random() < 0.65) {
    decrement();
    recordRequest(503, Date.now() - start, clientIp);
    console.warn(`[HTTP 503] ${req.method} ${req.url} 503 - Queue saturated (${concurrentActiveRequests})`);
    return res.status(503).json({
      success: false,
      error: 'Service Unavailable',
      message: 'Queue saturation under high concurrency',
    });
  }

  res.on('finish', () => {
    decrement();
    const duration = Date.now() - start;
    recordRequest(res.statusCode, duration, clientIp);
    if (res.statusCode >= 500) {
      console.error(`[HTTP ${res.statusCode}] ${req.method} ${req.url} status: ${res.statusCode} ${duration}ms`);
    } else if (duration > 500 || req.url.includes('/api/')) {
      console.log(`[HTTP ${res.statusCode}] ${req.method} ${req.url} ${res.statusCode} ${duration}ms`);
    }
  });

  res.on('close', decrement);
  next();
});

async function triggerRealDependencyCheck(mode) {
  if (mode === 'enotfound') {
    try {
      await dns.lookup('nonexistent-upstream-db.test-lab.svc.cluster.local');
      return 'getaddrinfo ENOTFOUND nonexistent-upstream-db.test-lab.svc.cluster.local';
    } catch (err) {
      return `${err.code || 'ENOTFOUND'}: ${err.message} (mongodb upstream DNS failed)`;
    }
  }
  return await new Promise((resolve) => {
    const sock = net.createConnection({ host: '127.0.0.1', port: 29999, timeout: 500 });
    sock.on('error', (err) => {
      resolve(`${err.code || 'ECONNREFUSED'}: connect ECONNREFUSED 127.0.0.1:29999 (mongodb-0 not ready yet)`);
    });
    sock.on('timeout', () => {
      sock.destroy();
      resolve('ETIMEDOUT: connect ETIMEDOUT mongodb-0.mongodb-service:27017');
    });
    sock.on('connect', () => {
      sock.destroy();
      resolve('ECONNREFUSED: forced upstream disconnect');
    });
  });
}

// -------------------------------------------------------------
// Seed Products & Dual Database Connection
// -------------------------------------------------------------
const INITIAL_PRODUCTS = [
  { id: 'prod-001', name: 'Máy Chủ Dell PowerEdge R750 Enterprise', category: 'Hardware', price: 89500000, stock: 50, rating: 4.9, image: '', description: '2U rack Xeon Silver 4314, 64GB ECC, Dual NVMe.' },
  { id: 'prod-002', name: 'Cụm GPU AI NVIDIA A100 80GB', category: 'AI Acceleration', price: 320000000, stock: 25, rating: 5.0, image: '', description: 'Tối ưu huấn luyện mô hình GRU/Transformer đa rủi ro.' },
  { id: 'prod-003', name: 'Switch Mạng Cisco Catalyst 9300 48-Port', category: 'Networking', price: 58000000, stock: 40, rating: 4.8, image: '', description: 'Core switch PoE+, 10G SFP+ Uplink cho Kubernetes Cluster.' },
  { id: 'prod-004', name: 'License Self-Healing K8s Sentinel Pro', category: 'Software & Cloud', price: 24000000, stock: 999, rating: 4.95, image: '', description: 'Giám sát telemetry, RCA tự động và bảo vệ Circuit Breaker.' },
  { id: 'prod-005', name: 'Laptop Doanh Nghiệp ThinkPad X1 Carbon Gen 11', category: 'Laptops', price: 46800000, stock: 60, rating: 4.85, image: '', description: 'Core i7 vPro, 32GB RAM, 1TB NVMe siêu bền.' },
  { id: 'prod-006', name: 'Ổ Cứng NVMe Enterprise SanDisk 4TB', category: 'Accessories', price: 9200000, stock: 80, rating: 4.8, image: '', description: 'Tốc độ 2000MB/s, chuẩn công nghiệp chịu tải I/O cao.' },
];

let inMemoryProducts = [...INITIAL_PRODUCTS];
let inMemoryOrders = [];

const MONGODB_URI =
  process.env.MONGODB_URI ||
  'mongodb://mongodb-0.mongodb-service.test-lab.svc.cluster.local:27017/testagent4_master_db?directConnection=true&serverSelectionTimeoutMS=4000';

let mongoClient = null;
let dbMaster = null;
let dbReplace = null;
let isMasterTurnedOff = false;

const dbClusterState = {
  connected: false,
  mode: 'DUAL_DATABASE_ACTIVE_REPLACE',
  masterDatabase: 'testagent4_master_db',
  replaceDatabase: 'testagent4_replace_db',
  activeDatabase: 'testagent4_master_db',
  isMasterOnline: true,
  failoverCount: 0,
  lastError: null,
};

async function initMongoDB() {
  try {
    mongoClient = new MongoClient(MONGODB_URI, {
      serverSelectionTimeoutMS: 4000,
      connectTimeoutMS: 4000,
      retryWrites: true,
    });
    await mongoClient.connect();
    dbMaster = mongoClient.db('testagent4_master_db');
    dbReplace = mongoClient.db('testagent4_replace_db');
    dbClusterState.connected = true;
    dbClusterState.lastError = null;
    if ((await dbMaster.collection('products').countDocuments()) === 0) {
      await dbMaster.collection('products').insertMany(INITIAL_PRODUCTS);
    }
    if ((await dbReplace.collection('products').countDocuments()) === 0) {
      await dbReplace.collection('products').insertMany(INITIAL_PRODUCTS);
    }
    console.log('[MongoDB] Connected to testagent4 dual databases');
  } catch (err) {
    dbClusterState.connected = false;
    dbClusterState.lastError = err.message;
    setTimeout(initMongoDB, 8000);
  }
}

initMongoDB();

// -------------------------------------------------------------
// Health & Readiness Probes (supports Probe Timeout simulation)
// -------------------------------------------------------------
app.get(['/health', '/api/health'], async (req, res) => {
  if (probeDelayMs > 0) {
    await new Promise((r) => setTimeout(r, probeDelayMs));
  }
  if (isLivenessFailing) {
    return res.status(500).json({
      status: 'DOWN',
      error: 'LIVENESS_PROBE_FAILED',
      version: APP_VERSION,
      timestamp: new Date().toISOString(),
    });
  }
  const m = getMetrics();
  return res.status(200).json({
    status: 'UP',
    version: APP_VERSION,
    service: 'testagent4-store-app',
    timestamp: new Date().toISOString(),
    metrics: m,
    activeStress: {
      cpuActive: simulatedCpuLoadPct > 0,
      cpuLoadPercent: simulatedCpuLoadPct,
      ramActive: m.leakedMemoryMb > 0,
      ramAllocatedMb: m.leakedMemoryMb,
      diskActive: isDiskFullActive,
      diskPercent: simulatedDiskPercent,
    },
  });
});

app.get('/readiness', async (req, res) => {
  if (probeDelayMs > 0) {
    await new Promise((r) => setTimeout(r, probeDelayMs));
  }
  if (isReadinessFailing) {
    return res.status(503).json({
      status: 'NOT_READY',
      error: 'READINESS_PROBE_FAILED',
      version: APP_VERSION,
    });
  }
  return res.status(200).json({ status: 'READY', version: APP_VERSION });
});

app.get('/api/metrics', async (req, res) => {
  res.status(200).json({
    success: true,
    metrics: getMetrics(),
    database: dbClusterState,
    totalOrders: inMemoryOrders.length,
  });
});

// -------------------------------------------------------------
// Storefront Endpoints
// -------------------------------------------------------------
app.get('/api/products', async (req, res) => {
  const { category, search } = req.query;
  const activeDb = isMasterTurnedOff ? dbReplace : dbMaster;
  try {
    let items = activeDb && dbClusterState.connected
      ? await activeDb.collection('products').find({}).toArray()
      : [...inMemoryProducts];
    if (category && category !== 'ALL') {
      items = items.filter((p) => p.category.toLowerCase() === String(category).toLowerCase());
    }
    if (search) {
      const q = String(search).toLowerCase();
      items = items.filter((p) => p.name.toLowerCase().includes(q) || p.description.toLowerCase().includes(q));
    }
    return res.status(200).json({ success: true, total: items.length, data: items });
  } catch (err) {
    return res.status(500).json({ success: false, error: 'DB_QUERY_FAILED', message: err.message });
  }
});

app.get('/api/search/heavy', (req, res) => {
  const complexity = Math.min(Math.max(parseInt(req.query.complexity, 10) || 200000, 10000), 1200000);
  const start = Date.now();
  let dummy = 0;
  for (let i = 2; i < complexity; i++) {
    dummy += Math.sqrt(i) * Math.sin(i);
  }
  simulatedCpuLoadPct = Math.min(99, Math.max(simulatedCpuLoadPct, Math.round((complexity / 600000) * 95)));
  return res.status(200).json({
    success: true,
    action: 'HEAVY_CPU_SEARCH',
    complexity,
    computedHash: Math.floor(dummy % 100000),
    durationMs: Date.now() - start,
    data: inMemoryProducts,
  });
});

app.post('/api/cart/checkout', async (req, res) => {
  const fault = req.query.fault || req.body?.fault;
  if (fault === 'internal_error' || req.body?.trigger500) {
    return res.status(500).json({ success: false, error: 'HTTP_500_INTERNAL_ERROR', message: 'Simulated unhandled exception (HTTP 500)' });
  }
  if (fault === 'bad_gateway') {
    return res.status(502).json({ success: false, error: 'HTTP_502_BAD_GATEWAY', message: 'Simulated upstream bad gateway (HTTP 502)' });
  }
  if (fault === 'service_unavailable') {
    return res.status(503).json({ success: false, error: 'HTTP_503_UNAVAILABLE', message: 'Simulated service overload (HTTP 503)' });
  }

  const { customerName, items } = req.body || {};
  if (!Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ success: false, error: 'EMPTY_CART' });
  }

  const orderId = `ORD4-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
  const order = {
    orderId,
    customerName: customerName || 'Enterprise Client',
    items,
    status: 'PAID',
    createdAt: new Date().toISOString(),
  };

  inMemoryOrders.unshift(order);
  if (inMemoryOrders.length > 200) inMemoryOrders.length = 200;

  const primaryDb = isMasterTurnedOff ? dbReplace : dbMaster;
  if (primaryDb && dbClusterState.connected) {
    primaryDb.collection('orders').insertOne({ ...order }).catch(() => {});
  }

  return res.status(201).json({ success: true, order });
});

app.get('/api/orders', (req, res) => {
  return res.status(200).json({ success: true, total: inMemoryOrders.length, orders: inMemoryOrders.slice(0, 20) });
});

// -------------------------------------------------------------
// Chaos Simulation Endpoints for ALL 16 Root Causes
// -------------------------------------------------------------
app.all('/api/chaos/leak-memory', (req, res) => {
  const sizeMb = Math.min(Math.max(parseInt(req.body?.sizeMb || req.query?.sizeMb || 25, 10), 1), 256);
  try {
    const buf = Buffer.alloc(sizeMb * 1024 * 1024, 0xab);
    leakedMemoryBuffers.push(buf);
    const totalLeakedMb = Math.round(leakedMemoryBuffers.reduce((a, b) => a + b.length, 0) / 1024 / 1024);
    if (req.body?.forceOom === true || req.query?.forceOom === 'true') {
      console.error(`[MEMORY_EXHAUSTION] Pushing container towards kernel OOM (current leaked=${totalLeakedMb}MB)`);
    }
    return res.status(200).json({ success: true, action: 'LEAK_MEMORY', addedMb: sizeMb, totalLeakedMb });
  } catch (err) {
    console.error(`[OOM_ALLOCATION_FAILED] out of memory: ${err.message}`);
    return res.status(500).json({ success: false, error: 'OOM_ALLOCATION_FAILED', message: err.message });
  }
});

app.all('/api/chaos/release-memory', (req, res) => {
  const beforeMb = Math.round(leakedMemoryBuffers.reduce((a, b) => a + b.length, 0) / 1024 / 1024);
  leakedMemoryBuffers = [];
  if (global.gc) {
    try { global.gc(); } catch {}
  }
  return res.status(200).json({ success: true, action: 'RELEASE_MEMORY', releasedMb: beforeMb, currentLeakedMb: 0 });
});

app.all('/api/chaos/cpu-burn', (req, res) => {
  const complexity = Math.min(Math.max(parseInt(req.body?.complexity || req.query?.complexity || 300000, 10), 10000), 1200000);
  const targetPct = Math.min(Math.max(parseFloat(req.body?.targetCpuPct || req.query?.targetCpuPct || 94.0), 0), 100);
  let sum = 0;
  for (let i = 2; i < complexity; i++) sum += Math.sqrt(i);
  simulatedCpuLoadPct = targetPct;
  return res.status(200).json({ success: true, action: 'CPU_BURN', simulatedCpuLoadPct, computed: Math.round(sum % 1000) });
});

app.all('/api/chaos/latency', async (req, res) => {
  const delayMs = Math.min(Math.max(parseInt(req.query.delay || req.body?.delay || 1500, 10), 10), 15000);
  await new Promise((r) => setTimeout(r, delayMs));
  return res.status(200).json({ success: true, action: 'LATENCY_INJECT', delayMs });
});

app.all('/api/chaos/error', (req, res) => {
  if (req.query.exit137 === 'true' || req.body?.exit137 === true) {
    console.error('[SIGKILL_TEST] Process exiting with ExitCode 137 under normal memory footprint');
    // Note: in Linux containers where node runs as PID 1, self-SIGKILL is ignored by the kernel; exit(137) produces real ExitCode 137 / Error termination.
    setTimeout(() => process.exit(137), 100);
    return res.status(200).json({ success: true, message: 'Exiting process with ExitCode 137 in 100ms' });
  }
  if (req.query.crash === 'true' || req.body?.crash === true) {
    console.error('[POD_CRASH_PANIC] Fatal crash requested (ExitCode 1)');
    setTimeout(() => process.exit(1), 100);
    return res.status(200).json({ success: true, message: 'Exiting process ExitCode 1 in 100ms' });
  }
  const code = parseInt(req.query.status || req.body?.status || 500, 10) || 500;
  console.error(`[ERROR_INJECT] fatal application exception returning HTTP ${code}`);
  return res.status(code).json({ success: false, action: 'ERROR_INJECT', statusCode: code });
});

app.all('/api/chaos/fill-disk', (req, res) => {
  const targetPct = Math.min(Math.max(parseFloat(req.body?.diskPercent || req.query?.diskPercent || 92.5), 10), 98);
  isDiskFullActive = true;
  simulatedDiskPercent = targetPct;
  try {
    fs.writeFileSync(path.join(os.tmpdir(), 'testagent4_junk_1.tmp'), Buffer.alloc(1024 * 1024 * 6, 0xbb));
    fs.writeFileSync(path.join(os.tmpdir(), 'testagent4_junk_2.tmp'), Buffer.alloc(1024 * 1024 * 6, 0xcc));
  } catch (e) {
    console.error('[STORAGE_EXHAUSTION] No space left on device while writing temp junk:', e.message);
  }
  if (targetPct >= 90) {
    console.error(`[STORAGE_EXHAUSTION] No space left on device (disk usage reached ${simulatedDiskPercent}%)`);
  }
  return res.status(200).json({
    success: true,
    action: 'FILL_DISK',
    isDiskFullActive,
    simulatedDiskPercent,
    message: `Simulated disk pressure at ${simulatedDiskPercent}% with junk files in /tmp`,
  });
});

app.all('/api/chaos/reset-disk', (req, res) => {
  isDiskFullActive = false;
  simulatedDiskPercent = 12.0;
  for (const f of [path.join(os.tmpdir(), 'testagent4_junk_1.tmp'), path.join(os.tmpdir(), 'testagent4_junk_2.tmp')]) {
    try {
      if (fs.existsSync(f)) fs.unlinkSync(f);
    } catch {}
  }
  return res.status(200).json({ success: true, action: 'CLEANUP_DISK', isDiskFullActive: false, simulatedDiskPercent: 12.0 });
});

app.post('/api/chaos/set-regression', (req, res) => {
  is5xxRegressionActive = req.body?.enabled !== undefined ? !!req.body.enabled : !is5xxRegressionActive;
  regressionStatusCode = parseInt(req.body?.statusCode || '500', 10) || 500;
  return res.status(200).json({ success: true, is5xxRegressionActive, regressionStatusCode, version: APP_VERSION });
});

app.post('/api/chaos/set-liveness-fail', (req, res) => {
  isLivenessFailing = req.body?.enabled !== undefined ? !!req.body.enabled : !isLivenessFailing;
  return res.status(200).json({ success: true, isLivenessFailing });
});

app.post('/api/chaos/set-readiness-fail', (req, res) => {
  isReadinessFailing = req.body?.enabled !== undefined ? !!req.body.enabled : !isReadinessFailing;
  return res.status(200).json({ success: true, isReadinessFailing });
});

app.post('/api/chaos/set-probe-delay', (req, res) => {
  const enabled = req.body?.enabled !== undefined ? !!req.body.enabled : probeDelayMs === 0;
  probeDelayMs = enabled ? Math.min(Math.max(parseInt(req.body?.delayMs || '1400', 10), 100), 10000) : 0;
  console.log(`[PROBE_DELAY] probeDelayMs set to ${probeDelayMs}ms`);
  return res.status(200).json({ success: true, enabled, probeDelayMs });
});

app.post('/api/chaos/set-dependency-fail', (req, res) => {
  const enabled = req.body?.enabled !== undefined ? !!req.body.enabled : !dependencyFaultState.enabled;
  dependencyFaultState.enabled = enabled;
  if (req.body?.mode) dependencyFaultState.mode = req.body.mode;
  console.log(`[DEPENDENCY_FAULT] enabled=${dependencyFaultState.enabled}, mode=${dependencyFaultState.mode}`);
  return res.status(200).json({ success: true, dependencyFault: dependencyFaultState });
});

app.post('/api/chaos/set-network-degradation', (req, res) => {
  const enabled = req.body?.enabled !== undefined ? !!req.body.enabled : !networkFaultState.enabled;
  networkFaultState.enabled = enabled;
  if (req.body?.mode) networkFaultState.mode = req.body.mode;
  if (req.body?.dropRate !== undefined) networkFaultState.dropRate = Number(req.body.dropRate);
  if (req.body?.delayMs !== undefined) networkFaultState.delayMs = Number(req.body.delayMs);
  console.log(`[NETWORK_DEGRADATION] enabled=${networkFaultState.enabled}, mode=${networkFaultState.mode}`);
  if (networkFaultState.enabled) {
    console.error(
      `[NETWORK_DEGRADATION] CNI veth error: network is unreachable (ENETUNREACH) / packet loss enabled (mode=${networkFaultState.mode}, dropRate=${networkFaultState.dropRate}, delayMs=${networkFaultState.delayMs})`
    );
  }
  return res.status(200).json({ success: true, networkFault: networkFaultState });
});

let dbCacheTimer = null;
let isWarmingDbCache = false;
const INCOMPRESSIBLE_CHUNK_SEED = crypto.randomBytes(48 * 1024).toString('base64');

async function startMongoWiredTigerCacheWarmup() {
  if (isWarmingDbCache || !dbMaster || !dbClusterState.connected) return;
  isWarmingDbCache = true;
  try {
    const col = dbMaster.collection('db_cache_warmup');
    await col.createIndex({ bucket: 1, seq: 1 }).catch(() => {});
    const existing = await col.estimatedDocumentCount().catch(() => 0);
    // Insert ~135MB of incompressible BSON docs gently (8 docs / 200ms) so Node CPU stays <12% while MongoDB WiredTiger climbs >=85%
    if (existing < 2100) {
      const targetDocs = 2100 - existing;
      const batchSize = 8;
      for (let i = 0; i < targetDocs && dbCacheSimState.enabled; i += batchSize) {
        const docs = [];
        for (let j = 0; j < batchSize && i + j < targetDocs; j++) {
          const idx = existing + i + j;
          docs.push({
            seq: idx,
            bucket: idx % 32,
            blob: `${idx}:${INCOMPRESSIBLE_CHUNK_SEED}`,
            createdAt: new Date(),
          });
        }
        await col.insertMany(docs, { ordered: false }).catch(() => {});
        await new Promise((r) => setTimeout(r, 200));
      }
    }
    if (dbCacheTimer) clearInterval(dbCacheTimer);
    dbCacheTimer = setInterval(async () => {
      if (!dbCacheSimState.enabled || !dbMaster) return;
      try {
        const b = Math.floor(Math.random() * 32);
        // Project only _id/seq so MongoDB holds index/WiredTiger pages hot without heavy BSON decoding CPU on Node.js
        await dbMaster.collection('db_cache_warmup').find({ bucket: b }, { projection: { _id: 1, seq: 1 } }).sort({ seq: -1 }).limit(300).toArray();
      } catch {}
    }, 2000);
  } finally {
    isWarmingDbCache = false;
  }
}

async function stopMongoWiredTigerCacheWarmup() {
  if (dbCacheTimer) {
    clearInterval(dbCacheTimer);
    dbCacheTimer = null;
  }
  try {
    if (dbMaster && dbClusterState.connected) {
      await dbMaster.collection('db_cache_warmup').drop().catch(() => {});
    }
  } catch {}
}

app.post('/api/chaos/set-db-cache-sim', async (req, res) => {
  dbCacheSimState.enabled = req.body?.enabled !== undefined ? !!req.body.enabled : !dbCacheSimState.enabled;
  if (req.body?.pct !== undefined) dbCacheSimState.wiredTigerCachePct = Number(req.body.pct);
  if (dbCacheSimState.enabled) {
    startMongoWiredTigerCacheWarmup().catch(() => {});
  } else {
    await stopMongoWiredTigerCacheWarmup();
  }
  return res.status(200).json({ success: true, dbCacheSim: dbCacheSimState, mongoConnected: dbClusterState.connected });
});

app.post('/api/chaos/auth-flood', (req, res) => {
  const attackerIp = (req.headers['x-forwarded-for'] || req.body?.sourceIp || '203.0.113.50').toString();
  console.warn(`[SECURITY_ANOMALY] Failed auth attempt from ${attackerIp} on /api/auth/login (HTTP 401)`);
  return res.status(401).json({ success: false, error: 'INVALID_CREDENTIALS', sourceIp: attackerIp });
});

app.post('/api/chaos/stepdown-master', (req, res) => {
  isMasterTurnedOff = !isMasterTurnedOff;
  dbClusterState.failoverCount++;
  dbClusterState.isMasterOnline = !isMasterTurnedOff;
  dbClusterState.activeDatabase = isMasterTurnedOff ? 'testagent4_replace_db' : 'testagent4_master_db';
  return res.status(200).json({ success: true, ...dbClusterState });
});

app.post('/api/chaos/reset-all', async (req, res) => {
  is5xxRegressionActive = false;
  isFatalCrashActive = false;
  isLivenessFailing = false;
  isReadinessFailing = false;
  probeDelayMs = 0;
  isDiskFullActive = false;
  simulatedDiskPercent = 12.0;
  simulatedCpuLoadPct = 0;
  dependencyFaultState = { enabled: false, mode: 'econnrefused', targetHost: 'mongodb-0.mongodb-service.test-lab.svc.cluster.local', lastError: null };
  networkFaultState = { enabled: false, mode: 'packet_loss', dropRate: 0.45, delayMs: 1200, lastError: null };
  dbCacheSimState = { enabled: false, wiredTigerCachePct: 95.4 };
  await stopMongoWiredTigerCacheWarmup();
  leakedMemoryBuffers = [];
  recentRequests = [];
  blockedIpSet.clear();
  for (const f of [path.join(os.tmpdir(), 'testagent4_junk_1.tmp'), path.join(os.tmpdir(), 'testagent4_junk_2.tmp')]) {
    try {
      if (fs.existsSync(f)) fs.unlinkSync(f);
    } catch {}
  }
  try {
    if (dbMaster) await dbMaster.collection('orders').deleteMany({});
    if (dbReplace) await dbReplace.collection('orders').deleteMany({});
  } catch {}
  return res.status(200).json({ success: true, version: APP_VERSION, message: 'All chaos flags & temporary test artifacts cleared.' });
});

app.get('/metrics', (req, res) => {
  const m = getMetrics();
  const lines = [
    `testagent4_requests_per_second ${m.rps}`,
    `testagent4_http_5xx_rate ${m.http5xxRate}`,
    `testagent4_latency_ms ${m.avgLatencyMs}`,
    `testagent4_disk_percent ${m.diskPercent}`,
    `testagent4_leaked_memory_mb ${m.leakedMemoryMb}`,
  ];
  res.set('Content-Type', 'text/plain; version=0.0.4');
  res.send(lines.join('\n') + '\n');
});

app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`[TestAgent4 Target] Enterprise Chaos Target v4 (${APP_VERSION}) listening on port ${PORT}`);
});
