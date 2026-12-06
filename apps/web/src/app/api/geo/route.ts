import { NextResponse } from 'next/server';
import { countryFromHeader } from '@/lib/signinCountry';

/**
 * GET /api/geo → { country: "MY" | null }
 *
 * The visitor's network country from Cloudflare's CF-IPCountry header. No
 * cookie is read or set, nothing is stored here: the sign-up forms (web and
 * app) send it along as `signup_country` user metadata, and migration p155
 * copies it onto the new profile.
 */
export const dynamic = 'force-dynamic';

export function GET(req: Request) {
  return NextResponse.json(
    { country: countryFromHeader(req.headers.get('cf-ipcountry')) },
    { headers: { 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' } },
  );
}
