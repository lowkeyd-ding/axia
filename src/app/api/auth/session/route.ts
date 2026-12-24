import { databaseUrl } from '@/lib/server/databaseConfig.mjs';
import { getCurrentUser } from '@/lib/server/auth';

export const runtime = 'nodejs';

export async function GET(request: Request) {
  const host = new URL(request.url).hostname;
  const localOnly = (process.env.AXIA_LOCAL_ONLY === '1' || process.env.NODE_ENV === 'development')
    && !databaseUrl() && ['localhost', '127.0.0.1', '[::1]'].includes(host);
  const user = localOnly ? null : await getCurrentUser();
  return Response.json({ user, localOnly }, { headers: { 'Cache-Control': 'no-store' } });
}
