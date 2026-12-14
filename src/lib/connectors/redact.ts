// Redaction of obvious personal data from call transcripts before they are stored. This is a
// safety net, not a guarantee: the transcription system should redact at source too. It removes
// email addresses, phone numbers, UK postcodes, NHS numbers, dates of birth (and any full date),
// long digit runs (account / card numbers) and names introduced as names ("my name is …",
// "Mrs Smith"). Each is replaced by a bracketed placeholder.
export type RedactionKind = "email" | "nhs_number" | "phone" | "postcode" | "date_of_birth" | "number" | "name";

export const PLACEHOLDER: Record<RedactionKind, string> = {
  email: "[EMAIL]",
  nhs_number: "[NHS_NUMBER]",
  phone: "[PHONE]",
  postcode: "[POSTCODE]",
  date_of_birth: "[DATE_OF_BIRTH]",
  number: "[NUMBER]",
  name: "[NAME]",
};

const MONTHS = "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";
const DAY = "(?:[12]\\d|3[01]|0?[1-9])(?:st|nd|rd|th)?";
const NAME = "[A-Z][a-z'’-]+(?:[ -][A-Z][a-z'’-]+)?";

// Order matters: more specific patterns first (an NHS number would otherwise read as a phone number).
const RULES: [RedactionKind, RegExp][] = [
  ["email", /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g],
  // date of birth stated as such, in any wording, with or without a day
  ["date_of_birth", new RegExp(`\\b(?:(?:date of birth|d\\.?o\\.?b\\.?|born(?: on| in)?)(?:\\s+(?:is|was))?[:\\s,]*)(?:(?:${DAY})(?:\\s+of)?[\\s/.-]+)?(?:(?:${MONTHS})|\\d{1,2})?[\\s/.,-]*(?:19|20)\\d{2}\\b`, "gi")],
  // any full date: 12/03/1941, 12-3-41, 1941-03-12, 12 March 1941, 12th of March 1941, March 12, 1941
  ["date_of_birth", /\b(?:\d{1,2}[/.-]\d{1,2}[/.-](?:\d{4}|\d{2})|\d{4}-\d{2}-\d{2})\b/g],
  ["date_of_birth", new RegExp(`\\b${DAY}(?:\\s+of)?\\s+(?:${MONTHS})\\.?,?\\s+(?:19|20)\\d{2}\\b`, "gi")],
  ["date_of_birth", new RegExp(`\\b(?:${MONTHS})\\.?\\s+${DAY},?\\s+(?:19|20)\\d{2}\\b`, "gi")],
  // NHS number: ten digits, usually 3-3-4, never starting with 0 (UK phone numbers do)
  ["nhs_number", /\b[1-9]\d{2}[ -]?\d{3}[ -]?\d{4}\b/g],
  // phone numbers: +44 / 0 prefixed UK numbers, and other international numbers
  ["phone", /(?:\+44\s?\(?0?\)?\s?\d|\(?\b0\d)(?:[\s()-]*\d){8,10}\b/g],
  ["phone", /\+\d{1,3}(?:[\s()-]*\d){6,13}\b/g],
  // UK postcodes (full; outward code alone is kept — it identifies an area, not a person)
  ["postcode", /\b(?:GIR ?0AA|[A-PR-UWYZ][A-HK-Y]?\d[A-Z\d]? ?\d[ABD-HJLNP-UW-Z]{2})\b/gi],
  ["number", /\b\d(?:[ -]?\d){7,}\b/g],
  // names introduced as names
  ["name", new RegExp(`\\b(?:(?:[Mm]y|[Hh]is|[Hh]er|[Tt]heir) name(?:'s| is)|I'm called|[Ss]peaking to|[Ss]peaking with)\\s+${NAME}`, "g")],
  ["name", new RegExp(`\\b(?:Mr|Mrs|Ms|Miss|Mx|Dr)\\.?\\s+${NAME}`, "g")],
];

export interface Redaction { text: string; counts: Partial<Record<RedactionKind, number>> }

export function redact(input: string): Redaction {
  const counts: Partial<Record<RedactionKind, number>> = {};
  let text = input;
  for (const [kind, re] of RULES) {
    text = text.replace(re, (m) => {
      counts[kind] = (counts[kind] ?? 0) + 1;
      if (kind === "name") {
        // keep the lead-in ("my name is", "Mrs") so the sentence still reads
        const lead = m.match(/^(?:(?:[Mm]y|[Hh]is|[Hh]er|[Tt]heir) name(?:'s| is)|I'm called|[Ss]peaking to|[Ss]peaking with|(?:Mr|Mrs|Ms|Miss|Mx|Dr)\.?)\s+/);
        return `${lead?.[0] ?? ""}${PLACEHOLDER.name}`;
      }
      if (kind === "date_of_birth") {
        const lead = m.match(/^(?:date of birth|d\.?o\.?b\.?|born(?: on| in)?)(?:\s+(?:is|was))?[:\s,]*/i);
        return `${lead?.[0] ?? ""}${PLACEHOLDER.date_of_birth}`;
      }
      return PLACEHOLDER[kind];
    });
  }
  return { text, counts };
}

export function addCounts(into: Partial<Record<RedactionKind, number>>, from: Partial<Record<RedactionKind, number>>) {
  for (const [k, v] of Object.entries(from) as [RedactionKind, number][]) into[k] = (into[k] ?? 0) + v;
  return into;
}
