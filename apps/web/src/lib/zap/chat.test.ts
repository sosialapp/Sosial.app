import { describe, expect, it } from 'vitest';
import { chatTitle, historyText, mondayOf, readChatReply, readTool, settleTurn, todayIn } from './chat';

describe('settleTurn', () => {
  it('ends the turn when everything Zap prepared worked', () => {
    expect(settleTurn('Your flow is ready.', [{ read: false, cards: 1 }])).toBe('Your flow is ready.');
    expect(settleTurn('', [{ read: false, cards: 1 }])).toBeNull();
  });
  it('asks instead of saying it is ready when nothing was made', () => {
    expect(settleTurn('Your flow is ready.', [{ read: false, cards: 0, ask: 'Which price list?' }])).toBe('Which price list?');
    expect(settleTurn('One is ready.', [{ read: false, cards: 1, ask: 'And the link?' }])).toBe('One is ready.\n\nAnd the link?');
  });
  it('goes back to the AI after a read or a failure', () => {
    expect(settleTurn('Ready.', [{ read: true, cards: 1 }])).toBeNull();
    expect(settleTurn('Ready.', [{ read: false, cards: 0 }])).toBeNull();
    expect(settleTurn('Ready.', [{ read: false, cards: 1 }, { read: false, cards: 0 }])).toBeNull();
    expect(settleTurn('Hello', [])).toBeNull();
  });
});

describe('readTool', () => {
  it('clamps and checks arguments', () => {
    expect(readTool({ name: 'schedule', args: { days: 99 } })).toEqual({ name: 'schedule', args: { days: 14 } });
    expect(readTool({ name: 'draft_posts', args: { brief: 'Christmas sale', count: 9, start: 'tomorrow' } })).toEqual({
      name: 'draft_posts', args: { brief: 'Christmas sale', count: 3, start: null },
    });
    expect(readTool({ name: 'set_autonomy', args: { skill: 'posting', channel: 'all', level: 'auto' } })).toEqual({
      name: 'set_autonomy', args: { skill: 'posting', channel: '*', level: 'auto' },
    });
    expect(readTool({ name: 'set_autonomy', args: { skill: 'posting', channel: 'all', level: 'yolo' } })).toBeNull();
    expect(readTool({ name: 'delete_everything', args: {} })).toBeNull();
    expect(readTool({ name: 'pause', args: { paused: 'yes' } })).toBeNull();
    expect(readTool({ name: 'draft_rule', args: { request: 'hi' } })).toBeNull();
  });
});

describe('readChatReply', () => {
  it('keeps at most 3 distinct tools and the text', () => {
    const r = readChatReply({
      say: ' Checking. ',
      tools: [{ name: 'rules' }, { name: 'rules' }, { name: 'waiting' }, { name: 'settings' }, { name: 'week_stats', args: { week: 'last' } }, 'junk'],
    });
    expect(r.say).toBe('Checking.');
    expect(r.tools.map((t) => t.name)).toEqual(['rules', 'waiting', 'settings']);
    expect(readChatReply('nonsense')).toEqual({ say: '', tools: [] });
  });
});

describe('dates and text', () => {
  it('finds the Monday and today in a timezone', () => {
    expect(mondayOf('2026-12-19')).toBe('2026-12-14');
    expect(mondayOf('2026-12-14')).toBe('2026-12-14');
    expect(mondayOf('2026-12-20')).toBe('2026-12-14');
    expect(todayIn('Asia/Kuala_Lumpur', new Date('2026-12-18T17:00:00Z'))).toBe('2026-12-19');
    expect(todayIn('Not/AZone', new Date('2026-12-18T17:00:00Z'))).toBe('2026-12-18');
  });
  it('titles chats and summarises cards for the history', () => {
    expect(chatTitle('  How did   TikTok do? ')).toBe('How did TikTok do?');
    expect(chatTitle('x'.repeat(80))).toHaveLength(60);
    expect(historyText({ role: 'zap', text: 'Ready.', cards: [{ type: 'actions', ids: ['a', 'b'] }, { type: 'pause', paused: true, applied: true }] }))
      .toBe('Ready.\n[2 card(s) to approve; a pause card (applied)]');
  });
});
