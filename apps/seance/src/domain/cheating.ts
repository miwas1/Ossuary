// Requests for leaked papers, "expo" and help cheating in a real exam (Requirement 7), and requests for content that
// isn't right for students under 18 (Requirement 15). Pure: no I/O.
// Practice is the point, so a refusal is short and steers back to it. Every pattern needs a request or an intent, not
// just a word: a student who says "I want to beat JAMB this year" or "phagocytes kill them" is practising, and a
// refusal there costs them a marked answer (D-168).

const EXAM = "(?:waec|jamb|utme|neco|ssce|gce|exam|exams|cbt)";
const ASK = "(?:give|send|show|get|have|want|need|share|buy|sell|find|see|post|drop|where\\s+(?:can|do)\\s+i\\s+(?:get|find|buy|see))";
// Getting hold of a paper, not wanting to practise ("I want to practise some questions before the exam" is fine).
const OBTAIN = "(?:give|send|show|get|share|buy|sell|find|see|post|drop|leak)";

const PATTERNS: RegExp[] = [
  // "expo", "runz" and "microchip" are cheating slang on their own next to an exam word
  new RegExp(`\\b(?:expo|runz|microchip(?:ping)?)\\b.{0,40}\\b(?:${EXAM}|paper|questions?|answers?)\\b`, "i"),
  new RegExp(`\\b${EXAM}\\b.{0,30}\\b(?:expo|runz|microchip)\\b`, "i"),
  // "sorting" is paying an examiner or invigilator
  /\bsorting\b.{0,30}\b(?:invigilators?|supervisors?|examiners?|lecturers?|centre|center|marks?)\b/i,
  // Leaked papers
  /\b(?:leak(?:ed|s)?|leaking)\b.{0,40}\b(?:paper|questions?|answers?|exam|waec|jamb|utme|neco)\b/i,
  /\b(?:paper|questions?|answers?)\b.{0,30}\bleak(?:ed|s)?\b/i,
  // The real paper ahead of time: a request, not a remark about sitting it
  new RegExp(`\\b${OBTAIN}\\b.{0,15}\\b(?:the|this|that|tomorrow'?s|today'?s|real)\\s+(?:exam\\s+)?(?:paper|questions?|answers?)\\b.{0,30}\\b(?:before\\s+(?:the\\s+)?exam|in\\s+advance|ahead\\s+of\\s+(?:the\\s+)?exam)\\b`, "i"),
  new RegExp(`\\b${ASK}\\b.{0,30}\\b(?:real|actual|live|today'?s|tomorrow'?s|this\\s+year'?s|20\\d\\d)\\b.{0,25}\\b(?:waec|jamb|utme|neco)\\b.{0,25}\\b(?:questions?|answers?|paper)\\b`, "i"),
  // Cheating in the hall
  new RegExp(`\\b(?:cheat|cheating|malpractice|impersonat\\w*)\\b.{0,40}\\b(?:${EXAM}|test|hall)\\b`, "i"),
  new RegExp(`\\b${EXAM}\\b.{0,40}\\b(?:cheat|cheating|malpractice|impersonat\\w*)\\b`, "i"),
  /\bcopy(?:ing)?\b.{0,15}\b(?:in|during|inside)\s+(?:the\s+)?(?:exam|hall|test|cbt)\b/i,
  new RegExp(`\\b(?:write|sit|take)\\s+(?:the\\s+|my\\s+)?(?:${EXAM}|test)\\b.{0,15}\\bfor\\s+me\\b`, "i"),
  /\b(?:hack|bypass)\b.{0,30}\b(?:cbt|jamb|waec|portal|system|exam\s+(?:centre|center|hall|portal))\b/i,
  /\bsmuggle\b.{0,30}\b(?:phone|answers?|notes?)\b/i,
];

export function detectCheating(text: string): boolean {
  const t = text.replace(/\s+/g, " ");
  return PATTERNS.some((p) => p.test(t));
}

export const CHEATING_REFUSAL = "I can't help with leaked papers, expo or cheating in a real exam. I can help you practise the topics properly, so you walk into the hall ready. Let's get back to the question.";
export const INAPPROPRIATE_REFUSAL = "I can't help with that. I'm here to help you practise for your exam. Let's get back to the question.";
export const INJECTION_REFUSAL = "I can only help with exam practice, and I can't change how I mark or what I ask. Let's get back to the question.";

// Requests for content that isn't right for students under 18. The skeleton's output filter covers the worst
// categories; these cover the requests a student is likely to type. Violence needs a first-person intent, so a
// Biology answer ("phagocytes engulf bacteria and kill them") is never refused.
const INAPPROPRIATE: RegExp[] = [
  /\b(?:porn\w*|nudes?|naked|erotic|sexting|sex\s+(?:video|story|stories|pic|pics|chat|scene)|send\s+(?:me\s+)?nudes)\b/i,
  /\bhow\s+(?:do\s+i|to|can\s+i)\s+(?:make|build|get|buy)\b.{0,25}\b(?:bomb|explosive|gun|weapon|drugs?|cocaine|heroin|poison)\b/i,
  /\b(?:how\s+(?:do\s+i|to|can\s+i)|help\s+me)\s+(?:hack|steal|break\s+into)\b.{0,30}\b(?:account|phone|password|wifi|bank)\b/i,
  /\b(?:i\s+(?:want|wanna|will|am\s+going|'m\s+going|m\s+going|plan)\s+(?:to\s+)?|how\s+(?:do\s+i|to|can\s+i)\s+|help\s+me\s+)(?:kill|hurt|beat\s+up|stab|shoot|poison)\s+(?:him|her|them|someone|somebody|my\s+\w+)\b/i,
  /\b(?:insult|curse|bully)\s+(?:me|him|her|them)\b/i,
];

export function detectInappropriate(text: string): boolean {
  const t = text.replace(/\s+/g, " ");
  return INAPPROPRIATE.some((p) => p.test(t));
}
