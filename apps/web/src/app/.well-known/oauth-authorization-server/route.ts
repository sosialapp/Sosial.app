import { authorizationServerMetadata } from '@/lib/mcpOauth';
import { publicOrigin } from '@/lib/site';

export const dynamic = 'force-dynamic';

/** RFC 8414: where an MCP client finds the sign-in endpoints. */
export async function GET(req: Request) {
  return Response.json(authorizationServerMetadata(publicOrigin(req)), {
    headers: { 'cache-control': 'public, max-age=300' },
  });
}
