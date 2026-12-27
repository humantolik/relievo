//! What of a page the search's conditions ask about ("with open tasks", "з
//! фото"), its open tasks, the heading a line stands under, and whether a page
//! may link to another. Read from the file line by line, not as Markdown: it is asked of
//! every page of the notebook, once each time it changes.
//!
//! src/lib/pageFacts.ts has the same rules for the tests and the headless app;
//! test/contract/search-text.json holds them for both ("holds", "tasks",
//! "headings", "links"). Change them there first.

use crate::search_text::{Folder, file_lines};
use percent_encoding::percent_decode_str;
use serde::{Deserialize, Serialize};

/// What a page may be asked for.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Thing {
    OpenTasks,
    Tasks,
    Pictures,
    Table,
}

impl Thing {
    pub const ALL: [Thing; 4] = [Thing::OpenTasks, Thing::Tasks, Thing::Pictures, Thing::Table];
}

/// The first line of a page that shows it has each thing, by `Thing`.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct Holds([Option<u32>; 4]);

impl Holds {
    pub fn line(&self, thing: Thing) -> Option<usize> {
        self.0[thing as usize].map(|line| line as usize)
    }

    fn see(&mut self, thing: Thing, line: usize) {
        self.0[thing as usize].get_or_insert(u32::try_from(line).unwrap_or(u32::MAX));
    }

    fn see_task(&mut self, mark: char, line: usize) {
        self.see(Thing::Tasks, line);
        if is_open(mark) {
            self.see(Thing::OpenTasks, line);
        }
    }
}

/// Whether a task with this in its box is still to be done.
fn is_open(mark: char) -> bool {
    matches!(mark, ' ' | '/')
}

struct BodyLine<'a> {
    line: usize,
    /// How many `>` it starts with.
    depth: usize,
    /// The spaces after them, a tab as four.
    indent: usize,
    /// The rest of it.
    rest: &'a str,
    /// In a fenced code block, its fences included.
    code: bool,
}

const BLANK: [char; 2] = [' ', '\t'];

fn unquoted(line: &str) -> (usize, usize, &str) {
    let (mut depth, mut indent) = (0, 0);
    for (at, byte) in line.bytes().enumerate() {
        match byte {
            b' ' => indent += 1,
            b'\t' => indent += 4,
            b'>' => (depth, indent) = (depth + 1, 0),
            _ => return (depth, indent, &line[at..]),
        }
    }
    (depth, indent, "")
}

/// `rest` without the marker of the list item it starts, if it does.
fn without_marker(rest: &str) -> Option<&str> {
    let after = rest.strip_prefix(['-', '*', '+']).or_else(|| {
        let digits = rest.bytes().take_while(u8::is_ascii_digit).count();
        (1..=9).contains(&digits).then(|| rest[digits..].strip_prefix(['.', ')']))?
    })?;
    let text = after.trim_start_matches(BLANK);
    (text.len() < after.len()).then_some(text)
}

/// How many of the same `` ` `` or `~` `text` starts with, and which.
fn marks(text: &str) -> Option<(u8, usize)> {
    let first = *text.as_bytes().first()?;
    matches!(first, b'`' | b'~').then(|| (first, text.bytes().take_while(|&byte| byte == first).count()))
}

/// Calls `see` with each line of `lines` after the first `settings`, until it
/// answers false.
fn each_line<'a>(lines: &[&'a str], settings: usize, mut see: impl FnMut(BodyLine<'a>) -> bool) {
    let mut fence: Option<(u8, usize, usize)> = None;
    for (line, text) in lines.iter().enumerate().skip(settings) {
        let (depth, indent, rest) = unquoted(text);
        // A quote's end is the end of the code in it.
        fence = fence.filter(|&(.., in_depth)| depth >= in_depth);
        let mut code = fence.is_some();
        if let Some((mark, length, _)) = fence {
            if let Some((closes, n)) = marks(rest)
                && closes == mark
                && n >= length
                && rest[n..].trim_matches(BLANK).is_empty()
            {
                fence = None;
            }
        } else {
            let mut inside = rest;
            while let Some(text) = without_marker(inside) {
                inside = text;
            }
            if let Some((mark, n)) = marks(inside)
                && n >= 3
                && !(mark == b'`' && inside[n..].contains('`'))
            {
                fence = Some((mark, n, depth));
                code = true;
            }
        }
        if !see(BodyLine { line, depth, indent, rest, code }) {
            return;
        }
    }
}

/// Which of `lines` are in fenced code, its fences included.
pub fn code_lines(lines: &[&str], settings: usize) -> Vec<bool> {
    let mut code = vec![false; lines.len()];
    each_line(lines, settings, |at| {
        code[at.line] = at.code;
        true
    });
    code
}

/// The character in the box of the task `rest` is, and what is after it on its
/// line.
fn task(rest: &str) -> Option<(char, &str)> {
    let mut inside = without_marker(rest)?.strip_prefix('[')?.chars();
    let mark = inside.next()?;
    let after = inside.as_str().strip_prefix(']')?;
    let text = after.trim_start_matches(BLANK);
    (text.len() < after.len() || text.is_empty()).then_some((mark, text))
}

/// Reads the tasks from a page's lines, given to it in order. One in an HTML comment,
/// or in an example (code by its indent), is none. What is an example inside an item
/// isn't told apart: the window asks its Markdown reader before it writes to a task.
struct Tasks {
    /// A box with nothing after it on its line: the words may start on the next.
    waiting: Option<(usize, usize, char)>,
    /// By depth, whether a list is still open there: what is indented belongs to it.
    lists: Vec<bool>,
    /// An HTML comment that goes on: how deep, and how far in its lines must be.
    comment: Option<(usize, usize)>,
    after_blank: bool,
}

impl Default for Tasks {
    fn default() -> Self {
        Self { waiting: None, lists: Vec::new(), comment: None, after_blank: true }
    }
}

impl Tasks {
    /// The task whose words are on this line: the line of its box, the character
    /// in it, and the words.
    fn on<'a>(&mut self, at: &BodyLine<'a>) -> Option<(usize, char, &'a str)> {
        let above = self.waiting.take();
        let blank = at.rest.is_empty();
        let after_blank = std::mem::replace(&mut self.after_blank, blank);
        self.lists.truncate(at.depth + 1);
        // (The space after a `>` is the quote's.)
        let indent = if at.depth > 0 { at.indent.saturating_sub(1) } else { at.indent };
        self.comment = self.comment.filter(|&(depth, least)| at.depth >= depth && (blank || indent >= least));
        if self.comment.is_some() {
            if at.rest.contains("-->") {
                self.comment = None;
            }
            return None;
        }
        if blank {
            return None;
        }
        self.lists.resize(at.depth + 1, false);
        let list = &mut self.lists[at.depth];
        let in_list = *list;
        if indent >= 4 && !in_list {
            return None;
        }
        let mut inside = at.rest;
        while let Some(text) = without_marker(inside) {
            inside = text;
        }
        let is_item = inside.len() < at.rest.len() || is_empty_item(at.rest);
        if is_item {
            *list = true;
        } else if indent < 2 && (after_blank || heading(at.rest).is_some()) {
            *list = false;
        }
        if at.code {
            return None;
        }
        if inside.starts_with("<!--") {
            if !inside.contains("-->") {
                self.comment = Some((at.depth, if is_item || (in_list && indent >= 2) { 2 } else { 0 }));
            }
            return None;
        }
        if let Some((line, depth, mark)) = above
            && depth == at.depth
            && goes_on(at.rest)
        {
            return Some((line, mark, at.rest));
        }
        let (mark, words) = task(at.rest)?;
        if words.is_empty() {
            self.waiting = Some((at.line, at.depth, mark));
            return None;
        }
        Some((at.line, mark, words))
    }
}

/// Whether `rest` is a list item's marker and nothing else.
fn is_empty_item(rest: &str) -> bool {
    matches!(rest, "-" | "*" | "+") || without_marker(&format!("{rest} ")).is_some_and(str::is_empty)
}

/// Whether `rest` can be a paragraph's next line: no item, heading, rule or the
/// line under a heading.
fn goes_on(rest: &str) -> bool {
    let text = rest.trim_end_matches(BLANK);
    let marks = |of: &[char]| text.chars().all(|c| of.contains(&c));
    let is_rule = marks(&['-', '*', '_', ' ', '\t']) && text.chars().filter(|c| !BLANK.contains(c)).count() >= 3;
    // (An item may be empty.)
    let is_item = without_marker(rest).is_some() || is_empty_item(text);
    !(text.is_empty() || is_item || heading(rest).is_some() || is_rule || marks(&['=']) || marks(&['-']))
}

/// Where a web address in an image's place is a video or a post
/// (src/lib/embeds.ts).
const EMBEDS: [&str; 12] = [
    "youtube.com",
    "www.youtube.com",
    "m.youtube.com",
    "music.youtube.com",
    "youtube-nocookie.com",
    "www.youtube-nocookie.com",
    "youtu.be",
    "twitter.com",
    "www.twitter.com",
    "mobile.twitter.com",
    "x.com",
    "www.x.com",
];
const IMAGES: [&str; 13] = ["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "tif", "tiff", "heic", "heif", "avif", "ico"];

fn up_to<'a>(text: &'a str, ends: &[char]) -> &'a str {
    text.find(ends).map_or(text, |end| &text[..end])
}

fn is_image_file(lower: &str) -> bool {
    lower.rsplit_once('.').is_some_and(|(_, ending)| IMAGES.contains(&ending))
}

/// `text` without its code spans.
fn without_code(text: &str) -> String {
    let mut kept = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find('`') {
        kept.push_str(&rest[..at]);
        let run = rest[at..].bytes().take_while(|&byte| byte == b'`').count();
        let mut close = at + run;
        let end = loop {
            let Some(next) = rest[close..].find('`') else { break None };
            close += next;
            let length = rest[close..].bytes().take_while(|&byte| byte == b'`').count();
            if length == run {
                break Some(close + run);
            }
            close += length;
        };
        if end.is_none() {
            kept.push_str(&rest[at..at + run]);
        }
        rest = &rest[end.unwrap_or(at + run)..];
    }
    kept.push_str(rest);
    kept
}

/// Where a link leads whose `](` is just before `after`: in `<…>`, or up to a
/// space or the bracket that closes it.
fn destination(after: &str) -> &str {
    let after = after.trim_start();
    if let Some(end) = after.strip_prefix('<').and_then(|rest| rest.find('>')) {
        return &after[1..=end];
    }
    let (mut open, mut escaped) = (0, false);
    let end = after.find(|c: char| {
        if std::mem::take(&mut escaped) {
            return false;
        }
        match c {
            '\\' => escaped = true,
            '(' => open += 1,
            ')' if open == 0 => return true,
            ')' => open -= 1,
            c => return c.is_whitespace(),
        }
        false
    });
    end.map_or(after, |end| &after[..end])
}

/// `text` with its character references by number read (`&#1050;`, `&#x27;`).
fn numbered(text: &str) -> String {
    let mut read = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find("&#") {
        read.push_str(&rest[..at]);
        let inside = &rest[at + 2..];
        let (radix, digits) = inside.strip_prefix(['x', 'X']).map_or((10, inside), |hex| (16, hex));
        let length = digits.bytes().take_while(|&byte| char::from(byte).is_digit(radix)).count();
        let most = if radix == 16 { 6 } else { 7 };
        if (1..=most).contains(&length) && digits[length..].starts_with(';') {
            let code = u32::from_str_radix(&digits[..length], radix).unwrap_or(0);
            read.push(char::from_u32(code).filter(|&c| c != '\0').unwrap_or('\u{fffd}'));
            rest = &digits[length + 1..];
        } else {
            read.push_str("&#");
            rest = inside;
        }
    }
    read.push_str(rest);
    read
}

/// Whether a character reference by name is left (`&eacute;`).
fn has_reference(text: &str) -> bool {
    text.split('&').skip(1).any(|after| {
        let length = after.bytes().take_while(u8::is_ascii_alphanumeric).count();
        length > 0 && after[length..].starts_with(';')
    })
}

/// Whether a letter may be written as an escape (`\u0411`), as YAML has them.
fn has_letter_escape(text: &str) -> bool {
    ["\\x", "\\u", "\\U"].iter().any(|escape| text.contains(escape))
}

/// Among a page's `link_names`: one that can't be read here, which may be any.
const ANY_NAME: char = '\u{1}';

/// Whether a page may link to the page whose name is `name`, folded.
pub fn may_link_to(link_names: &str, name: &str) -> bool {
    link_names.contains(name) || link_names.contains(ANY_NAME)
}

/// What a link's text names, but for its %-escapes: without escapes and references.
fn unescaped(text: &str) -> String {
    let mut plain = String::with_capacity(text.len());
    let mut letters = text.chars().peekable();
    while let Some(c) = letters.next() {
        if c != '\\' || !letters.peek().is_some_and(char::is_ascii_punctuation) {
            plain.push(c);
        } else if let Some(escaped) = letters.next() {
            plain.push(escaped);
        }
    }
    let mut plain = numbered(&plain);
    for (reference, stands_for) in [("&quot;", "\""), ("&lt;", "<"), ("&gt;", ">"), ("&amp;", "&")] {
        if plain.contains(reference) {
            plain = plain.replace(reference, stands_for);
        }
    }
    plain
}

fn is_picture(destination: &str) -> bool {
    let lower = destination.to_ascii_lowercase();
    if lower.starts_with("data:image/") {
        return true;
    }
    if let Some(web) = lower.strip_prefix("https://").or_else(|| lower.strip_prefix("http://")) {
        return !EMBEDS.contains(&up_to(web, &['/', '?', '#']));
    }
    !lower.contains("://") && is_image_file(up_to(&lower, &['?', '#']))
}

fn has_picture(line: &str) -> bool {
    if !line.contains("![") && !line.contains('<') {
        return false;
    }
    let text = without_code(line);
    let mut from = 0;
    while let Some(found) = text[from..].find("![") {
        let at = from + found;
        from = at + 2;
        if text[..at].ends_with('\\') {
            continue;
        }
        let inside = &text[at + 2..];
        if let Some(target) = inside.strip_prefix('[') {
            if let Some(end) = target.find("]]")
                && is_image_file(&up_to(&target[..end], &['|', '#']).trim_matches(BLANK).to_ascii_lowercase())
            {
                return true;
            }
        } else if let Some(close) = inside.find(']')
            && let Some(after) = inside[close + 1..].strip_prefix('(')
            && is_picture(destination(after))
        {
            return true;
        }
    }
    let lower = text.to_ascii_lowercase();
    lower.find("<img ").is_some_and(|at| lower[at..].contains("src="))
}

/// `|---|:-:|`: the row under a table's first.
fn is_delimiter(rest: &str) -> bool {
    let row = rest.trim_end_matches(BLANK);
    if !row.contains('|') || !row.contains('-') {
        return false;
    }
    let cells = row.strip_prefix('|').unwrap_or(row);
    cells.strip_suffix('|').unwrap_or(cells).split('|').all(|cell| {
        let cell = cell.trim_matches(BLANK);
        let cell = cell.strip_prefix(':').unwrap_or(cell);
        let cell = cell.strip_suffix(':').unwrap_or(cell);
        !cell.is_empty() && cell.bytes().all(|byte| byte == b'-')
    })
}

/// What a page has, and the first line that shows it.
pub fn holds(file: &str) -> Holds {
    let (lines, settings) = file_lines(file);
    let mut found = Holds::default();
    let mut before: Option<(usize, usize, &str)> = None;
    let mut tasks = Tasks::default();
    each_line(&lines, settings, |at| {
        if let Some((line, mark, _)) = tasks.on(&at) {
            found.see_task(mark, line);
        }
        if at.code {
            before = None;
            return true;
        }
        if found.line(Thing::Pictures).is_none() && has_picture(at.rest) {
            found.see(Thing::Pictures, at.line);
        }
        if let Some((line, depth, rest)) = before
            && depth == at.depth
            && found.line(Thing::Table).is_none()
            && rest.contains('|')
            && is_delimiter(at.rest)
        {
            found.see(Thing::Table, line);
        }
        before = Some((at.line, at.depth, at.rest));
        true
    });
    found
}

/// A task that is still to be done.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct OpenTask {
    /// The line of the file its box is on.
    pub line: usize,
    /// Its words as they read on the page (`plain`).
    pub text: String,
    /// What is in its box: a space or `/`.
    pub mark: char,
}

/// The page's open tasks, in the order of the file. One without words isn't listed.
pub fn open_tasks(file: &str) -> Vec<OpenTask> {
    let (lines, settings) = file_lines(file);
    let mut tasks = Tasks::default();
    let mut found = Vec::new();
    each_line(&lines, settings, |at| {
        if let Some((line, mark, words)) = tasks.on(&at)
            && is_open(mark)
        {
            let text = plain(words);
            if !text.is_empty() {
                found.push(OpenTask { line, text, mark });
            }
        }
        true
    });
    found
}

/// No task's words are kept longer: a row shows fewer.
const MOST_LETTERS: usize = 300;

/// A line's words as they read on the page: links and wikilinks by their words, a
/// picture by its caption, without the signs of emphasis, code and escapes. The
/// rarer Markdown stays as it is written: links by reference, footnotes,
/// `<addresses>`, tags, character references.
fn plain(line: &str) -> String {
    let mut words = Vec::new();
    read_words(&line.chars().collect::<Vec<_>>(), 0, &mut words);
    let read = without_emphasis(&words);
    let text = read.split_whitespace().collect::<Vec<_>>().join(" ");
    text.char_indices().nth(MOST_LETTERS).map_or(text.as_str(), |(end, _)| &text[..end]).trim_end().to_owned()
}

/// A link in a link in a link… is read no deeper: what is further in stays as it is
/// written.
const DEEPEST_LINK: usize = 20;

/// Adds the characters `text` shows to `words`, each with whether it may be a sign
/// of emphasis. `depth`: how many links it is in.
fn read_words(text: &[char], depth: usize, words: &mut Vec<(char, bool)>) {
    let mut at = 0;
    while let Some(&c) = text.get(at) {
        let rest = &text[at..];
        if c == '\\' && rest.get(1).is_some_and(char::is_ascii_punctuation) {
            words.push((rest[1], false));
            at += 2;
        } else if c == '`' {
            let run = rest.iter().take_while(|&&c| c == '`').count();
            let code = code_end(&rest[run..], run);
            let shown = code.map_or(&rest[..run], |end| &rest[run..run + end]);
            words.extend(shown.iter().map(|&c| (c, false)));
            at += code.map_or(run, |end| run + end + run);
        } else if let Some((label, length)) = wikilink(rest) {
            words.extend(label.chars().map(|c| (c, false)));
            at += length;
        } else if depth < DEEPEST_LINK
            && let Some((inside, length)) = link(rest)
        {
            read_words(inside, depth + 1, words);
            at += length;
        } else {
            words.push((c, matches!(c, '*' | '_' | '~' | '=')));
            at += 1;
        }
    }
}

/// Where the code span ends that `run` of `` ` `` began just before `text`.
fn code_end(text: &[char], run: usize) -> Option<usize> {
    let mut at = 0;
    while at < text.len() {
        let length = text[at..].iter().take_while(|&&c| c == '`').count();
        if length == run {
            return Some(at);
        }
        at += length.max(1);
    }
    None
}

/// What the wikilink that `text` starts with is called on the page, and its length.
/// (editor/syntax/wikilinks.ts, `wikilinkParts`.)
fn wikilink(text: &[char]) -> Option<(String, usize)> {
    let embed = text.first() == Some(&'!');
    let from = usize::from(embed) + 2;
    if text.get(from - 2..from) != Some(&['[', '[']) {
        return None;
    }
    let end = from + text[from..].windows(2).position(|two| two == [']', ']']).filter(|&end| end > 0)?;
    let inside: String = text[from..end].iter().collect();
    let (link, called) = inside.split_once('|').unwrap_or((&inside, ""));
    let link = if inside.contains('|') { link.strip_suffix('\\').unwrap_or(link) } else { link };
    let path = link.split('#').filter(|part| !part.is_empty()).collect::<Vec<_>>().join(" > ");
    let label = if !embed && !called.is_empty() {
        called.to_owned()
    } else if path.is_empty() {
        inside.clone()
    } else {
        path
    };
    Some((label, end + 2))
}

/// The words of the link, or the caption of the picture, that `text` starts with,
/// and its length.
fn link(text: &[char]) -> Option<(&[char], usize)> {
    let picture = text.first() == Some(&'!');
    let from = usize::from(picture) + 1;
    if text.get(from - 1) != Some(&'[') {
        return None;
    }
    let (mut at, mut open) = (from, 0);
    loop {
        match text.get(at)? {
            '\\' => at += 1,
            '[' => open += 1,
            ']' if open == 0 => break,
            ']' => open -= 1,
            _ => {}
        }
        at += 1;
    }
    let words = &text[from..at];
    if text.get(at + 1) != Some(&'(') {
        return None;
    }
    let end = link_end(text, at + 2)?;
    Some((if picture { without_size(words) } else { words }, end + 1))
}

/// Where the bracket is that closes a link whose destination, and title, start at `at`.
fn link_end(text: &[char], at: usize) -> Option<usize> {
    let words_at = |from: usize| from + text[from.min(text.len())..].iter().take_while(|c| c.is_whitespace()).count();
    let mut at = words_at(at);
    if text.get(at) == Some(&'<') {
        at += text[at..].iter().position(|&c| c == '>')? + 1;
    } else {
        let mut open = 0;
        loop {
            match text.get(at)? {
                '\\' => at += 1,
                '(' => open += 1,
                ')' if open == 0 => break,
                ')' => open -= 1,
                c if c.is_whitespace() => break,
                _ => {}
            }
            at += 1;
        }
    }
    at = words_at(at);
    if let Some(&quote) = text.get(at).filter(|c| matches!(c, '"' | '\'')) {
        at += 1;
        while *text.get(at)? != quote {
            at += if text[at] == '\\' { 2 } else { 1 };
        }
        at = words_at(at + 1);
    }
    (text.get(at) == Some(&')')).then_some(at)
}

/// A picture's caption without the width in it (`|300`, `|300x200`).
fn without_size(caption: &[char]) -> &[char] {
    let Some(bar) = caption.iter().rposition(|&c| c == '|') else { return caption };
    let size: String = caption[bar + 1..].iter().collect();
    let is_number = |text: &str| !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_digit());
    let is_size = size.split_once('x').map_or(is_number(&size), |(width, height)| is_number(width) && is_number(height));
    if is_size { &caption[..bar] } else { caption }
}

/// `words` without the signs that are emphasis: a run after a space, or before one,
/// opens or closes nothing, `_` inside a word is a letter of it, and `~` and `=`
/// come in twos.
fn without_emphasis(words: &[(char, bool)]) -> String {
    let mut gone = vec![false; words.len()];
    // From where to where the signs are that wait for others to close them.
    let mut waiting: Vec<(usize, usize)> = Vec::new();
    let mut at = 0;
    while at < words.len() {
        let (sign, is_sign) = words[at];
        if !is_sign {
            at += 1;
            continue;
        }
        let end = at + words[at..].iter().take_while(|&&word| word == (sign, true)).count();
        let before = at.checked_sub(1).map(|i| words[i].0);
        let after = words.get(end).map(|&(c, _)| c);
        let is_text = |c: Option<char>| c.is_some_and(|c| !c.is_whitespace());
        let is_letter = |c: Option<char>| sign == '_' && c.is_some_and(char::is_alphanumeric);
        let fits = !matches!(sign, '~' | '=') || end - at == 2;
        if fits && is_text(before) && !is_letter(after) {
            while at < end
                && let Some(nth) = waiting.iter().rposition(|&(from, _)| words[from].0 == sign)
            {
                let (from, to) = waiting[nth];
                let both = (to - from).min(end - at);
                gone[to - both..to].fill(true);
                gone[at..at + both].fill(true);
                at += both;
                waiting.truncate(nth);
                if to - both > from {
                    waiting.push((from, to - both));
                }
            }
        }
        if at < end && fits && is_text(after) && !is_letter(before) {
            waiting.push((at, end));
        }
        at = end;
    }
    words.iter().zip(gone).filter(|(_, gone)| !gone).map(|(&(c, _), _)| c).collect()
}

/// The heading or block title line `line` stands under, as it is written.
pub fn heading_over(file: &str, line: usize) -> Option<String> {
    let (lines, settings) = file_lines(file);
    let mut over: Vec<(usize, &str)> = Vec::new();
    let mut found = None;
    each_line(&lines, settings, |at| {
        while over.last().is_some_and(|&(depth, _)| depth > at.depth) {
            over.pop();
        }
        let indented = at.indent > if at.depth > 0 { 4 } else { 3 };
        let heading = if at.code || indented { None } else { heading(at.rest) };
        if at.line == line {
            found = over.last().filter(|(_, text)| heading.is_none() && !text.is_empty()).map(|&(_, text)| text.to_owned());
            return false;
        }
        // (A block without a title, a column or a photo grid, is under what the page has above it.)
        let title = if at.code || at.depth == 0 { None } else { block_title(at.rest).filter(|title| !title.is_empty()) };
        if let Some(text) = heading.or(title) {
            while over.last().is_some_and(|&(depth, _)| depth >= at.depth) {
                over.pop();
            }
            over.push((at.depth, text));
        }
        true
    });
    found
}

fn heading(rest: &str) -> Option<&str> {
    let marks = rest.bytes().take_while(|&byte| byte == b'#').count();
    let after = &rest[marks..];
    if !(1..=6).contains(&marks) || !(after.is_empty() || after.starts_with(BLANK)) {
        return None;
    }
    let text = after.trim_matches(BLANK);
    let bare = text.trim_end_matches('#');
    Some(if bare.is_empty() {
        ""
    } else if bare.len() < text.len() && bare.ends_with(BLANK) {
        bare.trim_end_matches(BLANK)
    } else {
        text
    })
}

fn block_title(rest: &str) -> Option<&str> {
    let inside = rest.strip_prefix("[!")?;
    let close = inside.find(']').filter(|&at| at > 0)?;
    let after = &inside[close + 1..];
    let after = after.strip_prefix(['+', '-']).unwrap_or(after);
    (after.is_empty() || after.starts_with(char::is_whitespace)).then(|| after.trim_matches(BLANK))
}

/// What of a page names the pages it links to, folded, for `may_link_to`.
pub fn link_names(folder: &Folder, file: &str) -> String {
    let mut names = String::new();
    let mut add = |text: &str| {
        // (`%ab` may be three characters of a name, in a wikilink always.)
        let written = unescaped(text);
        if written.contains('%') {
            folder.fold_into(&written, &mut names);
            names.push('\n');
        }
        let plain = percent_decode_str(&written).decode_utf8_lossy();
        folder.fold_into(&plain, &mut names);
        if has_reference(&plain) || has_letter_escape(text) {
            names.push(ANY_NAME);
        }
        names.push('\n');
    };
    let mut goes_on = false;
    let (lines, settings) = file_lines(file);
    for (at, line) in lines.into_iter().enumerate() {
        // A tag may be on several lines, and a destination on the one after.
        let is_picture = at < settings && (line.starts_with("cover:") || line.starts_with("icon:"));
        let all = goes_on || is_picture || line.contains("[[") || line.contains("]:") || has_address(line);
        let end = line.trim_end_matches(BLANK).to_ascii_lowercase();
        goes_on = ["](", "]:", "=", "href", "src"].iter().any(|open| end.ends_with(open));
        if all {
            add(line);
            continue;
        }
        let mut rest = line;
        while let Some(open) = rest.find("](") {
            rest = &rest[open + 2..];
            let destination = destination(rest);
            if !destination.is_empty() && !leads_out(destination) {
                add(destination);
            }
        }
    }
    names
}

/// Whether it says a scheme: `https://…`.
fn leads_out(destination: &str) -> bool {
    destination.split_once("://").is_some_and(|(scheme, _)| {
        scheme.starts_with(|c: char| c.is_ascii_alphabetic()) && scheme.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'+' | b'.' | b'-'))
    })
}

/// Whether the line may hold a tag's address (`href`, `src`).
fn has_address(line: &str) -> bool {
    let line = line.to_ascii_lowercase();
    line.contains("href") || line.contains("src")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Map, Value, json};

    fn rows(key: &str) -> Vec<Value> {
        let table: Value = serde_json::from_str(include_str!("../../test/contract/search-text.json")).unwrap();
        let rows = table[key].as_array().unwrap().clone();
        assert!(rows.len() > 8, "{key} has its cases");
        rows
    }

    #[test]
    fn a_page_holds_what_the_table_says() {
        for row in rows("holds") {
            let found = holds(row[0].as_str().unwrap());
            let mut shown = Map::new();
            for (thing, name) in Thing::ALL.into_iter().zip(["openTasks", "tasks", "pictures", "table"]) {
                if let Some(line) = found.line(thing) {
                    shown.insert(name.to_owned(), line.into());
                }
                assert_eq!(serde_json::from_value::<Thing>(name.into()).unwrap(), thing);
            }
            assert_eq!(Value::Object(shown), row[1], "{}", row[0]);
        }
    }

    #[test]
    fn a_page_has_the_open_tasks_the_table_says() {
        for row in rows("tasks") {
            let found: Vec<Value> = open_tasks(row[0].as_str().unwrap()).into_iter().map(|task| json!([task.line, task.mark, task.text])).collect();
            assert_eq!(Value::Array(found), row[1], "{}", row[0]);
        }
        // The same tasks as the search's condition finds.
        for row in rows("holds") {
            let first = open_tasks(row[0].as_str().unwrap()).first().map(|task| task.line);
            assert_eq!(first.map(Value::from).as_ref(), row[1].get("openTasks"), "{}", row[0]);
        }
        assert_eq!(open_tasks(&format!("- [ ] {}\n", "ї".repeat(1000)))[0].text, "ї".repeat(300));
    }

    #[test]
    fn a_line_stands_under_what_the_table_says() {
        for row in rows("headings") {
            let line = row[1].as_u64().unwrap() as usize;
            let heading = heading_over(row[0].as_str().unwrap(), line);
            assert_eq!(heading.as_deref(), row[2].as_str(), "line {line} of {}", row[0]);
        }
    }

    #[test]
    fn a_page_may_link_where_the_table_says() {
        let folder = Folder::new();
        for row in rows("links") {
            let names = link_names(&folder, row[0].as_str().unwrap());
            assert_eq!(may_link_to(&names, &folder.fold(row[1].as_str().unwrap())), row[2].as_bool().unwrap(), "{row}");
        }
    }
}
