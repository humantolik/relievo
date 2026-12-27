//! FORMAT.md names. `asset_file_name`: "File names" for files added to a
//! page, the same character and reserved-name rules as for page names with
//! the extension kept; save_attachment applies them to whatever name the
//! page sends, so a name can't leave the folder or become hidden. `same_name`: which
//! folder is a page's same-name folder, and `assets_folder`: which folder
//! in it holds the page's files ("Pages").
//!
//! src/lib/fileNames.ts holds the same rules (and those for page names) on
//! the TypeScript side. test/contract/file-names.json is run against both:
//! they must agree on every case in it, and each rule they share has cases
//! there, so a rule changed in one copy only fails a test.

use crate::fsops::ASSETS_DIR;
use icu_normalizer::ComposingNormalizerBorrowed;

/// `_assets` in any letter case holds a page's files (FORMAT "Pages"): a
/// page with that name has no folder of its own. The twin of
/// fileNames.ts's isReservedPageName.
pub fn is_reserved_page_name(name: &str) -> bool {
    name.to_lowercase() == ASSETS_DIR
}

/// Of the folder names in `folders` (the folders next to page `name`), the
/// page's same-name folder (FORMAT "Pages"): equal after NFC (the exact
/// spelling first), else the only one that differs just in letter case and
/// isn't another page's. `pages` are the names (without `.md`) of the pages
/// in the same folder: a folder whose name equals one of them after NFC
/// belongs to that page, never to a letter-case twin (owner, 2026-10-26:
/// with `Notes.md`, `notes.md` and only `notes/`, `Notes.md` has no folder
/// yet). None when there is none, when several differ in letter case only,
/// and for a page named `_assets`: the `_assets/` next to it holds its
/// parent page's files, so deleting, moving or renaming it must leave that
/// alone.
pub fn same_name<'a>(folders: &'a [String], pages: &[String], name: &str) -> Option<&'a str> {
    if is_reserved_page_name(name) {
        return None;
    }
    matching_folder(folders, name, pages)
}

/// Of the folder names in `folders` (the folders in a page's same-name
/// folder), the one that holds the page's files: `_assets`, else the only
/// one that differs from it just in letter case, as spelled on disk.
pub fn assets_folder(folders: &[String]) -> Option<&str> {
    matching_folder(folders, ASSETS_DIR, &[])
}

/// The folder in `folders` named `name`: equal after NFC (the exact
/// spelling first), else the only one that differs just in letter case,
/// leaving out folders named like one of `owners` after NFC.
fn matching_folder<'a>(folders: &'a [String], name: &str, owners: &[String]) -> Option<&'a str> {
    let nfc = ComposingNormalizerBorrowed::new_nfc();
    let wanted = nfc.normalize(name);
    let equal = folders.iter().find(|f| f.as_str() == name);
    if let Some(found) = equal.or_else(|| folders.iter().find(|f| nfc.normalize(f) == wanted)) {
        return Some(found);
    }
    let lower = wanted.to_lowercase();
    let owned: Vec<_> = owners.iter().map(|owner| nfc.normalize(owner)).collect();
    let mut folded = folders.iter().filter(|f| {
        let folder = nfc.normalize(f);
        folder.to_lowercase() == lower && !owned.contains(&folder)
    });
    match (folded.next(), folded.next()) {
        (Some(only), None) => Some(only),
        _ => None,
    }
}

/// Longest name in UTF-8 bytes, without the extension and with any ` (n)`
/// included: well under the 255-byte limit of macOS file systems.
pub const MAX_NAME_BYTES: usize = 200;

/// What a name becomes when the rules leave nothing of it.
const UNTITLED: &str = "Untitled";

/// Longest extension kept, in ASCII letters and digits after the dot.
const MAX_EXTENSION: usize = 16;

/// Replaces and drops the characters a file name can't hold or Obsidian
/// can't link to; tabs and line breaks (a CRLF is one) become spaces,
/// other control characters go.
fn map_characters(name: &str) -> String {
    let mut out = String::with_capacity(name.len());
    let mut chars = name.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '\r' => {
                chars.next_if_eq(&'\n');
                out.push(' ');
            }
            '\t' | '\n' | '\u{b}' | '\u{c}' | '\u{85}' | '\u{2028}' | '\u{2029}' => out.push(' '),
            '/' | '\\' | '|' => out.push('-'),
            ':' => out.push_str(" -"),
            '"' => out.push('\''),
            '[' => out.push('('),
            ']' => out.push(')'),
            '*' | '?' | '<' | '>' | '#' | '^' => {}
            c if c.is_control() => {}
            c => out.push(c),
        }
    }
    out
}

fn is_space_or_dot(c: char) -> bool {
    c.is_whitespace() || c == '.'
}

/// Spaces at both ends go, and so do dots at the start (a name never
/// becomes hidden) and at the end.
fn trim_name(name: &str) -> &str {
    name.trim_matches(is_space_or_dot)
}

/// The part of `name` Windows reserves (FORMAT "File names"): `CON`, `PRN`,
/// `AUX`, `NUL`, `COM` or `LPT` with one ASCII digit or superscript 1 to 3,
/// in any letter case, alone or before a dot; spaces before that dot don't
/// count. None when `name` doesn't start with such a part.
fn reserved_part(name: &str) -> Option<&str> {
    let head = name.split('.').next().unwrap_or(name);
    let head = head.trim_end_matches(char::is_whitespace);
    let is_one_of = |names: &[&str]| names.iter().any(|n| head.eq_ignore_ascii_case(n));
    let numbered = head.get(..3).is_some_and(|prefix| {
        ["COM", "LPT"].iter().any(|n| prefix.eq_ignore_ascii_case(n))
            && matches!(&head[3..], "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³")
    });
    (numbered || is_one_of(&["CON", "PRN", "AUX", "NUL"])).then_some(head)
}

/// `name` with `_` right after a part Windows reserves: `con.v2` -> `con_.v2`.
fn mark_reserved(name: &str) -> String {
    match reserved_part(name) {
        Some(part) => format!("{part}_{}", &name[part.len()..]),
        None => name.to_owned(),
    }
}

/// `name` cut to at most `max` bytes at a character boundary, then cleaned
/// again (the cut can leave a space or a dot at the end, or just a name
/// Windows reserves).
fn cut(name: &str, max: usize) -> String {
    if name.len() <= max {
        return name.to_owned();
    }
    let mut end = max;
    while !name.is_char_boundary(end) {
        end -= 1;
    }
    match trim_name(&name[..end]) {
        "" => UNTITLED.to_owned(),
        kept => mark_reserved(kept),
    }
}

/// `name (n)` for n > 1 (`name` itself for 1), cut so that the whole stays
/// within MAX_NAME_BYTES.
fn numbered(name: &str, n: u32) -> String {
    if n <= 1 {
        return cut(name, MAX_NAME_BYTES);
    }
    let suffix = format!(" ({n})");
    format!("{}{suffix}", cut(name, MAX_NAME_BYTES - suffix.len()))
}

/// The extension of a name: the last dot and 1 to 16 ASCII letters or
/// digits after it. "photo.png" -> (".png"), "notes" -> ("").
pub(crate) fn split_extension(name: &str) -> (&str, &str) {
    match name.rfind('.') {
        Some(dot)
            if (2..=MAX_EXTENSION + 1).contains(&(name.len() - dot))
                && name[dot + 1..].bytes().all(|b| b.is_ascii_alphanumeric()) =>
        {
            name.split_at(dot)
        }
        _ => (name, ""),
    }
}

/// The name a file added to a page is stored under; `n` > 1 gives the n-th
/// try for a taken name, `photo (2).png`.
pub fn asset_file_name(original: &str, n: u32) -> String {
    let mapped = map_characters(original);
    let normalized = ComposingNormalizerBorrowed::new_nfc().normalize(&mapped);
    let whole = normalized.trim_end_matches(is_space_or_dot);
    let (stem, extension) = split_extension(whole);
    let stem = match trim_name(stem) {
        "" => UNTITLED.to_owned(),
        stem => mark_reserved(stem),
    };
    format!("{}{extension}", numbered(&stem, n))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    const TABLE: &str = include_str!("../../test/contract/file-names.json");

    #[test]
    fn asset_names_follow_the_shared_table() {
        let table: Value = serde_json::from_str(TABLE).expect("the table is valid JSON");
        let cases = table["assets"].as_array().expect("assets");
        let mut failures = Vec::new();
        for case in cases {
            let name = case["name"].as_str().expect("name");
            let n = case.get("n").map_or(1, |n| n.as_u64().expect("n") as u32);
            let expected = case["result"].as_str().expect("result");
            let actual = asset_file_name(name, n);
            if actual != expected {
                failures.push(format!("{name:?} (n = {n}): {actual:?}, expected {expected:?}"));
            }
            // The rules settle for the table's names: a stored name is kept
            // as it is (not for every name: see the 200-byte cut in
            // docs/format-gaps.md).
            if asset_file_name(&actual, 1) != actual {
                failures.push(format!("{actual:?} changes when cleaned again"));
            }
        }
        assert!(cases.len() > 20, "the table has its asset cases");
        assert!(
            failures.is_empty(),
            "{} asset names differ from the table:\n{}",
            failures.len(),
            failures.join("\n")
        );
    }

    fn names_in(list: &Value) -> Vec<String> {
        list.as_array()
            .expect("a list of names")
            .iter()
            .map(|f| f.as_str().expect("a name").to_owned())
            .collect()
    }

    fn folders_of(case: &Value) -> Vec<String> {
        names_in(&case["folders"])
    }

    #[test]
    fn same_name_folders_follow_the_shared_table() {
        let table: Value = serde_json::from_str(TABLE).expect("the table is valid JSON");
        let cases = table["sameName"].as_array().expect("sameName");
        let mut failures = Vec::new();
        for case in cases {
            let name = case["name"].as_str().expect("name");
            let folders = folders_of(case);
            let pages = case.get("pages").map_or_else(Vec::new, names_in);
            let expected = case["result"].as_str();
            let actual = same_name(&folders, &pages, name);
            if actual != expected {
                failures.push(format!(
                    "{name:?} among {folders:?} next to {pages:?}: {actual:?}, expected {expected:?}"
                ));
            }
        }
        assert!(cases.len() > 5, "the table has its sameName cases");
        assert!(failures.is_empty(), "{}", failures.join("\n"));
    }

    #[test]
    fn assets_folders_follow_the_shared_table() {
        let table: Value = serde_json::from_str(TABLE).expect("the table is valid JSON");
        let cases = table["assetsFolder"].as_array().expect("assetsFolder");
        let mut failures = Vec::new();
        for case in cases {
            let folders = folders_of(case);
            let expected = case["result"].as_str();
            let actual = assets_folder(&folders);
            if actual != expected {
                failures.push(format!("{folders:?}: {actual:?}, expected {expected:?}"));
            }
        }
        assert!(cases.len() > 5, "the table has its assetsFolder cases");
        assert!(failures.is_empty(), "{}", failures.join("\n"));
    }
}
