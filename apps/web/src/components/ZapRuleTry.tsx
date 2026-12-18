'use client';

import { useState } from 'react';
import type { RuleCard } from '@/lib/zap/ruleCards';

/** Owner console: try Zap's "automation in plain words" on your active workspace. */
export default function ZapRuleTry() {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [out, setOut] = useState<{ cards: RuleCard[]; question: string; dropped: string[] } | null>(null);

  const run = async () => {
    setBusy(true);
    setErr(null);
    setOut(null);
    try {
      const r = await fetch('/api/zap/automation', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error ?? 'Something went wrong.');
      setOut(j);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Something went wrong.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="mt-6 rounded-3xl border border-line bg-card p-5">
      <h2 className="text-sm font-extrabold">Set up auto-replies in plain words</h2>
      <p className="mt-1 text-xs text-muted">
        Zap drafts rule cards from your words. They show up in Activity, where you can save each one as a test rule (dry run) or dismiss it.
      </p>
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={3}
        maxLength={1500}
        placeholder="When someone comments price on Instagram, DM them our price list"
        className="mt-3 w-full rounded-xl border border-line bg-paper p-3 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-accent/40"
      />
      <button type="button" disabled={busy || text.trim().length < 5} onClick={run} className="btn btn-primary mt-2">
        {busy ? 'Drafting...' : 'Draft rules'}
      </button>
      {err ? <p className="mt-3 text-sm font-semibold text-[#9F2F2D]">{err}</p> : null}
      {out ? (
        <div className="mt-4 space-y-3">
          {out.question ? <p className="text-sm font-semibold">Zap asks: {out.question}</p> : null}
          {out.cards.map((c, i) => (
            <div key={i} className="rounded-2xl border border-line bg-paper p-4 text-sm">
              <p className="font-bold">
                {c.rule.name} <span className="font-normal text-muted">· {c.channel_label} · {c.rule.scope}</span>
              </p>
              <p className="mt-1 text-xs text-muted">When it contains: {c.rule.keywords.join(', ')}</p>
              <p className="mt-2">Reply: {c.rule.reply_text}</p>
              {(c.rule.reply_variants ?? []).map((v, j) => (
                <p key={j} className="text-soft">or: {v}</p>
              ))}
              {c.rule.comment_action === 'both' && c.rule.dm_text ? <p className="mt-1">Then DM: {c.rule.dm_text}</p> : null}
              <p className="mt-1 text-xs text-muted">Waits {c.rule.delay_seconds}s · starts as a dry run</p>
            </div>
          ))}
          {out.dropped.length ? (
            <ul className="list-disc pl-5 text-xs text-muted">
              {out.dropped.map((d, i) => (
                <li key={i}>Left out: {d}</li>
              ))}
            </ul>
          ) : null}
          {!out.cards.length && !out.question ? <p className="text-sm text-muted">No rule came out of that.</p> : null}
        </div>
      ) : null}
    </section>
  );
}
