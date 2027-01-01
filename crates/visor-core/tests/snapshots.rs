//! Render snapshots: each made-up document in `tests/snapshots/*.md` is rendered and compared with the `.html` beside
//! it, so a change to comrak, the highlighter, the cleaning, or the options shows up as a diff instead of passing
//! quietly. After a change you mean, write them again:
//!   $env:VISOR_BLESS = '1'; cargo test -p visor-core --test snapshots; Remove-Item Env:VISOR_BLESS
//! and read the diff in git before committing.
use std::path::Path;

/// The snapshot of one file: a header with what the page shows besides the HTML, then the HTML.
fn snapshot(text: &str) -> String {
    let r = visor_core::render(text, None);
    let mut out = String::new();
    out.push_str(&format!("<!-- title: {:?} -->\n", r.title));
    out.push_str(&format!("<!-- words: {} -->\n", r.words));
    for (k, v) in &r.front_matter {
        out.push_str(&format!("<!-- front matter: {k} = {v} -->\n"));
    }
    out.push_str(&r.html);
    // Line endings as Git might check them out on Windows: compare on \n only.
    out.replace("\r\n", "\n")
}

#[test]
fn renders_match_their_snapshots() {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests").join("snapshots");
    let bless = std::env::var_os("VISOR_BLESS").is_some();
    let mut files: Vec<_> = std::fs::read_dir(&dir)
        .expect("the snapshots folder")
        .filter_map(|e| e.ok().map(|e| e.path()))
        .filter(|p| p.extension().is_some_and(|x| x == "md"))
        .collect();
    files.sort();
    assert!(files.len() >= 3, "expected the snapshot docs in {}", dir.display());
    let mut failed = Vec::new();
    for md in &files {
        let text = std::fs::read_to_string(md).unwrap().replace("\r\n", "\n");
        let got = snapshot(&text);
        let html = md.with_extension("html");
        if bless {
            std::fs::write(&html, &got).unwrap();
            continue;
        }
        let want = std::fs::read_to_string(&html).map(|s| s.replace("\r\n", "\n")).unwrap_or_default();
        if got != want {
            let line = got
                .lines()
                .zip(want.lines())
                .position(|(a, b)| a != b)
                .unwrap_or(got.lines().count().min(want.lines().count()));
            let shown = |s: &str| s.lines().nth(line).unwrap_or("(end)").chars().take(240).collect::<String>();
            failed.push(format!(
                "{}: differs at line {}\n  now:  {}\n  was:  {}",
                md.file_name().unwrap().to_string_lossy(),
                line + 1,
                shown(&got),
                shown(&want)
            ));
        }
    }
    assert!(
        failed.is_empty(),
        "render snapshots changed (set VISOR_BLESS=1 to write them if the change is meant):\n{}",
        failed.join("\n")
    );
}

/// The same text renders the same HTML every time (the snapshots would be useless otherwise).
#[test]
fn renders_are_stable() {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests").join("snapshots");
    let text = std::fs::read_to_string(dir.join("guide.md")).unwrap();
    assert_eq!(snapshot(&text), snapshot(&text));
}
