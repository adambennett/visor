//! A short look at a document, for a link's hover card: its title, its first paragraph, and its sections (the
//! level-two headings, with the ids the page gives them, so a section can be opened directly).

use comrak::nodes::{AstNode, NodeValue};
use comrak::{Anchorizer, Arena, format_html, parse_document};
use serde::Serialize;

/// The summary is cut at a word boundary near this many characters.
pub const SUMMARY_CHARS: usize = 260;
/// At most this many sections are listed.
pub const MAX_SECTIONS: usize = 8;

#[derive(Debug, Default, Serialize, PartialEq)]
pub struct Peek {
    /// The first level-one heading.
    pub title: Option<String>,
    /// The first paragraph of three words or more that is not inside a list, table, or quote.
    pub summary: Option<String>,
    pub sections: Vec<Section>,
}

#[derive(Debug, Serialize, PartialEq)]
pub struct Section {
    pub text: String,
    /// The heading's id on the page (comrak's anchor for it, with the same numbering of repeats).
    pub id: String,
}

pub fn peek(source: &str) -> Peek {
    let body = crate::body_of(source);
    let arena = Arena::new();
    let root = parse_document(&arena, body, &crate::options());
    let options = crate::options();
    let mut anchors = Anchorizer::new();
    let mut out = Peek::default();
    for node in root.descendants() {
        let (level, paragraph) = {
            let d = node.data();
            match &d.value {
                NodeValue::Heading(h) => (Some(h.level), false),
                NodeValue::Paragraph => (None, true),
                _ => (None, false),
            }
        };
        if let Some(level) = level {
            // Every heading takes an id in order, so a repeated name numbers as the page numbers it.
            let id = anchors.anchorize(&node.collect_text());
            let text = squash(&crate::review::inline_text(node));
            if level == 1 && out.title.is_none() && !text.is_empty() {
                out.title = Some(text);
            } else if level == 2 && out.sections.len() < MAX_SECTIONS && !text.is_empty() {
                out.sections.push(Section { text, id });
            }
        } else if paragraph && out.summary.is_none() && top_level(node) {
            let text = squash(&crate::review::inline_text(node));
            if text.split_whitespace().count() >= 3 {
                out.summary = Some(cut(&text, SUMMARY_CHARS));
            }
        }
    }
    // The page's own ids, from comrak's renderer: it reserves footnote ids before it numbers headings, which an
    // Anchorizer of our own cannot do, so a heading named like a footnote id would get another number on the page.
    if !out.sections.is_empty() {
        let mut html = String::new();
        if format_html(root, &options, &mut html).is_ok() {
            let ids: Vec<&str> =
                html.match_indices("<h2 id=\"").filter_map(|(i, m)| html[i + m.len()..].split('"').next()).collect();
            if ids.len() >= out.sections.len() {
                for (s, id) in out.sections.iter_mut().zip(ids) {
                    s.id = id.replace("&amp;", "&");
                }
            }
        }
    }
    out
}

/// A paragraph of the document itself (or of a `<details>`-free top level), not of a list item, a table, or a quote.
fn top_level<'a>(node: &'a AstNode<'a>) -> bool {
    node.parent().is_some_and(|p| matches!(p.data().value, NodeValue::Document))
}

fn squash(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Cuts `s` to about `max` characters at a word boundary, with an ellipsis.
fn cut(s: &str, max: usize) -> String {
    if s.chars().count() <= max {
        return s.to_string();
    }
    let end = s.char_indices().nth(max).map(|(i, _)| i).unwrap_or(s.len());
    let head = &s[..end];
    let head = head.rfind(' ').filter(|&i| i > max / 2).map(|i| &head[..i]).unwrap_or(head);
    format!("{}…", head.trim_end_matches([',', ';', ':', '.', ' ']))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn title_summary_and_sections() {
        let src = "---\nname: x\n---\n# Plan 02: *Live* reload\n\nSlug `live`. Written for readers, it covers how Visor notices a change.\n\n- not this\n\n## Summary\n\n## How a change is found\n\n### Deeper\n\n## Summary\n";
        let p = peek(src);
        assert_eq!(p.title.as_deref(), Some("Plan 02: Live reload"));
        assert_eq!(p.summary.as_deref(), Some("Slug live. Written for readers, it covers how Visor notices a change."));
        let ids: Vec<&str> = p.sections.iter().map(|s| s.id.as_str()).collect();
        assert_eq!(ids, ["summary", "how-a-change-is-found", "summary-1"]);
        assert_eq!(p.sections[1].text, "How a change is found");
    }

    #[test]
    fn section_ids_match_the_rendered_page() {
        let src = "# T\n\n## `code` and **bold**\n\n## D1. Where it lives?\n";
        let html = crate::render(src, None).html;
        for s in peek(src).sections {
            assert!(html.contains(&format!("id=\"{}\"", s.id)), "{} not in {html}", s.id);
        }
    }

    #[test]
    fn section_ids_skip_footnote_ids_as_the_page_does() {
        let src = "# T

Text[^1].

## fn-1

## Other

[^1]: A note.
";
        let html = crate::render(src, None).html;
        let p = peek(src);
        for s in &p.sections {
            assert!(html.contains(&format!("<h2 id=\"{}\"", s.id)), "{} not in {html}", s.id);
        }
    }

    #[test]
    fn long_summaries_are_cut_at_a_word() {
        let long = "word ".repeat(200);
        let p = peek(&format!("# T\n\n{long}\n"));
        let s = p.summary.unwrap();
        assert!(s.ends_with('…') && s.chars().count() <= SUMMARY_CHARS + 1, "{s}");
        assert!(!s.contains("wo…"));
    }

    #[test]
    fn short_or_listed_paragraphs_are_not_the_summary() {
        let p = peek("# T\n\nDraft.\n\n> A quote that is long enough.\n\nThe real first paragraph.\n");
        assert_eq!(p.summary.as_deref(), Some("The real first paragraph."));
        assert_eq!(peek("").title, None);
    }
}
