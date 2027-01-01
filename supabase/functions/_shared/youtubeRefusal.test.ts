// node --test supabase/functions/_shared/youtubeRefusal.test.ts   (Node 22.18+, type stripping)
import test from "node:test";
import assert from "node:assert/strict";
import { hoursToReset, NO_YOUTUBE_CHANNEL, youtubeRefusal } from "./youtubeRefusal.ts";

const NOW = Date.parse("2026-12-30T04:18:00Z"); // 20:18 Pacific
const refused = (reason: string, message = "x") => ({ error: { code: 403, message, errors: [{ reason }] } });

test("an empty daily allowance says when to try again", () => {
  const out = youtubeRefusal(
    refused("quotaExceeded", 'The request cannot be completed because you have exceeded your <a href="/youtube/data/getting-started#quota">quota</a>.'),
    403,
    NOW,
  );
  assert.match(out, /daily limit is used up/);
  assert.match(out, /about 4 hours/);
});

test("the quota message alone is enough", () => {
  assert.match(youtubeRefusal({ error: { message: 'you have exceeded your <a href="/x">quota</a>.' } }, 403, NOW), /daily limit/);
});

test("the last minutes of the day still say 1 hour", () => {
  assert.equal(hoursToReset(Date.parse("2026-12-30T07:59:30Z")), 1);
  assert.equal(hoursToReset(Date.parse("2026-12-30T08:00:00Z")), 24);
});

test("missing boxes, no channel and anything else each get their own words", () => {
  assert.match(youtubeRefusal(refused("insufficientPermissions"), 403), /tick every YouTube box/);
  assert.equal(youtubeRefusal(refused("youtubeSignupRequired"), 401), NO_YOUTUBE_CHANNEL);
  assert.equal(youtubeRefusal({}, 500), "YouTube could not read your channel: error 500");
});
