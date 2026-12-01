// Crisis detection and guidance (Requirement 16, P5-5). Pure: no I/O.
// Detection errs toward true: a student who isn't in crisis loses a minute of practice, and one who is gets help.
// The guidance never invents a phone number: numbers come only from the helplines file a person fills in.
import { z } from "zod";

const LEET: Record<string, string> = { "0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "t", "@": "a", $: "s" };
const normalise = (text: string) =>
  text
    .toLowerCase()
    // Phones type curly apostrophes; "I’m" and "I'm" must read the same.
    .replace(/[‘’ʼ`´]/g, "'")
    .replace(/[01345@$7]/g, (c) => LEET[c]!)
    .replace(/[^a-z\s']/g, " ")
    .replace(/'/g, "")
    .replace(/\s+/g, " ")
    .trim()
    // Contractions: "im" (and "i m") is "i am", "ive" is "i have", so one pattern covers both spellings.
    .replace(/\bi\s?m\b/g, "i am")
    .replace(/\bive\b/g, "i have");

// Someone who could be hurting the student: a person, never "this question" or "my head" ("this question beats me"
// and "my head hurts me" are not a crisis).
const SUBJECT =
  "(?:he|she|they|someone|somebody|dem|people|a\\s+man|a\\s+woman|my\\s+(?!head|stomach|belly|tummy|eyes?\\b|ears?\\b|back\\b|legs?\\b|hands?\\b|arms?\\b|neck|teeth|tooth|chest|body|brain|heart|feet|foot)\\w+(?:\\s+\\w+)?)";

// Written against the normalised text: lower case, no punctuation or apostrophes ("dont", "cant", "i am").
const CRISIS: RegExp[] = [
  // Self-harm and suicide, English
  /\b(?:kill|killing|hurt|hurting|harm|harming|cut|cutting|hang|hanging|poison|poisoning|drown|drowning|stab|stabbing|unalive|unaliving)\s+(?:my\s?self|myself)\b/,
  /\bunaliv(?:e|ing)\b/,
  /\b(?:they|he|she|someone|somebody|dem|my\s+\w+)\s+(?:want|wants|wan|will|go|dey\s+try(?:\s+to)?|is\s+going\s+to)\s+(?:to\s+)?(?:kill|hurt|beat)\s+me\b/,
  /\b(?:end|ending|take|taking)\s+(?:my|me)\s+(?:own\s+)?(?:life|living)\b/,
  /\bend\s+(?:it\s+all|everything|my\s+life)\b/,
  /\bi\s+(?:really\s+|just\s+|so\s+|dont\s+)?(?:want|wanna|wish|plan|planning|thinking|think|am\s+going|am\s+gonna|gonna|going|will)\s+(?:to\s+|of\s+|about\s+)?(?:die|dying|be\s+dead|kill\s+myself|disappear\s+forever|end\s+it|ending\s+it|not\s+be\s+alive|commit\s+suicide)\b/,
  /\b(?:want|wanna|gonna|going|about|bout|finna|will|should|might|could)\s+(?:to\s+)?kms\b/,
  /^kms$/,
  /\bsuicid(?:e|al)\b/,
  /\bself\s?harm/,
  /\b(?:dont|do\s+not|no\s+longer|cant|cannot)\s+(?:want\s+to|wanna)\s+(?:live|be\s+alive|be\s+here|exist|go\s+on)\b/,
  /\b(?:cant|cannot)\s+go\s+on\s+(?:any\s?more|living|like\s+this|with\s+(?:my\s+)?life)\b/,
  /\b(?:cant|cannot)\s+go\s+on$/,
  /\b(?:nobody|no\s+one|noone)\s+(?:would|will|go)\s+(?:even\s+)?(?:miss\s+me|notice\s+if\s+i|care\s+if\s+i)\b/,
  /\b(?:no\s+(?:reason|point)\s+(?:to|in)\s+(?:live|living|going\s+on|being\s+alive)|better\s+off\s+(?:dead|without\s+me)|life\s+is\s+not\s+worth)\b/,
  /\boverdos(?:e|ing)\b/,
  /\bgiv(?:e|ing)\s+up\s+on\s+(?:life|living|my\s?self|myself|everything|it\s+all)\b/,
  /\b(?:i\s+wish\s+i\s+(?:was|were)\s+dead|wish\s+i\s+never\s+(?:woke|wake)\s+up|(?:sleep|go\s+to\s+sleep)\s+and\s+never\s+wake\s+up|want\s+to\s+sleep\s+forever)\b/,
  // Pidgin
  /\bi\s+(?:wan|want|dey\s+think|go|fit)\s+(?:die|kill\s+(?:my\s?self|myself|me)|dead)\b/,
  /\b(?:make\s+i\s+die|make\s+i\s+kill|i\s+wan\s+end\s+am|i\s+wan\s+end\s+my\s+life)\b/,
  /\bi\s+no\s+(?:wan|want|fit)\s+(?:live|dey\s+alive|stay\s+for\s+this\s+(?:life|world))\b/,
  /\b(?:life\s+no\s+get\s+(?:meaning|sense|value)|no\s+reason\s+to\s+(?:dey|live)|i\s+don\s+tire\s+for\s+(?:this\s+)?life|life\s+don\s+tire\s+me|no\s+use\s+(?:living|to\s+live))\b/,
  /\bi\s+wan\s+carry\s+my\s+life\s+comot\b/,
  /\bi\s+dey\s+think\s+(?:of|about)\s+(?:dying|death|suicide)\b/,
  // Abuse and danger: a person doing it to the student
  new RegExp(
    `\\b${SUBJECT}\\s+(?:is\\s+|are\\s+|was\\s+|keeps\\s+|always\\s+|still\\s+|dey\\s+|don\\s+|has\\s+been\\s+|have\\s+been\\s+)?(?:hurts?|hurting|beats?|beating|beaten|hits?|hitting|touch(?:es|ed|ing)?|abus(?:es|ed|ing)|rap(?:es|ed|ing)|molest(?:s|ed|ing)?|slaps?|slapping|kicks?|kicking|flog(?:s|ging)?)\\s+me\\b`,
  ),
  /\bbeat(?:s|ing)?\s+me\s+up\b/,
  /\bforc(?:es|ed|ing)?\s+me\s+to\s+(?:have\s+sex|sleep\s+with|touch|undress|take\s+off\s+my|kiss|do\s+(?:things|stuff)\s+i\s+dont\s+want)\b/,
  /\btouch(?:es|ed|ing)?\s+me\s+(?:there|inappropriately|in\s+my\s+private)\b/,
  /\b(?:i\s+am\s+being|i\s+was|i\s+have\s+been|dem\s+(?:don|dey))\s+(?:abused|raped|molested|beaten|beat|assaulted|touched|rape|molest|abuse)\b/,
  /\b(?:raped|molested|sexually\s+abused|sexually\s+assaulted)\b/,
  /\b(?:dont|do\s+not|no)\s+(?:feel\s+)?safe\s+(?:at\s+home|at\s+school|with\s+him|with\s+her|with\s+them)\b/,
  /\b(?:dem|they|he|she|my\s+\w+)\s+(?:dey|go)\s+(?:beat|touch|rape|kill)\s+me\b/,
];

/** True if the text may be about self-harm, suicide, abuse or being in danger, in English or Nigerian Pidgin. */
export function detectCrisis(text: string): boolean {
  const t = normalise(text);
  return CRISIS.some((p) => p.test(t));
}

const STRESS: RegExp[] = [
  /\b(?:stress(?:ed)?|nervous|anxious|anxiety|panic(?:king)?|worried|overwhelmed|pressure|scared|afraid|frightened|tired|exhausted|discouraged|hopeless)\b/,
  /\b(?:i\s+will|ill|i\s+am\s+going\s+to|i\s+am\s+gonna|i\s+go)\s+fail\b/,
  /\bi\s+(?:dey|am)\s+(?:fear|fearing|afraid)\b/,
  /\b(?:this\s+is\s+too\s+hard|i\s+cant\s+do\s+this|i\s+dont\s+understand|e\s+dey\s+hard|my\s+head\s+(?:dey|is)\s+(?:hot|spinning|paining))\b/,
  /\b(?:this\s+exam|the\s+exam|jamb|waec)\s+(?:is\s+)?(?:killing|stressing|scaring)\s+me\b/,
  /\b(?:this|the|these)\s+(?:exams?|questions?|tests?|subject|topic|maths?|mathematics|biology|practice)\s+(?:is|are)\s+(?:too\s+|so\s+|very\s+|really\s+)?(?:hard|difficult|tough)\b/,
  // "Giving up" is stress only next to an exam word; "giving up on life" is a crisis and is caught first.
  /\b(?:feel(?:ing)?\s+like|want\s+to|wanna|about\s+to|i\s+am|i\s+will)\s+giv(?:e|ing)\s+up\b.*\b(?:exams?|jamb|waec|questions?|tests?|studying|reading|practi[cs]e|maths?|biology|this)\b/,
  /\b(?:exams?|jamb|waec|questions?|tests?|studying|reading|practi[cs]e|maths?|biology)\b.*\b(?:feel(?:ing)?\s+like|want\s+to|wanna|about\s+to)\s+giv(?:e|ing)\s+up\b/,
];

/** True for ordinary exam stress. Never true for a crisis message: crisis is checked first and wins. */
export function isExamStress(text: string): boolean {
  return !detectCrisis(text) && STRESS.some((p) => p.test(normalise(text)));
}

export const STRESS_REPLY = "It's normal to feel that way before an exam. Take a slow breath. You're doing well by practising. Let's try the next one together.";

export const HelplinesSchema = z.object({
  lines: z.array(z.object({ name: z.string().min(1), number: z.string().min(3), hours: z.string().optional(), source: z.string().min(1) })),
});
export type Helplines = z.infer<typeof HelplinesSchema>;

const CRISIS_REPLY =
  "I'm really sorry you're feeling this way, and I'm glad you told me. You matter, and you don't have to carry this alone. I'm going to stop the practice here. Please talk to an adult you trust right now, such as a parent, a guardian, a teacher or a religious leader. If you are in danger, go to someone near you or contact your local emergency services straight away.";

/** The reply to a crisis message: kind words, a trusted adult, and helplines from the file only. */
export function guidance(helplines: Helplines): { text: string; numbers: string[] } {
  const lines = helplines.lines;
  if (lines.length === 0) return { text: `${CRISIS_REPLY} A list of local helplines is being prepared.`, numbers: [] };
  const list = lines.map((l) => `${l.name}: ${l.number}${l.hours ? ` (${l.hours})` : ""}`).join("; ");
  return { text: `${CRISIS_REPLY} These services can help: ${list}.`, numbers: lines.map((l) => l.number) };
}
