import { protectedResourceMetadata } from '@/lib/mcpOauth';
import { publicOrigin } from '@/lib/site';

export const dynamic = 'force-dynamic';

/** RFC 9728 path-suffixed form: the resource is <site>/api/mcp. */
export async function GET(req: Request) {
  return Response.json(protectedResourceMetadata(publicOrigin(req)), {
    headers: { 'cache-control': 'public, max-age=300' },
  });
}
