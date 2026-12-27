// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // `--mcp-engine`: what the connector for AI agents reads, no window (engine.rs).
    if let Some(code) = relievo_lib::engine::run_if_asked() {
        std::process::exit(code);
    }
    relievo_lib::run()
}
