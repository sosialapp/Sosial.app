/**
 * "My style" tone: the user's own example text, kept on this device so it is
 * pasted once and reused by every AI Generate panel. The server imitates its
 * voice (word choice, rhythm, punctuation, emoji habits), never its content.
 */

export const VOICE_MAX = 2000;
const VOICE_KEY = 'sosial_ai_voice_v1';

export function readVoice(): string {
  try {
    return (window.localStorage.getItem(VOICE_KEY) ?? '').slice(0, VOICE_MAX);
  } catch {
    return '';
  }
}

export function writeVoice(v: string): void {
  try {
    if (v.trim()) window.localStorage.setItem(VOICE_KEY, v.slice(0, VOICE_MAX));
    else window.localStorage.removeItem(VOICE_KEY);
  } catch {
    /* private mode: the sample lives for this visit only */
  }
}

/* ---------------- saved tones (synced web <-> app) ----------------
 * Named "My style" samples the user keeps ("Casual Instagram", "LinkedIn
 * founder"). Stored per workspace in library_items (kind 'voice', p163), so a
 * tone saved here appears in the app and the other way round. Last edit wins. */

import type { SupabaseClient } from '@supabase/supabase-js';
import { pullLibraryRows, pushLibraryItem, stampOf, tombstoneLibraryItem } from './librarySync';

export interface SavedVoice {
  id: string;
  name: string;
  sample: string;
  updatedAt: number;
}

export const VOICES_MAX = 12;
export const VOICE_NAME_MAX = 40;
const LIST_KEY = 'sosial_ai_voices_v1';

function readList(): SavedVoice[] {
  try {
    const v = JSON.parse(window.localStorage.getItem(LIST_KEY) ?? '[]') as SavedVoice[];
    return Array.isArray(v) ? v.filter((x) => x && typeof x.id === 'string' && typeof x.sample === 'string') : [];
  } catch {
    return [];
  }
}

function writeList(list: SavedVoice[]): SavedVoice[] {
  const next = [...list].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, VOICES_MAX);
  try {
    window.localStorage.setItem(LIST_KEY, JSON.stringify(next));
  } catch {
    /* private mode */
  }
  return next;
}

/** Saved tones on this device (instant), newest first. */
export function readVoices(): SavedVoice[] {
  return readList().sort((a, b) => b.updatedAt - a.updatedAt);
}

async function activeWorkspace(sb: SupabaseClient): Promise<string | null> {
  const { data: u } = await sb.auth.getUser();
  if (!u?.user) return null;
  const { data } = await sb.from('profiles').select('active_workspace_id').eq('id', u.user.id).maybeSingle();
  return (data as { active_workspace_id?: string | null } | null)?.active_workspace_id ?? null;
}

/** Merge the workspace's saved tones from the cloud into this device. */
export async function syncVoices(sb: SupabaseClient): Promise<SavedVoice[]> {
  const ws = await activeWorkspace(sb).catch(() => null);
  if (!ws) return readVoices();
  const rows = await pullLibraryRows(sb, ws);
  if (!rows) return readVoices();
  const byId = new Map(readList().map((v) => [v.id, v]));
  for (const r of rows) {
    if (r.kind !== 'voice') continue;
    const d = r.data as { name?: unknown; sample?: unknown };
    const ts = stampOf(r.data) || Date.parse(r.updated_at) || 0;
    const mine = byId.get(r.client_id);
    if (r.deleted_at) {
      if (mine && mine.updatedAt <= (Date.parse(r.deleted_at) || 0)) byId.delete(r.client_id);
      continue;
    }
    if (typeof d.sample !== 'string') continue;
    if (!mine || ts > mine.updatedAt) {
      byId.set(r.client_id, {
        id: r.client_id,
        name: String(d.name ?? r.title ?? 'My tone').slice(0, VOICE_NAME_MAX),
        sample: d.sample.slice(0, VOICE_MAX),
        updatedAt: ts,
      });
    }
  }
  return writeList([...byId.values()]);
}

/** Save (or update) a named tone here and in the cloud. */
export async function saveVoice(sb: SupabaseClient, name: string, sample: string, id?: string): Promise<SavedVoice[]> {
  const v: SavedVoice = {
    id: id ?? `v${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    name: name.trim().slice(0, VOICE_NAME_MAX) || 'My tone',
    sample: sample.trim().slice(0, VOICE_MAX),
    updatedAt: Date.now(),
  };
  const list = writeList([v, ...readList().filter((x) => x.id !== v.id)]);
  const ws = await activeWorkspace(sb).catch(() => null);
  if (ws) await pushLibraryItem(sb, ws, 'voice', v.id, v.name, { name: v.name, sample: v.sample, _updatedAt: v.updatedAt });
  return list;
}

/** Delete a saved tone here and in the cloud. */
export async function deleteVoice(sb: SupabaseClient, id: string): Promise<SavedVoice[]> {
  const list = writeList(readList().filter((x) => x.id !== id));
  const ws = await activeWorkspace(sb).catch(() => null);
  if (ws) await tombstoneLibraryItem(sb, ws, 'voice', id);
  return list;
}
