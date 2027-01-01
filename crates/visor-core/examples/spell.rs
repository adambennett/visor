//! Checks words against a bundled dictionary, for the page preview (scripts/preview.mjs), which has no app to ask:
//! `cargo run -q -p visor-core --example spell -- <en-US|en-GB>` with the words on standard input, one per line.
//! Prints `{"misspelled": [...], "suggestions": {"word": [...]}}`.
use std::io::Read;

fn main() {
    let lang = std::env::args().nth(1).unwrap_or_else(|| "en-US".into());
    let mut input = String::new();
    std::io::stdin().read_to_string(&mut input).expect("could not read the words");
    let words: Vec<String> = input.lines().map(str::trim).filter(|w| !w.is_empty()).map(str::to_string).collect();
    let wrong = visor_core::spell::misspelled(&lang, &words, &Default::default());
    let suggestions: serde_json::Map<String, serde_json::Value> =
        wrong.iter().map(|w| (w.clone(), serde_json::json!(visor_core::spell::suggest(&lang, w)))).collect();
    println!("{}", serde_json::json!({ "misspelled": wrong, "suggestions": suggestions }));
}
