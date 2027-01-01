//! Visor's Markdown renderer. comrak turns CommonMark and GitHub's extensions into HTML, syntect colors fenced code
//! with CSS classes, and ammonia cleans the result so no script, style, or event attribute reaches the page. Kept free
//! of Tauri so another app can take it as a crate.

use std::borrow::Cow;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use comrak::options::Plugins;
use comrak::plugins::syntect::{SyntectAdapter, SyntectAdapterBuilder};
use comrak::{Options, markdown_to_html_with_plugins};
use percent_encoding::{NON_ALPHANUMERIC, percent_decode_str, utf8_percent_encode};
use serde::Serialize;

pub mod edit;
pub mod peek;
pub mod review;
pub mod spell;

/// Where the app serves a document's local images. WebView2 reaches a custom `vfile` scheme at this origin.
pub const IMAGE_ORIGIN: &str = "http://vfile.localhost/";

/// A rendered document.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Rendered {
    /// Cleaned HTML for the page.
    pub html: String,
    /// The first level-one heading, if there is one.
    pub title: Option<String>,
    /// Words outside code blocks, for the reading time.
    pub words: usize,
    /// The `---` block at the top of the file, as key and value pairs.
    pub front_matter: Vec<(String, String)>,
}

static HIGHLIGHTER: OnceLock<SyntectAdapter> = OnceLock::new();

/// syntect's own syntaxes, bat's extra ones (TypeScript, TOML, Dockerfile, and more, through `two-face`), and Visor's
/// PowerShell grammar (`syntaxes/`), put together by `build.rs`. Loads once, on a spare thread at start ([`warm_up`]).
static SYNTAXES: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/syntaxes.bin"));

fn highlighter() -> &'static SyntectAdapter {
    HIGHLIGHTER.get_or_init(|| {
        let set = syntect::dumps::from_uncompressed_data(SYNTAXES).expect("the built-in syntax dump loads");
        SyntectAdapterBuilder::new().syntax_set(set).css().build()
    })
}

/// Loads the code highlighter's syntaxes ahead of the first code block. Call it on a spare thread at start.
pub fn warm_up() {
    highlighter();
}

/// The comrak options Visor renders with, shared by the renderer and the review diff so their source lines agree.
/// `sourcepos` puts each block's source lines on its element (`data-sourcepos`), which is how the page finds the
/// block a review mark belongs to.
pub(crate) fn options() -> Options<'static> {
    let mut options = Options::default();
    options.extension.strikethrough = true;
    options.extension.table = true;
    options.extension.autolink = true;
    options.extension.tasklist = true;
    options.extension.footnotes = true;
    options.extension.alerts = true;
    options.extension.header_id_prefix = Some(String::new());
    options.render.tasklist_classes = true;
    // A fence's words after the language (```json settings.json) come through as data-meta: the code card shows them.
    options.render.full_info_string = true;
    options.render.sourcepos = true;
    // Raw HTML goes through to ammonia, which keeps only the tags Markdown files use (<details>, <kbd>, <br>, ...).
    options.render.r#unsafe = true;
    options
}

/// The Markdown body: the text without a byte order mark or a front matter block. Source lines count from here.
pub fn body_of(source: &str) -> &str {
    let source = source.strip_prefix('\u{feff}').unwrap_or(source);
    split_front_matter(source).1
}

/// Renders a Markdown document. `base_dir` is the file's folder, so relative images can be served from it.
pub fn render(source: &str, base_dir: Option<&Path>) -> Rendered {
    let source = source.strip_prefix('\u{feff}').unwrap_or(source);
    let (front_matter, body) = split_front_matter(source);
    let options = options();

    let mut plugins = Plugins::default();
    if body.contains("```") || body.contains("~~~") {
        plugins.render.codefence_syntax_highlighter = Some(highlighter());
    }
    let html = markdown_to_html_with_plugins(body, &options, &plugins);

    Rendered { html: clean(&html, base_dir), title: title_of(body), words: count_words(body), front_matter }
}

/// Keeps the tags and attributes comrak writes and a Markdown file may hold, and points relative images at
/// [`IMAGE_ORIGIN`].
fn clean(html: &str, base_dir: Option<&Path>) -> String {
    let mut b = ammonia::Builder::default();
    b.add_tags([
        "input",
        "details",
        "summary",
        "kbd",
        "sup",
        "sub",
        "section",
        "span",
        "div",
        "del",
        "ins",
        "mark",
        "figure",
        "figcaption",
        "picture",
        "source",
        "u",
        "s",
    ]);
    b.add_generic_attributes(["class", "id", "title", "align", "aria-hidden", "aria-label", "dir"]);
    b.add_generic_attribute_prefixes(["data-"]);
    b.add_tag_attributes("input", ["type", "checked", "disabled"]);
    b.add_tag_attributes("img", ["src", "alt", "width", "height"]);
    b.add_tag_attributes("source", ["srcset", "media", "type"]);
    b.add_tag_attributes("ol", ["start"]);
    b.add_tag_attributes("details", ["open"]);
    b.add_tag_attributes("td", ["colspan", "rowspan"]);
    b.add_tag_attributes("th", ["colspan", "rowspan"]);
    b.url_relative(ammonia::UrlRelative::PassThrough);
    b.link_rel(None);
    if let Some(dir) = base_dir {
        let dir = dir.to_path_buf();
        b.attribute_filter(move |element, attribute, value| {
            if element == "img"
                && attribute == "src"
                && let Some(url) = image_url(&dir, value)
            {
                return Some(Cow::Owned(url));
            }
            Some(Cow::Borrowed(value))
        });
    }
    b.clean(html).to_string()
}

/// The served address of a local image, or `None` to leave a web or data address as it is.
pub fn image_url(dir: &Path, src: &str) -> Option<String> {
    let src = src.trim();
    if src.is_empty() || src.starts_with('#') || src.starts_with("//") {
        return None;
    }
    let path: PathBuf = if let Some(rest) = src.strip_prefix("file:///") {
        PathBuf::from(percent_decode_str(rest).decode_utf8_lossy().replace('/', "\\"))
    } else if is_drive_path(src) {
        PathBuf::from(src)
    } else if has_scheme(src) {
        return None;
    } else {
        let without_query = src.split(['?', '#']).next().unwrap_or(src);
        let relative = percent_decode_str(without_query).decode_utf8_lossy().replace('/', "\\");
        dir.join(relative.trim_start_matches('\\'))
    };
    let text = path.to_string_lossy();
    Some(format!("{IMAGE_ORIGIN}{}", utf8_percent_encode(&text, NON_ALPHANUMERIC)))
}

fn is_drive_path(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() > 2 && b[0].is_ascii_alphabetic() && b[1] == b':' && (b[2] == b'\\' || b[2] == b'/')
}

fn has_scheme(s: &str) -> bool {
    match s.find(':') {
        Some(i) => s[..i].chars().all(|c| c.is_ascii_alphanumeric() || "+-.".contains(c)) && i > 0,
        None => false,
    }
}

/// Splits a leading `---` block from the body. Nested keys come back joined, `key: a · b`; list items with commas.
pub fn split_front_matter(src: &str) -> (Vec<(String, String)>, &str) {
    let Some(rest) = src.strip_prefix("---\n").or_else(|| src.strip_prefix("---\r\n")) else {
        return (Vec::new(), src);
    };
    let mut offset = 0;
    for line in rest.split_inclusive('\n') {
        let t = line.trim_end_matches(['\r', '\n']);
        if t == "---" || t == "..." {
            let pairs = parse_pairs(&rest[..offset]);
            return (pairs, &rest[offset + line.len()..]);
        }
        offset += line.len();
    }
    (Vec::new(), src)
}

fn parse_pairs(block: &str) -> Vec<(String, String)> {
    let mut pairs: Vec<(String, String)> = Vec::new();
    for line in block.lines() {
        if line.trim().is_empty() || line.trim_start().starts_with('#') {
            continue;
        }
        let nested = line.starts_with(' ') || line.starts_with('\t');
        let t = line.trim();
        if nested {
            if let Some(last) = pairs.last_mut() {
                let item = t.strip_prefix("- ").map(unquote).unwrap_or_else(|| match t.split_once(':') {
                    Some((k, v)) if !v.trim().is_empty() => format!("{}: {}", k.trim(), unquote(v.trim())),
                    _ => unquote(t),
                });
                let sep = if t.starts_with("- ") { ", " } else { " · " };
                if !last.1.is_empty() {
                    last.1.push_str(sep);
                }
                last.1.push_str(&item);
            }
            continue;
        }
        match t.split_once(':') {
            Some((k, v)) => pairs.push((k.trim().to_string(), unquote(v.trim()))),
            None => pairs.push((t.to_string(), String::new())),
        }
    }
    pairs
}

fn unquote(v: &str) -> String {
    let v = v.trim();
    let q = v.len() >= 2 && ((v.starts_with('"') && v.ends_with('"')) || (v.starts_with('\'') && v.ends_with('\'')));
    if q { v[1..v.len() - 1].to_string() } else { v.to_string() }
}

/// Lines outside fenced code blocks.
fn prose_lines(body: &str) -> impl Iterator<Item = &str> {
    let mut fence: Option<&str> = None;
    body.lines().filter(move |line| {
        let t = line.trim_start();
        let marker = if t.starts_with("```") {
            Some("```")
        } else if t.starts_with("~~~") {
            Some("~~~")
        } else {
            None
        };
        match (fence, marker) {
            (None, Some(m)) => {
                fence = Some(m);
                false
            }
            (Some(f), Some(m)) if f == m => {
                fence = None;
                false
            }
            (Some(_), _) => false,
            (None, None) => true,
        }
    })
}

/// A file's title (its first level-one heading), from its text or just the first part of it.
pub fn title(source: &str) -> Option<String> {
    let source = source.strip_prefix('\u{feff}').unwrap_or(source);
    title_of(split_front_matter(source).1)
}

fn title_of(body: &str) -> Option<String> {
    let mut above = "";
    for line in prose_lines(body) {
        // A level-one heading is `# Title`, or a title with a line of `===` under it.
        let underlined = line.starts_with('=') && line.trim_end().bytes().all(|b| b == b'=');
        let text = if underlined { Some(above) } else { line.strip_prefix("# ") };
        let text = text.map(|t| t.trim().trim_end_matches('#').trim().replace(['`', '*'], ""));
        if let Some(text) = text.filter(|t| !t.is_empty()) {
            return Some(text);
        }
        above = line;
    }
    None
}

fn count_words(body: &str) -> usize {
    prose_lines(body).flat_map(str::split_whitespace).filter(|w| w.chars().any(char::is_alphanumeric)).count()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn renders_gfm_and_heading_ids() {
        let r = render("# Plan 02\n\n## Summary\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n- [x] done\n- [ ] not\n", None);
        assert!(r.html.contains(r#"<h2 id="summary" data-sourcepos="3:"#), "{}", r.html);
        assert!(r.html.contains("<table data-sourcepos="));
        assert!(r.html.contains(r#"type="checkbox""#));
        assert_eq!(r.title.as_deref(), Some("Plan 02"));
    }

    #[test]
    fn a_title_may_be_underlined() {
        assert_eq!(title("Plan 02\n=======\n\nText.\n").as_deref(), Some("Plan 02"));
        assert_eq!(title("\n===\n\n# Real title\n").as_deref(), Some("Real title"));
        assert_eq!(title("Text.\n\nx === y\n"), None);
    }

    #[test]
    fn strips_script_and_events() {
        let r = render(
            "<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>\n\n<details><summary>More</summary>Hi</details>\n",
            None,
        );
        assert!(!r.html.contains("<script"));
        assert!(!r.html.contains("onerror"));
        assert!(r.html.contains("<details>"));
    }

    #[test]
    fn alerts_and_footnotes() {
        let r = render("> [!WARNING]\n> Careful.\n\nText[^1].\n\n[^1]: A note.\n", None);
        assert!(r.html.contains("markdown-alert-warning"), "{}", r.html);
        assert!(r.html.contains("footnotes"));
    }

    #[test]
    fn code_is_highlighted_with_classes() {
        let r = render("```rust\nfn main() { let x = 1; }\n```\n", None);
        assert!(r.html.contains("syntax-highlighting"), "{}", r.html);
        assert!(r.html.contains(r#"class="language-rust""#));
        assert!(r.html.contains("<span class="));
    }

    #[test]
    fn powershell_and_typescript_are_highlighted() {
        let r = render("```powershell\n$x = Get-ChildItem -Path 'C:\\a' # list\n```\n", None);
        assert!(r.html.contains(r#"class="language-powershell""#), "{}", r.html);
        assert!(r.html.contains(r#"<span class="comment"#), "{}", r.html);
        assert!(r.html.contains(r#"<span class="string"#), "{}", r.html);
        let ts = render("```ts\nconst x: number = 1;\n```\n", None);
        assert!(ts.html.contains(r#"<span class="storage"#), "{}", ts.html);
    }

    #[test]
    fn front_matter_is_split_and_nested_keys_join() {
        let src = "---\nname: visor\ndescription: \"A reader\"\nmetadata:\n  type: project\n  node_type: memory\n---\n\n# Hi\n";
        let (fm, body) = split_front_matter(src);
        assert_eq!(fm[0], ("name".into(), "visor".into()));
        assert_eq!(fm[1], ("description".into(), "A reader".into()));
        assert_eq!(fm[2], ("metadata".into(), "type: project · node_type: memory".into()));
        assert!(body.trim_start().starts_with("# Hi"));
    }

    #[test]
    fn relative_images_are_served_and_web_images_left() {
        let dir = Path::new(r"C:\docs\plan");
        let local = image_url(dir, "img/a b.png").unwrap();
        assert!(local.starts_with(IMAGE_ORIGIN));
        assert!(local.contains("C%3A%5Cdocs%5Cplan%5Cimg%5Ca%20b%2Epng"), "{local}");
        assert_eq!(image_url(dir, "https://example.com/a.png"), None);
        assert_eq!(image_url(dir, "data:image/png;base64,xx"), None);
        let r = render("![x](img/a.png)", Some(dir));
        assert!(r.html.contains(IMAGE_ORIGIN), "{}", r.html);
    }

    #[test]
    fn words_skip_code() {
        assert_eq!(count_words("One two three.\n\n```\nnot these words\n```\n- four\n"), 4);
    }
}
