//! Inline editing's write-back: splices the new Markdown of the blocks that were edited into a file's text, and
//! leaves every other byte as it was (front matter, blank lines, the byte order mark, the trailing newline, and each
//! line's own ending). The page works out what changed and where; this only puts it in place.
//!
//! Positions count as comrak's `data-sourcepos` does: lines from 1 in the Markdown body (after any byte order mark and
//! front matter), columns from 1 in bytes. An edit replaces `from` up to `to` (not including `to`). A column one past
//! a line's last character is that line's end (before its line ending); line `n + 1`, column 1 is the end of the body.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub struct Pos {
    pub line: usize,
    pub col: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Edit {
    pub from: Pos,
    pub to: Pos,
    /// The new text, its lines separated by `\n`; it is written with the file's own line ending.
    pub text: String,
}

/// The body's lines: where each starts and where its text ends (before `\r\n` or `\n`), in bytes from the body's
/// start, and the line ending it has, if any.
struct Lines<'a> {
    body: &'a str,
    spans: Vec<(usize, usize, &'static str)>,
}

impl<'a> Lines<'a> {
    fn new(body: &'a str) -> Self {
        let mut spans = Vec::new();
        let mut start = 0;
        for (i, b) in body.bytes().enumerate() {
            if b == b'\n' {
                let crlf = i > start && body.as_bytes()[i - 1] == b'\r';
                spans.push((start, if crlf { i - 1 } else { i }, if crlf { "\r\n" } else { "\n" }));
                start = i + 1;
            }
        }
        // The last line: text after the final line ending (empty when the body ends with one).
        spans.push((start, body.len(), ""));
        Lines { body, spans }
    }

    /// A position's byte offset in the body.
    fn offset(&self, p: Pos) -> Result<usize, String> {
        if p.line == 0 || p.col == 0 {
            return Err(format!("{}:{} is not a position (lines and columns count from 1)", p.line, p.col));
        }
        if p.line == self.spans.len() + 1 && p.col == 1 {
            return Ok(self.body.len());
        }
        let Some(&(start, end, _)) = self.spans.get(p.line - 1) else {
            return Err(format!("line {} is past the end of the file ({} lines)", p.line, self.spans.len()));
        };
        let at = start + p.col - 1;
        if at > end {
            return Err(format!("{}:{} is past the end of its line", p.line, p.col));
        }
        if !self.body.is_char_boundary(at) {
            return Err(format!("{}:{} is inside a character", p.line, p.col));
        }
        Ok(at)
    }

    /// The line ending to write at a position: the one its line has, else (the last line) the file's usual one.
    fn ending_at(&self, offset: usize, usual: &'static str) -> &'static str {
        self.spans
            .iter()
            .find(|s| offset >= s.0 && offset <= s.1)
            .map(|s| s.2)
            .filter(|e| !e.is_empty())
            .unwrap_or(usual)
    }
}

/// The ending most of the file's lines have: `\r\n` when more lines end with it than with a bare `\n`.
pub fn usual_ending(text: &str) -> &'static str {
    let crlf = text.matches("\r\n").count();
    let lf = text.matches('\n').count() - crlf;
    if crlf > lf { "\r\n" } else { "\n" }
}

/// Puts `edits` into `text` (the whole file, with any byte order mark and front matter). Edits may come in any order
/// but must not overlap; an insertion (`from == to`) may touch the edit after it. Returns the new text.
pub fn splice(text: &str, edits: &[Edit]) -> Result<String, String> {
    let body = crate::body_of(text);
    let head = text.len() - body.len();
    let lines = Lines::new(body);
    let usual = usual_ending(text);
    let mut spans: Vec<(usize, usize, &str)> = Vec::with_capacity(edits.len());
    for e in edits {
        let (a, b) = (lines.offset(e.from)?, lines.offset(e.to)?);
        if a > b {
            return Err(format!(
                "an edit ends ({}:{}) before it starts ({}:{})",
                e.to.line, e.to.col, e.from.line, e.from.col
            ));
        }
        spans.push((a, b, &e.text));
    }
    // Insertions before replacements at the same place, so "insert before this block" stays before it.
    spans.sort_by_key(|&(a, b, _)| (a, b));
    for w in spans.windows(2) {
        if w[1].0 < w[0].1 {
            return Err("two edits overlap".into());
        }
    }
    let mut out = String::with_capacity(text.len() + spans.iter().map(|s| s.2.len()).sum::<usize>());
    out.push_str(&text[..head]);
    let mut at = 0;
    for (a, b, new) in spans {
        out.push_str(&body[at..a]);
        let ending = lines.ending_at(a, usual);
        let clean = new.replace('\r', "");
        if ending == "\n" {
            out.push_str(&clean);
        } else {
            out.push_str(&clean.replace('\n', ending));
        }
        at = b;
    }
    out.push_str(&body[at..]);
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn e(fl: usize, fc: usize, tl: usize, tc: usize, text: &str) -> Edit {
        Edit { from: Pos { line: fl, col: fc }, to: Pos { line: tl, col: tc }, text: text.into() }
    }

    #[test]
    fn one_block_changes_and_the_rest_stays_byte_for_byte() {
        let src = "# Title\n\nFirst para\nwrapped here.\n\nSecond para.\n";
        // "First para\nwrapped here." is 3:1 to 4:13 (inclusive), so the exclusive end is 4:14.
        let out = splice(src, &[e(3, 1, 4, 14, "First **para**\nwrapped there.")]).unwrap();
        assert_eq!(out, "# Title\n\nFirst **para**\nwrapped there.\n\nSecond para.\n");
        // No edits: the same text.
        assert_eq!(splice(src, &[]).unwrap(), src);
    }

    #[test]
    fn crlf_files_get_crlf_lines_and_keep_every_other_byte() {
        let src = "# T\r\n\r\nOne.\r\n\r\nTwo.\r\n";
        let out = splice(src, &[e(3, 1, 3, 5, "One, then\ntwo lines.")]).unwrap();
        assert_eq!(out, "# T\r\n\r\nOne, then\r\ntwo lines.\r\n\r\nTwo.\r\n");
        assert!(!out.replace("\r\n", "").contains('\n'), "no bare LF");
        // A pasted CRLF in the new text is not doubled.
        let out = splice(src, &[e(5, 1, 5, 5, "A\r\nB")]).unwrap();
        assert_eq!(out, "# T\r\n\r\nOne.\r\n\r\nA\r\nB\r\n");
    }

    #[test]
    fn mixed_files_use_the_edited_line_s_own_ending() {
        // Mostly CRLF, but the edited line ends with LF.
        let src = "a\r\nb\r\nc\nd\r\n";
        let out = splice(src, &[e(3, 1, 3, 2, "c1\nc2")]).unwrap();
        assert_eq!(out, "a\r\nb\r\nc1\nc2\nd\r\n");
        assert_eq!(usual_ending(src), "\r\n");
        assert_eq!(usual_ending("a\nb\r\nc\n"), "\n");
    }

    #[test]
    fn front_matter_and_the_byte_order_mark_shift_the_lines() {
        let src = "\u{feff}---\ntitle: x\n---\n# Head\n\nBody.\n";
        // Body line 3 is "Body.".
        let out = splice(src, &[e(3, 1, 3, 6, "Body, edited.")]).unwrap();
        assert_eq!(out, "\u{feff}---\ntitle: x\n---\n# Head\n\nBody, edited.\n");
    }

    #[test]
    fn insertions_and_whole_line_deletions() {
        let src = "- one\n- two\n\nPara.\n\nGone.\n";
        // A new item after line 2, a paragraph removed with the blank line after... (lines 6 and the end).
        let out = splice(src, &[e(3, 1, 3, 1, "- three\n"), e(5, 1, 7, 1, "")]).unwrap();
        assert_eq!(out, "- one\n- two\n- three\n\nPara.\n");
        // At the end of a file with no final newline.
        let src = "Last line";
        assert_eq!(splice(src, &[e(1, 10, 1, 10, "\n\nNew.")]).unwrap(), "Last line\n\nNew.");
        assert_eq!(splice(src, &[e(2, 1, 2, 1, "\n\nNew.")]).unwrap(), "Last line\n\nNew.");
        // An insertion right where a replacement starts goes before it.
        let out = splice("a\nb\n", &[e(2, 1, 2, 2, "B"), e(2, 1, 2, 1, "x\n")]).unwrap();
        assert_eq!(out, "a\nx\nB\n");
    }

    #[test]
    fn columns_are_bytes() {
        // "é" is two bytes: "Café ok" has "ok" at byte columns 7 and 8.
        let src = "Café ok\n";
        assert_eq!(splice(src, &[e(1, 7, 1, 9, "fine")]).unwrap(), "Café fine\n");
        assert!(splice(src, &[e(1, 5, 1, 6, "x")]).unwrap_err().contains("inside a character"));
    }

    #[test]
    fn bad_edits_are_refused() {
        let src = "one\ntwo\n";
        assert!(splice(src, &[e(1, 1, 1, 3, "x"), e(1, 2, 1, 4, "y")]).unwrap_err().contains("overlap"));
        assert!(splice(src, &[e(5, 1, 5, 1, "x")]).is_err());
        assert!(splice(src, &[e(1, 9, 1, 9, "x")]).unwrap_err().contains("past the end of its line"));
        assert!(splice(src, &[e(2, 2, 1, 1, "x")]).unwrap_err().contains("before it starts"));
        assert!(splice(src, &[e(0, 1, 1, 1, "x")]).is_err());
    }

    #[test]
    fn a_table_cell_is_replaced_inside_its_row() {
        let src = "| A | B |\n|---|---|\n| one | two |\n";
        // " two " is 3:8-3:12; its text is 3:9-3:11.
        assert_eq!(splice(src, &[e(3, 9, 3, 12, "2")]).unwrap(), "| A | B |\n|---|---|\n| one | 2 |\n");
    }
}
