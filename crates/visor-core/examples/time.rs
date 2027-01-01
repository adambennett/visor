//! Times a render and a review diff: `cargo run --release -p visor-core --example time -- <file.md>`. The diff compares
//! the file with a copy that has one paragraph changed near the middle and one added at the end, as an agent's edit.
use std::time::Instant;

fn best_of<T>(n: usize, mut f: impl FnMut() -> T) -> (f64, T) {
    let mut best = f64::MAX;
    let mut out = None;
    for _ in 0..n {
        let t = Instant::now();
        let r = f();
        best = best.min(t.elapsed().as_secs_f64() * 1000.0);
        out = Some(r);
    }
    (best, out.unwrap())
}

fn main() {
    let path = std::env::args().nth(1).expect("usage: time <file.md>");
    let text = std::fs::read_to_string(&path).expect("could not read the file");
    let t = Instant::now();
    visor_core::warm_up();
    println!("highlighter loaded in {:.1} ms", t.elapsed().as_secs_f64() * 1000.0);
    let dir = std::path::Path::new(&path).parent();
    let (ms, r) = best_of(5, || visor_core::render(&text, dir));
    println!("render: {} KB in, {} KB of HTML out, best of 5: {ms:.1} ms", text.len() / 1024, r.html.len() / 1024);

    let mid = text.len() / 2;
    let cut = text[mid..].find("\n\n").map(|i| mid + i).unwrap_or(mid);
    let edited = format!(
        "{}\n\nA paragraph an agent added in the middle.{}\n\nAnd one at the end.\n",
        &text[..cut],
        &text[cut..]
    );
    let (ms, review) = best_of(5, || visor_core::review::review(&text, &edited));
    let review = serde_json::to_value(&review).unwrap();
    println!(
        "review diff (two paragraphs added), best of 5: {ms:.1} ms; {}",
        review.to_string().chars().take(120).collect::<String>()
    );
}
