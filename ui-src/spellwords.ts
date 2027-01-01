// Which words of a block's text spell check asks the dictionary about (spell.ts marks the ones it does not know). Pure
// text in, places out, so tests/spell.test.mjs runs it on plain strings. The page leaves code, code blocks, and links
// out before it gets here; this skips what reads as a name or a machine's word rather than prose:
//   - URLs, e-mail addresses, file paths and names (anything with a slash, a backslash, or a dot between letters),
//     command-line flags, variables (%APPDATA%, $HOME), and key=value;
//   - codes (UTF-8, ISO-8601) and any word with a digit (v2, 3rd, x64), and snake_case;
//   - words in capitals (API, JSON, OK), camelCase and other inner capitals (YouTube, iPhone);
//   - a capitalized word inside a sentence, which is a name (Norway, Friday); at a sentence's start it is checked.

export interface Word {
  /** Where the word starts and ends in the text (UTF-16 offsets, as a DOM Range counts). */
  start: number;
  end: number;
  text: string;
}

/** Punctuation around a whitespace-separated piece, taken off before its rules apply. */
const LEAD = /^[\s"'“‘(\[{<*_~]+/u;
const TRAIL = /[\s"'”’)\]}>*_~.,;:!?…]+$/u;
/** Pieces that are not prose. */
const URL = /:\/\/|^www\./iu;
const PATHISH = /[\\@%$={}<>|^`#]/u;
const SLASHED = /\//u;
/** and/or, either/or: words joined by slashes are still words. */
const WORDS_SLASHED = /^\p{L}+(?:\/\p{L}+)+$/u;
const DOTTED = /[\p{L}\p{N}]\.[\p{L}\p{N}]/u;
const FLAG = /^-{1,2}[\p{L}\p{N}]/u;
const CODE = /^\p{Lu}[\p{Lu}\p{N}]+-\p{N}+$/u;
/** A word: letters (and marks), digits, and underscores, with apostrophes inside (gardener's, don't). */
const TOKEN = /[\p{L}\p{M}\p{N}_]+(?:['’][\p{L}\p{M}\p{N}_]+)*/gu;
const HAS_DIGIT_OR_UNDERSCORE = /[\p{N}_]/u;
const ALL_CAPS = /^\p{Lu}[\p{Lu}\p{M}'’]*$/u;
const INNER_CAPITAL = /^.[\s\S]*\p{Lu}/u;
const CAPITALIZED = /^\p{Lu}/u;
/** What ends a sentence (or starts a fresh one, as after a colon). A line break in the text is a soft break inside a
 *  paragraph, so it is only space; each block's text starts a sentence of its own. */
const SENTENCE_END = /[.!?:;…]/u;
const OPENERS = /[\s"'“‘(\[{*_~—–-]/u;

/** Whether the word at `start` begins a sentence: nothing but space, quotes, or brackets between it and the start of
 *  the text or the end of the sentence before. */
export function startsSentence(text: string, start: number): boolean {
  for (let i = start - 1; i >= 0; i--) {
    const c = text[i];
    if (SENTENCE_END.test(c)) return true;
    if (!OPENERS.test(c)) return false;
  }
  return true;
}

/** Why a word is left unchecked, or null when it is checked (the tests read the reason). */
export function skipWord(text: string, start: number, word: string): string | null {
  if (word.length < 2) return 'short';
  if (HAS_DIGIT_OR_UNDERSCORE.test(word)) return 'digit';
  if (ALL_CAPS.test(word)) return 'capitals';
  if (INNER_CAPITAL.test(word)) return 'camel';
  if (CAPITALIZED.test(word) && !startsSentence(text, start)) return 'name';
  return null;
}

/** Why a whitespace-separated piece is left out whole, or null when its words are looked at. */
export function skipPiece(piece: string): string | null {
  if (URL.test(piece)) return 'url';
  if (PATHISH.test(piece)) return 'path';
  if (SLASHED.test(piece) && !WORDS_SLASHED.test(piece)) return 'path';
  if (DOTTED.test(piece)) return 'file';
  if (FLAG.test(piece)) return 'flag';
  if (CODE.test(piece)) return 'code';
  return null;
}

/** The words of `text` to ask the dictionary about, in order. */
export function wordsOf(text: string): Word[] {
  const out: Word[] = [];
  for (const m of text.matchAll(/\S+/gu)) {
    let piece = m[0];
    let at = m.index!;
    const lead = piece.match(LEAD)?.[0].length ?? 0;
    piece = piece.slice(lead).replace(TRAIL, '');
    at += lead;
    if (!piece || skipPiece(piece)) continue;
    for (const t of piece.matchAll(TOKEN)) {
      const start = at + t.index!;
      if (!skipWord(text, start, t[0])) out.push({ start, end: start + t[0].length, text: t[0] });
    }
  }
  return out;
}
