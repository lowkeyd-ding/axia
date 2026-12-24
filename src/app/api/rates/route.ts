import { getFxRates } from '@/lib/fx';

export async function GET() {
  return Response.json(await getFxRates(), {
    headers: { 'Cache-Control': 'private, no-store' },
  });
}
