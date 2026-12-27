//! What the search takes for the same word, for the pages' text (search.rs):
//! how a text is folded before it is compared, what is looked for in what is
//! typed, what of a page is searched and which of its lines answers best.
//! src/lib/searchText.ts is the same for page names and what is marked;
//! test/contract/search-text.json holds the rules for both. Change them there
//! first.

use crate::fsops::hash_bytes;
use crate::page_facts::{self, Holds, OpenTask, Thing};
use icu_normalizer::DecomposingNormalizerBorrowed;
use icu_properties::props::GeneralCategory;
use icu_properties::{CodePointMapData, CodePointMapDataBorrowed};
use memchr::memmem::Finder;
use std::iter;
use std::ops::Range;

/// Folds texts: letter case, accents, є/е, ґ/г, the apostrophe's form and
/// invisible characters don't count, every space is one kind; line breaks stay.
pub struct Folder {
    decompose: DecomposingNormalizerBorrowed<'static>,
    category: CodePointMapDataBorrowed<'static, GeneralCategory>,
}

impl Folder {
    pub fn new() -> Self {
        Self {
            decompose: DecomposingNormalizerBorrowed::new_nfd(),
            category: CodePointMapData::<GeneralCategory>::new(),
        }
    }

    pub fn fold(&self, text: &str) -> String {
        let mut out = String::with_capacity(text.len());
        self.fold_into(text, &mut out);
        out
    }

    pub fn fold_into(&self, text: &str, out: &mut String) {
        for c in text.chars() {
            self.push(c, out);
        }
    }

    /// `line` folded, and where in `line` each byte of it comes from.
    fn fold_with_map(&self, line: &str) -> (String, Vec<usize>) {
        let mut out = String::with_capacity(line.len());
        let mut at = Vec::with_capacity(line.len() + 1);
        for (from, c) in line.char_indices() {
            self.push(c, &mut out);
            at.resize(out.len(), from);
        }
        at.push(line.len());
        (out, at)
    }

    fn push(&self, c: char, out: &mut String) {
        match c {
            // Nearly all of a page: no table needed.
            '\n' | ' '..='@' | '['..='_' | 'a'..='~' => out.push(c),
            'A'..='Z' => out.push(c.to_ascii_lowercase()),
            'є' | 'Є' => out.push('е'),
            'ґ' | 'Ґ' => out.push('г'),
            'й' | 'Й' => out.push('и'),
            'ї' | 'Ї' => out.push('і'),
            'а'..='я' | 'і' => out.push(c),
            'А'..='Я' | 'І' => out.extend(c.to_lowercase()),
            _ => self
                .decompose
                .normalize_iter(iter::once(c))
                .for_each(|part| self.push_part(part, out)),
        }
    }

    /// One character of a decomposed text.
    fn push_part(&self, c: char, out: &mut String) {
        match c {
            '\u{ad}' | '\u{200b}' | '\u{2060}' | '\u{feff}' => {}
            '’' | '‘' | 'ʼ' | '`' | '´' | '′' => out.push('\''),
            _ if c.is_whitespace() => out.push(' '),
            _ if matches!(
                self.category.get(c),
                GeneralCategory::NonspacingMark | GeneralCategory::SpacingMark | GeneralCategory::EnclosingMark
            ) => {}
            _ => out.extend(c.to_lowercase().map(|c| match c {
                'є' => 'е',
                'ґ' => 'г',
                'ς' => 'σ',
                c => c,
            })),
        }
    }

    /// What is looked for, from what is typed: its words, each once, signs that
    /// aren't ASCII (`🎉`, `→`) and phrases in quotes; all of it when it holds no
    /// word at all.
    pub fn words(&self, query: &str) -> Vec<Word> {
        let folded = self.fold(query);
        let mut found: Vec<Word> = Vec::new();
        let mut add = |text: &str, kind: Kind| {
            let phrase = matches!(kind, Kind::Phrase(_));
            if !found.iter().any(|word| word.text == text && matches!(word.kind, Kind::Phrase(_)) == phrase) {
                found.push(Word::new(text, kind));
            }
        };
        let mut rest = folded.trim_start();
        while let Some(first) = rest.chars().next() {
            if let Some((_, closes)) = QUOTES.iter().find(|(opens, _)| *opens == first) {
                let inside = &rest[first.len_utf8()..];
                let end = inside.find(*closes);
                let text = inside[..end.unwrap_or(inside.len())].split_whitespace().collect::<Vec<_>>().join(" ");
                match Phrase::new(&text, end.is_none()) {
                    Some(phrase) => add(&text, Kind::Phrase(phrase)),
                    None if !text.is_empty() => add(&text, Kind::Sign),
                    None => {}
                }
                rest = end.map_or("", |end| inside[end..].split_at(inside[end..].chars().next().map_or(0, char::len_utf8)).1);
            } else {
                let (piece, after) = rest.split_at(rest.find(char::is_whitespace).unwrap_or(rest.len()));
                let words = words_in(piece);
                if words.is_empty() && !piece.is_ascii() {
                    add(piece, Kind::Sign);
                }
                for word in words {
                    add(&piece[word], Kind::Start);
                }
                rest = after;
            }
            rest = rest.trim_start();
        }
        let whole = folded.trim();
        if found.is_empty() && !whole.is_empty() {
            found.push(Word::new(whole, Kind::Sign));
        }
        found
    }

    /// A page as it is searched. `name`: its file name without `.md`.
    pub fn searchable(&self, name: &str, file: &str) -> Searchable {
        let (kept, settings) = self.kept(name, file);
        let holds = page_facts::holds(file);
        // (Most pages have none.)
        let tasks = holds.line(Thing::OpenTasks).map_or_else(Vec::new, |_| page_facts::open_tasks(file));
        Searchable {
            text: self.fold(&kept).into_boxed_str(),
            settings,
            holds,
            hash: (!tasks.is_empty()).then(|| hash_bytes(file.as_bytes()).into_boxed_str()),
            tasks: tasks.into_boxed_slice(),
            links: page_facts::link_names(self, file).into_boxed_str(),
        }
    }

    /// What of a file is searched, line for line, and how many of its lines are
    /// the page's settings (its frontmatter). Left out: the settings the app
    /// keeps for itself, a `title:` that says what the file name says, and, but
    /// in a code block, where links inside the notebook lead (the names of
    /// folders and pages, in every page that links there) and the markers of
    /// blocks.
    fn kept(&self, name: &str, file: &str) -> (String, usize) {
        let (lines, settings) = file_lines(file);
        let has_code = Finder::new("```").find(file.as_bytes()).is_some() || Finder::new("~~~").find(file.as_bytes()).is_some();
        let code = if has_code { page_facts::code_lines(&lines, settings) } else { Vec::new() };
        let mut text = String::with_capacity(file.len());
        let mut own = false;
        for (i, line) in lines.iter().enumerate() {
            if i > 0 {
                text.push('\n');
            }
            if i < settings {
                if i == 0 || i == settings - 1 {
                    continue;
                }
                if !line.is_empty() && !line.starts_with(|c: char| c.is_whitespace() || matches!(c, '#' | '-' | ']')) {
                    let (key, value) = line.split_once(':').unwrap_or((line, ""));
                    own = OWN_KEYS.contains(&key.trim()) || (key.trim() == "title" && self.says_the_name(value, name));
                }
                if own {
                    continue;
                }
            }
            // (Code is read as it is written: a link in it leads nowhere, and is words.)
            if code.get(i) == Some(&true) {
                text.push_str(line);
                continue;
            }
            match marker(line).filter(|_| i >= settings) {
                Some(marker) => {
                    text.push_str(&line[..marker.start]);
                    push_without_destinations(&line[marker.end..], &mut text);
                }
                None => push_without_destinations(line, &mut text),
            }
        }
        (text, settings)
    }

    fn says_the_name(&self, title: &str, name: &str) -> bool {
        let letters = |text: &str| self.fold(text).chars().filter(|&c| is_letter(c)).collect::<String>();
        let title = letters(title);
        title == letters(name) || title == letters(without_number(name))
    }

    /// Line `line` of `file` as the panel shows it, cut around what answers
    /// `words`, or None when it doesn't hold any of them (any more).
    pub fn shown_line(&self, name: &str, file: &str, line: usize, words: &[Word]) -> Option<ShownLine> {
        let (kept, settings) = self.kept(name, file);
        let whole = kept.split('\n').nth(line)?;
        let (folded, at) = self.fold_with_map(whole);
        let first = words.iter().filter_map(|word| word.find(&folded, 0)).map(|found| found.start).min()?;
        Some(ShownLine {
            found: words.iter().any(Word::is_loose).then(|| found_on(&folded, words)),
            ..cut(whole, at[first], line < settings)
        })
    }

    /// Line `line` of `file` as the panel shows it for what it is, not for words
    /// in it (a task, a table); None when it isn't there any more.
    pub fn whole_line(&self, name: &str, file: &str, line: usize) -> Option<ShownLine> {
        let (kept, settings) = self.kept(name, file);
        kept.split('\n').nth(line).map(|whole| cut(whole, 0, line < settings))
    }
}

/// `line` cut around what is at `at`.
fn cut(line: &str, at: usize, settings: bool) -> ShownLine {
    let start = back(line, at, SHOWN_BEFORE);
    let end = forward(line, at, SHOWN_AFTER);
    ShownLine {
        text: line[start..end].trim().to_owned(),
        cut_start: !line[..start].trim().is_empty(),
        cut_end: !line[end..].trim().is_empty(),
        settings,
        found: None,
    }
}

/// What closes a quote, by what opens it.
const QUOTES: [(char, &[char]); 4] = [('"', &['"']), ('«', &['»']), ('“', &['”']), ('„', &['“', '”'])];

/// How many characters of a line are shown before the first word found in it,
/// and from it on: a paragraph is one line, however long.
const SHOWN_BEFORE: usize = 100;
const SHOWN_AFTER: usize = 300;

/// `at` moved back by up to `chars` characters, to where a word starts.
fn back(line: &str, at: usize, chars: usize) -> usize {
    match line[..at].char_indices().rev().nth(chars) {
        None => 0,
        Some((before, c)) => {
            let from = before + c.len_utf8();
            line[from..at].find(char::is_whitespace).map_or(from, |space| from + space)
        }
    }
}

/// `at` moved on by up to `chars` characters, to where a word ends.
fn forward(line: &str, at: usize, chars: usize) -> usize {
    match line[at..].char_indices().nth(chars) {
        None => line.len(),
        Some((to, _)) => line[at..at + to].rfind(char::is_whitespace).map_or(at + to, |space| at + space),
    }
}

/// The settings the app keeps for itself (FORMAT "Frontmatter keys"): names of
/// other pages, paths and looks, not what the page says.
const OWN_KEYS: [&str; 7] = ["order", "cover", "cover-y", "icon", "width", "view", "group-by"];

/// A file's lines, whatever ends them.
fn lines(file: &str) -> Vec<&str> {
    let mut rest = file.strip_prefix('\u{feff}').unwrap_or(file);
    let mut lines = Vec::new();
    while let Some(end) = memchr::memchr2(b'\n', b'\r', rest.as_bytes()) {
        lines.push(&rest[..end]);
        rest = &rest[end..];
        rest = rest.strip_prefix("\r\n").unwrap_or(&rest[1..]);
    }
    lines.push(rest);
    lines
}

/// A file's lines, and how many of them are the page's settings (its
/// frontmatter).
pub fn file_lines(file: &str) -> (Vec<&str>, usize) {
    let lines = lines(file);
    let settings = if is_fence(lines[0]) {
        lines.iter().skip(1).position(|line| is_fence(line)).map_or(0, |end| end + 2)
    } else {
        0
    };
    (lines, settings)
}

fn is_fence(line: &str) -> bool {
    line.strip_prefix("---").is_some_and(|rest| rest.bytes().all(|b| matches!(b, b' ' | b'\t')))
}

/// `Name (2)` without its number (FORMAT "File names").
fn without_number(name: &str) -> &str {
    name.strip_suffix(')')
        .and_then(|name| name.rsplit_once(" ("))
        .filter(|(_, n)| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
        .map_or(name, |(name, _)| name)
}

/// Where in `line` the marker of a callout block or an Obsidian callout is
/// (`[!card|blue]+` at the start of a quoted line): the page shows a box in its
/// place, so neither its type nor its colour is a word of the page.
fn marker(line: &str) -> Option<std::ops::Range<usize>> {
    let start = line.find(|c| !matches!(c, ' ' | '\t' | '>' | '*' | '+' | '-' | '0'..='9' | '.' | ')'))?;
    let inner = line[start..].strip_prefix("[!")?;
    if !line[..start].trim_end_matches([' ', '\t']).ends_with('>') {
        return None;
    }
    let close = inner.find(']').filter(|&at| at > 0)?;
    let after = &inner[close + 1..];
    let rest = after.strip_prefix(['+', '-']).unwrap_or(after);
    (rest.is_empty() || rest.starts_with(char::is_whitespace)).then(|| start..line.len() - rest.len())
}

/// `line` without where its links inside the notebook lead.
fn push_without_destinations(mut line: &str, out: &mut String) {
    while let Some(open) = line.find("](") {
        let after = &line[open + 2..];
        let (destination, end) = match after.strip_prefix('<').and_then(|rest| rest.split_once('>')) {
            Some((angled, _)) => (angled, angled.len() + 2),
            None => {
                let end = after.find(|c: char| c.is_whitespace() || matches!(c, '(' | ')' | '<' | '>')).unwrap_or(after.len());
                (&after[..end], end)
            }
        };
        out.push_str(&line[..open + 2]);
        line = if leads_inside(destination) { &after[end..] } else { after };
    }
    out.push_str(line);
}

fn leads_inside(destination: &str) -> bool {
    if destination.starts_with("./") || destination.starts_with("../") {
        return true;
    }
    let lower = destination.to_ascii_lowercase();
    !lower.contains("://") && !lower.starts_with("mailto:") && (lower.ends_with(".md") || lower.contains(".md#"))
}

/// A page's text as it is searched, folded, with the file's own lines.
pub struct Searchable {
    text: Box<str>,
    /// How many of its lines are the page's settings.
    settings: usize,
    /// What a condition may ask of it.
    pub holds: Holds,
    /// Its tasks that are still to be done.
    pub tasks: Box<[OpenTask]>,
    /// The file's hash (fsops::hash_bytes), when there are any: a tick is only of the
    /// very text its task was read from.
    pub hash: Option<Box<str>>,
    /// The names it may link to (page_facts::link_names).
    pub links: Box<str>,
}

/// One thing looked for.
#[derive(Clone)]
pub struct Word {
    text: String,
    kind: Kind,
    finder: Finder<'static>,
}

#[derive(Clone)]
enum Kind {
    /// A word, found by its beginning.
    Start,
    /// A sign, found anywhere.
    Sign,
    /// What was in quotes.
    Phrase(Phrase),
    /// A word without its ending: one that begins with it, with a short one.
    Form,
    /// A word no page has at a word's beginning: anywhere in one, …
    Middle,
    /// … or a word that begins with it but for one slip of a letter.
    Slip(Slip),
}

/// Another way a word may be looked for: with an ending, or, when no page has
/// it at a word's beginning, anywhere in one or with a slip of a letter.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Loose {
    Form,
    Middle,
    Slip,
}

#[derive(Clone)]
struct Phrase {
    words: Vec<String>,
    /// The signs before the first word, between two, and after the last.
    gaps: Vec<String>,
    /// Its quote isn't closed yet: the last word may go on.
    open: bool,
}

impl Phrase {
    fn new(text: &str, open: bool) -> Option<Self> {
        let words = words_in(text);
        let (first, last) = (words.first()?.start, words.last()?.end);
        let between = words.windows(2).map(|pair| text[pair[0].end..pair[1].start].to_owned());
        let gaps = std::iter::once(text[..first].trim().to_owned()).chain(between).chain([text[last..].trim().to_owned()]).collect();
        Some(Self {
            words: words.into_iter().map(|word| text[word].to_owned()).collect(),
            gaps,
            open,
        })
    }

    /// Where it is in `text` when its first word is at `at`.
    fn at(&self, text: &str, at: usize) -> Option<Range<usize>> {
        let mut start = at;
        // The nearest signs before it, from the last one back.
        for sign in self.gaps[0].chars().rev() {
            loop {
                let before = text[..start].chars().next_back().filter(|&c| c != '\n' && !is_letter(c))?;
                start -= before.len_utf8();
                if before == sign {
                    break;
                }
            }
        }
        let mut end = at;
        for (i, word) in self.words.iter().enumerate() {
            if i > 0 {
                let next = gap_end(text, end);
                signs_in(&self.gaps[i], &text[end..next])?;
                end = next;
            }
            if !text[end..].starts_with(word.as_str()) {
                return None;
            }
            end += word.len();
            if goes_on(&text[end..]) && !(self.open && i == self.words.len() - 1) {
                return None;
            }
        }
        let after = signs_in(self.gaps.last()?, &text[end..gap_end(text, end)])?;
        Some(start..end + after)
    }
}

/// Where `signs` end in `gap`, each after the one before it.
fn signs_in(signs: &str, gap: &str) -> Option<usize> {
    signs.chars().try_fold(0, |at, sign| Some(at + gap[at..].find(sign)? + sign.len_utf8()))
}

/// Where the signs from `at` on end: at a word, or with the line.
fn gap_end(text: &str, at: usize) -> usize {
    text[at..].find(|c| c == '\n' || is_letter(c)).map_or(text.len(), |next| at + next)
}

/// The words of a folded text.
fn words_in(text: &str) -> Vec<Range<usize>> {
    WordsOf { text, from: 0 }.collect()
}

struct WordsOf<'a> {
    text: &'a str,
    from: usize,
}

impl Iterator for WordsOf<'_> {
    type Item = Range<usize>;

    fn next(&mut self) -> Option<Range<usize>> {
        let start = self.from + self.text[self.from..].find(is_letter)?;
        self.from = word_end(self.text, start);
        Some(start..self.from)
    }
}

/// Where the word that `at` is in starts.
fn word_start(text: &str, mut at: usize) -> usize {
    loop {
        let mut before = text[..at].chars().rev();
        match before.next() {
            Some(c) if is_letter(c) => at -= c.len_utf8(),
            Some('\'') if text[at..].starts_with(is_letter) && before.next().is_some_and(is_letter) => at -= 1,
            _ => return at,
        }
    }
}

/// Whether `typed` is a beginning of `word` but for one slip: another letter,
/// one too many, one left out, or two swapped.
fn slipped(typed: &[char], word: &[char]) -> bool {
    let at = typed.iter().zip(word).take_while(|(a, b)| a == b).count();
    let starts = |from: usize, rest: usize| word.get(from..).unwrap_or(&[]).starts_with(typed.get(rest..).unwrap_or(&[]));
    starts(at + 1, at + 1)
        || starts(at, at + 1)
        || starts(at + 1, at)
        || (at + 1 < typed.len() && at + 1 < word.len() && typed[at] == word[at + 1] && typed[at + 1] == word[at] && starts(at + 2, at + 2))
}

/// A shorter word begins too many others with a letter changed.
const SLIP_FROM: usize = 4;
/// How much longer than what is asked a word may be to be a form of it, or to
/// have a slip in it.
const ENDING: usize = 3;

/// A word looked for with a slip of a letter.
#[derive(Clone)]
struct Slip {
    typed: Vec<char>,
    /// A slip is in one half of the word, so the other is there as typed: the
    /// first, and the second, …
    halves: [Finder<'static>; 2],
    /// … unless the letters where they meet are swapped.
    swapped: Finder<'static>,
}

impl Slip {
    fn new(typed: Vec<char>) -> Self {
        let half = typed.len() / 2;
        let finder = |letters: &[char]| Finder::new(&letters.iter().collect::<String>()).into_owned();
        let mut swapped = typed.clone();
        swapped.swap(half - 1, half);
        Self {
            halves: [finder(&typed[..half]), finder(&typed[half..])],
            swapped: finder(&swapped),
            typed,
        }
    }

    /// Where the next word from `from` on is that has the slip. Every page may
    /// be asked, so only the words that have one of the halves are looked at,
    /// and only as much of the text as it takes: a stretch, then twice that.
    fn find(&self, text: &str, mut from: usize) -> Option<Range<usize>> {
        let bytes = text.as_bytes();
        let mut stretch = 256;
        while from < bytes.len() {
            let end = bytes.len().min(from + stretch);
            #[cfg(test)]
            work::add(end - from);
            // What begins in the stretch may end after it.
            let next = |finder: &Finder, letters_before: usize| {
                let to = bytes.len().min(end + finder.needle().len() - 1);
                finder.find_iter(&bytes[from..to]).find_map(|at| self.word_at(text, from + at, letters_before))
            };
            let half = self.typed.len() / 2;
            let found = [next(&self.halves[0], 0), next(&self.halves[1], half + 1), next(&self.swapped, 0)];
            if let Some(word) = found.into_iter().flatten().min_by_key(|word| word.start) {
                return Some(word);
            }
            (from, stretch) = (end, 2 * stretch);
        }
        None
    }

    /// The word that has the slip and begins at most `before` letters before
    /// `at`. Of a run of letters no more is looked at than a word may have.
    fn word_at(&self, text: &str, at: usize, before: usize) -> Option<Range<usize>> {
        let start = word_start_within(text, at, before)?;
        let most = self.typed.len() + ENDING;
        let mut word = Vec::with_capacity(most);
        let mut end = start;
        while goes_on(&text[end..]) {
            if word.len() == most {
                return None;
            }
            let letter = text[end..].chars().next()?;
            #[cfg(test)]
            work::add(1);
            word.push(letter);
            end += letter.len_utf8();
        }
        slipped(&self.typed, &word).then_some(start..end)
    }
}

/// How much of the text looking for slips went through, counted for a test:
/// times depend on what else the Mac is doing.
#[cfg(test)]
pub mod work {
    use std::cell::Cell;

    thread_local!(static DONE: Cell<usize> = const { Cell::new(0) });

    pub fn add(n: usize) {
        DONE.with(|done| done.set(done.get() + n));
    }

    /// What was counted since it was last taken.
    pub fn take() -> usize {
        DONE.with(Cell::take)
    }
}

/// `word_start`, when that is at most `most` letters away.
fn word_start_within(text: &str, mut at: usize, most: usize) -> Option<usize> {
    for left in (0..=most).rev() {
        let mut before = text[..at].chars().rev();
        match before.next() {
            Some(c) if is_letter(c) && left > 0 => at -= c.len_utf8(),
            Some('\'') if text[at..].starts_with(is_letter) && before.next().is_some_and(is_letter) => {
                if left == 0 {
                    return None;
                }
                at -= 1;
            }
            Some(c) if is_letter(c) => return None,
            _ => return Some(at),
        }
    }
    None
}

impl Word {
    fn new(text: &str, kind: Kind) -> Self {
        let first = match &kind {
            Kind::Phrase(phrase) => phrase.words[0].as_str(),
            _ => text,
        };
        Self {
            finder: Finder::new(first).into_owned(),
            text: text.to_owned(),
            kind,
        }
    }

    /// It, looked for more loosely, or None when it can't be.
    pub fn loosened(&self, loose: Loose) -> Option<Self> {
        if !matches!(self.kind, Kind::Start) {
            return None;
        }
        let letters: Vec<char> = self.text.chars().collect();
        let kind = match loose {
            Loose::Form => Kind::Form,
            Loose::Middle if letters.len() >= 2 => Kind::Middle,
            Loose::Slip if letters.len() >= SLIP_FROM && !letters.iter().any(|c| c.is_numeric()) => Kind::Slip(Slip::new(letters)),
            _ => return None,
        };
        Some(Self { kind, ..self.clone() })
    }

    fn is_loose(&self) -> bool {
        matches!(self.kind, Kind::Form | Kind::Middle | Kind::Slip(_))
    }

    /// Where it is next in `text` (folded) from `from` on. Found loosely, it is
    /// the whole word it is in.
    fn find(&self, text: &str, from: usize) -> Option<Range<usize>> {
        if let Kind::Slip(slip) = &self.kind {
            return slip.find(text, from);
        }
        let length = self.finder.needle().len();
        let starts = |at: usize| !text[..at].chars().next_back().is_some_and(is_letter);
        self.finder.find_iter(text.as_bytes().get(from..)?).map(|at| from + at).find_map(|at| match &self.kind {
            Kind::Sign => Some(at..at + length),
            Kind::Middle => Some(word_start(text, at)..word_end(text, at + length)),
            Kind::Phrase(phrase) if starts(at) => phrase.at(text, at),
            Kind::Start if starts(at) => Some(at..at + length),
            Kind::Form if starts(at) => {
                let end = word_end(text, at + length);
                (text[at + length..end].chars().count() <= ENDING).then_some(at..end)
            }
            _ => None,
        })
    }

    pub fn is_in(&self, page: &Searchable) -> bool {
        self.find(&page.text, 0).is_some()
    }
}

/// What `words` found on a folded line, as a query for marking it: a word that
/// was found loosely is the one that is there.
fn found_on(line: &str, words: &[Word]) -> String {
    let said = words.iter().filter_map(|word| match word.kind {
        Kind::Phrase(_) => Some(format!("\"{}\"", word.text)),
        Kind::Start | Kind::Sign => Some(word.text.clone()),
        Kind::Form | Kind::Middle | Kind::Slip(_) => word.find(line, 0).map(|found| line[found].to_owned()),
    });
    said.collect::<Vec<_>>().join(" ")
}

fn is_letter(c: char) -> bool {
    c.is_alphanumeric()
}

/// Whether a word goes on at the start of `rest`: a letter, or an apostrophe
/// with a letter after it.
fn goes_on(rest: &str) -> bool {
    rest.strip_prefix('\'').unwrap_or(rest).starts_with(is_letter)
}

/// Where the word that goes on at `at` ends.
fn word_end(text: &str, mut at: usize) -> usize {
    while goes_on(&text[at..]) {
        at += text[at..].chars().next().map_or(0, char::len_utf8);
    }
    at
}

/// Which line of a page answers a query, and how well.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Best {
    pub line: usize,
    /// 4: the words follow each other, each whole; 3: they follow each other;
    /// 2: all on the line; 1: all on the page, the most of them on the line.
    pub rank: u8,
}

/// A line's rank and how many of the words it has.
fn rank_line(line: &str, words: &[Word]) -> (u8, usize) {
    let has = words.iter().filter(|word| word.find(line, 0).is_some()).count();
    if has < words.len() {
        return (u8::from(has > 0), has);
    }
    if words.iter().any(|word| !matches!(word.kind, Kind::Start)) {
        let rank = match &words[0].kind {
            _ if words.len() > 1 => 2,
            Kind::Slip(slip) if !nearly_whole(line, &words[0], slip.typed.len()) => 3,
            _ => 4,
        };
        return (rank, has);
    }
    let mut rank = 2;
    let mut from = 0;
    while let Some(Range { start, .. }) = words[0].find(line, from) {
        match follow(line, start, words) {
            Some(true) => return (4, has),
            Some(false) => rank = 3,
            None => {}
        }
        from = start + words[0].text.len();
    }
    (rank, has)
}

/// Whether a word on the line that has the slip is as long as it, but for a
/// letter.
fn nearly_whole(line: &str, word: &Word, typed: usize) -> bool {
    let mut from = 0;
    while let Some(found) = word.find(line, from) {
        if line[found.clone()].chars().count().abs_diff(typed) <= 1 {
            return true;
        }
        from = found.end;
    }
    false
}

/// Whether the words follow each other from `at` on, only other signs between
/// them, and if so whether each is a whole word.
fn follow(line: &str, mut at: usize, words: &[Word]) -> Option<bool> {
    let mut whole = true;
    for (i, word) in words.iter().enumerate() {
        if i > 0 {
            at += line[at..].find(is_letter)?;
        }
        if !line[at..].starts_with(word.text.as_str()) {
            return None;
        }
        at += word.text.len();
        let end = word_end(line, at);
        whole &= end == at;
        at = end;
    }
    Some(whole)
}

impl Searchable {
    /// The bytes it takes.
    #[cfg(test)]
    pub fn len(&self) -> usize {
        self.text.len()
    }

    /// The line that answers `words` best, or None when the page doesn't have
    /// them all. Of equal lines, one in the text before one in the settings,
    /// then the first.
    pub fn best_line(&self, words: &[Word]) -> Option<Best> {
        let text = &*self.text;
        if words.is_empty() || words.iter().any(|word| word.find(text, 0).is_none()) {
            return None;
        }
        // Lines with all of the words have the first one; without any such
        // line, the one with the most of them can have any of them.
        let mut best: Option<Candidate> = None;
        for word in words {
            self.look_at_lines_with(word, words, &mut best);
            if best.as_ref().is_some_and(|best| best.rank > 1) {
                break;
            }
        }
        best.map(|best| Best {
            line: line_at(text, best.start),
            rank: best.rank,
        })
    }

    fn look_at_lines_with(&self, word: &Word, words: &[Word], best: &mut Option<Candidate>) {
        let text = &*self.text;
        let body = self.body_start();
        let mut from = 0;
        while let Some(Range { start: at, .. }) = word.find(text, from) {
            let start = text[..at].rfind('\n').map_or(0, |lf| lf + 1);
            let end = text[at..].find('\n').map_or(text.len(), |lf| at + lf);
            let (rank, has) = rank_line(&text[start..end], words);
            let line = Candidate {
                rank,
                has,
                in_body: start >= body,
                start,
            };
            if best.as_ref().is_none_or(|best| line.beats(best)) {
                *best = Some(line);
            }
            if rank == 4 && start >= body {
                return;
            }
            from = end;
        }
    }

    /// Where the text after the page's settings starts.
    fn body_start(&self) -> usize {
        match self.settings {
            0 => 0,
            n => self.text.match_indices('\n').nth(n - 1).map_or(self.text.len(), |(lf, _)| lf + 1),
        }
    }
}

struct Candidate {
    rank: u8,
    has: usize,
    in_body: bool,
    start: usize,
}

impl Candidate {
    fn beats(&self, other: &Candidate) -> bool {
        let score = |c: &Candidate| (c.rank, c.has, c.in_body);
        score(self) > score(other) || (score(self) == score(other) && self.start < other.start)
    }
}

fn line_at(text: &str, at: usize) -> usize {
    memchr::memchr_iter(b'\n', &text.as_bytes()[..at]).count()
}

/// A line of a page as the panel shows it.
#[derive(Debug, PartialEq, Eq)]
pub struct ShownLine {
    pub text: String,
    /// The line has more before, or after, what is shown of it.
    pub cut_start: bool,
    pub cut_end: bool,
    /// It is one of the page's settings.
    pub settings: bool,
    /// What was found on it, when a word was found loosely (`found_on`).
    pub found: Option<String>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    fn table() -> Value {
        serde_json::from_str(include_str!("../../test/contract/search-text.json")).unwrap()
    }

    fn rows<'a>(table: &'a Value, key: &str) -> &'a Vec<Value> {
        let rows = table[key].as_array().unwrap();
        assert!(rows.len() > 10, "{key} has its cases");
        rows
    }

    #[test]
    fn folds_as_the_table_says() {
        let (table, folder) = (table(), Folder::new());
        for row in rows(&table, "fold") {
            let (text, folded) = (row[0].as_str().unwrap(), row[1].as_str().unwrap());
            assert_eq!(folder.fold(text), folded, "{text:?}");
            assert_eq!(folder.fold_with_map(text).0, folded, "{text:?}, with its map");
            assert_eq!(folder.fold(folded), folded, "{text:?}, folded twice");
        }
    }

    /// `push` answers for the usual characters without decomposing them.
    #[test]
    fn the_quick_way_folds_as_the_full_one() {
        let folder = Folder::new();
        for c in ('\u{0}'..='\u{52f}').filter(|&c| c != '\n') {
            let mut full = String::new();
            folder.decompose.normalize_iter(iter::once(c)).for_each(|part| folder.push_part(part, &mut full));
            assert_eq!(folder.fold(&c.to_string()), full, "{c:?}");
        }
    }

    #[test]
    fn finds_words_as_the_table_says() {
        let (table, folder) = (table(), Folder::new());
        for row in rows(&table, "words") {
            let words: Vec<Value> = folder
                .words(row["query"].as_str().unwrap())
                .iter()
                .map(|w| match &w.kind {
                    Kind::Sign => serde_json::json!({ "sign": w.text }),
                    Kind::Phrase(phrase) if phrase.open => serde_json::json!({ "phrase": w.text, "open": true }),
                    Kind::Phrase(_) => serde_json::json!({ "phrase": w.text }),
                    _ => w.text.clone().into(),
                })
                .collect();
            assert_eq!(&Value::Array(words), &row["words"], "{}", row["query"]);
        }
    }

    #[test]
    fn searches_what_the_table_says() {
        let (table, folder) = (table(), Folder::new());
        for row in rows(&table, "searchable") {
            let (name, file) = (row[0].as_str().unwrap(), row[1].as_str().unwrap());
            assert_eq!(folder.kept(name, file).0, row[2].as_str().unwrap(), "{file:?}");
        }
    }

    #[test]
    fn finds_words_loosely_as_the_table_says() {
        let (table, folder) = (table(), Folder::new());
        for row in rows(&table, "loose") {
            let page = folder.searchable("Page", row[1].as_str().unwrap());
            let loose = match row[2].as_str().unwrap() {
                "form" => Loose::Form,
                "middle" => Loose::Middle,
                _ => Loose::Slip,
            };
            let words: Option<Vec<Word>> = folder
                .words(row[0].as_str().unwrap())
                .into_iter()
                .map(|word| if loose != Loose::Form && word.is_in(&page) { Some(word) } else { word.loosened(loose) })
                .collect();
            let best = words.as_ref().and_then(|words| page.best_line(words));
            let Some(best) = best else {
                assert!(row[3].is_null(), "{row}");
                continue;
            };
            assert_eq!(serde_json::json!([best.line, best.rank]), serde_json::json!([row[3], row[4]]), "{row}");
            let line = page.text.split('\n').nth(best.line).unwrap();
            assert_eq!(found_on(line, &words.unwrap()), row[5].as_str().unwrap(), "{row}");
        }
    }

    /// The text is looked through in stretches: a word where two of them meet is
    /// found as any other.
    #[test]
    fn a_slip_is_found_wherever_it_is() {
        let folder = Folder::new();
        let word = folder.words("кошторис")[0].loosened(Loose::Slip).unwrap();
        for typo in ["кошторес", "кяшторис", "кошотрис"] {
            for before in 0..1_100 {
                let text = format!("{}{typo} ", ".".repeat(before));
                assert_eq!(word.find(&text, 0), Some(before..before + typo.len()), "{typo} after {before}");
            }
        }
    }

    #[test]
    fn picks_the_line_the_table_says() {
        let (table, folder) = (table(), Folder::new());
        for row in rows(&table, "lines") {
            let words = folder.words(row["query"].as_str().unwrap());
            let file = row["file"].as_str().unwrap();
            let best = folder.searchable("Page", file).best_line(&words);
            let found = best.map_or(Value::Null, |b| serde_json::json!([b.line, b.rank]));
            let expected = if row["line"].is_null() { Value::Null } else { serde_json::json!([row["line"], row["rank"]]) };
            assert_eq!(found, expected, "{} in {file:?}", row["query"]);
            if let Some(best) = best {
                let shown = folder.shown_line("Page", file, best.line, &words).unwrap();
                let bare = |text: &str| text.chars().filter(|c| !matches!(c, '[' | ']')).collect::<String>();
                assert_eq!(bare(&shown.text), bare(row["marked"].as_str().unwrap()), "{}", row["query"]);
            }
        }
    }
}
