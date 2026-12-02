const prefix = /^(?:(?:dr|professor|prof|mr|mrs|ms|miss|sir)(?:\.\s*|\s+|$))+/i;
// Preserve letters, combining marks and punctuation used inside names.
const otherSymbols = /[^\p{L}\p{M}\s'’\p{Pd}]+|[\uFE0E\uFE0F\u20E3]/gu;

export function cleanFirstName(value: string) {
  const trimmed = value.trim();
  const unsymbolized = trimmed.replace(otherSymbols, " ").trim();
  // A period stripped from an honorific is a separator, as in "Dr.Jane".
  const name = unsymbolized.replace(prefix, "").trim().replace(/\s+/g, " ");
  return trimmed !== unsymbolized || prefix.test(unsymbolized) ? name.split(" ")[0] : name;
}

// Match complete trailing legal forms, including punctuation in "Co., Ltd." or "L.L.P.".
const legalForms = ["Pte Ltd", "Co Ltd", "Ltd", "Inc", "LLP", "LLC", "Limited", "Incorporated"];
const suffixPattern = legalForms.map(form => form.split(" ").map(word =>
  Array.from(word).join("[.,]?") + "\\.?"
).join("[\\s,.]*")).join("|");
const legalSuffix = new RegExp("(?:[\\s,]+(?:" + suffixPattern + "))[.,]*$", "i");

export function cleanCompanyName(value: string) {
  const name = value.trim().split(/\s+[-–—|]\s+/, 1)[0].trim();
  const alias = /^(.*?)\s*\(([^()]+)\)$/.exec(name);
  const chosen = alias && legalSuffix.test(alias[1].trim()) ? alias[2].trim() : name;
  return chosen.replace(legalSuffix, "").trim();
}
