import { describe, expect, it } from 'vitest';
import { daysFor, firstValues, followDraft, followOf, followText, formOf, lacksStop, nameBlank, newFollow, outLines, peopleCsv, personState, progress, readNameBlank, valuesAs, valuesProblem, waitsText, type Campaign, type CampaignPerson } from './campaigns';
import type { Template } from './templates';

const t = (text: string, more: Partial<Template> = {}, extra: object[] = []): Template => ({
  id: 't', name: 'offer', language: 'en', format: 'named', category: 'marketing', status: 'approved', file: null, components: [{ type: 'BODY', text }, ...extra], ...more,
});
const form = { perHour: null, fromHour: 9, toHour: 21 };

describe('campaigns', () => {
  it('fills names in for each person, with a word for the ones we do not know', () => {
    const x = t('Hi {{name}}, your code ends on {{date}}.');
    const v = firstValues(x);
    expect(v).toEqual({ 'b:name': '{{name|there}}', 'b:date': '' });
    expect(valuesProblem(x, v)?.text).toBe('Fill in "Date".');
    expect(valuesProblem(x, { ...v, 'b:date': '12 May' })).toBeNull();
    expect(valuesProblem(x, { 'b:name': nameBlank(''), 'b:date': 'x' })?.text).toContain('whose name you do not know');
    expect(valuesProblem(x, { 'b:name': '{{phone}}', 'b:date': 'x' })?.text).toContain('normal words');
    expect(valuesAs({ ...v, 'b:date': '12 May' }, 'Siti Aminah')).toEqual({ 'b:name': 'Siti', 'b:date': '12 May' });
    expect(valuesAs(v, '+60123')['b:name']).toBe('there');
    expect([readNameBlank('{{name|kak}}'), readNameBlank('{{name}}'), readNameBlank('Siti')]).toEqual(['kak', '', null]);
    expect(firstValues(x, { 'b:date': '1 June' })['b:date']).toBe('1 June');
  });

  it('says how long it takes', () => {
    expect(daysFor(100, form, null, null)).toBe(1);
    expect(daysFor(230, form, 250, 250)).toBe(1);
    expect(daysFor(1200, form, 250, 250)).toBe(6);
    expect(daysFor(100, form, 250, 0)).toBe(2);
    expect(daysFor(1300, { perHour: 100, fromHour: 9, toHour: 15 }, 10000, 10000)).toBe(3);
  });

  it('says who does not get it', () => {
    expect(outLines({ ask: 12, us: 1, rest: 0, stopped: 3 }, 'marketing', 1)).toEqual(['12 have not agreed to promotions yet', '3 said no to promotions', '1 has a number in the United States, where Meta allows no promotions']);
    expect(outLines({ rest: 2 }, 'marketing', 7)).toEqual(['2 got a campaign in the last 7 days']);
    expect(waitsText({ waits: 'hours', fromHour: 9, perHour: null }, 250)).toContain('9 am');
    expect(waitsText({ waits: null, fromHour: 9, perHour: null }, 250)).toBeNull();
  });

  it('asks for a way out in a promotion', () => {
    expect(lacksStop(t('New shoes!'))).toBe(true);
    expect(lacksStop(t('New shoes! Reply STOP to end this.'))).toBe(false);
    expect(lacksStop(t('New shoes!', {}, [{ type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Stop promotions' }] }]))).toBe(false);
    expect(lacksStop(t('Your order is ready', { category: 'utility' }))).toBe(false);
  });

  it('plans follow-ups on days of their own', () => {
    expect([newFollow([]).days, newFollow([2]).days, newFollow([2, 5]).days, newFollow([30]).days, newFollow([30, 29]).days]).toEqual([2, 4, 7, 29, 28]);
    const kept = { id: 'f1-0000-0', status: 'draft', who: 'unread', days: 3, templateId: 't', values: { 'b:x': 'y' } } as unknown as Campaign;
    expect(followText(kept)).toBe('Not opened after 3 days');
    expect(followText({ who: 'noreply', days: 1 })).toBe('No reply after 1 day');
    expect(followDraft(followOf(kept))).toEqual({ who: 'unread', days: 3, template_id: 't', values: { 'b:x': 'y' } });
    // The form only holds the ones that did not start.
    const c = { name: 'A', audience: {}, restDays: 7, templateId: null, values: {}, startAt: null, perHour: null, fromHour: 9, toHour: 21, followUps: [kept, { ...kept, status: 'done' }] } as unknown as Campaign;
    expect(formOf(c).followUps).toHaveLength(1);
    expect(waitsText({ waits: 'follow', fromHour: 9, perHour: null, days: 3 }, null)).toContain('3 days after');
    expect(outLines({ replied: 2, read: 1, settled: 1 }, 'marketing', 0)).toEqual(['2 answered', '1 opened it', '1 bought or is not interested']);
  });

  it('puts people in a list and in a spreadsheet', () => {
    const p: CampaignPerson = { id: '1', name: '=1+1 "x"', phone: '60123', status: 'sent', reason: null, sentAt: 'a', deliveredAt: 'b', readAt: 'c', repliedAt: null, pressed: false, stoppedAt: null, conversationId: null, cardId: null };
    expect(personState(p).label).toBe('Opened');
    expect(personState({ ...p, repliedAt: 'd', pressed: true }).label).toBe('Pressed a button');
    expect(personState({ ...p, repliedAt: 'd', stoppedAt: 'e' }).label).toBe('Said stop');
    expect(peopleCsv([p]).split('\r\n')[1]).toBe('"\'=1+1 ""x""","60123","Opened","","a","b","c",""');
    expect(progress({ waiting: 5, sent: 3, delivered: 1, read: 0, replied: 0, pressed: 0, stopped: 0, failed: 1, skipped: 1 })).toEqual({ done: 5, all: 10 });
  });
});
