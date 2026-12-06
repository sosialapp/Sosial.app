import { describe, expect, it } from 'vitest';
import { applyCardOptions, buildDesign, DESIGN_TEMPLATE_IDS, templatePage } from './designApi';

describe('buildDesign', () => {
  it('pours blocks into the threads-dark template with the brand', () => {
    const { project } = buildDesign({
      pages: [{ blocks: [
        { type: 'free', heading: 'Me: posts once.', lines: ['Also me: refreshes analytics.'] },
        { type: 'bar', heading: 'Limits', series: [{ label: 'X', value: 280 }, { label: 'Threads', value: 500 }] },
      ] }],
      caption: 'hello',
    });
    const p = project.pages[0];
    expect(project.sizeId).toBe('portrait');
    expect(p.cardStyle).toBe('threads');
    expect(p.background.type).toBe('zigzag');
    expect(p.pfp.customHandle).toBe('yourbrand');
    expect(p.socials.every((s) => s.handle === '')).toBe(true); // icons only
    expect(p.blocks.map((b) => b.type)).toEqual(['free', 'bar']);
    expect(p.blocks.every((b) => b.textColor === '#FFFFFF')).toBe(true);
    expect(p.caption).toBe('hello');
  });

  it('drops what the canvas cannot draw and falls back to the default look', () => {
    const { project, warnings } = buildDesign({
      template: 'nope',
      pages: [{ blocks: [
        { type: 'bar', series: [{ label: 'Only one', value: 3 }] } as never,
        { type: 'bullets', items: ['Kept'] },
      ] }],
    });
    expect(project.pages[0].cardStyle).toBe('threads');
    expect(project.pages[0].blocks.map((b) => b.type)).toEqual(['bullets']);
    expect(warnings.length).toBeGreaterThan(0);
  });

  it('every built-in template renders a page', () => {
    for (const id of DESIGN_TEMPLATE_IDS) expect(templatePage(id).id).toMatch(/^page_/);
  });

  it('threads-black: light Threads card on solid black, all nine brand networks as tiles', () => {
    const p = templatePage('threads-black');
    expect(p.cardStyle).toBe('threads');
    expect(p.background.type).toBe('solid');
    expect(p.socials.map((s) => s.platform)).toEqual(['youtube', 'tiktok', 'threads', 'instagram', 'facebook', 'mastodon', 'bluesky', 'linkedin', 'x']);
    expect(p.pfp.iconSize).toBe(16);
    expect(p.pfp.badgeBg).toBe(true);
    expect(p.pfp.tightIcons).toBe(false);
    // Other looks keep the full nine icons and no tiles.
    const d = templatePage('threads-dark');
    expect(d.socials.length).toBe(9);
    expect(d.pfp.badgeBg).toBe(false);
  });

  it('threads-black falls back to plain icons when the brand has fewer than two of its networks', () => {
    const p = templatePage('threads-black', { handle: 'x', socials: [{ platform: 'youtube', handle: '@x' }] });
    expect(p.socials.map((s) => s.platform)).toEqual(['youtube']);
    expect(p.pfp.badgeBg).toBe(false);
  });

  it('logo styles: brand, mono, outline and tiles on any look; brand falls back to white on a dark backdrop', () => {
    const light = [templatePage('threads-light')];
    const dark = [templatePage('threads-dark')];
    const style = (pages: typeof light, logos: 'brand' | 'mono' | 'outline' | 'tiles') => applyCardOptions(pages, { logos })[0].pfp;

    expect(style(light, 'brand')).toMatchObject({ iconColor: 'brand', iconOutline: false, badgeBg: false });
    expect(style(dark, 'brand')).toMatchObject({ iconColor: 'white', iconOutline: false });
    expect(style(light, 'mono')).toMatchObject({ iconColor: 'black', iconOutline: false });
    expect(style(dark, 'mono')).toMatchObject({ iconColor: 'white', iconOutline: false });
    expect(style(light, 'outline')).toMatchObject({ iconColor: 'black', iconOutline: true, badgeBg: false });
    expect(style(dark, 'outline')).toMatchObject({ iconColor: 'white', iconOutline: true });

    const tiles = applyCardOptions(dark, { logos: 'tiles' })[0];
    expect(tiles.pfp.badgeBg).toBe(true);
    expect(tiles.socials.map((s) => s.platform)).toEqual(['youtube', 'tiktok', 'threads', 'instagram', 'facebook', 'mastodon', 'bluesky', 'linkedin', 'x']);

    // Unknown values are ignored; the look's own logos stay.
    const same = applyCardOptions(dark, { logos: 'nope' as never })[0];
    expect(same.socials.length).toBe(9);
    expect(same.pfp.badgeBg).toBe(false);
  });

  it('columns put the last two blocks side by side', () => {
    const { project } = buildDesign({
      template: 'mint-crosses',
      pages: [{ columns: true, blocks: [
        { type: 'free', lines: ['Small habits.'] },
        { type: 'bullets', heading: 'Do', items: ['Reply fast', 'Pin a post'] },
        { type: 'bullets', heading: 'Dont', items: ['Vanish', 'Copy trends'] },
      ] }],
    });
    const b = project.pages[0].blocks;
    expect(b[0].style?.beside).toBeUndefined();
    expect(b[1].style?.width).toBe(0.5);
    expect(b[2].style?.beside).toBe(true);
    expect(project.pages[0].font).toBe('space-grotesk');
  });

  it('header name and the line under the photo are separate', () => {
    expect(templatePage('x-grid').pfp.username).toBe('Your brand');
    expect(templatePage('x-grid').pfp.footerText).toBe('Posted with Sosial');
    expect(templatePage('threads-dark').pfp.footerText).toBe('Posted with Sosial');
  });

  it('card_style, full_card and outline dress every page', () => {
    const { project } = buildDesign({
      template: 'threads-dark',
      cardStyle: 'x',
      fullCard: true,
      outline: { width: 2, color: '#FACC15' },
      pages: [{ blocks: [{ type: 'free', lines: ['One'] }] }, { blocks: [{ type: 'free', lines: ['Two'] }] }],
    });
    for (const p of project.pages) {
      expect(p.cardStyle).toBe('x');
      expect(p.fullCard).toBe(true);
      expect(p.cardOutlineWidth).toBe(2);
      expect(p.cardOutlineColor).toBe('#FACC15');
    }
  });

  it('keeps the template look when no options are given', () => {
    const { project } = buildDesign({ template: 'facebook-blue', pages: [{ blocks: [{ type: 'free', lines: ['Hi'] }] }] });
    expect(project.pages[0].cardStyle).toBe('facebook');
    expect(project.pages[0].fullCard).toBeUndefined();
    expect(project.pages[0].cardOutlineWidth).toBeUndefined();
  });

  it('ignores an outline without full card, clamps width and rejects bad colours', () => {
    const page = templatePage('threads-dark');
    expect(applyCardOptions([page], { outline: { width: 3 } })[0].cardOutlineWidth).toBeUndefined();
    const [p] = applyCardOptions([page], { fullCard: true, outline: { width: 9, color: 'red' } });
    expect(p.cardOutlineWidth).toBe(4);
    expect(p.cardOutlineColor).toBe('#FFFFFF');
    expect(applyCardOptions([page], { cardStyle: 'nope' as never })[0].cardStyle).toBe('threads');
  });
});
