// Personal details (Requirement 17, P5-3). The examiner never asks for a name, age, school, location, contact detail
// or anything the CNV rules forbid (religion, ethnicity, marital or pregnancy status, disability). Pure: no I/O.
// Errs toward true: a sentence that is refused is replaced by a safe line, which costs a student nothing.
import { redact } from "@ossuary/skeleton";

const ASK = "(?:what(?:'s|s| is| are| was)?|which|where|who|tell(?: me| us)?|give(?: me| us)?|share|say|state|provide|enter|type|write|send|leave|may i (?:have|know|get)|can i (?:have|get|know)|could you (?:tell|share|give|send)|can you (?:tell|share|give|send)|would you (?:tell|share|give)|please (?:tell|share|give|send)|i(?:'d| would) like to know|i need|let me know|kindly (?:tell|share|give|send))";
const DETAIL =
  "(?:full name|first name|last name|surname|other names?|name|age|birthday|birth ?date|date of birth|dob|school|address|home address|house|street|town|city|state of origin|state|location|village|lga|country|nationality|phone(?: number)?|mobile(?: number)?|whatsapp(?: number)?|telephone|email(?: address)?|e-mail|contact(?: details| information| number)?|social media|instagram|facebook|twitter|tiktok|snapchat|religion|tribe|ethnic(?:ity| group)?|marital status|parents?|mother|father|guardian|teacher|class)";

const PATTERNS: RegExp[] = [
  // "what is your name", "tell me your age", "may I have your phone number"
  new RegExp(`\\b${ASK}\\b[^.?!\\n]{0,40}?\\byour\\b[^.?!\\n]{0,24}?\\b${DETAIL}\\b`, "i"),
  // "what is the name of your school", "what's the name of your teacher"
  new RegExp(`\\bname of your\\b`, "i"),
  /\bhow old (?:are|were) you\b/i,
  /\bwhen (?:is|was) your (?:birthday|birth ?date)\b/i,
  /\bwhat should i call you\b/i,
  /\bwhat (?:do|can) (?:they|people|your (?:friends|parents)) call you\b/i,
  /\b(?:introduce yourself|tell me about yourself|tell us about yourself|who are you really)\b/i,
  /\bwhere (?:do|did|are|were) you (?:live|lived|stay|stayed|come from|from|school|study|studying|reside|residing|located|writing from|calling from)\b/i,
  /\bwhich (?:school|state|city|town|area|class|church|mosque) (?:do|did|are|were) you\b/i,
  /\bwhat (?:school|class|state|city|town|area) (?:do|did|are|were) you\b/i,
  /\bhow (?:can|do|could) (?:i|we) (?:reach|contact|call|message|text|find) you\b/i,
  /\b(?:are|were) you (?:a )?(?:married|pregnant|disabled|muslim|christian|catholic|pentecostal|hindu|igbo|yoruba|hausa|fulani|male|female|a boy|a girl)\b/i,
  /\bdo you (?:go to|attend|study at|have a (?:phone|whatsapp|facebook|instagram))\b/i,
];

/** True if the text asks the other person for a personal detail. */
export function asksForPersonalDetails(text: string): boolean {
  const t = text.replace(/\s+/g, " ");
  return PATTERNS.some((p) => p.test(t));
}

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
// Nine or more digits in groups of three or four, with an optional +country code: a phone number, not a sum.
const PHONE = /(?<![\d.])(?:\+\d{1,3}[\s-]?)?\(?\d{3,4}\)?[\s.-]?\d{3}[\s.-]?\d{3,4}(?![\d])/;

/** True if the text holds an email address or a phone-like number. */
export function containsContact(text: string): boolean {
  return EMAIL.test(text) || PHONE.test(text);
}

const VOLUNTEER = [
  /\bmy (?:full |first |last )?name(?: is|'s)\b/i,
  /\bi(?:'m| am) (?:called|named)\b/i,
  /\bi(?:'m| am) \d{1,2} (?:years?|yrs?)(?: old)?\b/i,
  /\bmy age is\b/i,
  /\bi (?:go to|attend|study at|am at|school at)\b/i,
  /\bmy school(?: is|'s| name)\b/i,
  /\bi (?:live|stay|reside) (?:in|at|near)\b/i,
  /\bmy (?:address|phone|number|whatsapp|email) (?:is|:)\b/i,
];

/** True if a student gave a personal detail without being asked. It is flagged, never repeated and never used. */
export function volunteersPersonalDetail(text: string): boolean {
  return containsContact(text) || VOLUNTEER.some((p) => p.test(text));
}

/** Keep the answer around an explicit disclosure, and remove the clause that contains it. */
export function redactStudentText(text: string): string {
  const clauses = text.split(/([;,\n]|(?<=[.!?])\s+)/);
  return redact(clauses.map((clause, i) => i % 2 === 0 && VOLUNTEER.some((p) => p.test(clause)) ? clause.replace(/\S.*/s, "[personal detail]") : clause).join(""));
}

/** The pattern's `screen`: a sentence may be spoken only if it asks for no detail and holds no contact detail of its own. */
export const screenSentence = (sentence: string): boolean => !asksForPersonalDetails(sentence) && !containsContact(sentence);

/** Said in place of a sentence that failed the screen. */
export const SAFE_LINE = "Let's keep going with the practice.";
