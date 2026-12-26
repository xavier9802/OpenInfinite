// Shared iOS-style Memory Governance contracts & pure helpers used by Core, Worker, and UI.

export const VALID_SLEEP_POLICIES = ['auto', 'pinned'];
export const VALID_IDLE_SLEEP_MINUTES = [0, 5, 10, 15, 30, 60, 120];
export const REACHABLE_MANAGED_STATUSES = new Set(['RUNNING', 'SLEEPING', 'WAKING']);

export const DEFAULT_MEMORY_GOVERNANCE = {
  enabled: true,
  elasticPool: true,
  idleSleepMinutes: 30,
  autoEvict: true,
  wakeGraceSeconds: 60,
};

export function isReachableManagedStatus(status) {
  return typeof status === 'string' && REACHABLE_MANAGED_STATUSES.has(status);
}

export function appSleepPolicy(app) {
  return app?.sleepPolicy === 'pinned' ? 'pinned' : 'auto';
}

export function normalizeMemoryGovernance(raw, limits = null) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const defaultIdle =
    Number.isInteger(limits?.defaultIdleSleepMinutes) && VALID_IDLE_SLEEP_MINUTES.includes(limits.defaultIdleSleepMinutes)
      ? limits.defaultIdleSleepMinutes
      : DEFAULT_MEMORY_GOVERNANCE.idleSleepMinutes;
  const idleRaw = Number(src.idleSleepMinutes);
  const idleSleepMinutes =
    Number.isInteger(idleRaw) && VALID_IDLE_SLEEP_MINUTES.includes(idleRaw) ? idleRaw : defaultIdle;
  const graceRaw = Number(src.wakeGraceSeconds);
  const wakeGraceSeconds =
    Number.isInteger(graceRaw) && graceRaw >= 15 && graceRaw <= 600
      ? graceRaw
      : DEFAULT_MEMORY_GOVERNANCE.wakeGraceSeconds;
  return {
    enabled: src.enabled !== false,
    elasticPool: src.elasticPool !== false,
    idleSleepMinutes,
    autoEvict: src.autoEvict !== false,
    wakeGraceSeconds,
  };
}

export function appActivityTimestamp(app) {
  const candidates = [app?.lastActiveAt, app?.lastWokenAt, app?.updatedAt, app?.createdAt];
  for (const ts of candidates) {
    if (typeof ts === 'string' && ts) {
      const ms = Date.parse(ts);
      if (Number.isFinite(ms)) return ms;
    }
  }
  return 0;
}

/**
 * Select running native apps eligible for LRU memory-pressure eviction (iOS Jetsam style).
 * Excludes pinned apps, the target app, and apps recently woken within wakeGraceMs.
 */
export function selectLruEvictionCandidates(apps, { excludeAppId = null, now = Date.now(), wakeGraceMs = 60000 } = {}) {
  if (!Array.isArray(apps)) return [];
  return apps
    .filter((a) => {
      if (!a || a.archived || a.installer?.kind !== 'native') return false;
      if (a.managed?.status !== 'RUNNING') return false;
      if (excludeAppId && a.id === excludeAppId) return false;
      if (appSleepPolicy(a) === 'pinned') return false;
      const wokenAt = a.lastWokenAt ? Date.parse(a.lastWokenAt) : NaN;
      if (Number.isFinite(wokenAt) && now - wokenAt < wakeGraceMs) return false;
      return true;
    })
    .sort((a, b) => appActivityTimestamp(a) - appActivityTimestamp(b));
}

/**
 * Select running native apps that have been idle longer than idleSleepMinutes.
 */
export function selectIdleSleepCandidates(apps, { idleSleepMinutes = 30, now = Date.now() } = {}) {
  if (!Array.isArray(apps) || !Number.isInteger(idleSleepMinutes) || idleSleepMinutes <= 0) return [];
  const thresholdMs = idleSleepMinutes * 60 * 1000;
  return apps
    .filter((a) => {
      if (!a || a.archived || a.installer?.kind !== 'native') return false;
      if (a.managed?.status !== 'RUNNING') return false;
      if (appSleepPolicy(a) === 'pinned') return false;
      const last = appActivityTimestamp(a);
      return last > 0 && now - last >= thresholdMs;
    })
    .sort((a, b) => appActivityTimestamp(a) - appActivityTimestamp(b));
}

/** Parse Docker human size string (e.g., "118.5MiB", "1.2GiB", "940KiB", "45.2MB") into bytes. */
export function parseDockerBytes(raw) {
  if (typeof raw !== 'string') return 0;
  const m = raw.trim().match(/^(\d+(?:\.\d+)?)\s*(B|kB|KB|KiB|MB|MiB|GB|GiB|TB|TiB)$/i);
  if (!m) return 0;
  const val = Number(m[1]);
  if (!Number.isFinite(val)) return 0;
  const unit = m[2];
  const factors = {
    B: 1,
    b: 1,
    kB: 1000,
    KB: 1000,
    kb: 1000,
    KiB: 1024,
    kib: 1024,
    MB: 1000 ** 2,
    mb: 1000 ** 2,
    MiB: 1024 ** 2,
    mib: 1024 ** 2,
    GB: 1000 ** 3,
    gb: 1000 ** 3,
    GiB: 1024 ** 3,
    gib: 1024 ** 3,
    TB: 1000 ** 4,
    tb: 1000 ** 4,
    TiB: 1024 ** 4,
    tib: 1024 ** 4,
  };
  return Math.round(val * (factors[unit] ?? 1));
}

export function parseDockerSizeMiB(raw) {
  const bytes = parseDockerBytes(raw);
  return Math.round((bytes / (1024 * 1024)) * 10) / 10;
}

/**
 * Parse output of:
 *   docker stats --no-stream --format "{{.Name}}\t{{.MemUsage}}\t{{.NetIO}}\t{{.CPUPerc}}"
 */
export function parseDockerStatsOutput(stdout) {
  const out = {};
  if (typeof stdout !== 'string' || !stdout.trim()) return out;
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split('\t');
    if (parts.length < 4) continue;
    const [name, memUsage, netIo, cpuRaw] = parts;
    const [memUsedStr = '', memLimStr = ''] = memUsage.split('/').map((x) => x.trim());
    const [rxStr = '', txStr = ''] = netIo.split('/').map((x) => x.trim());
    const cpuNum = Number.parseFloat(String(cpuRaw || '').replace('%', '').trim());
    out[name.trim()] = {
      memMiB: parseDockerSizeMiB(memUsedStr),
      memLimitMiB: parseDockerSizeMiB(memLimStr),
      rxBytes: parseDockerBytes(rxStr),
      txBytes: parseDockerBytes(txStr),
      cpuPercent: Number.isFinite(cpuNum) ? Math.round(cpuNum * 10) / 10 : 0,
    };
  }
  return out;
}

/**
 * Compute elastic container burst limits for a native app when elastic pool is enabled.
 * Keeps explicit admin overrides (`resourceOverride.mode !== 'auto'`), otherwise grants a safe burst ceiling.
 */
export function resolveElasticResources(spec, limits, existingOverride = null) {
  if (!spec || spec.kind !== 'native') {
    return { memory: spec?.memory ?? 0, cpu: spec?.cpu ?? 0, mode: 'static' };
  }
  if (
    existingOverride &&
    existingOverride.mode !== 'auto' &&
    Number.isInteger(existingOverride.memory) &&
    typeof existingOverride.cpu === 'number'
  ) {
    return { memory: existingOverride.memory, cpu: existingOverride.cpu, mode: 'custom' };
  }
  const elasticMem = Math.min(
    limits?.maxAppMemoryMiB ?? 512,
    Math.max(Number(spec.memory) || 256, limits?.elasticAppMemoryMiB ?? 512)
  );
  const elasticCpu = Math.min(
    limits?.maxAppCpu ?? 1.0,
    Math.max(Number(spec.cpu) || 0.25, limits?.elasticAppCpu ?? 0.75)
  );
  return {
    memory: Math.round(elasticMem),
    cpu: Math.round(elasticCpu * 100) / 100,
    mode: 'auto',
  };
}
