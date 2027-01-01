/**
 * Meta's WhatsApp errors in plain words, for the chat and the WhatsApp page.
 * The worker has the same file (apps/worker/src/whatsappErrors.ts), and a test
 * there keeps the two alike.
 */
const WORDS: Record<number, string> = {
  0: "WhatsApp signed this number out. Connect it again on the WhatsApp page.",
  3: "Sosial is not allowed to send from this number. Connect it again on the WhatsApp page.",
  10: "Sosial is not allowed to send from this number. Connect it again on the WhatsApp page.",
  190: "WhatsApp signed this number out. Connect it again on the WhatsApp page.",
  368: "Meta has restricted this WhatsApp account. Open WhatsApp Manager to see why.",
  130403: "Your business blocked this person on WhatsApp. Unblock them on your phone first.",
  130472: "WhatsApp did not deliver this message to this person. Ask them to write to you first.",
  130497: "Meta does not let this account message people in that country.",
  131005: "Sosial is not allowed to send from this number. Connect it again on the WhatsApp page.",
  131021: "You cannot send a WhatsApp message to your own number.",
  131026: "This person cannot get the message. They may not have WhatsApp any more, or use an old version.",
  131031: "Meta has restricted this WhatsApp account. Open WhatsApp Manager to see why.",
  131037: "Meta has to approve the name of this number before you can send. Open WhatsApp Manager and check the name there.",
  131042: "Meta could not charge for this message. Add or check your card in WhatsApp Manager.",
  131045: "This number is not ready to send yet. Connect it again on the WhatsApp page.",
  131047: "More than 24 hours passed since their last message. You can reply again when they write.",
  131048: "WhatsApp is limiting this number because people reported or blocked it. Wait before you send more.",
  131049: "WhatsApp held this message back to protect the person from too many messages.",
  131050: "This person asked not to get marketing messages from you.",
  131051: "WhatsApp does not support this kind of message.",
  131052: "WhatsApp could not load the file they sent. Ask them to send it again.",
  131053: "WhatsApp could not use this file. Try another one.",
  131060: "This message could not be loaded here. Check your phone.",
  131062: "WhatsApp needs this person's phone number for that message.",
  131063: "This account does not let promotions go out this way. Open WhatsApp Manager to change it.",
  131064: "Meta is limiting this account because templates were in the wrong group. Check your templates, then wait.",
  131066: "WhatsApp held this message back because too few people read or like this template.",
  132000: "Some blanks of this template were not filled in. Send it again.",
  132001: "Meta does not know this template in this language, or has not approved it yet.",
  132005: "The message is too long with these words in it. Use shorter ones.",
  132007: "Meta does not allow what this template says. Change it and send it for approval again.",
  132012: "One of the blanks was filled in with something Meta does not take. Use plain words.",
  132015: "Meta paused this template because too many people did not like it. Change it or use another one.",
  132016: "Meta switched this template off for good. Make a new one with other words.",
  132018: "One of the blanks was filled in with something Meta does not take. Use plain words.",
  133010: "This number is not ready to send yet. Connect it again on the WhatsApp page.",
  133016: "This number was connected too many times today. Try again tomorrow.",
};

/** Meta was too busy and took nothing: safe to try once more. */
const BUSY = new Set([1, 2, 4, 80007, 130429, 131000, 131016, 131056]);

export const whatsappBusy = (code: number): boolean => BUSY.has(code);
/** The login or the permission is gone: only connecting again helps. */
export const whatsappSignedOut = (code: number): boolean => code === 0 || code === 190;

export function whatsappError(code: number, fallback = ""): string {
  if (WORDS[code]) return WORDS[code];
  if (code >= 200 && code < 300) return WORDS[10];
  if (BUSY.has(code)) return "WhatsApp is busy right now. Wait a minute and send it again.";
  const said = fallback.trim().replace(/\s+/g, " ").slice(0, 200);
  return said ? `WhatsApp said: ${said}` : `WhatsApp could not send this (error ${code}).`;
}
