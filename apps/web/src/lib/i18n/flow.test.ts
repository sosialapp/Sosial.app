import { expect, it } from 'vitest';
import { captionTemplateMessages } from './captionTemplates';
import { flowMessages } from './flow';

it('has every key and placeholder in every language', () => {
  for (const dict of [flowMessages, captionTemplateMessages]) {
    for (const [loc, m] of Object.entries(dict)) {
      expect(Object.keys(m).sort(), loc).toEqual(Object.keys(dict.en).sort());
      for (const [k, v] of Object.entries(m)) {
        expect(v, `${loc}.${k}`).toBeTruthy();
        expect(v.match(/\{\w+\}/g)?.sort() ?? [], `${loc}.${k}`).toEqual(dict.en[k].match(/\{\w+\}/g)?.sort() ?? []);
        expect(v, `${loc}.${k}`).not.toMatch(/[\u2013\u2014]/);
      }
    }
  }
});
