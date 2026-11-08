// Which Noto fallback fonts a piece of text needs. Roboto (the primary font)
// covers Latin, Greek, Cyrillic and Vietnamese, so those need nothing.

/** Declaration order is the order fonts are returned and offered to Rive. */
export const FALLBACK_FONT_PATHS = {
  arabic: "ofl/notosansarabic/NotoSansArabic[wdth,wght].ttf",
  hebrew: "ofl/notosanshebrew/NotoSansHebrew[wdth,wght].ttf",
  devanagari: "ofl/notosansdevanagari/NotoSansDevanagari[wdth,wght].ttf",
  bengali: "ofl/notosansbengali/NotoSansBengali[wdth,wght].ttf",
  tamil: "ofl/notosanstamil/NotoSansTamil[wdth,wght].ttf",
  telugu: "ofl/notosanstelugu/NotoSansTelugu[wdth,wght].ttf",
  kannada: "ofl/notosanskannada/NotoSansKannada[wdth,wght].ttf",
  malayalam: "ofl/notosansmalayalam/NotoSansMalayalam[wdth,wght].ttf",
  gujarati: "ofl/notosansgujarati/NotoSansGujarati[wdth,wght].ttf",
  gurmukhi: "ofl/notosansgurmukhi/NotoSansGurmukhi[wdth,wght].ttf",
  thai: "ofl/notosansthai/NotoSansThai[wdth,wght].ttf",
  lao: "ofl/notosanslao/NotoSansLao[wdth,wght].ttf",
  khmer: "ofl/notosanskhmer/NotoSansKhmer[wdth,wght].ttf",
  myanmar: "ofl/notosansmyanmar/NotoSansMyanmar[wdth,wght].ttf",
  georgian: "ofl/notosansgeorgian/NotoSansGeorgian[wdth,wght].ttf",
  armenian: "ofl/notosansarmenian/NotoSansArmenian[wdth,wght].ttf",
  ethiopic: "ofl/notosansethiopic/NotoSansEthiopic[wdth,wght].ttf",
  sinhala: "ofl/notosanssinhala/NotoSansSinhala[wdth,wght].ttf",
  sc: "ofl/notosanssc/NotoSansSC[wght].ttf",
  tc: "ofl/notosanstc/NotoSansTC[wght].ttf",
  jp: "ofl/notosansjp/NotoSansJP[wght].ttf",
  kr: "ofl/notosanskr/NotoSansKR[wght].ttf",
} as const;

export type FallbackFontId = keyof typeof FALLBACK_FONT_PATHS;

const ORDER = Object.keys(FALLBACK_FONT_PATHS) as FallbackFontId[];

type Range = readonly [number, number];

const SCRIPT_RANGES: ReadonlyArray<readonly [Exclude<FallbackFontId, "sc" | "tc">, readonly Range[]]> = [
  ["arabic", [[0x0600, 0x06ff], [0x0750, 0x077f], [0x08a0, 0x08ff], [0xfb50, 0xfdff], [0xfe70, 0xfeff]]],
  ["hebrew", [[0x0590, 0x05ff]]],
  ["devanagari", [[0x0900, 0x097f]]],
  ["bengali", [[0x0980, 0x09ff]]],
  ["tamil", [[0x0b80, 0x0bff]]],
  ["telugu", [[0x0c00, 0x0c7f]]],
  ["kannada", [[0x0c80, 0x0cff]]],
  ["malayalam", [[0x0d00, 0x0d7f]]],
  ["gujarati", [[0x0a80, 0x0aff]]],
  ["gurmukhi", [[0x0a00, 0x0a7f]]],
  ["thai", [[0x0e00, 0x0e7f]]],
  ["lao", [[0x0e80, 0x0eff]]],
  ["khmer", [[0x1780, 0x17ff]]],
  ["myanmar", [[0x1000, 0x109f]]],
  ["georgian", [[0x10a0, 0x10ff]]],
  ["armenian", [[0x0530, 0x058f]]],
  ["ethiopic", [[0x1200, 0x139f]]],
  ["sinhala", [[0x0d80, 0x0dff]]],
  ["jp", [[0x3040, 0x30ff]]], // Hiragana, Katakana
  ["kr", [[0x1100, 0x11ff], [0x3130, 0x318f], [0xac00, 0xd7af]]], // Hangul
];

const HAN: readonly Range[] = [[0x3400, 0x4dbf], [0x4e00, 0x9fff], [0xf900, 0xfaff]];
const TRADITIONAL_CHINESE = /^zh-(hant|tw|hk|mo)\b/i;

const inRanges = (cp: number, ranges: readonly Range[]) => ranges.some(([lo, hi]) => cp >= lo && cp <= hi);

export function fallbackFontsFor(text: string, language: string): FallbackFontId[] {
  const found = new Set<FallbackFontId>();
  let hasHan = false;
  for (const char of text) {
    const cp = char.codePointAt(0)!;
    if (cp < 0x0530) continue; // Latin, Greek, Cyrillic: Roboto
    if (inRanges(cp, HAN)) {
      hasHan = true;
      continue;
    }
    for (const [id, ranges] of SCRIPT_RANGES) {
      if (inRanges(cp, ranges)) {
        found.add(id);
        break;
      }
    }
  }
  if (hasHan) found.add(hanFont(language, found.has("jp")));
  return ORDER.filter((id) => found.has(id));
}

function hanFont(language: string, hasKana: boolean): FallbackFontId {
  const lang = language.toLowerCase();
  if (hasKana || lang.startsWith("ja")) return "jp";
  if (TRADITIONAL_CHINESE.test(lang)) return "tc";
  if (lang.startsWith("ko")) return "kr";
  return "sc";
}
