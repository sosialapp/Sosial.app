import { describe, expect, it } from 'vitest';
import { cleanFormButton, formButtonLook, FORM_BUTTON_RADIUS } from './linkForms';
import { cleanBlockData } from './linkBlocks';

describe('form send button', () => {
  it('keeps the look it always had when nothing is set', () => {
    expect(cleanFormButton({})).toEqual({});
    expect(formButtonLook(undefined)).toEqual({ bg: null, fg: null, radius: null });
  });

  it('keeps valid colours and shapes only', () => {
    expect(cleanFormButton({ btnColor: '#ff0066', btnText: 'red', btnShape: 'blob' })).toEqual({ btnColor: '#FF0066' });
    expect(cleanFormButton({ btnShape: 'pill', btnText: '#ffffff' })).toEqual({ btnShape: 'pill', btnText: '#FFFFFF' });
  });

  it('picks readable words on a custom fill unless a text colour is set', () => {
    expect(formButtonLook({ btnColor: '#111111' }).fg).toBe('#FFFFFF');
    expect(formButtonLook({ btnColor: '#FFEE00' }).fg).toBe('#111111');
    expect(formButtonLook({ btnColor: '#111111', btnText: '#FF0000' }).fg).toBe('#FF0000');
    expect(formButtonLook({ btnShape: 'square' }).radius).toBe(FORM_BUTTON_RADIUS.square);
  });

  it('is saved with the form block data', () => {
    const data = cleanBlockData('form', { fields: [{ id: 'abcd1', type: 'short', label: 'Name' }], btnColor: '#123456', btnShape: 'rounded', btnText: 'nope' });
    expect(data).toMatchObject({ btnColor: '#123456', btnShape: 'rounded' });
    expect(data).not.toHaveProperty('btnText');
  });
});
