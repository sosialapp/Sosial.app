import CommunityInbox from '@/components/CommunityInbox';
import CrmFrame from '@/components/crm/CrmFrame';
import { getCrm } from '@/lib/crmServer';
import type { InboxView } from '@/lib/customerCards';
import { fetchChatChannels, usableChannelIds } from '@/lib/posts';

export const metadata = { title: 'Chats' };
export const dynamic = 'force-dynamic';

const VIEWS: InboxView[] = ['waiting', 'follow_up', 'mine'];
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** The same inbox as Community, chats only. ?chat= opens one, ?view= starts on a filter. */
export default async function CrmChatsPage({ searchParams }: { searchParams: Promise<{ chat?: string; card?: string; view?: string }> }) {
  const [{ ctx, sb, workspaceId, team, leads }, sp] = await Promise.all([getCrm(), searchParams]);
  const [channels, usable] = await Promise.all([fetchChatChannels(sb, workspaceId), usableChannelIds(sb, ctx.workspace.role)]);
  const mine = usable ? channels.filter((c) => usable.has(c.id)) : channels;
  return (
    <CrmFrame title="chats">
      <CommunityInbox
        key={workspaceId}
        channels={channels}
        mine={mine}
        workspaceId={workspaceId}
        plan="ultimate"
        initialTab="messages"
        crm={{
          team,
          leads,
          chat: UUID.test(sp.chat ?? '') ? sp.chat : undefined,
          card: sp.card === '1',
          view: VIEWS.find((v) => v === sp.view),
        }}
      />
    </CrmFrame>
  );
}
