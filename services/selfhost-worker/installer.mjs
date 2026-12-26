import { localConflict, localInstallerBlocked, fleetPathReserved } from '../../packages/contracts/fleet-dispatch.mjs';
import { verifyMarketJob, checkReleaseBinding } from '../../packages/contracts/marketplace.mjs';
import { downloadRelease } from '../../packages/contracts/marketplace-fetch.mjs';
import { shaFile } from '../../packages/contracts/npkg2.mjs';
import { clearAppIdentity } from '../../packages/contracts/identity-lifecycle.mjs';
import { readFile, rm, unlink } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { connectPostgres, postgresStore } from '../../apps/platform-web/lib/postgres-store.mjs';
import {
  inspectAndExtract,
  activate,
  hibernateApp,
  wakeApp,
  cleanupInstall,
  writeInstallerSpec,
  installerRoutes,
  runtimeSpecApproved,
  assertNative,
  inspectAppPackage,
  specFrom,
  validateHostRoot,
  checkDeployTokenEscalation,
} from './installer-engine.mjs';
import { provisionDatabase, purgeDatabase, databaseIdentity } from './database-provisioner.mjs';
import { purgeDirectoryStorage } from './app-storage-manager.mjs';
import { collectContainerDiagnostics } from './app-diagnostics.mjs';
import { applyDatabaseSchema } from './app-db-migration.mjs';
import { createDatabaseSnapshot, restoreDatabaseSnapshot, verifyDatabaseSnapshot } from './app-db-snapshot.mjs';
import { createStorageSnapshot, restoreStorageSnapshot, verifyStorageSnapshot } from './app-storage-snapshot.mjs';
import { command, containerName, checkCapacity, hostCapacityLimits, collectContainerStats } from './docker.mjs';
import { readHostMemInfo } from '../../packages/contracts/host-capacity.mjs';
import {
  normalizeMemoryGovernance,
  selectLruEvictionCandidates,
  selectIdleSleepCandidates,
  resolveElasticResources,
} from '../../packages/contracts/memory-governance.mjs';
import { provisionConfiguration, loadConfiguration } from './app-config-manager.mjs';
import { provisionAppIdentity, removeIdentityFile } from './app-identity-manager.mjs';
import { provisionAppAi, removeAiFile, clearAppAi } from './app-ai-manager.mjs';
import { rotateRuntimeConfiguration } from './app-config-rotation.mjs';
import {
  ensureConfigIngressKey,
  configPublicInfo,
  decryptApplicationConfiguration,
  extractPublicConfig,
} from './config-ingress.mjs';
import {
  archivePath,
  archivePackage,
  removeArchive,
  compatibleReplacement,
  sameRelease,
  switchRelease,
} from './release-engine.mjs';

const env = process.env;
const instance = env.NP_INSTANCE_ID;
const origin = env.NP_PUBLIC_ORIGIN;
const hostRoot = env.NP_INSTALLER_HOST_ROOT;

if (
  env.NP_INSTALLER_ENABLED !== 'true' ||
  env.NP_MANAGED_ENABLED === 'true' ||
  env.NP_STORAGE !== 'postgres' ||
  !/^[a-f0-9]{32}$/.test(instance || '')
) {
  throw Error('INSTALLER_DISABLED');
}
validateHostRoot(hostRoot);

const sql = await connectPostgres(env);
const store = postgresStore(sql);
const lock = await sql.reserve();
let stop = false;
process.on('SIGTERM', () => {
  stop = true;
});
process.on('SIGINT', () => {
  stop = true;
});

const audit = (action, target) => ({
  id: randomUUID(),
  action,
  actor: 'installer-worker',
  target,
  createdAt: new Date().toISOString(),
});

let pid;
let configIngress;

async function fence() {
  const [x] = await lock`
    SELECT pg_backend_pid() AS pid,
           EXISTS(
             SELECT 1 FROM pg_locks
             WHERE locktype = 'advisory'
               AND pid = pg_backend_pid()
               AND classid = 0
               AND objid = 712031003
               AND objsubid = 1
               AND granted
           ) AS held
  `;
  if (x.pid !== pid || !x.held) throw Error('WORKER_LOCK_LOST');
}

async function update(id, fn) {
  await fence();
  return store.transact((s) => {
    const j = s.installerJob;
    if (j?.id !== id || j.status !== 'RUNNING') throw Error('JOB_STATE_CHANGED');
    return fn(s, j);
  });
}

const policy = () => readFile('/policy/installer-trust.json', 'utf8').then(JSON.parse);
const cleanTemp = (p) => (p ? rm(p, { recursive: true, force: true }) : Promise.resolve());

function effectiveSpec(app) {
  if (!app?.installer) return null;
  const ov = app.resourceOverride;
  if (!ov || !Number.isInteger(ov.memory) || typeof ov.cpu !== 'number') return app.installer;
  return { ...app.installer, memory: ov.memory, cpu: ov.cpu };
}

function verifyUnsignedCapabilities(info, spec, job) {
  if (!info.unsigned) return;
  if (spec.database && job.approvedCapabilities?.database !== true) {
    throw Error('STATEFUL_CAPABILITY_CONFIRMATION_REQUIRED');
  }
  if (spec.storage && job.approvedCapabilities?.storage !== true) {
    throw Error('STATEFUL_CAPABILITY_CONFIRMATION_REQUIRED');
  }
}

async function handleDiagnosticRequest() {
  const state = await store.read();
  const req = state.installerDiagnosticRequest;
  if (!req) return false;
  const app = state.apps.find((a) => a.id === req.appId && a.installer);
  let diag;
  if (!app) {
    diag = {
      appId: req.appId,
      collectedAt: new Date().toISOString(),
      containerStatus: 'missing',
      startedAt: null,
      restartCount: 0,
      stats: null,
      logs: '应用不存在或已卸载。',
    };
  } else if (app.installer.kind === 'static') {
    diag = {
      appId: app.id,
      collectedAt: new Date().toISOString(),
      containerStatus: app.managed?.status === 'RUNNING' ? 'static-running' : 'static-stopped',
      startedAt: null,
      restartCount: 0,
      stats: null,
      logs: `零内存静态应用（${app.installer.basePath}），由平台共享 Nginx 直接分发，占用 0 MiB 容器内存。`,
    };
  } else {
    let secrets = [];
    if (app.installer.configuration) {
      try {
        const cfg = await loadConfiguration(app.installer);
        secrets = app.installer.configuration.filter((c) => c.secret).map((c) => cfg[c.name]).filter(Boolean);
      } catch {}
    }
    diag = await collectContainerDiagnostics(app.installer, { secrets });
  }
  await store.transact((s) => {
    if (s.installerDiagnosticRequest?.id === req.id) {
      delete s.installerDiagnosticRequest;
    }
    s.installerDiagnostics = diag;
    return { value: true };
  });
  return true;
}

async function handleAiRotateRequest() {
  const state = await store.read();
  const req = state.aiRotateRequest;
  if (!req?.appId) return false;
  await fence();
  await store.transact(async (s) => {
    if (s.aiRotateRequest?.id !== req.id) return { value: false };
    delete s.aiRotateRequest;
    const app = s.apps.find((a) => a.id === req.appId && a.installer?.ai === true);
    if (!app) return { value: false };
    await provisionAppAi(s, app.installer, { forceRotate: true });
    return { value: true, audit: audit('ai-client-rotated', app.id) };
  });
  return true;
}

async function handleRouteSyncRequest() {
  const state = await store.read();
  const req = state.installerRouteSyncRequest;
  if (!req?.appId) return false;
  await fence();
  const app = state.apps.find(
    (a) => a.id === req.appId && a.installer && ['RUNNING', 'SLEEPING', 'WAKING'].includes(a.managed?.status)
  );
  if (app) {
    const routes = installerRoutes(origin);
    const accessMode = app.accessMode || 'public';
    if (app.managed.status === 'RUNNING') {
      await routes.sync(effectiveSpec(app), { accessMode });
    } else {
      await routes.syncWake(effectiveSpec(app), { accessMode });
    }
  }
  await store.transact((s) => {
    if (s.installerRouteSyncRequest?.id !== req.id) return { value: false };
    delete s.installerRouteSyncRequest;
    return { value: true, ...(app ? { audit: audit('installer-route-synced', app.id) } : {}) };
  });
  return true;
}

const lastRxBytesByApp = new Map();
let lastPatrolMs = 0;
const PATROL_INTERVAL_MS = 60000;
const RX_ACTIVITY_THRESHOLD_BYTES = 2048;

async function listManagedContainers(excludeId = null) {
  const ids = (
    await command(['ps', '-aq', '--filter', 'label=np.managed=1', '--filter', `label=np.instance=${instance}`])
  )
    .split(/\s+/)
    .filter(Boolean)
    .filter((x) => !excludeId || !excludeId.startsWith(x));
  return ids.length ? JSON.parse(await command(['inspect', '--type', 'container', ...ids])) : [];
}

async function hibernateAppAndPersist(targetApp, reasonAuditAction) {
  const specToSleep = effectiveSpec(targetApp);
  await hibernateApp(specToSleep, {
    instance,
    origin,
    hostRoot,
    accessMode: targetApp.accessMode || 'public',
  });
  lastRxBytesByApp.delete(targetApp.id);
  const nowIso = new Date().toISOString();
  await store.transact((s) => {
    const a = s.apps.find((x) => x.id === targetApp.id && x.installer);
    if (a && ['RUNNING', 'WAKING'].includes(a.managed?.status)) {
      a.managed.status = 'SLEEPING';
      a.lastSleptAt = nowIso;
    }
    if (s.runtimeMetrics?.apps?.[targetApp.id]) {
      delete s.runtimeMetrics.apps[targetApp.id];
    }
    return { value: true, audit: audit(reasonAuditAction, targetApp.id) };
  });
}

async function ensureCapacityWithEviction(targetSpec, excludeAppId = null, excludeContainerId = null) {
  const lim = hostCapacityLimits(env);
  const state = await store.read();
  const gov = normalizeMemoryGovernance(state.memoryGovernance, lim);
  const elastic = gov.enabled && gov.elasticPool;
  const checkNow = async () => {
    const items = await listManagedContainers(excludeContainerId);
    await checkCapacity(targetSpec, items, '/routes', { env, elastic });
  };
  try {
    await checkNow();
    return { evicted: [], elastic };
  } catch (capErr) {
    if (!['HOST_MEMORY_LOW', 'LITE_CAPACITY_EXCEEDED'].includes(capErr?.message)) throw capErr;
    if (!gov.enabled || !gov.autoEvict) throw capErr;

    const candidates = selectLruEvictionCandidates(state.apps, {
      excludeAppId,
      now: Date.now(),
      wakeGraceMs: gov.wakeGraceSeconds * 1000,
    });
    const evicted = [];
    for (const victim of candidates) {
      try {
        await hibernateAppAndPersist(victim, 'memory-lru-evict');
        evicted.push(victim.id);
      } catch (e) {
        console.error('LRU_EVICT_FAILED', victim.id, e.message);
      }
      try {
        await checkNow();
        return { evicted, elastic };
      } catch (retryErr) {
        if (!['HOST_MEMORY_LOW', 'LITE_CAPACITY_EXCEEDED'].includes(retryErr?.message)) throw retryErr;
      }
    }
    const hasPinnedRunning = state.apps.some(
      (a) =>
        a.installer?.kind === 'native' &&
        a.managed?.status === 'RUNNING' &&
        a.id !== excludeAppId &&
        a.sleepPolicy === 'pinned'
    );
    if (hasPinnedRunning && capErr.message === 'HOST_MEMORY_LOW') {
      throw Error('HOST_MEMORY_LOW_ALL_PINNED');
    }
    throw capErr;
  }
}

async function handleWakeRequests() {
  const state = await store.read();
  const requests = state.wakeRequests;
  if (!requests || typeof requests !== 'object') return false;
  const now = Date.now();
  const entries = Object.entries(requests);
  const staleSlugs = entries
    .filter(([, r]) => r && ['READY', 'FAILED'].includes(r.status) && now - Date.parse(r.finishedAt || r.requestedAt || '') > 120000)
    .map(([slug]) => slug);
  if (staleSlugs.length) {
    await store.transact((s) => {
      if (s.wakeRequests) {
        for (const sl of staleSlugs) delete s.wakeRequests[sl];
      }
      return { value: true };
    });
  }
  const queued = entries.find(([, r]) => r?.status === 'QUEUED');
  if (!queued) return false;
  const [slug, req] = queued;
  const app = state.apps.find((a) => a.installer?.kind === 'native' && a.installer.slug === slug && !a.archived);
  if (!app) {
    await store.transact((s) => {
      if (s.wakeRequests?.[slug]?.id === req.id) delete s.wakeRequests[slug];
      return { value: true };
    });
    return true;
  }
  if (app.managed?.status === 'RUNNING') {
    await store.transact((s) => {
      if (s.wakeRequests?.[slug]?.id === req.id) {
        s.wakeRequests[slug].status = 'READY';
        s.wakeRequests[slug].finishedAt = new Date().toISOString();
      }
      return { value: true };
    });
    return true;
  }
  if (!['SLEEPING', 'WAKING'].includes(app.managed?.status)) {
    await store.transact((s) => {
      if (s.wakeRequests?.[slug]?.id === req.id) {
        s.wakeRequests[slug].status = 'FAILED';
        s.wakeRequests[slug].error = 'APP_NOT_SLEEPING';
        s.wakeRequests[slug].finishedAt = new Date().toISOString();
      }
      return { value: true };
    });
    return true;
  }

  await fence();
  await store.transact((s) => {
    const a = s.apps.find((x) => x.id === app.id && x.installer);
    if (a && a.managed?.status === 'SLEEPING') {
      a.managed.status = 'WAKING';
    }
    if (s.wakeRequests?.[slug]?.id === req.id) {
      s.wakeRequests[slug].status = 'WAKING';
      s.wakeRequests[slug].startedAt = new Date().toISOString();
    }
    return { value: true };
  });

  try {
    const specToWake = effectiveSpec(app);
    const inspectedRaw = await command(['inspect', '--type', 'container', containerName(specToWake)]);
    const inspected = inspectedRaw ? JSON.parse(inspectedRaw)[0] : null;
    await ensureCapacityWithEviction(specToWake, app.id, inspected?.Id || null);
    await wakeApp(specToWake, {
      instance,
      origin,
      hostRoot,
      accessMode: app.accessMode || 'public',
    });
    const nowIso = new Date().toISOString();
    lastRxBytesByApp.delete(app.id);
    await store.transact((s) => {
      const a = s.apps.find((x) => x.id === app.id && x.installer);
      if (a) {
        a.managed.status = 'RUNNING';
        a.lastActiveAt = nowIso;
        a.lastWokenAt = nowIso;
      }
      if (s.wakeRequests?.[slug]?.id === req.id) {
        s.wakeRequests[slug].status = 'READY';
        s.wakeRequests[slug].finishedAt = nowIso;
        delete s.wakeRequests[slug].error;
      }
      return { value: true, audit: audit('memory-on-demand-wake', app.id) };
    });
  } catch (e) {
    const code = /^[A-Z_]{3,80}$/.test(e?.message) ? e.message : 'WAKE_FAILED';
    console.error('WAKE_APP_FAILED', app.id, code);
    const nowIso = new Date().toISOString();
    await store.transact((s) => {
      const a = s.apps.find((x) => x.id === app.id && x.installer);
      if (a && a.managed?.status === 'WAKING') {
        a.managed.status = 'SLEEPING';
      }
      if (s.wakeRequests?.[slug]?.id === req.id) {
        s.wakeRequests[slug].status = 'FAILED';
        s.wakeRequests[slug].error = code;
        s.wakeRequests[slug].finishedAt = nowIso;
      }
      return { value: true, audit: audit('memory-wake-failed', app.id) };
    });
  }
  return true;
}

async function runMemoryGovernancePatrol() {
  const now = Date.now();
  if (now - lastPatrolMs < PATROL_INTERVAL_MS) return false;
  lastPatrolMs = now;
  const state = await store.read();
  // Avoid racing with an actively running install/upgrade/uninstall job.
  if (state.installerJob && ['QUEUED', 'RUNNING'].includes(state.installerJob.status)) return false;

  const lim = hostCapacityLimits(env);
  const gov = normalizeMemoryGovernance(state.memoryGovernance, lim);
  const runningNative = state.apps.filter(
    (a) => !a.archived && a.installer?.kind === 'native' && a.managed?.status === 'RUNNING'
  );
  const memInfo = await readHostMemInfo();
  const containerToApp = new Map(runningNative.map((a) => [containerName(a.installer), a]));
  const statsByContainer = runningNative.length
    ? await collectContainerStats([...containerToApp.keys()])
    : {};

  const nowIso = new Date(now).toISOString();
  const activeAppIds = new Set();
  const appMetrics = {};

  for (const [cName, a] of containerToApp.entries()) {
    const st = statsByContainer[cName];
    if (!st) continue;
    appMetrics[a.id] = {
      memMiB: st.memMiB,
      cpuPercent: st.cpuPercent,
      rxBytes: st.rxBytes,
    };
    const prevRx = lastRxBytesByApp.get(a.id);
    if (prevRx === undefined) {
      // First observation after start/restart: seed baseline without forcing false idle.
      lastRxBytesByApp.set(a.id, st.rxBytes);
      if (!a.lastActiveAt) activeAppIds.add(a.id);
    } else if (st.rxBytes - prevRx >= RX_ACTIVITY_THRESHOLD_BYTES || st.rxBytes < prevRx) {
      lastRxBytesByApp.set(a.id, st.rxBytes);
      activeAppIds.add(a.id);
    }
  }
  for (const existingId of [...lastRxBytesByApp.keys()]) {
    if (!runningNative.some((a) => a.id === existingId)) {
      lastRxBytesByApp.delete(existingId);
    }
  }

  await store.transact((s) => {
    for (const a of s.apps) {
      if (activeAppIds.has(a.id)) {
        a.lastActiveAt = nowIso;
      }
    }
    s.runtimeMetrics = {
      sampledAt: nowIso,
      hostMemory: memInfo,
      apps: appMetrics,
    };
    return { value: true };
  });

  if (!gov.enabled) return false;

  const refreshed = await store.read();
  // 1. Emergency low-memory guard (proactive iOS Jetsam protection before Linux OOM killer).
  if (gov.autoEvict && memInfo && memInfo.memAvailableMiB < lim.emergencyFreeMiB) {
    const victims = selectLruEvictionCandidates(refreshed.apps, {
      now,
      wakeGraceMs: gov.wakeGraceSeconds * 1000,
    });
    if (victims.length) {
      await hibernateAppAndPersist(victims[0], 'memory-emergency-sleep').catch((e) =>
        console.error('EMERGENCY_SLEEP_FAILED', victims[0].id, e.message)
      );
      return true;
    }
  }

  // 2. Idle auto-hibernation (default 30 minutes).
  if (gov.idleSleepMinutes > 0) {
    const idleApps = selectIdleSleepCandidates(refreshed.apps, {
      idleSleepMinutes: gov.idleSleepMinutes,
      now,
    });
    for (const idleApp of idleApps) {
      await hibernateAppAndPersist(idleApp, 'memory-idle-sleep').catch((e) =>
        console.error('IDLE_SLEEP_FAILED', idleApp.id, e.message)
      );
    }
    return idleApps.length > 0;
  }

  return false;
}

async function tick() {
  await fence();
  await handleDiagnosticRequest().catch((e) => console.error('DIAGNOSTICS_FAILED', e.message));
  await handleAiRotateRequest().catch((e) => console.error('AI_ROTATE_FAILED', e.message));
  await handleRouteSyncRequest().catch((e) => console.error('ROUTE_SYNC_FAILED', e.message));
  if (await handleWakeRequests().catch((e) => { console.error('WAKE_HANDLER_FAILED', e.message); return false; })) {
    return true;
  }
  await runMemoryGovernancePatrol().catch((e) => console.error('MEMORY_PATROL_FAILED', e.message));
  if ((await store.read()).installerJob?.status !== 'QUEUED') return false;

  const j = await store.transact((s) => {
    const job = s.installerJob;
    if (job?.status !== 'QUEUED') return { value: null };
    job.status = 'RUNNING';
    job.step = 'VERIFY';
    const claimed = structuredClone(job);
    delete job.configEnvelope;
    return { value: claimed, audit: audit('installer-claim', job.id) };
  });
  if (!j) return false;

  let reserved = false;
  let temp;
  let oldTemp;
  let packagePath;
  let spec;
  let app;
  let createdArchive = false;
  let sideEffects = false;
  let finalized = false;
  const discard = [];

  const progress = (step) => {
    if (['PUBLISH_ARTIFACT', 'SWITCH_REMOVE_OLD', 'REMOVE_ROUTE', 'PROVISION_DATABASE', 'ROTATE_CONFIG'].includes(step)) {
      sideEffects = true;
    }
    return update(j.id, (_, r) => {
      r.step = step;
      return { value: true };
    });
  };

  let configMetaSnapshot = null;
  const ctx = {
    instance,
    origin,
    hostRoot,
    progress,
    provision: (s, opts) => provisionDatabase(s, { ...opts, reuseExisting: j.reuseRetainedData === true }),
    migrate: applyDatabaseSchema,
  };

  try {
    if (j.operation === 'purge-retained') {
      const state = await store.read();
      if (state.apps.some((a) => a.id === j.appId)) throw Error('APP_STILL_INSTALLED');
      const entry = (state.retainedResources ?? []).find((x) => x.appId === j.appId);
      if (!entry) throw Error('RETAINED_RESOURCE_NOT_FOUND');
      if (entry.database) {
        await progress('PURGE_DATABASE');
        await purgeDatabase(j.appId, { env });
      }
      if (entry.storage?.mode === 'directory') {
        await progress('PURGE_STORAGE');
        await purgeDirectoryStorage(j.appId);
      }
      await update(j.id, (s, r) => {
        s.retainedResources = (s.retainedResources ?? []).filter((x) => x.appId !== j.appId);
        r.status = 'SUCCEEDED';
        r.step = 'DONE';
        r.finishedAt = new Date().toISOString();
        return { value: true, audit: audit('installer-purged-retained', j.appId) };
      });
      finalized = true;
      return true;
    }

    if (['install', 'attach', 'upgrade'].includes(j.operation)) {
      if (j.marketRelease) {
        const d = verifyMarketJob(await store.read(), j);
        await progress('DOWNLOAD_RELEASE');
        packagePath = await downloadRelease(
          d,
          `/installer-incoming/${j.id}.${d.format === 2 ? 'zip' : 'npkg'}`,
          { diskRoot: '/installer' }
        );
        await fence();
      } else {
        packagePath = `/installer-incoming/${j.id}.npkg`;
      }

      const path = await archivePackage(packagePath, j.id);
      createdArchive = true;
      if (j.marketRelease && (await shaFile(path)) !== j.marketRelease.sha256) {
        throw Error('MARKET_PACKAGE_DIGEST_MISMATCH');
      }

      const existingApp =
        j.operation === 'attach'
          ? (await store.read()).apps.find((a) => a.id === j.appId && a.installer)
          : null;
      const p = await inspectAndExtract(
        path,
        await policy(),
        j.id,
        existingApp?.installer?.image ? { pinnedImage: existingApp.installer.image } : {}
      );
      temp = p.temp;
      spec = p.s;

      {
        const current = await store.read();
        if (localInstallerBlocked(current) || localConflict(current, spec.appId) || fleetPathReserved(current, spec.basePath)) {
          throw Error('FLEET_INSTALLER_CONFLICT');
        }
      }

      if (j.marketRelease) {
        if (j.marketRelease.format === 1 && p.info.unsigned) throw Error('MARKET_UNSIGNED_ZIP_FORBIDDEN');
        checkReleaseBinding(j.marketRelease, p.info);
        verifyMarketJob(await store.read(), j);
      }

      if (j.operation !== 'attach') {
        verifyUnsignedCapabilities(p.info, spec, j);
      }
      if ((j.byDeployToken === true || (j.byMcpKey && spec.kind === 'native')) && j.operation === 'upgrade') {
        const targetForEscalation = (await store.read()).apps.find((a) => a.id === j.appId && a.installer);
        if (!targetForEscalation) throw Error('APP_NOT_FOUND');
        checkDeployTokenEscalation(targetForEscalation.installer, spec);
      }

      if (j.configEnvelope) {
        if (!configIngress || j.operation === 'attach' || !spec.configuration) {
          throw Error('APP_CONFIG_INGRESS_DISABLED');
        }
        // Retry writes must never replace a registered active or rollback release's configuration.
        const current = await store.read();
        if (j.operation === 'install' && current.apps.some((a) =>
          a.id === spec.appId || a.route?.basePath === spec.basePath || a.managed?.basePath === spec.basePath
        )) throw Error('APP_OR_ROUTE_CONFLICT');
        if (j.operation === 'upgrade') {
          const target = current.apps.find((a) => a.id === j.appId && a.installer);
          if (!target || target.managed?.status !== 'RUNNING') throw Error('INSTALLER_STATE_CONFLICT');
          compatibleReplacement(target.installer, spec, 'upgrade');
          if (!target.releaseArchive) throw Error('BASELINE_ARCHIVE_REQUIRED');
        }
        if (current.apps.some((a) => [a.installer, a.previousRelease?.spec].some((r) =>
          r?.appId === spec.appId && r.manifestDigest === spec.manifestDigest
        ))) throw Error('APP_CONFIG_RELEASE_IN_USE');
        const values = decryptApplicationConfiguration(j.configEnvelope, j.id, spec, configIngress);
        configMetaSnapshot = extractPublicConfig(spec.configuration, values);
        await provisionConfiguration(spec, values);
        delete j.configEnvelope;
      }

      if (j.operation === 'install') {
        await update(j.id, (state, r) => {
          const m = p.info.index.manifest;
          if (localInstallerBlocked(state) || localConflict(state, m.id) || fleetPathReserved(state, spec.basePath)) {
            throw Error('FLEET_INSTALLER_CONFLICT');
          }
          if (
            state.apps.length >= 200 ||
            state.apps.some((a) => a.id === m.id || a.route?.basePath === spec.basePath || a.managed?.basePath === spec.basePath)
          ) {
            throw Error('APP_OR_ROUTE_CONFLICT');
          }
          const initAccess = ['public', 'authenticated', 'granted', 'admin'].includes(j.initialAccessMode)
            ? j.initialAccessMode
            : undefined;
          state.apps.push({
            id: m.id,
            name: m.name,
            description: m.description,
            category: '其他',
            url: origin + spec.basePath + '/',
            version: m.version,
            ...(spec.icon ? { icon: spec.icon } : {}),
            ...(initAccess ? { accessMode: initAccess } : {}),
            visible: false,
            archived: false,
            managementMode: 'managed',
            releases: [],
            config: {},
            ...(configMetaSnapshot ? configMetaSnapshot : {}),
            createdAt: new Date().toISOString(),
            installer: spec,
            managed: { ...spec, status: 'INSTALLING' },
          });
          r.appId = m.id;
          return { value: true, audit: audit('installer-reserve', m.id) };
        });
        reserved = true;
        if (j.freshRetainedData === true) {
          const retainedEntry = ((await store.read()).retainedResources ?? []).find((x) => x.appId === spec.appId);
          if (retainedEntry?.database || spec.database === 'postgresql') {
            await progress('PURGE_DATABASE');
            await purgeDatabase(spec.appId, { env }).catch(() => {});
          }
          if (retainedEntry?.storage?.mode === 'directory' || spec.storageMode === 'directory') {
            await progress('PURGE_STORAGE');
            await purgeDirectoryStorage(spec.appId).catch(() => {});
          }
          await update(j.id, (state) => {
            if (Array.isArray(state.retainedResources)) {
              state.retainedResources = state.retainedResources.filter((x) => x.appId !== spec.appId);
            }
            return { value: true };
          });
        }
        if (spec.auth === true && spec.kind === 'native') {
          await update(j.id, async (state) => {
            const a = state.apps.find((x) => x.id === spec.appId);
            if (!a) throw Error('APP_NOT_FOUND');
            await provisionAppIdentity(state, spec, { appCreatedAt: a.createdAt, origin });
            return { value: true };
          });
        }
        if (spec.ai === true) {
          await update(j.id, async (state) => {
            await provisionAppAi(state, spec);
            return { value: true };
          });
        }
      } else {
        app = (await store.read()).apps.find((a) => a.id === j.appId && a.installer);
        if (!app || app.managed.status !== 'RUNNING') throw Error('INSTALLER_STATE_CONFLICT');

        if (j.operation === 'attach') {
          if (app.releaseArchive || !sameRelease(app.installer, spec)) {
            throw Error('BASELINE_RELEASE_MISMATCH');
          }
          await update(j.id, (s, r) => {
            const a = s.apps.find((x) => x.id === app.id);
            if (!a || a.releaseArchive || !sameRelease(a.installer, spec)) {
              throw Error('APP_STATE_CHANGED');
            }
            a.releaseArchive = j.id;
            r.status = 'SUCCEEDED';
            r.step = 'DONE';
            r.finishedAt = new Date().toISOString();
            return { value: true, audit: audit('installer-baseline-attached', a.id) };
          });
          finalized = true;
          await cleanTemp(temp);
          await unlink(packagePath).catch(() => {});
          return true;
        }
      }
    } else {
      app = (await store.read()).apps.find((a) => a.id === j.appId && a.installer);
      if (!app) throw Error('APP_NOT_FOUND');
      spec = app.installer;

      if (['rollback', 'rollback-data'].includes(j.operation)) {
        if (!app.previousRelease || !app.releaseArchive || app.managed.status !== 'RUNNING') {
          throw Error('INSTALLER_STATE_CONFLICT');
        }
        const p = await inspectAndExtract(archivePath(app.previousRelease.archive), await policy(), j.id, {
          pinnedImage: app.previousRelease.spec.image,
        });
        temp = p.temp;
        spec = p.s;
        if (!sameRelease(spec, app.previousRelease.spec)) throw Error('ARCHIVE_SPEC_MISMATCH');
      } else {
        reserved = ![
          'start',
          'stop',
          'sleep',
          'force-uninstall',
          'backup-data',
          'restore-data',
          'backup-db',
          'restore-db',
          'backup-state',
          'restore-state',
          'rotate-config',
          'update-resources',
        ].includes(j.operation);
        if (j.operation === 'start' && spec.kind === 'native' && !runtimeSpecApproved(await policy(), spec)) {
          throw Error('RUNTIME_NOT_APPROVED');
        }
      }
    }

    if (j.operation === 'update-resources') {
      if (!app || app.installer.kind !== 'native' || !['RUNNING', 'STOPPED', 'SLEEPING'].includes(app.managed.status)) {
        throw Error('INSTALLER_STATE_CONFLICT');
      }
      const lim = hostCapacityLimits(env);
      const gov = normalizeMemoryGovernance((await store.read()).memoryGovernance, lim);
      const isAutoMode = j.mode === 'auto';
      const elasticTarget = isAutoMode ? resolveElasticResources(app.installer, lim, null) : null;
      const nextMemory = isAutoMode ? elasticTarget.memory : Number(j.memory);
      const nextCpu = isAutoMode ? elasticTarget.cpu : Math.round(Number(j.cpu) * 100) / 100;
      if (
        !Number.isInteger(nextMemory) ||
        nextMemory < 128 ||
        nextMemory > lim.maxAppMemoryMiB ||
        !Number.isFinite(nextCpu) ||
        nextCpu < 0.1 ||
        nextCpu > lim.maxAppCpu
      ) {
        throw Error('RESOURCE_LIMIT_INVALID');
      }
      const curSpec = effectiveSpec(app);
      const nextSpec = { ...curSpec, memory: nextMemory, cpu: nextCpu };
      const c = JSON.parse((await command(['inspect', '--type', 'container', containerName(curSpec)])) || '[]')[0];
      assertNative(c, curSpec, instance, hostRoot);
      if (c.State.Running) {
        const ids = (
          await command(['ps', '-aq', '--filter', 'label=np.managed=1', '--filter', `label=np.instance=${instance}`])
        )
          .split(/\s+/)
          .filter(Boolean);
        const all = ids.length ? JSON.parse(await command(['inspect', '--type', 'container', ...ids])) : [];
        await checkCapacity(
          nextSpec,
          all.filter((x) => x.Id !== c.Id),
          '/routes',
          { env, previousMemoryMiB: curSpec.memory, elastic: gov.enabled && gov.elasticPool }
        );
      }
      const memInfo = await readHostMemInfo();
      const effectiveSwapMiB = memInfo && memInfo.swapTotalMiB > 0 ? lim.pluginSwapMiB : 0;
      await progress('UPDATE_RESOURCES');
      await command([
        'update',
        '--memory',
        `${nextMemory}m`,
        '--memory-swap',
        `${nextMemory + effectiveSwapMiB}m`,
        '--cpus',
        String(nextCpu),
        containerName(curSpec),
      ]);
      const updated = JSON.parse((await command(['inspect', '--type', 'container', containerName(curSpec)])) || '[]')[0];
      assertNative(updated, nextSpec, instance, hostRoot);
      await writeInstallerSpec(nextSpec);
      await update(j.id, (s, r) => {
        const a = s.apps.find((x) => x.id === app.id);
        if (!a || !sameRelease(a.installer, app.installer)) throw Error('APP_STATE_CHANGED');
        a.resourceOverride = { memory: nextMemory, cpu: nextCpu, mode: isAutoMode ? 'auto' : 'custom' };
        a.managed.memory = nextMemory;
        a.managed.cpu = nextCpu;
        r.status = 'SUCCEEDED';
        r.step = 'DONE';
        r.finishedAt = new Date().toISOString();
        return { value: true, audit: audit('installer-update-resources', a.id) };
      });
      return true;
    }

    if (j.operation === 'rotate-config') {
      if (
        !app ||
        !configIngress ||
        !j.configEnvelope ||
        !spec.configuration ||
        !app.releaseArchive ||
        !['RUNNING', 'STOPPED'].includes(app.managed.status)
      ) {
        throw Error('APP_CONFIG_ROTATION_STATE_CONFLICT');
      }
      const trust = await policy();
      const verified = specFrom(await inspectAppPackage(archivePath(app.releaseArchive), trust), trust, {
        pinnedImage: spec.image,
      });
      if (!sameRelease(verified, spec) || !runtimeSpecApproved(trust, spec)) {
        throw Error('ARCHIVE_SPEC_MISMATCH');
      }
      let existingValues;
      if (j.keepExistingSecrets === true) {
        existingValues = await loadConfiguration(spec);
      }
      const values = decryptApplicationConfiguration(j.configEnvelope, j.id, spec, configIngress, { existingValues });
      const rotatedMeta = extractPublicConfig(spec.configuration, values);
      delete j.configEnvelope;
      const result = await rotateRuntimeConfiguration(effectiveSpec(app), values, app.managed.status, { ctx });
      await update(j.id, (s, r) => {
        const a = s.apps.find((x) => x.id === app.id);
        if (!a || !sameRelease(a.installer, spec)) throw Error('APP_STATE_CHANGED');
        a.managed.status = result.status;
        if (!result.restored) {
          a.publicConfig = rotatedMeta.publicConfig;
          a.configuredKeys = rotatedMeta.configuredKeys;
        }
        r.status = result.restored ? 'FAILED' : 'SUCCEEDED';
        r.step = result.restored ? 'RESTORED' : 'DONE';
        if (result.restored) r.error = result.error;
        r.finishedAt = new Date().toISOString();
        return { value: true, audit: audit('installer-rotate-config', a.id) };
      });
      return true;
    }

    if (['backup-state', 'restore-state'].includes(j.operation)) {
      if (!app || !spec.database || !spec.storage || app.managed.status !== 'STOPPED' || (j.operation === 'restore-state' && !app.stateSnapshot)) {
        throw Error('APP_STATE_SNAPSHOT_CONFLICT');
      }
      const c = JSON.parse((await command(['inspect', '--type', 'container', containerName(spec)])) || '[]')[0];
      assertNative(c, effectiveSpec(app), instance, hostRoot);
      if (c.State.Running) throw Error('APP_STATE_SNAPSHOT_CONFLICT');

      let result;
      if (j.operation === 'backup-state') {
        await progress('DATA_SNAPSHOT');
        const files = await createStorageSnapshot(spec, j.id);
        await progress('DATABASE_SNAPSHOT');
        const db = await createDatabaseSnapshot(spec, j.id);
        result = { id: j.id, bytes: files.bytes + db.bytes, createdAt: new Date().toISOString() };
      } else {
        await verifyStorageSnapshot(spec, app.stateSnapshot.id);
        await verifyDatabaseSnapshot(spec, app.stateSnapshot.id);
        sideEffects = true;
        await progress('RESTORE_DATABASE');
        await restoreDatabaseSnapshot(spec, app.stateSnapshot.id, { restoreId: j.id });
        await progress('RESTORE_DATA');
        await restoreStorageSnapshot(spec, app.stateSnapshot.id, '/installer', j.id);
      }

      await update(j.id, (s, r) => {
        const a = s.apps.find((x) => x.id === app.id);
        if (!a || !sameRelease(a.installer, spec) || a.managed.status !== 'STOPPED') {
          throw Error('APP_STATE_CHANGED');
        }
        if (result) a.stateSnapshot = result;
        r.status = 'SUCCEEDED';
        r.step = 'DONE';
        r.finishedAt = new Date().toISOString();
        return { value: true, audit: audit('installer-' + j.operation, a.id) };
      });
      return true;
    }

    if (['backup-db', 'restore-db'].includes(j.operation)) {
      if (!app || !spec.database || spec.storage || app.managed.status !== 'STOPPED' || (j.operation === 'restore-db' && !app.databaseSnapshot)) {
        throw Error('APP_DB_SNAPSHOT_STATE_CONFLICT');
      }
      const c = JSON.parse((await command(['inspect', '--type', 'container', containerName(spec)])) || '[]')[0];
      assertNative(c, effectiveSpec(app), instance, hostRoot);
      if (c.State.Running) throw Error('APP_DB_SNAPSHOT_STATE_CONFLICT');

      if (j.operation === 'restore-db') {
        await verifyDatabaseSnapshot(spec, app.databaseSnapshot.id);
        sideEffects = true;
      }
      await progress('DATABASE_SNAPSHOT');
      const result =
        j.operation === 'backup-db'
          ? await createDatabaseSnapshot(spec, j.id)
          : await restoreDatabaseSnapshot(spec, app.databaseSnapshot.id, { restoreId: j.id });

      await update(j.id, (s, r) => {
        const a = s.apps.find((x) => x.id === app.id);
        if (!a || !sameRelease(a.installer, spec) || a.managed.status !== 'STOPPED') {
          throw Error('APP_STATE_CHANGED');
        }
        if (j.operation === 'backup-db') {
          a.databaseSnapshot = { ...result, createdAt: new Date().toISOString() };
        } else {
          r.retainedDatabase = result.retainedDatabase;
        }
        r.status = 'SUCCEEDED';
        r.step = 'DONE';
        r.finishedAt = new Date().toISOString();
        return { value: true, audit: audit('installer-' + j.operation, a.id) };
      });
      return true;
    }

    if (['backup-data', 'restore-data'].includes(j.operation)) {
      if (!app || !spec.storage || spec.database || app.managed.status !== 'STOPPED') {
        throw Error('APP_SNAPSHOT_STATE_CONFLICT');
      }
      const container = JSON.parse((await command(['inspect', '--type', 'container', containerName(spec)])) || '[]')[0];
      assertNative(container, effectiveSpec(app), instance, hostRoot);
      if (container.State.Running) throw Error('APP_SNAPSHOT_STATE_CONFLICT');

      if (j.operation === 'restore-data') {
        await verifyStorageSnapshot(spec, app.storageSnapshot.id);
        sideEffects = true;
      }
      await progress('DATA_SNAPSHOT');
      const result =
        j.operation === 'backup-data'
          ? await createStorageSnapshot(spec, j.id)
          : await restoreStorageSnapshot(spec, app.storageSnapshot.id);

      await update(j.id, (s, r) => {
        const a = s.apps.find((x) => x.id === app.id);
        if (!a || !sameRelease(a.installer, spec) || a.managed.status !== 'STOPPED') {
          throw Error('APP_STATE_CHANGED');
        }
        if (j.operation === 'backup-data') {
          a.storageSnapshot = { ...result, createdAt: new Date().toISOString() };
        }
        r.status = 'SUCCEEDED';
        r.step = 'DONE';
        r.finishedAt = new Date().toISOString();
        return { value: true, audit: audit('installer-' + j.operation, a.id) };
      });
      return true;
    }

    if (j.operation === 'upgrade' && spec.auth === true && spec.kind === 'native') {
      await update(j.id, async (state) => {
        const a = state.apps.find((x) => x.id === app.id);
        if (!a) throw Error('APP_NOT_FOUND');
        await provisionAppIdentity(state, spec, { appCreatedAt: a.createdAt, origin });
        return { value: true };
      });
    }
    if (j.operation === 'upgrade' && spec.ai === true) {
      await update(j.id, async (state) => {
        await provisionAppAi(state, spec);
        return { value: true };
      });
    }

    if (['upgrade', 'rollback', 'rollback-data'].includes(j.operation)) {
      compatibleReplacement(app.installer, spec, j.operation);
      if (!app.releaseArchive) throw Error('BASELINE_ARCHIVE_REQUIRED');
      const old = await inspectAndExtract(archivePath(app.releaseArchive), await policy(), j.id + '-old', {
        pinnedImage: app.installer.image,
      });
      oldTemp = old.temp;
      if (!sameRelease(app.installer, old.s)) throw Error('ARCHIVE_SPEC_MISMATCH');

      // Preserve both archives until the catalog transaction confirms a result.
      const result = await switchRelease(effectiveSpec(app), spec, {
        oldPrepared: oldTemp,
        newPrepared: temp,
        ctx: { ...ctx, accessMode: app.accessMode || 'public' },
        operation: j.operation,
        rollbackState: j.operation === 'rollback-data' ? app.previousRelease : null,
      });

      await update(j.id, (s, r) => {
        const a = s.apps.find((x) => x.id === app.id);
        if (!a || !sameRelease(a.installer, app.installer)) throw Error('APP_STATE_CHANGED');
        r.status = result.restored ? 'FAILED' : 'SUCCEEDED';
        r.step = result.restored ? 'RESTORED' : 'DONE';
        r.finishedAt = new Date().toISOString();

        if (result.restored) {
          r.error = result.error;
          if (result.snapshot) a.storageSnapshot = { ...result.snapshot, createdAt: new Date().toISOString() };
          if (result.dbSnapshot) a.databaseSnapshot = { ...result.dbSnapshot, createdAt: new Date().toISOString() };
          if (result.snapshot && result.dbSnapshot && result.snapshot.id === result.dbSnapshot.id) {
            a.stateSnapshot = {
              id: result.snapshot.id,
              bytes: result.snapshot.bytes + result.dbSnapshot.bytes,
              createdAt: new Date().toISOString(),
            };
          }
        } else {
          a.previousRelease = {
            archive: a.releaseArchive,
            spec: a.installer,
            ...(result.snapshot ? { snapshot: result.snapshot } : {}),
            ...(result.dbSnapshot ? { dbSnapshot: result.dbSnapshot } : {}),
          };
          delete a.storageSnapshot;
          delete a.databaseSnapshot;
          delete a.stateSnapshot;
          delete a.resourceOverride;
          a.releaseArchive = j.operation === 'upgrade' ? j.id : app.previousRelease.archive;
          a.installer = spec;
          a.managed = { ...spec, status: 'RUNNING' };
          a.version = spec.version;
          if (!a.icon && spec.icon) a.icon = spec.icon;
          if (configMetaSnapshot) {
            a.publicConfig = configMetaSnapshot.publicConfig;
            a.configuredKeys = configMetaSnapshot.configuredKeys;
          }
        }
        return {
          value: true,
          audit: audit(result.restored ? 'installer-release-restored' : 'installer-release-switched', a.id),
        };
      });
      finalized = true;

      if (result.restored && createdArchive) discard.push(j.id);
      if (!result.restored && j.operation === 'upgrade' && app.previousRelease?.archive) {
        discard.push(app.previousRelease.archive);
      }
    } else {
      const lim = hostCapacityLimits(env);
      const gov = normalizeMemoryGovernance((await store.read()).memoryGovernance, lim);
      const elastic = gov.enabled && gov.elasticPool;
      const memInfo = await readHostMemInfo();
      const effectiveSwapMiB = memInfo && memInfo.swapTotalMiB > 0 ? lim.pluginSwapMiB : 0;
      let elasticApplied = null;
      let runtimeSpec = j.operation === 'install' ? spec : effectiveSpec(app);
      if (j.operation === 'install' && spec.kind === 'native' && elastic) {
        elasticApplied = resolveElasticResources(spec, lim, null);
        runtimeSpec = { ...spec, memory: elasticApplied.memory, cpu: elasticApplied.cpu };
      }
      if (
        ['install', 'start'].includes(j.operation) &&
        runtimeSpec.kind === 'native' &&
        j.startMode !== 'stopped' &&
        gov.enabled &&
        gov.autoEvict
      ) {
        try {
          const curContainer =
            j.operation === 'start'
              ? JSON.parse((await command(['inspect', '--type', 'container', containerName(runtimeSpec)])) || '[]')[0]
              : null;
          await ensureCapacityWithEviction(runtimeSpec, app?.id || spec.appId, curContainer?.Id || null);
        } catch (evictErr) {
          if (j.operation !== 'install' || j.startMode === 'strict') throw evictErr;
        }
      }
      const isForceUninstall = j.operation === 'force-uninstall';
      const shouldPurgeData = isForceUninstall && j.purgeData === true;
      const initialAccess = ['public', 'authenticated', 'granted', 'admin'].includes(j.initialAccessMode)
        ? j.initialAccessMode
        : 'public';
      const result = await activate(runtimeSpec, j.operation, {
        ...ctx,
        prepared: temp,
        swapMiB: effectiveSwapMiB,
        elastic,
        accessMode: app?.accessMode || (j.operation === 'install' ? initialAccess : 'public'),
        allowColdStandby: j.operation === 'install' && j.startMode !== 'strict',
        standbyAsSleeping: gov.enabled && j.operation === 'install' && j.startMode !== 'stopped',
        startMode: j.startMode || 'auto',
        ...((j.operation === 'uninstall' && j.confirmDatabaseRetain === true) || isForceUninstall
          ? { preserveDatabase: true }
          : {}),
      });
      if (result === 'REMOVED' && shouldPurgeData) {
        if (app.installer.database) {
          await progress('PURGE_DATABASE');
          await purgeDatabase(app.id, { env });
        }
        if (app.installer.storageMode === 'directory') {
          await progress('PURGE_STORAGE');
          await purgeDirectoryStorage(app.id);
        }
        if (app.installer.appData || app.installer.appFiles) {
          const appHash = createHash('sha256').update(app.id).digest('hex');
          const sdkRoot = env.NP_APP_SDK_DIR || '/installer-incoming/.openinfinite-app-sdk';
          await rm(join(sdkRoot, 'data', appHash), { recursive: true, force: true }).catch(() => {});
          await rm(join(sdkRoot, 'files', appHash), { recursive: true, force: true }).catch(() => {});
        }
      }
      await update(j.id, (s, r) => {
        const a = s.apps.find((x) => x.id === spec.appId && x.installer);
        if (!a) throw Error('APP_NOT_FOUND');
        r.status = 'SUCCEEDED';
        r.step = 'DONE';
        r.finishedAt = new Date().toISOString();
        if (result === 'REMOVED') {
          discard.push(a.releaseArchive, a.previousRelease?.archive);
          if (shouldPurgeData) {
            if (Array.isArray(s.retainedResources)) {
              s.retainedResources = s.retainedResources.filter((x) => x.appId !== a.id);
            }
          } else if (a.installer.database || a.installer.storage) {
            const retained = {
              appId: a.id,
              slug: a.installer.slug,
              name: a.name,
              uninstalledAt: new Date().toISOString(),
              ...(a.installer.database ? { database: databaseIdentity(a.id) } : {}),
              ...(a.installer.storage
                ? { storage: { mode: a.installer.storageMode || 'volume', quotaMiB: a.installer.storage.quotaMiB } }
                : {}),
            };
            s.retainedResources = [
              retained,
              ...(s.retainedResources ?? []).filter((x) => x.appId !== a.id),
            ].slice(0, 50);
          }
          s.apps = s.apps.filter((x) => x.id !== a.id);
          clearAppIdentity(s, a.id, { remove: true });
          clearAppAi(s, a.id);
          if (s.wakeRequests?.[a.installer.slug]) delete s.wakeRequests[a.installer.slug];
          if (s.runtimeMetrics?.apps?.[a.id]) delete s.runtimeMetrics.apps[a.id];
        } else {
          const nowIso = new Date().toISOString();
          a.managed.status = result;
          if (elasticApplied) {
            a.resourceOverride = { memory: elasticApplied.memory, cpu: elasticApplied.cpu, mode: 'auto' };
            a.managed.memory = elasticApplied.memory;
            a.managed.cpu = elasticApplied.cpu;
          }
          if (result === 'RUNNING') {
            a.lastActiveAt = nowIso;
            a.lastWokenAt = nowIso;
          } else if (result === 'SLEEPING') {
            a.lastSleptAt = nowIso;
            lastRxBytesByApp.delete(a.id);
            if (s.runtimeMetrics?.apps?.[a.id]) delete s.runtimeMetrics.apps[a.id];
          } else if (result === 'STOPPED') {
            clearAppIdentity(s, a.id);
            lastRxBytesByApp.delete(a.id);
            if (s.runtimeMetrics?.apps?.[a.id]) delete s.runtimeMetrics.apps[a.id];
          }
          if (j.operation === 'install') {
            a.visible = result === 'RUNNING' || result === 'SLEEPING';
            a.releaseArchive = j.id;
            if (result === 'STOPPED') {
              r.step = 'INSTALLED_STOPPED';
            } else if (result === 'SLEEPING') {
              r.step = 'INSTALLED_SLEEPING';
            }
            if (Array.isArray(s.retainedResources)) {
              s.retainedResources = s.retainedResources.filter((x) => x.appId !== a.id);
            }
          }
        }
        return { value: true, audit: audit('installer-succeeded', spec.appId) };
      });
      finalized = true;
      if (result === 'REMOVED') {
        await removeIdentityFile(spec.appId).catch(() => {});
        await removeAiFile(spec.appId).catch(() => {});
      }
    }

    for (const id of discard) {
      await removeArchive(id).catch((e) => console.error('ARCHIVE_CLEANUP_REQUIRED', id, e.code));
    }
    await cleanTemp(temp).catch(() => {});
    await cleanTemp(oldTemp).catch(() => {});
    if (packagePath) await unlink(packagePath).catch(() => {});
  } catch (e) {
    if (finalized) {
      console.error('POST_COMMIT_CLEANUP_REQUIRED', j.id);
      return true;
    }
    const code = /^[A-Z_]{3,80}$/.test(e.message) ? e.message : 'INSTALLER_EXECUTION_ERROR';
    let clean = !sideEffects && !reserved;
    if (reserved && j.operation === 'install') {
      if (!sideEffects) {
        clean = true;
      } else if (!spec?.database) {
        try {
          await fence();
          await cleanupInstall(spec, { instance, origin, hostRoot });
          clean = true;
        } catch {}
      }
    }
    if (clean) {
      await cleanTemp(temp).catch(() => {});
      await cleanTemp(oldTemp).catch(() => {});
      if (createdArchive) await removeArchive(j.id).catch(() => {});
    }
    await update(j.id, (s, r) => {
      r.status = clean ? 'FAILED' : 'NEEDS_ATTENTION';
      r.error = code;
      r.finishedAt = new Date().toISOString();
      const a = s.apps.find((x) => x.id === r.appId && x.installer);
      if (a) {
        if (clean && reserved && j.operation === 'install') {
          s.apps = s.apps.filter((x) => x.id !== a.id);
          clearAppIdentity(s, a.id, { remove: true });
          clearAppAi(s, a.id);
        } else if (!clean) {
          a.visible = false;
          a.managed.status = 'NEEDS_ATTENTION';
        }
      }
      return { value: true, audit: audit('installer-' + r.status.toLowerCase(), r.appId || r.id) };
    });
    if (clean && packagePath) await unlink(packagePath).catch(() => {});
    console.error(j.id, code);
  }
  return true;
}

let held = false;
try {
  const [x] = await lock`SELECT pg_try_advisory_lock(712031003::bigint) AS locked`;
  held = x.locked;
  if (!held) throw Error('WORKER_ALREADY_ACTIVE');
  const [p] = await lock`SELECT pg_backend_pid() AS pid`;
  pid = p.pid;
  await fence();

  const startupPolicy = await policy();
  const configIngressDisabled =
    startupPolicy.enableConfigIngress === false || env.NP_APP_CONFIG_UI_ENABLED === 'false';
  if (!configIngressDisabled) {
    configIngress = await ensureConfigIngressKey();
  }

  await store.transact((s) => {
    if (configIngress) s.installerConfigKey = configPublicInfo(configIngress);
    else delete s.installerConfigKey;
    const j = s.installerJob;
    if (j?.status === 'RUNNING') {
      j.status = 'NEEDS_ATTENTION';
      j.error = 'INTERRUPTED_RECONCILIATION_REQUIRED';
      const a = s.apps.find((x) => x.id === j.appId && x.installer);
      if (a) {
        a.visible = false;
        a.managed.status = 'NEEDS_ATTENTION';
      }
    }
    // Recover any interrupted WAKING apps cleanly back to SLEEPING.
    for (const a of s.apps ?? []) {
      if (a.installer?.kind === 'native' && a.managed?.status === 'WAKING') {
        a.managed.status = 'SLEEPING';
      }
    }
    if (s.wakeRequests && typeof s.wakeRequests === 'object') {
      for (const req of Object.values(s.wakeRequests)) {
        if (req?.status === 'WAKING') {
          req.status = 'QUEUED';
        }
      }
    }
    return { value: true };
  });

  // Dedicated 1-connection PG LISTEN for sub-5ms on-demand wakeups (never starves the main pool).
  let listenSql = null;
  let wakeResolver = null;
  const triggerLoopWake = () => {
    if (wakeResolver) {
      const resolve = wakeResolver;
      wakeResolver = null;
      resolve();
    }
  };
  try {
    listenSql = await connectPostgres(env, { max: 1, idle_timeout: 0 });
    await listenSql.listen('openinfinite_wake', () => {
      triggerLoopWake();
    });
  } catch (listenErr) {
    console.error('WAKE_LISTEN_FALLBACK_POLL', listenErr?.message || 'LISTEN_UNAVAILABLE');
    if (listenSql) {
      await listenSql.end({ timeout: 2 }).catch(() => {});
      listenSql = null;
    }
  }

  try {
    while (!stop) {
      if (!(await tick())) {
        await new Promise((resolve) => {
          wakeResolver = resolve;
          const timer = setTimeout(() => {
            if (wakeResolver === resolve) wakeResolver = null;
            resolve();
          }, 1200);
          timer.unref?.();
        });
      }
    }
  } finally {
    if (listenSql) {
      await listenSql.end({ timeout: 3 }).catch(() => {});
    }
  }
} finally {
  if (held) await lock`SELECT pg_advisory_unlock(712031003::bigint)`.catch(() => {});
  lock.release();
  await sql.end({ timeout: 5 });
}
