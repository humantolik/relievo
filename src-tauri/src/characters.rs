//! Characters that can deceive the eye in what an agent proposes: those nobody
//! sees, those that turn the direction of text, and spaces that aren't the
//! ordinary one. The connector's engine takes no name and no reason that holds one
//! (proposals.rs): a person couldn't judge it by looking.
//!
//! What counts is told by the properties Unicode gives a character, not by a list.
//! Joiners and variation selectors are no trick where writing needs them: inside an
//! emoji, between letters of the scripts that join. src/lib/characters.ts, which the
//! window's view goes by, is the same; test/contract/characters.json holds the two
//! to the same answers.

use icu_properties::props::{
    BinaryProperty, DefaultIgnorableCodePoint, Emoji, EmojiModifier, ExtendedPictographic, GeneralCategory, NoncharacterCodePoint, Script,
};
use icu_properties::{CodePointMapData, CodePointSetData};

/// What kind of trick a character is.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Odd {
    /// It shows nothing.
    Hidden,
    /// It turns the direction of text.
    Turns,
    /// A space of another kind.
    Space,
}

fn has<P: BinaryProperty>(c: char) -> bool {
    CodePointSetData::new::<P>().contains(c)
}

/// What `c` is on its own; None for one that shows as itself. (Tab and line feed
/// aren't odd here: each caller says where they may be.)
fn odd(c: char) -> Option<Odd> {
    // Signs of Arabic, Syriac and Kaithi that Unicode counts as format characters.
    let shows = matches!(c, '\t' | '\n' | ' ' | '\u{600}'..='\u{605}' | '\u{6dd}' | '\u{70f}' | '\u{890}' | '\u{891}' | '\u{8e2}' | '\u{110bd}' | '\u{110cd}');
    if shows {
        return None;
    }
    if matches!(c, '\u{61c}' | '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}') {
        return Some(Odd::Turns);
    }
    match CodePointMapData::<GeneralCategory>::new().get(c) {
        GeneralCategory::SpaceSeparator => Some(Odd::Space),
        GeneralCategory::Format | GeneralCategory::Control | GeneralCategory::LineSeparator | GeneralCategory::ParagraphSeparator | GeneralCategory::PrivateUse => {
            Some(Odd::Hidden)
        }
        _ if has::<DefaultIgnorableCodePoint>(c) || has::<NoncharacterCodePoint>(c) => Some(Odd::Hidden),
        // Signs to Unicode that draw nothing: an empty Braille cell, an object's place.
        _ if matches!(c, '\u{2800}' | '\u{fffc}') => Some(Odd::Hidden),
        _ => None,
    }
}

/// Whether the letters of `c`'s script join, or change with a joiner between them.
fn joins(c: char) -> bool {
    let script = CodePointMapData::<Script>::new().get(c);
    [
        Script::Arabic,
        Script::Syriac,
        Script::Mongolian,
        Script::Nko,
        Script::Devanagari,
        Script::Bengali,
        Script::Gurmukhi,
        Script::Gujarati,
        Script::Oriya,
        Script::Tamil,
        Script::Telugu,
        Script::Kannada,
        Script::Malayalam,
        Script::Sinhala,
        Script::Khmer,
        Script::Myanmar,
    ]
    .contains(&script)
}

/// How many characters from `i` on are one piece of writing that such characters
/// belong to: a flag, a digit in a box, an emoji, a joiner between two letters.
fn written(text: &[char], i: usize) -> usize {
    let at = |n: usize| text.get(i + n).copied().unwrap_or('\0');
    const FLAGS: [[u32; 4]; 3] = [[0x65, 0x6e, 0x67, 0x7f], [0x73, 0x63, 0x74, 0x7f], [0x77, 0x6c, 0x73, 0x7f]];
    let tag = |n: usize| (at(n) as u32).wrapping_sub(0xe0000);
    if at(0) == '\u{1f3f4}' && (tag(1), tag(2)) == (0x67, 0x62) && FLAGS.contains(&[tag(3), tag(4), tag(5), tag(6)]) {
        return 7;
    }
    if at(0).is_ascii_digit() || matches!(at(0), '#' | '*') {
        return if (at(1), at(2)) == ('\u{fe0f}', '\u{20e3}') { 3 } else { 0 };
    }
    if matches!(at(0), '\u{200c}' | '\u{200d}') {
        return usize::from(i > 0 && joins(text[i - 1]) && joins(at(1)));
    }
    if !has::<Emoji>(at(0)) {
        return 0;
    }
    let mut n = 1;
    if matches!(at(n), '\u{fe0e}' | '\u{fe0f}') {
        n += 1;
        n += usize::from(at(n) == '\u{20e3}');
    } else if has::<EmojiModifier>(at(n)) {
        n += 1;
    }
    while at(n) == '\u{200d}' && has::<ExtendedPictographic>(at(n + 1)) {
        n += 2;
        n += usize::from(at(n) == '\u{fe0f}' || has::<EmojiModifier>(at(n)));
    }
    n
}

/// The characters in `text` that nobody can see for what they are, each once, in
/// the order they come. A `\r` counts anywhere but at the text's end.
pub fn odd_in(text: &str) -> Vec<(char, Odd)> {
    let text: Vec<char> = text.strip_suffix('\r').unwrap_or(text).chars().collect();
    let mut found: Vec<(char, Odd)> = Vec::new();
    let mut i = 0;
    while i < text.len() {
        let piece = written(&text, i);
        if piece == 0
            && let Some(kind) = odd(text[i])
            && found.iter().all(|(c, _)| *c != text[i])
        {
            found.push((text[i], kind));
        }
        i += piece.max(1);
    }
    found
}

/// Whether `text` can be judged by looking at it: one line, with nothing odd in it.
pub fn shows(text: &str) -> bool {
    !text.contains(['\t', '\n', '\r']) && odd_in(text).is_empty()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn odd_characters_are_told_as_the_shared_table_says() {
        let table: serde_json::Value = serde_json::from_str(include_str!("../../test/contract/characters.json")).unwrap();
        let cases = table["cases"].as_array().unwrap();
        assert!(cases.len() > 60);
        for case in cases {
            let text = case[0].as_str().unwrap();
            let said: Vec<serde_json::Value> = odd_in(text)
                .into_iter()
                .map(|(c, kind)| serde_json::json!([format!("U+{:04X}", c as u32), format!("{kind:?}").to_lowercase()]))
                .collect();
            assert_eq!(serde_json::Value::Array(said), case[1], "{text:?}");
        }
    }
}
