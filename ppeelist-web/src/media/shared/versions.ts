const QUALITY_TAGS: [RegExp, string][] = [
  [/\b(2160p|4k|uhd)\b/i, "4K"],
  [/\b1080[pi]\b/i, "1080P"],
  [/(杜比视界|\bdv\b|dovi|dolby\.?vision)/i, "杜比视界"],
  [/\bhdr(10\+?)?\b/i, "HDR"],
  [/\bremux\b/i, "REMUX"],
  [/\.iso$/i, "ISO"],
];

export function extractTags(name: string): string[] {
  const out: string[] = [];
  for (const [re, label] of QUALITY_TAGS) {
    if (re.test(name)) out.push(label);
  }
  return out;
}
