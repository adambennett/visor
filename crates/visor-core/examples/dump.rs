//! Prints a file's render as JSON, for the page preview (scripts/preview.mjs):
//! `cargo run -q -p visor-core --example dump -- <file.md> [last-read.md]`. With a second file, the render carries a
//! `review` of what changed since that copy, as the app's `load` sends it.
fn main() {
    let path = std::env::args().nth(1).expect("usage: dump <file.md> [last-read.md]");
    let text = std::fs::read_to_string(&path).expect("could not read the file");
    let r = visor_core::render(&text, std::path::Path::new(&path).parent());
    let mut json = serde_json::to_value(&r).unwrap();
    if let Some(old) = std::env::args().nth(2) {
        let old = std::fs::read_to_string(&old).expect("could not read the last-read copy");
        json["review"] = serde_json::to_value(visor_core::review::review(&old, &text)).unwrap();
    }
    println!("{json}");
}
