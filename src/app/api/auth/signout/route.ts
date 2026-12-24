import { deleteCurrentSession } from '@/lib/server/auth';

export const runtime = 'nodejs';

export async function POST() {
  await deleteCurrentSession();
  return Response.json({ ok: true });
}
