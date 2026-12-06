/**
 * Inbox copilot (p203): shared types and validation for the AI reply
 * settings and drafts. The worker writes drafts (apps/worker/src/aiReply.ts);
 * the web only changes settings and lets a person send or dismiss a draft.
 */

export type AiReplyMode = 'draft' | 'auto';

export interface AiReplySettings {
  workspace_id: string;
  enabled: boolean;
  comments: boolean;
  messages: boolean;
  mode: AiReplyMode;
  instructions: string;
  daily_cap: number;
}

export type AiDraftStatus =
  | 'generating'
  | 'pending'
  | 'needs_human'
  | 'sending'
  | 'sent'
  | 'failed'
  | 'dismissed';

export interface AiReplyDraft {
  id: string;
  channel_id: string;
  target_kind: 'comment' | 'message';
  target_id: string;
  conversation_id: string | null;
  platform: string;
  author_name: string | null;
  target_preview: string | null;
  draft_text: string;
  status: AiDraftStatus;
  reason: string | null;
  auto: boolean;
  model: string | null;
  created_at: string;
  sent_at: string | null;
}

export const AI_DRAFT_COLUMNS =
  'id,channel_id,target_kind,target_id,conversation_id,platform,author_name,target_preview,' +
  'draft_text,status,reason,auto,model,created_at,sent_at';

export const AI_SETTINGS_COLUMNS = 'workspace_id,enabled,comments,messages,mode,instructions,daily_cap';

export const AI_INSTRUCTIONS_MAX = 1500;
export const AI_DAILY_CAP_MAX = 1000;

export function defaultAiReplySettings(workspaceId: string): AiReplySettings {
  return {
    workspace_id: workspaceId,
    enabled: false,
    comments: true,
    messages: true,
    mode: 'draft',
    instructions: '',
    daily_cap: 50,
  };
}

/**
 * Validates a partial settings update. Returns the clean patch, or an error
 * message for the person (nothing is saved when any field is wrong).
 */
export function validateAiSettingsPatch(
  input: Record<string, unknown>,
): { patch: Partial<Omit<AiReplySettings, 'workspace_id'>> } | { error: string } {
  const patch: Partial<Omit<AiReplySettings, 'workspace_id'>> = {};
  for (const key of ['enabled', 'comments', 'messages'] as const) {
    if (key in input) {
      if (typeof input[key] !== 'boolean') return { error: `${key} must be true or false.` };
      patch[key] = input[key] as boolean;
    }
  }
  if ('mode' in input) {
    if (input.mode !== 'draft' && input.mode !== 'auto') return { error: 'mode must be draft or auto.' };
    patch.mode = input.mode;
  }
  if ('instructions' in input) {
    if (typeof input.instructions !== 'string') return { error: 'instructions must be text.' };
    const text = input.instructions.trim();
    if (text.length > AI_INSTRUCTIONS_MAX) {
      return { error: `Keep the instructions under ${AI_INSTRUCTIONS_MAX} characters.` };
    }
    patch.instructions = text;
  }
  if ('daily_cap' in input) {
    const n = Number(input.daily_cap);
    if (!Number.isInteger(n) || n < 1 || n > AI_DAILY_CAP_MAX) {
      return { error: `The daily limit must be a whole number from 1 to ${AI_DAILY_CAP_MAX}.` };
    }
    patch.daily_cap = n;
  }
  if (Object.keys(patch).length === 0) return { error: 'Nothing to save.' };
  return { patch };
}

/** Drafts a person can still act on. */
export function draftIsOpen(status: AiDraftStatus): boolean {
  return status === 'pending' || status === 'needs_human' || status === 'failed';
}
