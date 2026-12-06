// The story cast: the same wojak drawn in many moods, so a blog cover comic
// can keep ONE main character whose face changes from panel to panel while
// the people around them talk. Images are the cut-out bases
// of the Wojak Studio mirror, flattened to apps/web/public/wojak/sc-*.jpg
// (max 512 px, JPEG on white).
//
// Ids: sc-<tone>-<mood> (the classic wojak), sc-girl-<tone>-<mood>,
// sc-lad-<tone>-<mood> and sc-npc-<mood>. Lowercase letters and hyphens only.
// Plain data, no Deno APIs, so Node tests import it too.

export const STORY_TONES = ["pale", "tan", "brown", "deep"] as const;

/** The classic wojak's moods, with what each one reads as. */
export const GUY_MOODS: Record<string, string> = {
  neutral: "plain, about to start",
  calm: "calm and easy",
  happy: "gentle smile",
  smiling: "wide easy smile",
  content: "eyes closed, content",
  cheerful: "big open grin",
  excited: "glasses and open mouth, hyped (soyjak wow)",
  relieved: "smile with a small tear, relieved",
  blushing: "blushing, flattered",
  smirk: "knowing smirk",
  smug: "smug, it worked",
  laughing: "smug laugh",
  chad: "turns into a bearded gigachad: the confident payoff",
  confused: "confused, one brow up",
  suspicious: "suspicious side-eye",
  unimpressed: "flat, unimpressed",
  nervous: "nervous, sweat drops",
  worried: "worried, brows up",
  tired: "tired, heavy eyes",
  drained: "drained, eye bags",
  stunned: "stunned, it just went wrong",
  cope: "crying while smiling (coping)",
  teary: "tears streaming, quietly broken",
  crying: "crying",
  sobbing: "sobbing with gritted teeth, overwhelmed",
  angry: "angry frown",
};

export const GIRL_MOODS: Record<string, string> = {
  neutral: "plain",
  happy: "happy",
  blushing: "blushing, pleased",
  worried: "worried",
};

export const LAD_MOODS: Record<string, string> = {
  bored: "bored",
  annoyed: "annoyed",
  happy: "happy",
  smiling: "smiling",
};

export const NPC_MOODS: Record<string, string> = {
  neutral: "blank NPC",
  surprised: "NPC, mouth open",
  suspicious: "NPC side-eye",
  unpleased: "NPC, unhappy",
  angry: "NPC, angry",
};

/** Every story-cast image id. */
export const STORY_FACES: string[] = [
  ...STORY_TONES.flatMap((t) => Object.keys(GUY_MOODS).map((m) => `sc-${t}-${m}`)),
  ...STORY_TONES.flatMap((t) => Object.keys(GIRL_MOODS).map((m) => `sc-girl-${t}-${m}`)),
  ...STORY_TONES.flatMap((t) => Object.keys(LAD_MOODS).map((m) => `sc-lad-${t}-${m}`)),
  ...Object.keys(NPC_MOODS).map((m) => `sc-npc-${m}`),
];

const STORY_SET = new Set(STORY_FACES);

export function isStoryFace(id: string): boolean {
  return STORY_SET.has(id);
}

/** For the writer prompt: how to build ids, in a few lines instead of 141. */
export function storyCastBrief(): string {
  const moods = (m: Record<string, string>) => Object.entries(m).map(([k, v]) => `${k} (${v})`).join(", ");
  return `STORY CAST (the same character in many moods; build the id from the parts):
- Classic wojak: sc-<tone>-<mood>. tone: ${STORY_TONES.join(" | ")}. mood: ${moods(GUY_MOODS)}.
- Woman: sc-girl-<tone>-<mood>. mood: ${moods(GIRL_MOODS)}.
- Young guy: sc-lad-<tone>-<mood>. mood: ${moods(LAD_MOODS)}.
- NPC (a faceless crowd, a client, "everyone else"): sc-npc-<mood>. mood: ${moods(NPC_MOODS)}.`;
}

/** The face a story panel falls back to when the writer's id is not real. */
export function defaultStoryFace(panel: number, seed: number): string {
  const tone = STORY_TONES[seed % STORY_TONES.length];
  const mood = panel === 0 ? "neutral" : panel === 1 ? (["stunned", "worried", "cope", "crying"] as const)[seed % 4] : (["smug", "calm", "chad", "relieved"] as const)[(seed >>> 2) % 4];
  return `sc-${tone}-${mood}`;
}
