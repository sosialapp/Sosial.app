/**
 * Every channel on a self-hosted Sosial uses your own OAuth apps from the
 * environment, so there is never a per-channel app to resolve. Same shape as
 * the hosted module so the network adapters stay identical to upstream.
 */
export async function byoOAuthApp(
  _appId: string | null | undefined,
): Promise<{ id: string; secret: string } | null> {
  return null;
}
