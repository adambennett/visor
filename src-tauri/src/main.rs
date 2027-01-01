// No console window behind Visor in a release build.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    visor_lib::run();
}
