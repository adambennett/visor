//! Review marks: what changed in a Markdown file since the copy you last read. Both copies are cut into blocks (a
//! heading, a paragraph, a list item's own text, a table row, a code block), the blocks are compared in order, and
//! inside a changed block the words are compared. Whitespace and line endings do not count, so a reformat lights
//! nothing. Each mark carries the block's first source line (counted after the front matter, as the renderer's
//! `data-sourcepos` attributes are), which is how the page finds the element to mark.

use comrak::nodes::{AstNode, NodeValue};
use comrak::{Arena, parse_document};
use serde::Serialize;
use similar::{Algorithm, DiffOp, capture_diff_slices};

/// What kind of block a unit is, as the page finds its element: `h` a heading, `p` a paragraph, `li` a list item,
/// `tr` a table row, `code` a code block (its `<pre>`), `hr` a rule. Raw HTML blocks are left out: they have no
/// element of their own to mark (comrak gives them no source line), so a change there would be counted and never
/// shown, and a removed block anchored to one would land at the end of the page.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Tag {
    H,
    P,
    Li,
    Tr,
    Code,
    Hr,
}

impl Tag {
    fn name(self) -> &'static str {
        match self {
            Tag::H => "heading",
            Tag::P => "paragraph",
            Tag::Li => "list item",
            Tag::Tr => "table row",
            Tag::Code => "code block",
            Tag::Hr => "rule",
        }
    }
}

/// A block of the document: its kind, its first source line, and its text as the page shows it.
#[derive(Debug, Clone)]
pub struct Unit {
    pub tag: Tag,
    pub line: usize,
    pub text: String,
    /// What two blocks must share to count as the same: the kind (a heading's level, a task's box) and the words.
    key: String,
}

/// A run of words in a changed block, in the new copy's order: `same` and `add` count the new copy's words (split on
/// whitespace, as the page splits the element's text), `del` holds the old copy's words that were taken out there.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "op", rename_all = "lowercase")]
pub enum Run {
    Same { n: usize },
    Add { n: usize },
    Del { text: String },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    New,
    Chg,
}

/// A new or changed block of the new copy.
#[derive(Debug, Clone, Serialize)]
pub struct Mark {
    pub kind: Kind,
    pub tag: Tag,
    pub line: usize,
    /// For a changed block, its words; absent for a new one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub words: Option<Vec<Run>>,
}

/// Where a removed block was: before the new copy's block at `line` (of kind `tag`), or at the end when absent.
#[derive(Debug, Clone, Serialize)]
pub struct Place {
    pub tag: Tag,
    pub line: usize,
}

/// Blocks taken out together at one place.
#[derive(Debug, Clone, Serialize)]
pub struct Removed {
    pub before: Option<Place>,
    /// What to call them: "1 paragraph", "3 list items", "2 blocks".
    pub label: String,
    pub items: Vec<RemovedItem>,
}

#[derive(Debug, Clone, Serialize)]
pub struct RemovedItem {
    pub tag: Tag,
    pub text: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct Counts {
    pub new: usize,
    pub changed: usize,
    pub removed: usize,
}

/// What changed since the copy last read.
#[derive(Debug, Clone, Serialize)]
pub struct Review {
    pub marks: Vec<Mark>,
    pub removed: Vec<Removed>,
    pub counts: Counts,
    /// More than half the blocks changed: the page says so rather than marking every block.
    pub rewritten: bool,
    /// Each changed block's key in the old copy and in the new one (your own included): typing in a marked change
    /// makes the text it replaced yours to drop too (`seen::saved`).
    #[serde(skip)]
    pub pairs: Vec<(String, String)>,
}

/// A group of changes with more than this many old-and-new block pairs is left unpaired (all new and all removed),
/// so one huge rewrite cannot stall a reload. Within the limit, comparing stops once this many tokens were compared.
const MAX_PAIRS: usize = 10_000;
const MAX_TOKENS: usize = 4_000_000;
/// Two blocks of the same kind count as one changed block when at least this share of their words is the same.
const SAME_BLOCK: f32 = 0.5;

/// Cuts a Markdown file (front matter and all) into its blocks, in document order.
pub fn units(source: &str) -> Vec<Unit> {
    let body = crate::body_of(source);
    let arena = Arena::new();
    let root = parse_document(&arena, body, &crate::options());
    let mut out = Vec::new();
    visit_children(root, &mut out);
    out
}

fn visit_children<'a>(node: &'a AstNode<'a>, out: &mut Vec<Unit>) {
    for child in node.children() {
        visit(child, out);
    }
}

fn push(out: &mut Vec<Unit>, tag: Tag, line: usize, text: String, kind: &str) {
    let words = norm(&text);
    out.push(Unit { tag, line, key: format!("{kind}\u{1}{words}"), text: words });
}

fn visit<'a>(node: &'a AstNode<'a>, out: &mut Vec<Unit>) {
    let (value, line) = {
        let d = node.data();
        (d.value.clone(), d.sourcepos.start.line)
    };
    match value {
        NodeValue::Heading(h) => push(out, Tag::H, line, inline_text(node), &format!("h{}", h.level)),
        NodeValue::Paragraph => push(out, Tag::P, line, inline_text(node), "p"),
        NodeValue::Item(_) | NodeValue::TaskItem(_) => {
            // The item's own text is its paragraphs; nested lists, code, and quotes are blocks of their own.
            let kind = match value {
                NodeValue::TaskItem(t) => {
                    if t.symbol.is_some() {
                        "li[x]"
                    } else {
                        "li[ ]"
                    }
                }
                _ => "li",
            };
            let mut text = String::new();
            for c in node.children() {
                if matches!(c.data().value, NodeValue::Paragraph) {
                    text.push_str(&inline_text(c));
                    text.push(' ');
                }
            }
            push(out, Tag::Li, line, text, kind);
            for c in node.children() {
                if !matches!(c.data().value, NodeValue::Paragraph) {
                    visit(c, out);
                }
            }
        }
        NodeValue::TableRow(_) => {
            let cells: Vec<String> = node.children().map(inline_text).collect();
            push(out, Tag::Tr, line, cells.join(" "), "tr");
        }
        NodeValue::CodeBlock(cb) => push(out, Tag::Code, line, cb.literal.clone(), &format!("code:{}", cb.info)),
        NodeValue::ThematicBreak(_) => push(out, Tag::Hr, line, String::new(), "hr"),
        _ => visit_children(node, out),
    }
}

/// The text an element shows: what the page's `textContent` holds, less images (their alt text is an attribute)
/// and raw HTML tags. A footnote reference shows its number.
pub(crate) fn inline_text<'a>(node: &'a AstNode<'a>) -> String {
    let mut s = String::new();
    collect(node, &mut s);
    s
}

fn collect<'a>(node: &'a AstNode<'a>, out: &mut String) {
    for c in node.children() {
        let recurse = {
            let d = c.data();
            match &d.value {
                NodeValue::Text(t) => {
                    out.push_str(t);
                    false
                }
                NodeValue::Code(code) => {
                    out.push_str(&code.literal);
                    false
                }
                NodeValue::SoftBreak | NodeValue::LineBreak => {
                    out.push(' ');
                    false
                }
                NodeValue::FootnoteReference(f) => {
                    out.push_str(&f.ix.to_string());
                    false
                }
                NodeValue::Image(_) | NodeValue::HtmlInline(_) | NodeValue::Raw(_) => false,
                _ => true,
            }
        };
        if recurse {
            collect(c, out);
        }
    }
}

fn norm(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// A word is a run of letters, digits, and `_`; a run of other characters (punctuation) is a token of its own, so
/// "1," against "1" changes only the comma. The page splits an element's text the same way (review.ts `TOKEN`).
fn token_spans(s: &str) -> Vec<(usize, usize)> {
    #[derive(PartialEq, Clone, Copy)]
    enum Class {
        Space,
        Word,
        Other,
    }
    let class = |c: char| {
        if c.is_whitespace() {
            Class::Space
        } else if c.is_alphanumeric() || c == '_' {
            Class::Word
        } else {
            Class::Other
        }
    };
    let mut out = Vec::new();
    let mut open: Option<(usize, Class)> = None;
    for (i, c) in s.char_indices() {
        let k = class(c);
        match open {
            Some((_, o)) if o == k => {}
            Some((start, _)) => {
                out.push((start, i));
                open = (k != Class::Space).then_some((i, k));
            }
            None => open = (k != Class::Space).then_some((i, k)),
        }
    }
    if let Some((start, _)) = open {
        out.push((start, s.len()));
    }
    out
}

fn words(s: &str) -> Vec<&str> {
    token_spans(s).into_iter().map(|(a, b)| &s[a..b]).collect()
}

/// The share of words two texts have in common, 0 to 1.
fn similarity(a: &str, b: &str) -> f32 {
    let (wa, wb) = (words(a), words(b));
    if wa.is_empty() && wb.is_empty() {
        return 1.0;
    }
    let same: usize = capture_diff_slices(Algorithm::Myers, &wa, &wb)
        .iter()
        .map(|op| if let DiffOp::Equal { len, .. } = op { *len } else { 0 })
        .sum();
    2.0 * same as f32 / (wa.len() + wb.len()) as f32
}

/// The new copy's words, with what was added and taken out. A replaced run shows the new words, then the old ones.
pub fn word_runs(old: &str, new: &str) -> Vec<Run> {
    let spans = token_spans(old);
    let wa: Vec<&str> = spans.iter().map(|&(a, b)| &old[a..b]).collect();
    let wb = words(new);
    // The old text from token i to token j, as it was written (so "1," stays "1,").
    let taken = |i: usize, len: usize| old[spans[i].0..spans[i + len - 1].1].to_string();
    let mut runs: Vec<Run> = Vec::new();
    let add = |runs: &mut Vec<Run>, r: Run| match (runs.last_mut(), &r) {
        (Some(Run::Same { n }), Run::Same { n: m }) | (Some(Run::Add { n }), Run::Add { n: m }) => *n += m,
        (Some(Run::Del { text }), Run::Del { text: t }) => {
            text.push(' ');
            text.push_str(t);
        }
        _ => runs.push(r),
    };
    for op in capture_diff_slices(Algorithm::Myers, &wa, &wb) {
        match op {
            DiffOp::Equal { len, .. } => add(&mut runs, Run::Same { n: len }),
            DiffOp::Insert { new_len, .. } => add(&mut runs, Run::Add { n: new_len }),
            DiffOp::Delete { old_index, old_len, .. } => add(&mut runs, Run::Del { text: taken(old_index, old_len) }),
            DiffOp::Replace { old_index, old_len, new_len, .. } => {
                add(&mut runs, Run::Add { n: new_len });
                add(&mut runs, Run::Del { text: taken(old_index, old_len) });
            }
        }
    }
    runs
}

/// Pairs the old and new blocks of one group of changes, in order, so the most words line up: a pair is one changed
/// block, and whatever is left is new or removed.
fn pair(a: &[Unit], b: &[Unit]) -> Vec<(usize, usize)> {
    let (m, n) = (a.len(), b.len());
    if m == 0 || n == 0 || m * n > MAX_PAIRS {
        return Vec::new();
    }
    let counts_a: Vec<usize> = a.iter().map(|u| token_spans(&u.text).len()).collect();
    let counts_b: Vec<usize> = b.iter().map(|u| token_spans(&u.text).len()).collect();
    let mut sim = vec![0f32; m * n];
    let mut budget = MAX_TOKENS;
    'outer: for i in 0..m {
        for j in 0..n {
            let (la, lb) = (counts_a[i], counts_b[j]);
            // At best every token of the shorter block is shared: skip pairs that could not reach SAME_BLOCK.
            if a[i].tag != b[j].tag || (la + lb > 0 && 2.0 * (la.min(lb) as f32) / ((la + lb) as f32) < SAME_BLOCK) {
                continue;
            }
            if budget < la + lb {
                break 'outer;
            }
            budget -= la + lb;
            let s = similarity(&a[i].text, &b[j].text);
            if s >= SAME_BLOCK {
                sim[i * n + j] = s;
            }
        }
    }
    // best[i][j]: the most similarity pairing a[i..] with b[j..] can collect.
    let w = n + 1;
    let mut best = vec![0f32; (m + 1) * w];
    for i in (0..m).rev() {
        for j in (0..n).rev() {
            let s = sim[i * n + j];
            let take = if s > 0.0 { s + best[(i + 1) * w + j + 1] } else { 0.0 };
            best[i * w + j] = take.max(best[(i + 1) * w + j]).max(best[i * w + j + 1]);
        }
    }
    let (mut i, mut j, mut out) = (0, 0, Vec::new());
    while i < m && j < n {
        let s = sim[i * n + j];
        if s > 0.0 && best[i * w + j] == s + best[(i + 1) * w + j + 1] {
            out.push((i, j));
            i += 1;
            j += 1;
        } else if best[i * w + j] == best[(i + 1) * w + j] {
            i += 1;
        } else {
            j += 1;
        }
    }
    out
}

fn label(items: &[RemovedItem]) -> String {
    let n = items.len();
    let name = match items.first() {
        Some(first) if items.iter().all(|i| i.tag == first.tag) => first.tag.name(),
        _ => "block",
    };
    if n == 1 { format!("1 {name}") } else { format!("{n} {name}s") }
}

/// What changed from `old` to `new`, or `None` when nothing a reader would see did.
pub fn review(old: &str, new: &str) -> Option<Review> {
    review_except(old, new, &Own::default())
}

/// What the reader wrote themselves while unread changes were waiting: blocks they typed, and blocks of the copy
/// last read that they took out. Kept with the copy, so a save from Edit does not mark everything as read, and their
/// own writing is never news to them. Each entry is a block's key (its kind and words).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Own {
    pub wrote: std::collections::HashSet<String>,
    pub took_out: std::collections::HashSet<String>,
}

/// The keys of a file's blocks.
pub fn keys(source: &str) -> std::collections::HashSet<String> {
    units(source).into_iter().map(|u| u.key).collect()
}

/// What a save from `before` to `after` wrote: the keys of the blocks it added or changed (as they are now), and of
/// the blocks it took out or changed (as they were).
pub fn own_changes(before: &str, after: &str) -> (Vec<String>, Vec<String>) {
    let a = units(before);
    let b = units(after);
    let ka: Vec<&str> = a.iter().map(|u| u.key.as_str()).collect();
    let kb: Vec<&str> = b.iter().map(|u| u.key.as_str()).collect();
    let (mut wrote, mut took_out) = (Vec::new(), Vec::new());
    for op in capture_diff_slices(Algorithm::Patience, &ka, &kb) {
        match op {
            DiffOp::Equal { .. } => {}
            DiffOp::Delete { old_index, old_len, .. } => {
                took_out.extend(ka[old_index..old_index + old_len].iter().map(|k| k.to_string()))
            }
            DiffOp::Insert { new_index, new_len, .. } => {
                wrote.extend(kb[new_index..new_index + new_len].iter().map(|k| k.to_string()))
            }
            DiffOp::Replace { old_index, old_len, new_index, new_len } => {
                took_out.extend(ka[old_index..old_index + old_len].iter().map(|k| k.to_string()));
                wrote.extend(kb[new_index..new_index + new_len].iter().map(|k| k.to_string()));
            }
        }
    }
    (wrote, took_out)
}

/// [`review`], leaving out the reader's own writing: a new or changed block whose text they wrote, and a removed block
/// they took out themselves.
pub fn review_except(old: &str, new: &str, own: &Own) -> Option<Review> {
    let a = units(old);
    let b = units(new);
    let ka: Vec<&str> = a.iter().map(|u| u.key.as_str()).collect();
    let kb: Vec<&str> = b.iter().map(|u| u.key.as_str()).collect();

    let mut marks = Vec::new();
    let mut removed: Vec<Removed> = Vec::new();
    let mut counts = Counts::default();
    let mut pairs_out: Vec<(String, String)> = Vec::new();
    // A group: the old blocks a[oi..oe] became the new blocks b[ni..ne].
    let mut flush = |oi: usize, oe: usize, ni: usize, ne: usize| {
        if oi == oe && ni == ne {
            return;
        }
        let pairs = pair(&a[oi..oe], &b[ni..ne]);
        let place = |j: usize| b.get(ni + j).map(|u| Place { tag: u.tag, line: u.line });
        let mut gone: Vec<RemovedItem> = Vec::new();
        let drop_gone = |gone: &mut Vec<RemovedItem>, before: Option<Place>, removed: &mut Vec<Removed>| {
            if !gone.is_empty() {
                let items = std::mem::take(gone);
                removed.push(Removed { before, label: label(&items), items });
            }
        };
        let (mut i, mut j) = (0, 0);
        let mut next = pairs.iter().peekable();
        while i < oe - oi || j < ne - ni {
            match next.peek() {
                Some(&&(pi, pj)) if pi == i && pj == j => {
                    drop_gone(&mut gone, place(j), &mut removed);
                    let (o, n) = (&a[oi + i], &b[ni + j]);
                    pairs_out.push((o.key.clone(), n.key.clone()));
                    if !own.wrote.contains(&n.key) {
                        marks.push(Mark {
                            kind: Kind::Chg,
                            tag: n.tag,
                            line: n.line,
                            words: Some(word_runs(&o.text, &n.text)),
                        });
                        counts.changed += 1;
                    }
                    next.next();
                    i += 1;
                    j += 1;
                }
                Some(&&(pi, _)) if i < pi => {
                    if !own.took_out.contains(&a[oi + i].key) {
                        gone.push(RemovedItem { tag: a[oi + i].tag, text: a[oi + i].text.clone() });
                        counts.removed += 1;
                    }
                    i += 1;
                }
                None if i < oe - oi => {
                    if !own.took_out.contains(&a[oi + i].key) {
                        gone.push(RemovedItem { tag: a[oi + i].tag, text: a[oi + i].text.clone() });
                        counts.removed += 1;
                    }
                    i += 1;
                }
                _ => {
                    // A new block. Removed blocks gathered so far sit before it.
                    drop_gone(&mut gone, place(j), &mut removed);
                    let n = &b[ni + j];
                    if !own.wrote.contains(&n.key) {
                        marks.push(Mark { kind: Kind::New, tag: n.tag, line: n.line, words: None });
                        counts.new += 1;
                    }
                    j += 1;
                }
            }
        }
        drop_gone(&mut gone, place(ne - ni), &mut removed);
    };

    let (mut oi, mut ni) = (0, 0);
    let (mut oe, mut ne) = (0, 0);
    for op in capture_diff_slices(Algorithm::Patience, &ka, &kb) {
        match op {
            DiffOp::Equal { old_index, new_index, len } => {
                flush(oi, oe, ni, ne);
                oi = old_index + len;
                ni = new_index + len;
                oe = oi;
                ne = ni;
            }
            DiffOp::Delete { old_index, old_len, .. } => oe = old_index + old_len,
            DiffOp::Insert { new_index, new_len, .. } => ne = new_index + new_len,
            DiffOp::Replace { old_index, old_len, new_index, new_len } => {
                oe = old_index + old_len;
                ne = new_index + new_len;
            }
        }
    }
    flush(oi, oe, ni, ne);

    if marks.is_empty() && removed.is_empty() {
        return None;
    }
    let total = a.len().max(b.len());
    let changes = counts.new + counts.changed + counts.removed;
    Some(Review { marks, removed, rewritten: total >= 8 && changes * 2 > total, counts, pairs: pairs_out })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn kinds(r: &Review) -> Vec<(Kind, Tag, usize)> {
        r.marks.iter().map(|m| (m.kind, m.tag, m.line)).collect()
    }

    #[test]
    fn units_follow_the_blocks_and_their_lines() {
        let src = "---\ntitle: x\n---\n# Title\n\nA *para* with `code`.\n\n- one\n- [x] two\n  - nested\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n```sh\nls -la\n```\n";
        let u = units(src);
        let got: Vec<(Tag, usize, &str)> = u.iter().map(|u| (u.tag, u.line, u.text.as_str())).collect();
        assert_eq!(
            got,
            vec![
                (Tag::H, 1, "Title"),
                (Tag::P, 3, "A para with code."),
                (Tag::Li, 5, "one"),
                (Tag::Li, 6, "two"),
                (Tag::Li, 7, "nested"),
                (Tag::Tr, 9, "A B"),
                (Tag::Tr, 11, "1 2"),
                (Tag::Code, 13, "ls -la"),
            ]
        );
    }

    #[test]
    fn the_same_text_is_no_change_even_reformatted() {
        assert!(review("# A\n\nOne two three.\n", "# A\n\nOne two three.\n").is_none());
        // Line endings, wrapping, and trailing spaces do not count.
        assert!(review("# A\n\nOne two\nthree.\n", "# A\r\n\r\nOne two three.  \r\n").is_none());
        // Neither does the front matter or a byte order mark.
        assert!(review("---\na: 1\n---\n# A\n", "\u{feff}# A\n").is_none());
    }

    #[test]
    fn new_changed_and_removed_blocks() {
        let old = "# Plan\n\nKeep this.\n\nThe watcher waits 100 ms and reads once.\n\nDrop this paragraph.\n\nEnd.\n";
        let new =
            "# Plan\n\nKeep this.\n\nThe watcher waits 150 ms and reads once.\n\nEnd.\n\nA brand new closing note.\n";
        let r = review(old, new).unwrap();
        assert_eq!(kinds(&r), vec![(Kind::Chg, Tag::P, 5), (Kind::New, Tag::P, 9)]);
        assert_eq!(r.counts, Counts { new: 1, changed: 1, removed: 1 });
        assert_eq!(
            r.marks[0].words.as_deref().unwrap(),
            &[Run::Same { n: 3 }, Run::Add { n: 1 }, Run::Del { text: "100".into() }, Run::Same { n: 5 }]
        );
        assert_eq!(r.removed.len(), 1);
        let gone = &r.removed[0];
        assert_eq!(gone.label, "1 paragraph");
        assert_eq!(gone.items[0].text, "Drop this paragraph.");
        // It sat before "End.", which is now on line 7.
        assert_eq!(gone.before.as_ref().map(|p| (p.tag, p.line)), Some((Tag::P, 7)));
        assert!(!r.rewritten);
    }

    #[test]
    fn removed_at_the_end_has_no_place() {
        let r = review("# A\n\nOne.\n\nTwo.\n\nThree.\n", "# A\n\nOne.\n").unwrap();
        assert_eq!(r.removed.len(), 1);
        assert_eq!(r.removed[0].label, "2 paragraphs");
        assert!(r.removed[0].before.is_none());
    }

    #[test]
    fn a_different_block_is_new_not_changed() {
        // Nothing in common: the old paragraph is removed and the new one is new, not "changed".
        let r = review("# A\n\nApples and pears.\n", "# A\n\nThe watcher is debounced.\n").unwrap();
        assert_eq!(kinds(&r), vec![(Kind::New, Tag::P, 3)]);
        assert_eq!(r.counts.removed, 1);
        assert_eq!(r.removed[0].before.as_ref().map(|p| p.line), Some(3));
    }

    #[test]
    fn list_items_tasks_rows_and_code() {
        let old =
            "- [ ] Write the plan\n- Ship it\n\n| Phase | Result |\n|---|---|\n| 1 | done |\n\n```\nnpm test\n```\n";
        let new = "- [x] Write the plan\n- Ship it\n- Tell Sam\n\n| Phase | Result |\n|---|---|\n| 1 | done |\n| 2 | started |\n\n```\nnpm run test\n```\n";
        let r = review(old, new).unwrap();
        assert_eq!(
            kinds(&r),
            vec![(Kind::Chg, Tag::Li, 1), (Kind::New, Tag::Li, 3), (Kind::New, Tag::Tr, 8), (Kind::Chg, Tag::Code, 10)]
        );
        // Ticking the box changes the item, not its words.
        assert_eq!(r.marks[0].words.as_deref().unwrap(), &[Run::Same { n: 3 }]);
        assert_eq!(r.marks[3].words.as_deref().unwrap(), &[Run::Same { n: 1 }, Run::Add { n: 1 }, Run::Same { n: 1 }]);
    }

    #[test]
    fn a_heading_level_change_is_a_change() {
        let r = review("## Decisions\n", "### Decisions\n").unwrap();
        assert_eq!(kinds(&r), vec![(Kind::Chg, Tag::H, 1)]);
    }

    #[test]
    fn mostly_rewritten() {
        let old: String = (0..10).map(|i| format!("Old paragraph number {i} about apples.\n\n")).collect();
        let new: String = (0..10).map(|i| format!("Entirely different text {i} on the watcher.\n\n")).collect();
        let r = review(&old, &new).unwrap();
        assert!(r.rewritten);
        let mut most = old.clone();
        most.push_str("One more paragraph.\n");
        assert!(!review(&old, &most).unwrap().rewritten);
    }

    #[test]
    fn word_runs_show_new_words_then_the_old() {
        let runs = word_runs(
            "new blocks get a green edge, and changed ones amber,",
            "new blocks get a green edge, changed ones amber with the new words tinted,",
        );
        assert_eq!(runs.first(), Some(&Run::Same { n: 7 }), "new blocks get a green edge ,");
        let added: usize = runs.iter().map(|r| if let Run::Add { n } = r { *n } else { 0 }).sum();
        let same: usize = runs.iter().map(|r| if let Run::Same { n } = r { *n } else { 0 }).sum();
        assert_eq!(added + same, 16, "every new word and comma is counted once");
        assert!(runs.iter().any(|r| matches!(r, Run::Del { text } if text.contains("and"))));
    }

    #[test]
    fn punctuation_is_its_own_token() {
        assert_eq!(words("Not in version 1, still."), vec!["Not", "in", "version", "1", ",", "still", "."]);
        assert_eq!(words("a_b c-d `x` ünï 42%"), vec!["a_b", "c", "-", "d", "`", "x", "`", "ünï", "42", "%"]);
        let runs = word_runs("Not in version 1", "Not in version 1, still");
        assert_eq!(runs, vec![Run::Same { n: 4 }, Run::Add { n: 2 }]);
        // What was taken out reads as it was written.
        assert_eq!(
            word_runs("waits 100, then", "waits then"),
            vec![Run::Same { n: 1 }, Run::Del { text: "100,".into() }, Run::Same { n: 1 }]
        );
    }

    #[test]
    fn footnote_references_and_images_read_as_shown() {
        let u = units("Text[^1] and ![alt](a.png) and <kbd>Ctrl</kbd>.\n\n[^1]: The note.\n");
        assert_eq!(u[0].text, "Text1 and and Ctrl.");
        assert_eq!(u[1].text, "The note.");
    }

    #[test]
    fn rendered_blocks_carry_their_source_line() {
        let r = crate::render("# T\n\n- a\n- b\n\n| A |\n|---|\n| 1 |\n\n```rust\nfn x() {}\n```\n", None);
        for want in [
            r#"<h1 id="t" data-sourcepos="1:"#,
            r#"<li data-sourcepos="3:"#,
            r#"<tr data-sourcepos="6:"#,
            r#"<tr data-sourcepos="8:"#,
        ] {
            assert!(r.html.contains(want), "{want} in {}", r.html);
        }
        assert!(r.html.contains("data-sourcepos=\"10:"), "the code block's pre: {}", r.html);
    }

    #[test]
    fn a_big_rewrite_stays_quick() {
        // 200 paragraphs of the same length, every one rewritten: the worst case for pairing.
        let old: String = (0..200)
            .map(|i| {
                format!("Paragraph {i} says alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu.\n\n")
            })
            .collect();
        let new: String = (0..200)
            .map(|i| format!("Paragraph {i} reads one two three four five six seven eight nine ten eleven twelve.\n\n"))
            .collect();
        let t = std::time::Instant::now();
        let r = review(&old, &new).unwrap();
        assert!(r.rewritten);
        assert!(t.elapsed().as_millis() < 1500, "{:?}", t.elapsed());
    }

    #[test]
    fn raw_html_blocks_are_not_marked() {
        let r = review(
            "<details>\n<summary>More</summary>\n</details>\n\nKeep.\n",
            "<details open>\n<summary>Less</summary>\n</details>\n\nKeep.\n",
        );
        assert!(r.is_none());
        // A paragraph removed before an HTML block is placed before the next block that has an element.
        let r = review("One.\n\nTwo.\n\n<div>x</div>\n\nThree.\n", "One.\n\n<div>x</div>\n\nThree.\n").unwrap();
        assert_eq!(r.removed[0].before.as_ref().map(|p| (p.tag, p.line)), Some((Tag::P, 5)));
    }

    #[test]
    fn a_big_file_diffs_quickly() {
        let old: String =
            (0..3000).map(|i| format!("## Section {i}\n\nParagraph {i} with some words in it.\n\n")).collect();
        let new = old
            .replace("Paragraph 1500 with", "Paragraph 1500 now with")
            .replace("## Section 20\n", "## Section twenty\n");
        let t = std::time::Instant::now();
        let r = review(&old, &new).unwrap();
        assert_eq!(r.counts.changed, 2);
        assert!(t.elapsed().as_millis() < 2000, "{:?}", t.elapsed());
    }

    #[test]
    fn own_writing_is_never_marked_but_what_waits_unread_stays() {
        let seen = "# Plan\n\nAlpha was read.\n\nBeta was read.\n\nGamma was read.\n";
        let disk = "# Plan\n\nAlpha was read.\n\nBeta was changed by an agent.\n\nA new paragraph from an agent.\n\nGamma was read.\n";
        let before = review(seen, disk).unwrap();
        assert_eq!((before.counts.new, before.counts.changed), (1, 1));

        // The reader edits a read paragraph, adds one of their own, and takes out another read one.
        let mine = "# Plan\n\nAlpha was rewritten by me.\n\nBeta was changed by an agent.\n\nA new paragraph from an agent.\n\nMy own note.\n";
        let mut own = Own::default();
        let (wrote, took_out) = own_changes(disk, mine);
        own.wrote.extend(wrote);
        own.took_out.extend(took_out);
        let r = review_except(seen, mine, &own).unwrap();
        assert_eq!(r.counts, Counts { new: 1, changed: 1, removed: 0 }, "only the agent's changes: {:?}", kinds(&r));
        assert_eq!(kinds(&r), vec![(Kind::Chg, Tag::P, 5), (Kind::New, Tag::P, 7)]);
        assert_eq!(
            review(seen, mine).unwrap().counts.removed + review(seen, mine).unwrap().counts.changed,
            3,
            "without the record, all of it shows"
        );

        // Typing in a marked paragraph takes its mark away; the other stays.
        let more = mine.replace("Beta was changed by an agent.", "Beta was changed by an agent, and read by me.");
        let (wrote, took_out) = own_changes(mine, &more);
        own.wrote.extend(wrote);
        own.took_out.extend(took_out);
        let r = review_except(seen, &more, &own).unwrap();
        assert_eq!(kinds(&r), vec![(Kind::New, Tag::P, 7)]);

        // And when the last one goes, nothing is left to read.
        let last = more.replace("A new paragraph from an agent.", "A new paragraph from an agent, edited.");
        let (wrote, _) = own_changes(&more, &last);
        own.wrote.extend(wrote);
        assert!(review_except(seen, &last, &own).is_none());
    }
}
