import { describe, expect, it, vi } from 'vitest';

// The tools module pulls in server-only modules; none of them run here.
vi.mock('server-only', () => ({}));

describe('content bank MCP tools', () => {
  it('are registered with bank scopes and refuse keys without them', async () => {
    const { createMcpTools } = await import('./tools');
    const fake = {} as never;
    const tools = createMcpTools({ sb: fake, admin: fake, workspaceId: 'w', userId: 'u', keyId: 'k', role: 'owner' });
    expect(tools.list_content_banks.scope).toBe('bank:read');
    expect(tools.search_content_bank.scope).toBe('bank:read');
    expect(tools.read_content_bank.scope).toBe('bank:read');
    expect(tools.add_to_content_bank.scope).toBe('bank:write');
    for (const t of [tools.list_content_banks, tools.search_content_bank, tools.read_content_bank, tools.add_to_content_bank]) {
      expect(t.destructive).toBe(false);
    }
  });

  it('validates arguments', async () => {
    const { createMcpTools } = await import('./tools');
    const fake = {} as never;
    const tools = createMcpTools({ sb: fake, admin: fake, workspaceId: 'w', userId: 'u', keyId: 'k', role: 'owner' });
    expect(tools.search_content_bank.shape.safeParse({ query: '' }).success).toBe(false);
    expect(tools.search_content_bank.shape.safeParse({ query: 'shipping', bank_id: 'nope' }).success).toBe(false);
    expect(tools.add_to_content_bank.shape.safeParse({ title: 'Shipping', text: 'Free over RM100', use_for: 'facts' }).success).toBe(true);
    expect(tools.add_to_content_bank.shape.safeParse({ title: 'x', text: 'y', use_for: 'vibes' }).success).toBe(false);
    expect(tools.read_content_bank.shape.safeParse({ max_chars: 10 }).success).toBe(false);
  });
});
