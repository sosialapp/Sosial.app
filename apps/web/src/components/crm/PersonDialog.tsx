'use client';

/** The card of someone who has no chat yet, from a list (p374) or the link page (p380): the same card as beside a chat. */

import { useCallback, useEffect, useState } from 'react';
import { LoaderCircle, Trash2 } from '@/components/icons';
import CustomerCard from '@/components/community/CustomerCard';
import { errorBox } from '@/components/community/parts';
import CrmDialog from '@/components/crm/CrmDialog';
import { CARD_COLUMNS, type CustomerCardRow, type InboxTeammate } from '@/lib/customerCards';
import { createClient } from '@/lib/supabase/client';

export default function PersonDialog({ workspaceId, cardId, team, leads, onClose, onChanged }: {
  workspaceId: string;
  cardId: string;
  team: InboxTeammate[];
  leads: boolean;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [card, setCard] = useState<CustomerCardRow | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(async () => {
    const { data, error } = await createClient().from('customer_cards').select(CARD_COLUMNS).eq('id', cardId).maybeSingle();
    if (error || !data) return setErr(error?.message ?? 'This customer is no longer in your list.');
    setCard(data as unknown as CustomerCardRow);
  }, [cardId]);
  useEffect(() => {
    void load();
  }, [load]);

  const remove = async () => {
    if (!card || !window.confirm(`Take ${name} out of your leads? Their notes go too.`)) return;
    const { error } = await createClient().rpc('remove_card', { p_card: card.id });
    if (error) return setErr(error.message);
    onChanged();
    onClose();
  };

  const phone = card ? card.phone ?? (card.channel_id ? card.customer_key : null) : null;
  const name = card ? card.name || ((card.link_at || card.shop_at) && card.email) || (phone ? `+${phone}` : 'Unknown') : '';
  return (
    <CrmDialog
      title={card ? name : 'Customer'}
      onClose={onClose}
      foot={card ? (
        <>
          <p className="min-w-0 flex-1 text-xs leading-relaxed text-muted">{card.shop_at ? `Ordered in ${card.source_name ?? 'your shop'}. They have not written to you in a chat yet.` : card.link_at ? 'From your link page. They have not written to you in a chat yet.' : `+${phone}. They have not written to you yet.`}</p>
          <button type="button" onClick={() => void remove()} aria-label="Take out of your leads" title="Take out of your leads" className="grid h-10 w-10 shrink-0 place-items-center rounded-full text-soft transition hover:bg-[#fde8e8] hover:text-[#b42318]">
            <Trash2 className="h-4 w-4" aria-hidden="true" />
          </button>
        </>
      ) : null}
    >
      {err ? <p className={`${errorBox} mt-3`} role="alert">{err}</p> : null}
      {card ? (
        <div className="-mx-4 mt-1 flex max-h-[min(34rem,65dvh)] flex-col">
          <CustomerCard
            workspaceId={workspaceId}
            conversation={{ id: null, channel_id: card.channel_id, customer_key: card.customer_key, platform: card.channel_id ? 'whatsapp' : card.shop_at && !card.link_at ? 'shop' : 'link', participant_name: name, participant_avatar: null, last_in_at: null }}
            card={card}
            team={team.filter((p) => p.channel_id === card.channel_id)}
            leads={leads}
            onSaved={(c) => {
              setCard(c);
              onChanged();
            }}
          />
        </div>
      ) : err ? null : <div className="grid min-h-40 place-items-center"><LoaderCircle className="h-5 w-5 animate-spin text-faint" aria-label="Loading" /></div>}
    </CrmDialog>
  );
}
