const QUALITY_TAGS: [RegExp, string][] = [
  [/\b(2160p|4k|uhd)\b/i, "4K"],
  [/\b1080[pi]\b/i, "1080P"],
  [/(杜比视界|\bdv\b|dovi|dolby\.?\s*vision)/i, "杜比视界"],
  [/\bhdr(10\+?)?\b/i, "HDR"],
  [/\bremux\b/i, "REMUX"],
  [/\bimax\b/i, "IMAX"],
  [/(导演剪辑|director'?s\.?\s*cut)/i, "导演剪辑版"],
  [/(加长版|extended)/i, "加长版"],
  [/(未分级|unrated)/i, "未分级版"],
  [/\batmos\b|全景声/i, "全景声"],
  [/\btruehd\b/i, "TrueHD"],
  [/\bdts[-.]?hd\b/i, "DTS-HD"],
  [/(国粤|国语.*粤语|双语)/i, "国粤双语"],
  [/(中字|中英|简繁|chs|cht)/i, "中字"],
  [/\.m2ts$/i, "BDMV"],
  [/\.iso$/i, "ISO"],
];

export function extractTags(name: string): string[] {
  const out: string[] = [];
  for (const [re, label] of QUALITY_TAGS) {
    if (re.test(name) && !out.includes(label)) out.push(label);
  }
  return out;
}
