//! Puts the code highlighter's syntaxes together: syntect's own and bat's extra ones (two-face's fancy-regex set:
//! TypeScript, TOML, Dockerfile, and more) plus Visor's PowerShell grammar (bat's needs Oniguruma, so two-face leaves
//! it out), and dumps them to `OUT_DIR/syntaxes.bin` for `lib.rs` to load.
use std::path::PathBuf;

fn main() {
    let grammar = "syntaxes/PowerShell.sublime-syntax";
    println!("cargo:rerun-if-changed={grammar}");
    println!("cargo:rerun-if-changed=build.rs");
    let text = std::fs::read_to_string(grammar).expect("the PowerShell grammar");
    let powershell =
        syntect::parsing::SyntaxDefinition::load_from_str(&text, true, None).expect("the PowerShell grammar parses");
    let mut builder = two_face::syntax::extra_newlines().into_builder();
    builder.add(powershell);
    let set = builder.build();
    let out = PathBuf::from(std::env::var("OUT_DIR").unwrap()).join("syntaxes.bin");
    syntect::dumps::dump_to_uncompressed_file(&set, out).expect("the syntax dump is written");
}
