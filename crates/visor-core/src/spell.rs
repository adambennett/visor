//! Spell checking for the page: Hunspell dictionaries read by `spellbook` (pure Rust, nothing native to build), and the
//! reader's own dictionary, a plain text file with one word per line.
//!
//! The dictionaries are SCOWL's en_US and en_GB (size 60, the "ise" spelling for British), as wooorm's
//! `dictionary-en` 4.0.0 and `dictionary-en-gb` 3.0.0 package them. Their licenses (permissive: use, copy, and
//! distribute with the copyright notice) are in `dictionaries/*-LICENSE.txt`, beside the files.
//!
//! The page decides which words to ask about (it skips code, links, paths, codes, words in capitals, and the
//! like); this only answers whether a word is spelled right, and what it might have meant.

use std::collections::HashSet;
use std::io::Write;
use std::path::Path;
use std::sync::OnceLock;

use spellbook::Dictionary;

/// The languages Visor has a dictionary for, as the page names them (Settings' `spellLang`).
pub const LANGS: [&str; 2] = ["en-US", "en-GB"];

/// The most suggestions a misspelled word gets in the right-click menu.
pub const MAX_SUGGESTIONS: usize = 5;

/// The longest word the reader's dictionary takes (anything longer is not a word typed by hand).
const MAX_WORD: usize = 64;

/// The first line of a new dictionary file.
pub const HEADER: &str = "# Visor's dictionary: one word per line. Visor never marks these words as misspelled.";

static US: OnceLock<Dictionary> = OnceLock::new();
static GB: OnceLock<Dictionary> = OnceLock::new();

/// Software words SCOWL leaves out (config, repo, rollout, webhook), added to both languages
/// (`dictionaries/software.dic`).
const SOFTWARE: &str = include_str!("../dictionaries/software.dic");

/// A language's dictionary with Visor's software words, read the first time it is asked for (about a tenth of a
/// second) and kept after. An unknown name gets US English, the default.
pub fn dictionary(lang: &str) -> &'static Dictionary {
    let parse = |aff: &str, dic: &str| {
        let mut d = Dictionary::new(aff, dic).expect("a bundled dictionary always parses");
        for line in SOFTWARE.lines().map(str::trim).filter(|l| !l.is_empty() && !l.starts_with('#')) {
            d.add(line).expect("software.dic uses only the bundled dictionaries' flags");
        }
        d
    };
    if lang.eq_ignore_ascii_case("en-GB") {
        GB.get_or_init(|| parse(include_str!("../dictionaries/en_GB.aff"), include_str!("../dictionaries/en_GB.dic")))
    } else {
        US.get_or_init(|| parse(include_str!("../dictionaries/en_US.aff"), include_str!("../dictionaries/en_US.dic")))
    }
}

/// Curly apostrophes as straight ones: the dictionaries spell "gardener's" with a straight one.
fn plain(word: &str) -> String {
    word.replace(['\u{2019}', '\u{2018}'], "'")
}

/// Whether the reader's own dictionary has the word: as it is written, or in lowercase (a word added in lowercase
/// also covers it capitalized at the start of a sentence).
pub fn known(own: &HashSet<String>, word: &str) -> bool {
    own.contains(word) || own.contains(&word.to_lowercase())
}

/// The words of `words` the dictionary does not know and the reader's own dictionary does not have, each once, in
/// the order asked.
pub fn misspelled(lang: &str, words: &[String], own: &HashSet<String>) -> Vec<String> {
    let dict = dictionary(lang);
    let mut seen = HashSet::new();
    words
        .iter()
        .filter(|w| !w.is_empty() && seen.insert(w.as_str()))
        .filter(|w| !known(own, w) && !dict.check(&plain(w)))
        .cloned()
        .collect()
}

/// Up to [`MAX_SUGGESTIONS`] words the reader might have meant, the likeliest first.
pub fn suggest(lang: &str, word: &str) -> Vec<String> {
    let mut out = Vec::new();
    dictionary(lang).suggest(&plain(word), &mut out);
    let mut seen = HashSet::new();
    out.retain(|s| s != word && seen.insert(s.clone()));
    out.truncate(MAX_SUGGESTIONS);
    out
}

/// The words in the reader's dictionary file, each once, in the file's order: one per line, blank lines and lines
/// starting with `#` left out. A missing file has none.
pub fn read_words(path: &Path) -> Vec<String> {
    let Ok(text) = std::fs::read_to_string(path) else {
        return Vec::new();
    };
    let mut seen = HashSet::new();
    text.lines()
        .map(|l| l.trim().trim_start_matches('\u{feff}'))
        .filter(|l| !l.is_empty() && !l.starts_with('#'))
        .filter(|l| seen.insert(l.to_string()))
        .map(str::to_string)
        .collect()
}

/// Whether `word` can go in the dictionary: one word, no spaces or control characters, at most 64 characters.
pub fn valid_word(word: &str) -> bool {
    !word.is_empty()
        && word.chars().count() <= MAX_WORD
        && !word.chars().any(|c| c.is_whitespace() || c.is_control())
        && !word.starts_with('#')
}

/// Makes the dictionary file (with [`HEADER`]) when it is not there yet, so it can be opened in an editor.
pub fn ensure_file(path: &Path) -> Result<(), String> {
    if path.is_file() {
        return Ok(());
    }
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    std::fs::write(path, format!("{HEADER}\n")).map_err(|e| e.to_string())
}

/// Adds a word to the reader's dictionary: appended as a line of its own, so the file's own order and comments stay
/// as they are. A word already there is not added twice. Returns the words now in the file.
pub fn add_word(path: &Path, word: &str) -> Result<Vec<String>, String> {
    let word = plain(word.trim());
    if !valid_word(&word) {
        return Err(format!("\"{word}\" cannot go in the dictionary: it must be one word"));
    }
    let mut words = read_words(path);
    if words.contains(&word) {
        return Ok(words);
    }
    ensure_file(path)?;
    // A file edited by hand may not end in a line break: the new word starts a line of its own.
    let text = std::fs::read(path).map_err(|e| e.to_string())?;
    let lead = if text.is_empty() || text.ends_with(b"\n") { "" } else { "\n" };
    let mut f = std::fs::OpenOptions::new().append(true).open(path).map_err(|e| e.to_string())?;
    f.write_all(format!("{lead}{word}\n").as_bytes()).map_err(|e| e.to_string())?;
    words.push(word);
    Ok(words)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn own(words: &[&str]) -> HashSet<String> {
        words.iter().map(|w| w.to_string()).collect()
    }
    fn ask(lang: &str, words: &[&str], mine: &[&str]) -> Vec<String> {
        let words: Vec<String> = words.iter().map(|w| w.to_string()).collect();
        misspelled(lang, &words, &own(mine))
    }
    fn temp(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("visor-spell-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        d.join("dictionary.txt")
    }

    #[test]
    fn the_misspellings_in_a_note_are_found() {
        let note = [
            "The",
            "gardener",
            "waters",
            "each",
            "tomato's",
            "pot",
            "untill",
            "the",
            "tap",
            "adress",
            "recieve",
            "seperately",
            "definately",
            "re",
            "enter",
            "greenhouses",
            "tomato\u{2019}s",
            "changelog",
        ];
        assert_eq!(ask("en-US", &note, &[]), ["untill", "adress", "recieve", "seperately", "definately"]);
        assert_eq!(ask("en-US", &note, &["untill"]), ["adress", "recieve", "seperately", "definately"]);
    }

    #[test]
    fn software_words_are_known_with_their_endings() {
        let words = [
            "config",
            "Config",
            "configs",
            "config's",
            "repos",
            "rollouts",
            "hotfixes",
            "regexes",
            "webhooks",
            "deduped",
            "deduping",
            "rebased",
            "upserting",
            "dropdowns",
            "pre",
        ];
        for lang in LANGS {
            assert!(ask(lang, &words, &[]).is_empty(), "{lang}: {:?}", ask(lang, &words, &[]));
        }
        assert_eq!(ask("en-US", &["configz", "repoes"], &[]), ["configz", "repoes"], "only the real endings");
    }

    #[test]
    fn each_language_has_its_own_spelling() {
        assert_eq!(ask("en-US", &["color", "colour", "organization", "organisation"], &[]), ["colour", "organisation"]);
        assert_eq!(ask("en-GB", &["color", "colour", "organization", "organisation"], &[]), ["color", "organization"]);
        // An unknown name falls back to US English.
        assert_eq!(ask("fr-FR", &["colour"], &[]), ["colour"]);
    }

    #[test]
    fn suggestions_put_the_likeliest_first() {
        assert_eq!(suggest("en-US", "recieve").first().map(String::as_str), Some("receive"));
        assert_eq!(suggest("en-US", "definately").first().map(String::as_str), Some("definitely"));
        assert_eq!(suggest("en-US", "seperately").first().map(String::as_str), Some("separately"));
        assert!(suggest("en-US", "untill").contains(&"until".to_string()));
        assert!(suggest("en-US", "adress").contains(&"address".to_string()));
        assert!(suggest("en-US", "recieve").len() <= MAX_SUGGESTIONS);
    }

    #[test]
    fn the_readers_own_words_count_in_either_case() {
        let mine = own(&["meadow", "Zephyrix"]);
        assert!(known(&mine, "meadow") && known(&mine, "Meadow"));
        assert!(known(&mine, "Zephyrix") && !known(&mine, "zephyrix"), "a word added capitalized stays capitalized");
    }

    #[test]
    fn the_dictionary_file_adds_reads_back_and_skips_duplicates() {
        let path = temp("file");
        assert!(read_words(&path).is_empty(), "no file yet");
        assert_eq!(add_word(&path, "Zephyrix").unwrap(), ["Zephyrix"]);
        assert_eq!(add_word(&path, " quillwort ").unwrap(), ["Zephyrix", "quillwort"]);
        assert_eq!(
            add_word(&path, "quillwort").unwrap(),
            ["Zephyrix", "quillwort"],
            "a word already there is not added again"
        );
        let text = std::fs::read_to_string(&path).unwrap();
        assert_eq!(text, format!("{HEADER}\nZephyrix\nquillwort\n"));
        // Edited by hand: a comment, a blank line, a repeat, and no line break at the end.
        std::fs::write(&path, "# mine\nZephyrix\n\nquillwort\nZephyrix\nvisor").unwrap();
        assert_eq!(read_words(&path), ["Zephyrix", "quillwort", "visor"]);
        assert_eq!(add_word(&path, "Quillon").unwrap(), ["Zephyrix", "quillwort", "visor", "Quillon"]);
        assert_eq!(
            std::fs::read_to_string(&path).unwrap(),
            "# mine\nZephyrix\n\nquillwort\nZephyrix\nvisor\nQuillon\n"
        );
        // A curly apostrophe is kept as a straight one.
        assert_eq!(add_word(&path, "Sam\u{2019}s").unwrap().last().unwrap(), "Sam's");
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn only_single_words_go_in_the_file() {
        let path = temp("bad");
        for bad in ["", "   ", "two words", "line\nbreak", "#comment", &"x".repeat(65)] {
            assert!(add_word(&path, bad).is_err(), "{bad:?}");
        }
        assert!(!path.exists(), "nothing was written");
    }

    #[test]
    fn ensure_file_writes_the_header_once() {
        let path = temp("ensure");
        ensure_file(&path).unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), format!("{HEADER}\n"));
        std::fs::write(&path, "kept\n").unwrap();
        ensure_file(&path).unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "kept\n");
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }
}
