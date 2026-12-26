import { runtimeWakeHandler } from '../../../../../../lib/runtime-wake.mjs';
import { getStore } from '../../../../../../lib/store.mjs';
import { platformMaintenance } from '../../../../../../lib/maintenance.mjs';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

async function serve(
  req: Request,
  { params }: { params: Promise<{ slug: string; rest?: string[] }> }
) {
  try {
    if (await platformMaintenance(req)) {
      return Response.json({ error: 'PLATFORM_MAINTENANCE' }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
    }
    const resolved = await params;
    return await runtimeWakeHandler(req, getStore(), {
      slug: resolved.slug,
      rest: resolved.rest ?? [],
    });
  } catch {
    return Response.json({ error: 'WAKE_UNAVAILABLE' }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }
}

export const GET = serve;
export const HEAD = serve;
export const POST = serve;
export const PUT = serve;
export const PATCH = serve;
export const DELETE = serve;
