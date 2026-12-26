// What a person may type for their Substack profile, and what their public
// profile page says. Pure, so node can test it (handle.test.ts).

/** "@name", "name", "substack.com/@name" or "name.substack.com" -> "name". */
export function substackHandle(input: string): string | null {
  let v = input.trim();
  const at = /substack\.com\/@([^/?#\s]+)/i.exec(v);
  const sub = /^(?:https?:\/\/)?([a-z0-9-]+)\.substack\.com(?:[/?#].*)?$/i.exec(v);
  if (at) v = at[1];
  else if (sub && !["www", "open", "support"].includes(sub[1].toLowerCase())) v = sub[1];
  v = v.replace(/^@+/, "").toLowerCase();
  return /^[a-z0-9][a-z0-9_-]{0,63}$/.test(v) ? v : null;
}

/** Where a profile redirect points: a renamed profile gives its new name. */
export function renamedTo(location: string): string | null {
  return /(?:^|substack\.com)\/@/i.test(location) ? substackHandle(`substack.com/${location.slice(location.indexOf("/@") + 1)}`) : null;
}

const decode = (s: string) =>
  s
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");

function meta(html: string, name: string): string {
  const tag = (html.match(/<meta\b[^>]*>/gi) ?? []).find((t) =>
    new RegExp(`(?:property|name)=["']${name}["']`, "i").test(t)
  );
  const v = tag && (/content="([^"]*)"/i.exec(tag) ?? /content='([^']*)'/i.exec(tag));
  return v ? decode(v[1]).trim() : "";
}

/** The name and picture on a public profile page; empty when not shown. */
export function substackProfile(html: string): { name: string; avatar: string } {
  const name = meta(html, "og:title").replace(/\s*\|\s*Substack\s*$/i, "").trim();
  const image = meta(html, "og:image");
  return { name: name.slice(0, 120), avatar: /^https:\/\//i.test(image) ? image : "" };
}
