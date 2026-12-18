import { createHash, randomBytes } from 'node:crypto';

/**
 * MCP confirmation for destructive or externally-visible tool calls.
 *
 * Two modes, chosen by how the connection authenticated:
 *
 *   OAuth (Claude, ChatGPT and other directory connectors) — real user
 *   approval. Call 1 returns `confirmation_required` with an approval id and a
 *   link to Sosial. The agent shows the summary and the link to the user; the
 *   signed-in user opens the link and taps Approve (or Deny). Call 2 with the
 *   approval id runs, and only for exactly the arguments that were approved.
 *   The agent never receives a token it can redeem on its own.
 *
 *   MCP key (scripts, Zapier-style automation) — the original two-step token:
 *   call 1 returns a single-use token, call 2 redeems it. The key owner opted
 *   into headless automation when they minted the key.
 *
 * Both are single-use, TTL-bound, and bound to (workspace, key, tool, args).
 * Only hashes are stored; the plaintext token, when used, lives only between
 * the two calls.
 */

const TOKEN_TTL_MS = 5 * 60_000;
const APPROVAL_TTL_MS = 10 * 60_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Fingerprint of a call. `confirm` is left out: the second call carries the
 *  approval id itself, and the approval is for the action, not for that field. */
function argsHash(workspaceId: string, keyId: string, tool: string, args: unknown): string {
  const rest = args && typeof args === 'object' ? { ...(args as Record<string, unknown>) } : args;
  if (rest && typeof rest === 'object') delete (rest as Record<string, unknown>).confirm;
  return createHash('sha256').update(JSON.stringify({ workspaceId, keyId, tool, args: rest })).digest('hex');
}

type Row = {
  id: string;
  args_hash: string;
  expires_at: string;
  status?: string | null;
  summary?: string | null;
};

export interface ConfirmCheck {
  required: boolean;
  /** MCP-key mode only. */
  token?: string;
  /** OAuth mode: the id the agent passes back after the user approves. */
  approvalId?: string;
  approvalUrl?: string;
  summary?: string;
  expiresIn?: number;
  message?: string;
  /** The user pressed Deny; do not treat this as retryable. */
  denied?: boolean;
}

export function mcpConfirmGuard(
  admin: {
    from: (t: string) => any;
  },
  workspaceId: string,
  keyId: string,
  opts: { approval?: boolean; origin?: string } = {},
) {
  const approval = opts.approval === true;
  const origin = (opts.origin ?? '').replace(/\/+$/, '');
  const ttlMs = approval ? APPROVAL_TTL_MS : TOKEN_TTL_MS;
  const link = (id: string) => `${origin}/mcp/approvals/${id}`;

  async function check(
    tool: string,
    args: Record<string, unknown>,
    summary: () => Promise<string> | string,
    destructive: boolean,
    confirm?: string,
  ): Promise<ConfirmCheck> {
    const ah = argsHash(workspaceId, keyId, tool, args);

    // A presented token / approval id: verify, consume, run.
    if (confirm) {
      if (approval) {
        if (!UUID.test(confirm)) {
          return {
            required: true,
            message: 'Approval id is not valid. Call again without `confirm` to request a fresh approval link.',
          };
        }
        const { data: row } = await admin
          .from('mcp_confirmations')
          .select('id, args_hash, expires_at, status, summary')
          .eq('id', confirm)
          .eq('workspace_id', workspaceId)
          .eq('key_id', keyId)
          .eq('tool', tool)
          .maybeSingle();
        const rec = row as Row | null;
        if (!rec) {
          return {
            required: true,
            message: 'Approval not found or already used. Call again without `confirm` to request a fresh approval link.',
          };
        }
        if (rec.args_hash !== ah) {
          await admin.from('mcp_confirmations').delete().eq('id', rec.id);
          return {
            required: true,
            message:
              'Arguments changed since approval was requested, so that approval no longer applies. Call again without `confirm` and ask the user to approve the new version.',
          };
        }
        if (Date.parse(rec.expires_at) < Date.now()) {
          await admin.from('mcp_confirmations').delete().eq('id', rec.id);
          return { required: true, message: 'Approval expired. Call again without `confirm` to get a fresh link.' };
        }
        if (rec.status === 'denied') {
          await admin.from('mcp_confirmations').delete().eq('id', rec.id);
          return { required: true, denied: true, message: 'The user denied this action in Sosial. Do not retry it; ask what they want instead.' };
        }
        if (rec.status !== 'approved') {
          return {
            required: true,
            approvalId: rec.id,
            approvalUrl: link(rec.id),
            summary: rec.summary ?? undefined,
            expiresIn: Math.max(0, Math.round((Date.parse(rec.expires_at) - Date.now()) / 1000)),
            message:
              `Waiting for the user to approve in Sosial. Ask them to open ${link(rec.id)} and tap Approve, ` +
              'then call this tool again with the same approval_id. Never approve on their behalf.',
          };
        }
        await admin.from('mcp_confirmations').delete().eq('id', rec.id); // single use
        return { required: false };
      }

      const hash = createHash('sha256').update(confirm).digest('hex');
      const { data: row } = await admin
        .from('mcp_confirmations')
        .select('id, args_hash, expires_at')
        .eq('token_hash', hash)
        .eq('workspace_id', workspaceId)
        .eq('key_id', keyId)
        .eq('tool', tool)
        .maybeSingle();
      const rec = row as Row | null;
      if (!rec) {
        return { required: true, message: 'Confirmation token is invalid or was already used. Call again without `confirm` to get a fresh one.' };
      }
      if (rec.args_hash !== ah) {
        await admin.from('mcp_confirmations').delete().eq('id', rec.id);
        return { required: true, message: 'Arguments changed since the confirmation was issued, confirm the new call.' };
      }
      if (Date.parse(rec.expires_at) < Date.now()) {
        await admin.from('mcp_confirmations').delete().eq('id', rec.id);
        return { required: true, message: 'Confirmation expired. Call again to get a fresh token.' };
      }
      await admin.from('mcp_confirmations').delete().eq('id', rec.id); // single use
      return { required: false };
    }

    // No token: request approval (OAuth) or issue one (MCP key).
    const s = await summary();
    const tokenHash = createHash('sha256').update(randomBytes(24).toString('base64url')).digest('hex');
    const expires = new Date(Date.now() + ttlMs).toISOString();

    if (approval) {
      const { data: row, error } = await admin
        .from('mcp_confirmations')
        .insert({
          workspace_id: workspaceId,
          key_id: keyId,
          tool,
          args_hash: ah,
          token_hash: tokenHash,
          summary: s.slice(0, 4000),
          expires_at: expires,
          status: 'pending',
        })
        .select('id')
        .single();
      const id = (row as { id?: string } | null)?.id;
      if (error || !id) {
        return { required: true, message: 'Could not create an approval request. Try again.' };
      }
      return {
        required: true,
        approvalId: id,
        approvalUrl: link(id),
        summary: s,
        expiresIn: Math.round(ttlMs / 1000),
        message:
          `User approval required. Show this summary to the user and ask them to open ${link(id)} in Sosial and tap Approve. ` +
          'They must be signed in. Then call this tool again with `confirm` set to the approval_id. Never approve on their behalf.',
      };
    }

    const token = randomBytes(24).toString('base64url');
    await admin.from('mcp_confirmations').insert({
      workspace_id: workspaceId,
      key_id: keyId,
      tool,
      args_hash: ah,
      token_hash: createHash('sha256').update(token).digest('hex'),
      summary: s.slice(0, 4000),
      expires_at: expires,
      status: 'pending',
    });
    void destructive;
    return { required: true, token, summary: s, expiresIn: Math.round(ttlMs / 1000) };
  }

  return { check };
}
