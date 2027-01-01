import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  normalizeMemoryGovernance,
  selectLruEvictionCandidates,
  selectIdleSleepCandidates,
  parseDockerStatsOutput,
  resolveElasticResources,
} from '../../packages/contracts/memory-governance.mjs';
import { hostCapacityLimits } from '../../packages/contracts/host-capacity.mjs';
import { publicEntry, adminEntry } from '../../packages/contracts/routing.mjs';
import { checkCapacity } from '../../services/selfhost-worker/docker.mjs';
import { wakeRoute, installerRoutes } from '../../services/selfhost-worker/installer-engine.mjs';
import { publicApps, passwordHash, signSession, initial } from '../../apps/platform-web/lib/catalog.mjs';
import { runtimeWakeHandler, shouldTriggerWake } from '../../apps/platform-web/lib/runtime-wake.mjs';
import { installerHandler } from '../../apps/platform-web/lib/installer.mjs';

function makeMemoryStore(initialState) {
  let state = structuredClone(initialState);
  const notifications = [];
  const audits = [];
  return {
    notifications,
    audits,
    read: async () => structuredClone(state),
    transact: async (fn) => {
      const draft = structuredClone(state);
      const out = await fn(draft);
      state = draft;
      if (out?.audit) audits.push(out.audit);
      return out?.value;
    },
    notify: async (channel, payload) => {
      notifications.push({ channel, payload });
    },
    _setState: (fn) => {
      fn(state);
    },
  };
}

function makeNativeApp({
  id = 'com.example.medkb',
  slug = 'medkb',
  name = '青岩医学知识库',
  status = 'SLEEPING',
  sleepPolicy = 'auto',
  accessMode = 'public',
  lastActiveAt = '2026-12-26T10:00:00.000Z',
  lastWokenAt = null,
} = {}) {
  return {
    id,
    name,
    description: '测试原生应用',
    category: '知识管理',
    url: `https://oi.example.com/apps/${slug}/`,
    version: '1.0.0',
    visible: true,
    archived: false,
    accessMode,
    sleepPolicy,
    lastActiveAt,
    ...(lastWokenAt ? { lastWokenAt } : {}),
    createdAt: '2026-12-01T00:00:00.000Z',
    installer: {
      appId: id,
      slug,
      version: '1.0.0',
      kind: 'native',
      basePath: `/apps/${slug}`,
      frontend: '/',
      adminPath: '/admin',
      healthPath: `/apps/${slug}/api/health`,
      memory: 256,
      cpu: 0.25,
      manifestDigest: 'a'.repeat(64),
    },
    managed: {
      appId: id,
      slug,
      version: '1.0.0',
      kind: 'native',
      basePath: `/apps/${slug}`,
      frontend: '/',
      memory: 512,
      cpu: 0.75,
      status,
    },
    resourceOverride: { memory: 512, cpu: 0.75, mode: 'auto' },
  };
}

test('v1.2.2: memory governance defaults, LRU eviction ordering, idle detection, and docker stats parsing', () => {
  const lim = hostCapacityLimits({});
  assert.equal(lim.elasticAppMemoryMiB, 512);
  assert.equal(lim.emergencyFreeMiB, 160);
  assert.equal(lim.defaultIdleSleepMinutes, 30);

  const gov = normalizeMemoryGovernance({ idleSleepMinutes: 999, enabled: true }, lim);
  assert.equal(gov.enabled, true);
  assert.equal(gov.elasticPool, true);
  assert.equal(gov.idleSleepMinutes, 30);
  assert.equal(gov.autoEvict, true);

  const now = Date.parse('2026-12-26T12:00:00.000Z');
  const apps = [
    makeNativeApp({ id: 'app.pinned', slug: 'pinned', status: 'RUNNING', sleepPolicy: 'pinned', lastActiveAt: '2026-12-26T08:00:00.000Z' }),
    makeNativeApp({ id: 'app.oldest', slug: 'oldest', status: 'RUNNING', sleepPolicy: 'auto', lastActiveAt: '2026-12-26T10:00:00.000Z' }),
    makeNativeApp({ id: 'app.recent', slug: 'recent', status: 'RUNNING', sleepPolicy: 'auto', lastActiveAt: '2026-12-26T11:50:00.000Z' }),
    makeNativeApp({
      id: 'app.justwoken',
      slug: 'justwoken',
      status: 'RUNNING',
      sleepPolicy: 'auto',
      lastActiveAt: '2026-12-26T09:00:00.000Z',
      lastWokenAt: '2026-12-26T11:59:30.000Z',
    }),
    makeNativeApp({ id: 'app.sleeping', slug: 'sleeping', status: 'SLEEPING', sleepPolicy: 'auto', lastActiveAt: '2026-12-26T07:00:00.000Z' }),
  ];

  // LRU skips pinned, sleeping, excluded, and apps inside 60s wake grace period
  const victims = selectLruEvictionCandidates(apps, { excludeAppId: 'app.recent', now, wakeGraceMs: 60_000 });
  assert.deepEqual(victims.map((a) => a.id), ['app.oldest']);

  // Idle candidates (> 30 min) skip pinned & recently active apps
  const idle = selectIdleSleepCandidates(apps, { idleSleepMinutes: 30, now });
  assert.deepEqual(idle.map((a) => a.id), ['app.justwoken', 'app.oldest']);
  assert.deepEqual(selectIdleSleepCandidates(apps, { idleSleepMinutes: 0, now }), []);

  // Docker stats parsing
  const parsed = parseDockerStatsOutput(
    'np-app-medkb\t118.5MiB / 512MiB\t1.42MB / 84.3kB\t0.42%\n' +
      'np-app-canvix\t0.5GiB / 512MiB\t512B / 1.1kB\t12.50%\n'
  );
  assert.equal(parsed['np-app-medkb'].memMiB, 118.5);
  assert.equal(parsed['np-app-medkb'].rxBytes, 1420000);
  assert.equal(parsed['np-app-medkb'].cpuPercent, 0.4);
  assert.equal(parsed['np-app-canvix'].memMiB, 512);
  assert.equal(parsed['np-app-canvix'].rxBytes, 512);

  // Elastic pool resolution preserves explicit custom override, auto-grants elastic ceiling otherwise
  const autoRes = resolveElasticResources({ kind: 'native', memory: 256, cpu: 0.25 }, lim, null);
  assert.equal(autoRes.memory, 512);
  assert.equal(autoRes.cpu, 0.75);
  assert.equal(autoRes.mode, 'auto');
  const customRes = resolveElasticResources(
    { kind: 'native', memory: 256, cpu: 0.25 },
    lim,
    { memory: 384, cpu: 0.5, mode: 'custom' }
  );
  assert.equal(customRes.memory, 384);
  assert.equal(customRes.mode, 'custom');
});

test('v1.2.2: elastic checkCapacity governs by real MemAvailable rather than static burst ceiling sum', async () => {
  const fiveBurstContainers = Array.from({ length: 5 }, () => ({
    State: { Running: true },
    HostConfig: { Memory: 512 * 1048576, NanoCpus: 0.75 * 1e9 },
  }));
  const healthyDisk = { bavail: 20 * 1024 ** 3, bsize: 1 };

  // With elastic=true, 5x512=2560 MiB static burst sum succeeds if real MemAvailable is sufficient (600 MiB >= 160+192)
  await checkCapacity({ memory: 512, cpu: 0.75 }, fiveBurstContainers, '/routes', {
    env: {},
    elastic: true,
    meminfo: 'MemTotal: 2048000 kB\nMemAvailable: 614400 kB\n',
    disk: healthyDisk,
  });

  // Still strictly rejects when real MemAvailable drops below working-set reserve (160) + minFreeMiB (192) = 352 MiB
  await assert.rejects(
    checkCapacity({ memory: 512, cpu: 0.75 }, fiveBurstContainers, '/routes', {
      env: {},
      elastic: true,
      meminfo: 'MemTotal: 2048000 kB\nMemAvailable: 300000 kB\n',
      disk: healthyDisk,
    }),
    /HOST_MEMORY_LOW/
  );
});

test('v1.2.2: wakeRoute routes directly to core with forwardAuth for private apps and installerRoutes swaps live/wake atomically', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'oi-wake-routes-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const spec = {
    slug: 'medkb',
    basePath: '/apps/medkb',
    kind: 'native',
    pwa: false,
  };

  const pubWake = wakeRoute(spec, 'https://oi.example.com', { accessMode: 'public' });
  assert.equal(pubWake.http.services['np-app-medkb'].loadBalancer.servers[0].url, 'http://core:3000');
  assert.equal(pubWake.http.routers['np-app-medkb'].middlewares, undefined);

  // Private app MUST apply forwardAuth so anonymous scanners cannot wake it
  const privWake = wakeRoute(spec, 'https://oi.example.com', { accessMode: 'authenticated' });
  assert.deepEqual(privWake.http.routers['np-app-medkb'].middlewares, ['np-app-medkb-auth']);

  const routes = installerRoutes('https://oi.example.com', dir);
  await routes.publish(spec, { accessMode: 'authenticated' });
  assert.equal(await routes.isWake(spec), false);
  await routes.publishWake(spec, { accessMode: 'authenticated' });
  assert.equal(await routes.isWake(spec), true);
  assert.equal(await routes.owned(spec), true);
  await routes.publishLive(spec, { accessMode: 'authenticated' });
  assert.equal(await routes.isWake(spec), false);
  await routes.remove(spec);
  assert.equal(await routes.exists(spec), false);

  // Verify legacy v1.2.2 replacePathRegex wake route already on disk upgrades cleanly without ownership mismatch
  const { writeFile } = await import('node:fs/promises');
  const legacyV122Wake = {
    http: {
      routers: {
        'np-app-medkb': {
          rule: 'Host(`oi.example.com`) && (Path(`/apps/medkb`) || PathPrefix(`/apps/medkb/`))',
          entryPoints: ['websecure'],
          priority: 100,
          service: 'np-app-medkb',
          tls: { certResolver: 'le' },
          middlewares: ['np-app-medkb-wake-rewrite'],
        },
      },
      services: { 'np-app-medkb': { loadBalancer: { servers: [{ url: 'http://core:3000' }] } } },
      middlewares: {
        'np-app-medkb-wake-rewrite': {
          replacePathRegex: { regex: '^/apps/medkb(?:/(.*))?$', replacement: '/api/runtime/wake/medkb/$1' },
        },
      },
    },
  };
  await writeFile(join(dir, 'np-app-medkb.yml'), JSON.stringify(legacyV122Wake, null, 2) + '\n');
  assert.equal(await routes.owned(spec), true);
  assert.equal(await routes.isWake(spec), true);
  await routes.publishLive(spec, { accessMode: 'public' });
  assert.equal(await routes.isWake(spec), false);
  await routes.remove(spec);
});

test('v1.2.2: SLEEPING and WAKING apps remain seamlessly clickable in portal directory and adminEntry', () => {
  const sleeping = makeNativeApp({ id: 'app.sleep', slug: 'sleepy', status: 'SLEEPING' });
  const waking = makeNativeApp({ id: 'app.wake', slug: 'wakey', status: 'WAKING' });
  const stopped = makeNativeApp({ id: 'app.stop', slug: 'stoppy', status: 'STOPPED' });

  const state = { ...initial(), apps: [sleeping, waking, stopped] };
  const list = publicApps(state);
  assert.deepEqual(list.map((a) => a.id), ['app.sleep', 'app.wake']);
  assert.equal(publicEntry(sleeping), '/apps/sleepy/');
  assert.equal(adminEntry(sleeping), '/apps/sleepy/admin');
  assert.equal(adminEntry(stopped), null);
});

test('v1.2.2: runtimeWakeHandler guards passive assets/bots/private auth, renders animated wake UI, and proxies API requests', async () => {
  const env = {
    NP_PUBLIC_ORIGIN: 'https://oi.example.com',
    NP_SESSION_SECRET: 's'.repeat(40),
    NP_ADMIN_PASSWORD_HASH: passwordHash('StrongPass123!'),
    NP_ADMIN_NAME: 'admin',
  };

  // Passive subresources & bots must NEVER wake sleeping containers
  assert.equal(shouldTriggerWake(new Request('https://oi.example.com/apps/medkb/icon.svg'), 'icon.svg').allow, false);
  assert.equal(
    shouldTriggerWake(
      new Request('https://oi.example.com/apps/medkb/', { headers: { 'sec-fetch-dest': 'image' } }),
      ''
    ).allow,
    false
  );
  assert.equal(
    shouldTriggerWake(
      new Request('https://oi.example.com/apps/medkb/', { headers: { 'user-agent': 'Mozilla/5.0 (compatible; Googlebot/2.1)' } }),
      ''
    ).allow,
    false
  );

  // 1. Private sleeping app rejects anonymous visitor WITHOUT queuing wake
  const privApp = makeNativeApp({ id: 'app.priv', slug: 'privapp', status: 'SLEEPING', accessMode: 'authenticated' });
  const privStore = makeMemoryStore({ ...initial(), apps: [privApp] });
  const anonRes = await runtimeWakeHandler(
    new Request('https://oi.example.com/api/runtime/wake/privapp/', {
      headers: { accept: 'text/html', 'sec-fetch-dest': 'document' },
    }),
    privStore,
    { slug: 'privapp', rest: [] },
    env
  );
  assert.equal(anonRes.status, 302);
  assert.match(anonRes.headers.get('location') || '', /^\/api\/identity\/login/);
  assert.equal(privStore.notifications.length, 0);
  assert.equal((await privStore.read()).wakeRequests, undefined);

  // 2. Public sleeping app HTML request queues wake, fires PG NOTIFY, and returns animated loading page
  const pubApp = makeNativeApp({ id: 'app.pub', slug: 'medkb', name: '青岩医学知识库', status: 'SLEEPING', accessMode: 'public' });
  const pubStore = makeMemoryStore({ ...initial(), apps: [pubApp] });
  const htmlRes = await runtimeWakeHandler(
    new Request('https://oi.example.com/api/runtime/wake/medkb/book/12?tab=notes', {
      headers: { accept: 'text/html', 'sec-fetch-dest': 'document' },
    }),
    pubStore,
    { slug: 'medkb', rest: ['book', '12'] },
    env
  );
  assert.equal(htmlRes.status, 200);
  assert.equal(htmlRes.headers.get('x-openinfinite-wake'), '1');
  const html = await htmlRes.text();
  assert.match(html, /青岩医学知识库/);
  assert.match(html, /ccvv-seg/);
  assert.match(html, /caliper-fill/);
  assert.match(html, /\/api\/wake\/medkb\?poll=1/);
  assert.match(html, /\/apps\/medkb\/book\/12\?tab=notes/);

  // Guard against .dockerignore silently dropping wake routes during Docker builds
  const { readFile } = await import('node:fs/promises');
  const dockerignore = await readFile(new URL('../../.dockerignore', import.meta.url), 'utf8');
  assert.match(dockerignore, /!apps\/platform-web\/app\/api\/runtime\/\*\*/);
  assert.equal(pubStore.notifications.length, 1);
  assert.deepEqual(pubStore.notifications[0], { channel: 'openinfinite_wake', payload: 'medkb' });

  // 3. Poll endpoint reports waking -> ready
  const poll1 = await runtimeWakeHandler(
    new Request('https://oi.example.com/api/runtime/wake/medkb?poll=1'),
    pubStore,
    { slug: 'medkb', rest: [] },
    env
  );
  const poll1Json = await poll1.json();
  assert.equal(poll1Json.ready, false);
  assert.equal(poll1Json.waking, true);

  // Simulate worker finishing wake during an in-flight API POST request
  const apiStore = makeMemoryStore({ ...initial(), apps: [makeNativeApp({ id: 'app.api', slug: 'apiapp', status: 'SLEEPING' })] });
  setTimeout(() => {
    apiStore._setState((s) => {
      s.apps[0].managed.status = 'RUNNING';
    });
  }, 150);

  let proxiedUrl = '';
  const apiRes = await runtimeWakeHandler(
    new Request('https://oi.example.com/api/runtime/wake/apiapp/api/items?x=1', {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify({ hello: 'world' }),
    }),
    apiStore,
    { slug: 'apiapp', rest: ['api', 'items'] },
    env,
    {
      maxApiWaitMs: 3000,
      fetchImpl: async (url, init) => {
        proxiedUrl = url;
        assert.equal(init.method, 'POST');
        return Response.json({ ok: true, echoed: true });
      },
    }
  );
  assert.equal(apiRes.status, 200);
  assert.equal(proxiedUrl, 'http://np-app-apiapp:3000/apps/apiapp/api/items?x=1');
  assert.deepEqual(await apiRes.json(), { ok: true, echoed: true });
});

test('v1.2.2: installerHandler supports memory-governance-save, set-sleep-policy, sleep lifecycle, and auto elastic reset', async () => {
  const passHash = passwordHash('AdminPass123!');
  const env = {
    NP_INSTALLER_ENABLED: 'true',
    NP_STORAGE: 'postgres',
    NP_PUBLIC_ORIGIN: 'https://oi.example.com',
    NP_SESSION_SECRET: 'k'.repeat(40),
    NP_ADMIN_PASSWORD_HASH: passHash,
    NP_ADMIN_NAME: 'admin',
  };
  const cookie = `np_session=${signSession({ id: 'root', name: 'admin', role: 'admin', rev: (await import('node:crypto')).createHash('sha256').update(passHash).digest('hex') }, env.NP_SESSION_SECRET)}`;
  const runningApp = makeNativeApp({ id: 'app.run', slug: 'runapp', status: 'RUNNING' });
  const sleepingApp = makeNativeApp({ id: 'app.slp', slug: 'slpapp', status: 'SLEEPING' });
  const store = makeMemoryStore({
    ...initial(),
    apps: [runningApp, sleepingApp],
    runtimeMetrics: {
      sampledAt: '2026-12-26T12:00:00.000Z',
      hostMemory: { memTotalMiB: 2048, memAvailableMiB: 1024 },
      apps: { 'app.run': { memMiB: 112.4, cpuPercent: 0.8, rxBytes: 4096 } },
    },
  });
  const fakeStatfs = async () => ({ bavail: 40 * 1024 ** 3, blocks: 50 * 1024 ** 3, bsize: 1 });

  // GET exposes memoryGovernance, sleeping count, live RSS
  const getRes = await installerHandler(
    new Request('https://oi.example.com/api/installer', { headers: { cookie } }),
    store,
    env,
    { statfsImpl: fakeStatfs }
  );
  assert.equal(getRes.status, 200);
  const body = await getRes.json();
  assert.equal(body.memoryGovernance.idleSleepMinutes, 30);
  assert.equal(body.resources.sleeping, 1);
  assert.equal(body.resources.liveAppMemoryMiB, 112.4);
  assert.equal(body.apps.find((a) => a.id === 'app.run').liveMemMiB, 112.4);
  assert.equal(body.apps.find((a) => a.id === 'app.slp').liveMemMiB, 0);

  const post = (action, payload) =>
    installerHandler(
      new Request('https://oi.example.com/api/installer', {
        method: 'POST',
        headers: {
          cookie,
          origin: env.NP_PUBLIC_ORIGIN,
          'content-type': 'application/json',
          'x-installer-action': action,
        },
        body: JSON.stringify(payload),
      }),
      store,
      env,
      { statfsImpl: fakeStatfs }
    );

  // Save memory governance settings
  const saveRes = await post('memory-governance-save', { idleSleepMinutes: 15, autoEvict: true, elasticPool: true });
  assert.equal(saveRes.status, 200);
  assert.equal((await saveRes.json()).idleSleepMinutes, 15);

  // Invalid idleSleepMinutes rejected
  const badSave = await post('memory-governance-save', { idleSleepMinutes: 7 });
  assert.equal(badSave.status, 400);

  // Pin an app
  const pinRes = await post('set-sleep-policy', { appId: 'app.run', sleepPolicy: 'pinned' });
  assert.equal(pinRes.status, 200);
  assert.equal((await store.read()).apps[0].sleepPolicy, 'pinned');

  // Lifecycle sleep action queues job for RUNNING native app
  const sleepRes = await post('lifecycle', { id: 'app.run', operation: 'sleep' });
  assert.equal(sleepRes.status, 200);
  assert.equal((await sleepRes.json()).operation, 'sleep');

  // Clear job and verify start works from SLEEPING
  store._setState((s) => {
    s.installerJob = null;
  });
  const wakeRes = await post('lifecycle', { id: 'app.slp', operation: 'start' });
  assert.equal(wakeRes.status, 200);
  assert.equal((await wakeRes.json()).operation, 'start');

  // Clear job and verify update-resources accepts mode:'auto' on SLEEPING app
  store._setState((s) => {
    s.installerJob = null;
  });
  const autoRes = await post('update-resources', { id: 'app.slp', mode: 'auto' });
  assert.equal(autoRes.status, 200);
  const autoJob = await autoRes.json();
  assert.equal(autoJob.mode, 'auto');
  assert.equal(autoJob.memory, 512);
});
