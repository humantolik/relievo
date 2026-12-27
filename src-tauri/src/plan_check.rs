//! Whether a plan does what a proposal says, and nothing else (proposals.rs,
//! `accept`). The planner is TypeScript, so without this only the window's own
//! code would stand between a mistake in it and the notebook.
//!
//! The planner isn't written again here: which links follow a rename is its
//! work. What is checked is that every difference between a page as it is and as
//! the plan leaves it is one a rename, a move or a new page can make:
//! - a link, a picture's address or a wikilink's path that leads to the same
//!   file as before, wherever that is after the moves (`leads_alike`);
//! - a link's text that becomes the page's new title;
//! - the page's own `title:`, when it gets a new name;
//! - the page's own name in an `order:` list.
//!
//! Every other byte is the page's own, or, on the page the proposal is about, the
//! proposed text's. No file is made but a new page.
//!
//! `src/lib/planCheck.ts` is the same in TypeScript, for the view to refuse such a
//! plan before anyone sees it; `test/contract/plan-check.json` holds the two to
//! the same answers, on plans the planner makes and on spoiled ones.

use crate::names;
use crate::pageops::{self, PageMove, PageWrite, ROOT_ORDER_FILE, TRASH_PREFIX, origin, path_key};
use percent_encoding::percent_decode_str;
use std::collections::HashSet;
use std::fs;
use std::path::Path;

/// What a proposal asks for, as the plan is held against it.
pub struct Asked<'a> {
    /// Where the page is; for a new one, where it goes.
    pub page: &'a str,
    /// Where it is after: `page` when it doesn't move.
    pub to: &'a str,
    /// The new name as a person would type it, when it gets one.
    pub name: Option<&'a str>,
    /// The page isn't there yet.
    pub is_new: bool,
    /// The version the proposal was made on, and its text.
    pub version: &'a str,
    pub before: &'a str,
    /// The proposed text, when it changes.
    pub text: Option<&'a str>,
}

/// Whether `moves` and `writes` are what `asked` says. `now`: the text a page to
/// be written holds (its version was checked).
pub fn fits(root: &Path, asked: &Asked, moves: &[PageMove], writes: &[PageWrite], now: impl Fn(&str) -> Option<String>) -> bool {
    let check = Check { root, asked, moves };
    let mut written: Vec<&str> = writes.iter().map(|w| w.path.as_str()).collect();
    written.sort_unstable();
    written.dedup();
    // Nothing is written twice, and no file is made.
    if written.len() != writes.len() || writes.iter().any(|w| w.expected_hash.is_empty()) || !check.moves_fit() {
        return false;
    }
    let own = writes.iter().find(|w| w.path == asked.page);
    let own_fits = match own {
        // (A new page is made of the proposal's own text.)
        Some(w) => !asked.is_new && w.expected_hash == asked.version && check.own_text_fits(&w.text),
        None => asked.is_new || (asked.text.is_none() && (asked.name.is_none() || asked.to != asked.page)),
    };
    own_fits
        && writes.iter().filter(|w| w.path != asked.page).all(|w| {
            // The proposed text alone, with no new name or place, changes no other page.
            (asked.is_new || asked.name.is_some() || asked.to != asked.page)
                && !(asked.is_new && (w.path == ROOT_ORDER_FILE || w.path.starts_with(TRASH_PREFIX)))
                && now(&w.path).is_some_and(|text| check.differs_as_it_may(&w.path, &text, &w.text, false))
        })
}

/// What moves or gets another name, or a new page that may take another one's links,
/// to find the pages a plan has to answer for (`concerns`). `fits` holds each write to
/// what it may change; a page the plan leaves out writes nothing, and would keep links
/// that open nothing.
pub struct Moving {
    /// The page, and the folder its pages are in.
    page: Vec<String>,
    folder: Vec<String>,
    /// Its name now, as names are compared.
    old: String,
    /// The names a link by its name alone may open another file for afterwards: the
    /// page's, now and after, and those of all that moves along with it.
    names: HashSet<String>,
    /// It goes to another folder, so that relative links on it and on what is under it
    /// lead elsewhere.
    leaves: bool,
}

impl Moving {
    /// None when nothing of the kind is asked for: a change of a page's text alone.
    /// `files`: every file of the notebook.
    pub fn of<'a>(page: &str, to: Option<&str>, name: Option<&str>, is_new: bool, files: impl Iterator<Item = &'a str>) -> Option<Moving> {
        if !is_new && to.is_none() && name.is_none() {
            return None;
        }
        let to = to.unwrap_or(page);
        let name = |path: &str| path_key(last(stem(path))).join("/");
        let folder = if is_new { Vec::new() } else { path_key(stem(page)) };
        let mut names: HashSet<String> = [name(page), name(to)].into();
        if !is_new {
            names.extend(files.filter(|file| path_key(file).starts_with(&folder)).map(name));
        }
        Some(Moving {
            page: if is_new { Vec::new() } else { path_key(page) },
            folder,
            old: name(page),
            names,
            leaves: path_key(dir(page)) != path_key(dir(to)),
        })
    }

    /// Whether the page at `path` is or names what moves, by its file or by the name it
    /// goes to, in anything that reads like a link, or in its `order:`; or moves along,
    /// with links that lead out of it. Rather one too many: what is in code reads like a
    /// link here too. The plan then says how that page ends, changed or not.
    pub fn concerns(&self, path: &str, text: &str) -> bool {
        let at = path_key(origin(path));
        if at == self.page {
            return true;
        }
        let along = self.leaves && !self.folder.is_empty() && at.starts_with(&self.folder);
        let (_, front, _) = split(text);
        if !front.is_empty() {
            let keys = keys(front);
            let value = |name: &str| keys.iter().filter(|(key, _)| key == name).map(|(_, block)| value_of(block)).collect::<Vec<_>>();
            let entries = keys.iter().filter(|(key, _)| key == "order").flat_map(|(_, block)| list_entries(block));
            if ["cover", "icon"].iter().flat_map(|key| value(key)).any(|value| self.is_named(Kind::Plain, &value, along)) || entries.into_iter().any(|entry| path_key(&entry).join("/") == self.old) {
                return true;
            }
        }
        text.contains(['[', '<'])
            && pieces(text).iter().any(|piece| match piece {
                Piece::Link(Kind::Html, address) => {
                    self.is_named(Kind::Html, address, along) || address.split([' ', '\t', '\n', '\r', ',']).any(|part| self.is_named(Kind::Html, part, along))
                }
                Piece::Link(kind, address) => self.is_named(*kind, address, along),
                _ => false,
            })
    }

    fn is_named(&self, kind: Kind, address: &str, along: bool) -> bool {
        let (address, _) = cut(kind, address);
        if address.is_empty() || address.contains("://") || is_address(address) {
            return false;
        }
        let path = decoded(kind, address);
        // (A `?` can be part of a name or start a query.)
        along
            || [path.as_str(), path.split('?').next().unwrap_or_default()].iter().any(|path| {
                let parts = path_key(path);
                parts.iter().any(|part| *part == self.old || part.strip_suffix(MD) == Some(&self.old))
                    || path_key(last(stem(path))).last().is_some_and(|last| self.names.contains(last))
            })
    }
}

/// A short sum of a text, to hold what a plan says of it to what it holds: a guard
/// against a mistake, not against anyone (src/lib/planCheck.ts `sumOf` is the same).
pub fn sum_of(text: &str) -> String {
    let (mut length, mut sum) = (0_u32, 0x811c_9dc5_u32);
    for unit in text.encode_utf16() {
        length += 1;
        sum = (sum ^ u32::from(unit)).wrapping_mul(0x0100_0193);
    }
    format!("{length}-{sum:08x}")
}

struct Check<'a> {
    root: &'a Path,
    asked: &'a Asked<'a>,
    moves: &'a [PageMove],
}

const MD: &str = ".md";

fn stem(page: &str) -> &str {
    page.len().checked_sub(MD.len()).and_then(|at| page.split_at_checked(at)).filter(|(_, end)| end.eq_ignore_ascii_case(MD)).map_or(page, |(stem, _)| stem)
}

fn last(path: &str) -> &str {
    path.trim_end_matches('/').rsplit('/').next().unwrap_or(path)
}

fn dir(path: &str) -> &str {
    path.rsplit_once('/').map_or("", |(dir, _)| dir)
}

impl Check<'_> {
    /// The page to its place and its folder along, both or none, and deleted
    /// pages that were under it, inside their event.
    fn moves_fit(&self) -> bool {
        let Asked { page, to, .. } = *self.asked;
        if self.asked.is_new || page == to {
            return self.moves.is_empty();
        }
        let folder = self.folder_of(page);
        let is_page = |m: &PageMove| m.from == page && m.to == to;
        let is_folder = |m: &PageMove| folder.as_deref() == Some(m.from.as_str()) && m.to == stem(to);
        let follows = |m: &PageMove| {
            let (Some(from), Some(after)) = (m.from.strip_prefix(TRASH_PREFIX), m.to.strip_prefix(TRASH_PREFIX)) else {
                return false;
            };
            let (Some((event, _)), Some((same, _))) = (from.split_once('/'), after.split_once('/')) else {
                return false;
            };
            let (was, is) = (path_key(origin(&m.from)), path_key(origin(&m.to)));
            let (old, new) = (path_key(stem(page)), path_key(stem(to)));
            event == same && was.starts_with(&old) && is.starts_with(&new) && was[old.len()..] == is[new.len()..]
        };
        let count = |is: &dyn Fn(&PageMove) -> bool| self.moves.iter().filter(|m| is(m)).count();
        count(&is_page) == 1
            && count(&is_folder) == usize::from(folder.is_some())
            && self.moves.iter().all(|m| !m.join && (is_page(m) || is_folder(m) || follows(m)))
    }

    /// The folder of the page at `page`, as spelled on disk.
    fn folder_of(&self, page: &str) -> Option<String> {
        let above = dir(page);
        let (mut folders, mut pages) = (Vec::new(), Vec::new());
        for entry in fs::read_dir(self.root.join(above)).ok()?.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            match entry.file_type() {
                Ok(kind) if kind.is_dir() => folders.push(name),
                _ if stem(&name) != name => pages.push(stem(&name).to_owned()),
                _ => {}
            }
        }
        let name = names::same_name(&folders, &pages, last(stem(page)))?;
        Some(if above.is_empty() { name.to_owned() } else { format!("{above}/{name}") })
    }

    fn own_text_fits(&self, after: &str) -> bool {
        let Asked { page, to, name, before, text, .. } = *self.asked;
        let proposed = text.unwrap_or(before);
        if name.is_none() && page == to {
            return after == proposed;
        }
        self.differs_as_it_may(page, proposed, after, true)
    }

    /// Whether `old` and `new`, what the page at `path` holds before and after,
    /// differ only as the module comment says. `own`: the page itself.
    fn differs_as_it_may(&self, path: &str, old: &str, new: &str, own: bool) -> bool {
        if old == new {
            return true;
        }
        let ((bom, front, body), (bom_after, front_after, body_after)) = (split(old), split(new));
        // (A page in `.trash/` reads its links from the place it was deleted at.)
        let places = (origin(path).to_owned(), origin(&self.map(path)).to_owned());
        // (Blank lines after the settings are counted with them: where only one of the two
        // has settings, a page that starts with a blank line has it on both sides.)
        let (body, body_after) = if front.is_empty() == front_after.is_empty() { (body, body_after) } else { (past_blank_lines(body), past_blank_lines(body_after)) };
        bom == bom_after && self.settings_fit(&places, front, front_after, own) && self.same_but_links(&places, body, body_after)
    }

    fn settings_fit(&self, places: &(String, String), old: &str, new: &str, own: bool) -> bool {
        if !old.is_empty() && !new.is_empty() && !ends_as(old, new) {
            return false;
        }
        let (old, new) = (keys(old), keys(new));
        let moving = !self.moves.is_empty();
        let titled = own && self.is_renamed();
        let may_differ = |key: &str| (key == "title" && titled) || (key == "order" && moving);
        let rest = |all: &[(String, String)]| all.iter().filter(|(key, _)| !may_differ(key)).cloned().collect::<Vec<_>>();
        let (rest_old, rest_new) = (rest(&old), rest(&new));
        let order = |all: &[(String, String)]| -> Vec<Vec<String>> {
            let names = all.iter().filter(|(key, _)| key == "order").flat_map(|(_, block)| list_entries(block));
            let own = [path_key(last(stem(self.asked.page))), path_key(last(stem(self.asked.to)))];
            names.map(|name| path_key(&name)).filter(|name| !own.contains(name)).collect()
        };
        let title = |all: &[(String, String)]| all.iter().find(|(key, _)| key == "title").map(|(_, block)| value_of(block));
        rest_old.len() == rest_new.len()
            && (!moving || order(&old) == order(&new))
            && (!titled || title(&new).is_none_or(|title| self.is_new_title_as(&title)) || title(&new) == title(&old))
            && rest_old.iter().zip(&rest_new).all(|((key, was), (same, is))| {
                key == same
                    && (was == is
                        || self.same_but_links(places, was, is)
                        || (matches!(key.as_str(), "cover" | "icon") && self.leads_alike(places, Kind::Plain, &value_of(was), &value_of(is))))
            })
    }

    fn same_but_links(&self, places: &(String, String), old: &str, new: &str) -> bool {
        let (old, new) = (pieces(old), pieces(new));
        old.len() == new.len()
            && old.iter().zip(&new).all(|(was, is)| match (was, is) {
                (Piece::Text(was), Piece::Text(is)) => was == is,
                (Piece::Label(was), Piece::Label(is)) => was == is || self.is_new_title(is),
                (Piece::Link(kind, was), Piece::Link(same, is)) => kind == same && (was == is || self.link_fits(places, *kind, was, is)),
                _ => false,
            })
    }

    fn is_renamed(&self) -> bool {
        self.asked.name.is_some() || last(self.asked.page) != last(self.asked.to)
    }

    /// Whether a link's text is the page's title after a rename.
    fn is_new_title(&self, label: &str) -> bool {
        self.is_renamed() && self.is_new_title_as(&unescape(label))
    }

    fn is_new_title_as(&self, title: &str) -> bool {
        let said = clean(title);
        said == clean(last(stem(self.asked.to))) || self.asked.name.is_some_and(|name| said == clean(name))
    }

    fn link_fits(&self, places: &(String, String), kind: Kind, was: &str, is: &str) -> bool {
        if self.leads_alike(places, kind, was, is) {
            return true;
        }
        if kind != Kind::Html {
            return false;
        }
        // `srcset`: addresses with a size after each.
        let split = |value: &str| value.split([' ', '\t', '\n', '\r', ',']).map(str::to_owned).collect::<Vec<_>>();
        let (was, is) = (split(was), split(is));
        was.len() == is.len() && was.iter().zip(&is).all(|(was, is)| was == is || self.leads_alike(places, kind, was, is))
    }

    /// Whether an address that read `was` on a page and reads `is` after opens the
    /// same file. It may be read from the page's folder, from the root, or, as
    /// Obsidian does, by the end of a path; where it finds nothing on the disk,
    /// or is a name alone, the name has to be the same, or the page's old and
    /// new one.
    fn leads_alike(&self, (before, after): &(String, String), kind: Kind, was: &str, is: &str) -> bool {
        let ((was, was_rest), (is, is_rest)) = (cut(kind, was), cut(kind, is));
        let name = |address: &str| path_key(last(stem(&decoded(kind, address))));
        let may_change = if self.asked.is_new { name(is) == path_key(last(stem(self.asked.page))) } else { !self.moves.is_empty() };
        if !may_change || was_rest != is_rest || is.is_empty() || was.contains("://") || is_address(is) || (!matches!(kind, Kind::Wiki | Kind::Plain) && starts_as_one(is) && !starts_as_one(was)) {
            return false;
        }
        // (A `?` can be part of a name or start a query, which stays.)
        let short = |path: &str| path.split_once('?').map(|(path, query)| (path.to_owned(), query.to_owned()));
        let mut readings = vec![(was.to_owned(), is.to_owned())];
        if let (Some((was, query)), Some((is, same))) = (short(was), short(is))
            && query == same
        {
            readings.push((was, is));
        }
        readings.into_iter().any(|(was, is)| {
            let (was, is) = (decoded(kind, &was), decoded(kind, &is));
            let there: Vec<String> = [resolved(before, &was), resolved("", &was).filter(|_| !is_dotted(&was))]
                .into_iter()
                .flatten()
                .filter(|path| !path.is_empty())
                .flat_map(|path| [format!("{path}{MD}"), path])
                .filter(|path| is_dotted(&was) || fs::symlink_metadata(self.root.join(path)).is_ok())
                .collect();
            if there.iter().any(|path| self.leads(after, &is, &self.map(path))) {
                return true;
            }
            let (old, new) = (path_key(last(stem(&was))), path_key(last(stem(&is))));
            let renamed = old == path_key(last(stem(self.asked.page))) && new == path_key(last(stem(self.asked.to)));
            // (Which of several pages of one name a wikilink by the name alone opens is
            // Obsidian's word, by rules of its own: it gets a folder, or the new name, so
            // that it goes on opening that one.)
            let by_name = kind == Kind::Wiki && !was.contains('/');
            (by_name || there.is_empty()) && (old == new || renamed)
        })
    }

    /// Whether `link` on the page at `on` can open `wanted`.
    fn leads(&self, on: &str, link: &str, wanted: &str) -> bool {
        let wanted = path_key(wanted);
        let is = |path: String| path_key(&path) == wanted || path_key(&format!("{path}{MD}")) == wanted;
        let ends = |link: &str| {
            let end = path_key(link.trim_matches('/'));
            let with_md = path_key(&format!("{}{MD}", link.trim_matches('/')));
            wanted.ends_with(&end) || wanted.ends_with(&with_md)
        };
        let climbs = link.split('/').any(|part| part == "." || part == "..");
        [resolved(on, link), resolved("", link).filter(|_| !is_dotted(link))].into_iter().flatten().any(is) || (!climbs && ends(link))
    }

    /// Where `path` is after the moves.
    fn map(&self, path: &str) -> String {
        let parts = path_key(path);
        let best = self
            .moves
            .iter()
            .map(|m| (m, path_key(&m.from)))
            .filter(|(_, from)| parts.starts_with(from))
            .max_by_key(|(_, from)| from.len());
        match best {
            None => path.to_owned(),
            Some((m, from)) => std::iter::once(m.to.as_str()).chain(path.split('/').skip(from.len())).collect::<Vec<_>>().join("/"),
        }
    }
}

// --- Reading a page's text ------------------------------------------------------

/// How an address is written.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Kind {
    /// In Markdown: %-encoded, with escapes and character references.
    Href,
    /// In an HTML attribute: %-encoded, with character references.
    Html,
    /// A wikilink's path.
    Wiki,
    /// `cover:` and `icon:`, a plain path.
    Plain,
}

/// A page's text cut where a rename can change it.
#[derive(Debug, PartialEq, Eq)]
enum Piece<'t> {
    Text(&'t str),
    /// The text of `[text](…)` and `[text][…]`.
    Label(&'t str),
    Link(Kind, &'t str),
}

/// Cuts `text`. Code and escapes aren't told apart: both texts are cut the same
/// way, and what isn't cut out has to be equal.
fn pieces(text: &str) -> Vec<Piece<'_>> {
    let bytes = text.as_bytes();
    let at = |i: usize| bytes.get(i).copied().unwrap_or(0);
    let mut out = Vec::new();
    let (mut from, mut i) = (0, 0);
    // Where the next of each is, so that a text full of openings is gone over once.
    let mut wiki_end = Next::new("]]");
    let mut angle = Next::new(">");
    let (mut double, mut single) = (Next::new("\""), Next::new("'"));
    let mut cut = |from: &mut usize, start: usize, end: usize, piece: fn(&str) -> Piece<'_>| {
        out.push(Piece::Text(&text[*from..start]));
        out.push(piece(&text[start..end]));
        *from = end;
    };
    let line_end = |i: usize| text[i..].find('\n').map_or(text.len(), |n| i + n);
    while i < bytes.len() {
        match bytes[i] {
            b'\\' => i += 1 + usize::from(at(i + 1).is_ascii_punctuation()),
            b'[' if at(i + 1) == b'[' => {
                let close = wiki_end.from(text, i + 2);
                match close {
                    Some(close) if !text[i + 2..close].contains('\n') => {
                        let inner = &text[i + 2..close];
                        let path = inner.find(['#', '^', '|']).map_or(inner, |end| inner[..end].trim_end_matches('\\'));
                        let start = i + 2 + (path.len() - path.trim_start().len());
                        let end = start + path.trim().len();
                        cut(&mut from, start, end.max(start), |s| Piece::Link(Kind::Wiki, s));
                        i = close;
                    }
                    _ => i += 2,
                }
            }
            b'[' => {
                let close = label_end(bytes, i + 1);
                match close {
                    Some(close) if matches!(at(close + 1), b'(' | b'[') => {
                        cut(&mut from, i + 1, close, |s| Piece::Label(s));
                        i = close;
                    }
                    _ => i += 1,
                }
            }
            b']' if matches!(at(i + 1), b'(' | b':') => {
                let in_parens = at(i + 1) == b'(';
                let mut start = skip_space(bytes, i + 2);
                let end = if at(start) == b'<' {
                    start += 1;
                    angle.from(text, start).filter(|&end| end <= line_end(start))
                } else {
                    Some(address_end(bytes, start, in_parens))
                };
                match end {
                    Some(end) => {
                        cut(&mut from, start, end, |s| Piece::Link(Kind::Href, s));
                        i = end;
                    }
                    None => i = start,
                }
            }
            b'<' if at(i + 1).is_ascii_alphabetic() => {
                // A tag as Markdown has it: a name, attributes, and its end. What looks
                // like one and isn't (`<img src="a.png" and so on`) is text, with links
                // of its own.
                let start = i;
                let mut values = Vec::new();
                let past_space = |mut n: usize| {
                    while at(n).is_ascii_whitespace() {
                        n += 1;
                    }
                    n
                };
                i += 2;
                while at(i).is_ascii_alphanumeric() || at(i) == b'-' {
                    i += 1;
                }
                loop {
                    let name = past_space(i);
                    if name == i || !(at(name).is_ascii_alphabetic() || matches!(at(name), b'_' | b':')) {
                        break;
                    }
                    i = name + 1;
                    while at(i).is_ascii_alphanumeric() || matches!(at(i), b'_' | b'.' | b':' | b'-') {
                        i += 1;
                    }
                    let equals = past_space(i);
                    if at(equals) != b'=' {
                        continue;
                    }
                    let value = past_space(equals + 1);
                    let quote = usize::from(matches!(at(value), b'"' | b'\''));
                    let end = match at(value) {
                        b'"' => double.from(text, value + 1),
                        b'\'' => single.from(text, value + 1),
                        _ => {
                            let ends = |n: &usize| bytes[*n].is_ascii_whitespace() || b"\"'=<>`".contains(&bytes[*n]);
                            Some((value..bytes.len()).find(ends).unwrap_or(bytes.len())).filter(|end| *end > value)
                        }
                    };
                    let Some(end) = end else { break };
                    values.push((value + quote, end));
                    i = end + quote;
                }
                i = past_space(i);
                i += usize::from(at(i) == b'/');
                if at(i) == b'>' && !has_blank_line(&bytes[start..i]) {
                    for (value, end) in values {
                        cut(&mut from, value, end, |s| Piece::Link(Kind::Html, s));
                    }
                } else {
                    i = start + 1;
                }
            }
            _ => i += 1,
        }
    }
    out.push(Piece::Text(&text[from..]));
    out
}

/// Where the next `mark` is from a place on, looked for once.
struct Next {
    mark: &'static str,
    found: Option<usize>,
    looked: bool,
}

impl Next {
    fn new(mark: &'static str) -> Self {
        Next { mark, found: None, looked: false }
    }

    fn from(&mut self, text: &str, at: usize) -> Option<usize> {
        if !self.looked || self.found.is_some_and(|found| found < at) {
            self.looked = true;
            self.found = text.get(at..).and_then(|rest| rest.find(self.mark)).map(|n| at + n);
        }
        self.found
    }
}

/// Past the spaces at `i`, and past a line's end with the marks of the quote the
/// next line is in.
fn skip_space(bytes: &[u8], mut i: usize) -> usize {
    let mut new_line = false;
    while bytes.get(i).is_some_and(|b| b.is_ascii_whitespace() || (new_line && *b == b'>')) {
        new_line |= bytes[i] == b'\n';
        i += 1;
    }
    i
}

/// The `]` that ends a label of plain text: none when another `[` comes first, or
/// a blank line.
fn label_end(bytes: &[u8], mut i: usize) -> Option<usize> {
    while i < bytes.len() {
        match bytes[i] {
            b'\\' => i += 1,
            b']' => return Some(i),
            b'[' => return None,
            b'\n' if bytes.get(i + 1) == Some(&b'\n') => return None,
            _ => {}
        }
        i += 1;
    }
    None
}

/// Where an address that starts at `i` ends: at a space, or at the `)` that
/// closes the link.
fn address_end(bytes: &[u8], mut i: usize, in_parens: bool) -> usize {
    let mut depth = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'\\' if bytes.get(i + 1).is_some_and(u8::is_ascii_punctuation) => i += 1,
            b' ' | b'\t' | b'\n' | b'\r' => break,
            b'(' => depth += 1,
            b')' if in_parens && depth == 0 => break,
            b')' => depth -= 1,
            _ => {}
        }
        i += 1;
    }
    i.min(bytes.len())
}

/// A page's byte order mark, frontmatter (with the blank lines after it) and body,
/// as `splitMarkdownFile` (markdownFile.ts) has them.
fn split(text: &str) -> (&str, &str, &str) {
    let (bom, rest) = if text.starts_with('\u{feff}') { text.split_at('\u{feff}'.len_utf8()) } else { ("", text) };
    let is_fence = |line: &str| line.strip_prefix("---").is_some_and(|end| end.trim_end_matches(['\r', '\n']).chars().all(|c| c == ' ' || c == '\t'));
    let mut lines = rest.split_inclusive('\n');
    let first = lines.next().unwrap_or_default();
    if !is_fence(first) || !first.ends_with('\n') {
        return (bom, "", rest);
    }
    let mut end = first.len();
    let mut closed = false;
    for line in lines {
        if closed {
            if line.trim_matches([' ', '\t', '\r', '\n']).is_empty() && line.ends_with('\n') {
                end += line.len();
                continue;
            }
            break;
        }
        end += line.len();
        closed = is_fence(line);
    }
    if !closed {
        return (bom, "", rest);
    }
    let (front, body) = rest.split_at(end);
    (bom, front, body)
}

/// `./` and `../` mean one place, from the page's folder, whether something is there or
/// not. Anything else may be meant from the top of the notebook.
fn is_dotted(address: &str) -> bool {
    address.starts_with("./") || address.starts_with("../")
}

fn is_blank(line: &str) -> bool {
    line.trim_matches([' ', '\t', '\r', '\n']).is_empty()
}

fn past_blank_lines(text: &str) -> &str {
    let blank: usize = text.split_inclusive('\n').take_while(|line| line.ends_with('\n') && is_blank(line)).map(str::len).sum();
    &text[blank..]
}

/// Whether there is a line of nothing but spaces inside `text`, which starts and ends
/// in the middle of a line.
fn has_blank_line(text: &[u8]) -> bool {
    let mut lines = text.split(|b| *b == b'\n').skip(1).peekable();
    while let Some(line) = lines.next() {
        if lines.peek().is_some() && line.iter().all(|b| matches!(b, b' ' | b'\t' | b'\r')) {
            return true;
        }
    }
    false
}

/// Whether the lines of `new` end only as those of `old` do, and its last one too:
/// a list or a title written anew is no reason for others.
fn ends_as(old: &str, new: &str) -> bool {
    let has = |text: &str| {
        let crlf = text.matches("\r\n").count();
        (crlf > 0, text.matches('\n').count() > crlf)
    };
    let ((crlf, lf), (crlf_after, lf_after)) = (has(old), has(new));
    (crlf || !crlf_after) && (lf || !lf_after) && old.ends_with('\n') == new.ends_with('\n')
}

/// The top-level keys of a frontmatter block, each with its lines as written.
/// What comes before the first (comments) is under "".
fn keys(front: &str) -> Vec<(String, String)> {
    let mut out: Vec<(String, String)> = Vec::new();
    for line in front.split_inclusive('\n') {
        let bare = line.trim_end();
        if bare.starts_with("---") || bare.is_empty() {
            continue;
        }
        let starts = !line.starts_with([' ', '\t', '-', '#']);
        match bare.split_once(':').filter(|_| starts) {
            Some((key, _)) => out.push((key.trim_matches(['"', '\'', ' ']).to_owned(), line.to_owned())),
            None => match out.last_mut() {
                Some((_, block)) => block.push_str(line),
                None => out.push((String::new(), line.to_owned())),
            },
        }
    }
    out
}

/// What a key's lines say after its `:`, as plain text.
fn value_of(block: &str) -> String {
    scalar(block.split_once(':').map_or("", |(_, value)| value))
}

/// A YAML scalar's text: quotes, and a comment after it, taken off.
fn scalar(written: &str) -> String {
    let written = written.trim();
    if let Some(rest) = written.strip_prefix('"') {
        let mut out = String::new();
        let mut chars = rest.chars();
        while let Some(c) = chars.next() {
            match c {
                '"' => break,
                '\\' => out.extend(chars.next()),
                c => out.push(c),
            }
        }
        return out;
    }
    if let Some(rest) = written.strip_prefix('\'') {
        let mut out = String::new();
        let mut rest = rest;
        while let Some(at) = rest.find('\'') {
            out.push_str(&rest[..at]);
            match rest[at + 1..].strip_prefix('\'') {
                Some(more) => {
                    out.push('\'');
                    rest = more;
                }
                None => return out,
            }
        }
        return out + rest;
    }
    written.split(" #").next().unwrap_or_default().trim_end().to_owned()
}

/// The names in an `order:` list, however it is laid out.
fn list_entries(block: &str) -> Vec<String> {
    let value = block.split_once(':').map_or("", |(_, value)| value).trim();
    if let Some(flow) = value.strip_prefix('[') {
        let mut items = vec![String::new()];
        let (mut quote, mut escaped) = (None, false);
        for c in flow.chars() {
            let ends = quote.is_none() && c == ']';
            if ends {
                break;
            }
            match c {
                ',' if quote.is_none() => {
                    items.push(String::new());
                    continue;
                }
                '"' | '\'' if quote.is_none() => quote = Some(c),
                c if quote == Some(c) && !escaped => quote = None,
                _ => {}
            }
            escaped = c == '\\' && !escaped;
            if let Some(item) = items.last_mut() {
                item.push(c);
            }
        }
        return items.iter().map(|item| scalar(item)).filter(|name| !name.is_empty()).collect();
    }
    block.lines().skip(1).filter_map(|line| line.trim_start().strip_prefix('-')).map(scalar).filter(|name| !name.is_empty()).collect()
}

/// An address and its `#heading`. (Not the `#` of `&#38;`.)
fn cut(kind: Kind, address: &str) -> (&str, &str) {
    let ends = |&(at, _): &(usize, &str)| !address[..at].ends_with('&');
    let end = if matches!(kind, Kind::Href | Kind::Html) { address.match_indices('#').find(ends) } else { None };
    address.split_at(end.map_or(address.len(), |(at, _)| at))
}

/// Whether an address leads out of the notebook, or to the disk's root: `scheme://`,
/// `//host`, `\\host`, and the schemes that need no slashes (src/lib/links.ts).
fn is_address(address: &str) -> bool {
    const BARE: [&str; 9] = ["mailto", "tel", "obsidian", "data", "javascript", "vbscript", "file", "blob", "about"];
    let known = starts_as_one(address)
        && address.split_once(':').is_some_and(|(scheme, rest)| rest.starts_with("//") || BARE.iter().any(|bare| scheme.eq_ignore_ascii_case(bare)));
    known || address.starts_with("//") || address.starts_with('\\')
}

/// Whether an address starts `word:`, which a browser takes for a scheme: in a link the
/// planner writes `./` before a name like that. In a wikilink or a property it is part
/// of the name (`Q1: goals`).
fn starts_as_one(address: &str) -> bool {
    address.split_once(':').is_some_and(|(scheme, _)| {
        scheme.starts_with(|c: char| c.is_ascii_alphabetic()) && scheme.chars().all(|c| c.is_ascii_alphanumeric() || "+.-".contains(c))
    })
}

/// The path an address names, as its reader reads it.
fn decoded(kind: Kind, address: &str) -> String {
    match kind {
        Kind::Wiki | Kind::Plain => address.trim().to_owned(),
        Kind::Html => percent(&references(address)),
        Kind::Href => percent(&references(&unescape(address))),
    }
}

fn percent(text: &str) -> String {
    percent_decode_str(text).decode_utf8().map_or_else(|_| text.to_owned(), |text| text.into_owned())
}

/// Backslash escapes taken off.
fn unescape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        match chars.peek() {
            Some(next) if c == '\\' && next.is_ascii_punctuation() => out.extend(chars.next()),
            _ => out.push(c),
        }
    }
    out
}

/// The character references a path is written with: numbers, and the few names
/// that mean something in Markdown and HTML. (A link written with another
/// is one nothing here can follow.)
fn references(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find('&') {
        out.push_str(&rest[..at]);
        rest = &rest[at..];
        let named = rest.find(';').filter(|&end| end <= 10).and_then(|end| {
            let name = &rest[1..end];
            let number = name.strip_prefix('#').and_then(|n| match n.strip_prefix(['x', 'X']) {
                Some(hex) => u32::from_str_radix(hex, 16).ok(),
                None => n.parse().ok(),
            });
            let c = match name {
                "amp" => Some('&'),
                "lt" => Some('<'),
                "gt" => Some('>'),
                "quot" => Some('"'),
                "apos" => Some('\''),
                "nbsp" => Some('\u{a0}'),
                _ => number.and_then(char::from_u32),
            };
            c.map(|c| (c, end + 1))
        });
        match named {
            Some((c, used)) => {
                out.push(c);
                rest = &rest[used..];
            }
            None => {
                out.push('&');
                rest = &rest[1..];
            }
        }
    }
    out + rest
}

/// Where `path` leads from the page at `on`, from the notebook's folder; None
/// when it climbs out of it.
fn resolved(on: &str, path: &str) -> Option<String> {
    let mut parts: Vec<&str> = dir(on).split('/').filter(|part| !part.is_empty()).collect();
    for part in path.split('/') {
        match part {
            "" | "." => {}
            ".." => drop(parts.pop()?),
            part => parts.push(part),
        }
    }
    Some(parts.join("/"))
}

/// A title as it is compared: line breaks and tabs as spaces, other control
/// characters gone, in NFC.
fn clean(title: &str) -> String {
    let spaced: String = title.chars().map(|c| if matches!(c, '\t' | '\n' | '\r') { ' ' } else { c }).filter(|c| !c.is_control()).collect();
    pageops::nfc(spaced.trim())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde::Deserialize;
    use std::collections::HashMap;

    #[derive(Deserialize)]
    struct Table {
        notebooks: HashMap<String, HashMap<String, String>>,
        cases: Vec<Case>,
    }
    #[derive(Deserialize)]
    struct Case {
        name: String,
        notebook: String,
        asked: Said,
        moves: Vec<PageMove>,
        writes: Vec<PageWrite>,
        fits: bool,
        follows: Option<Vec<String>>,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Said {
        page: String,
        to: String,
        name: Option<String>,
        is_new: bool,
        version: String,
        before: String,
        text: Option<String>,
    }

    fn table() -> Table {
        serde_json::from_str(include_str!("../../test/contract/plan-check.json")).unwrap()
    }

    #[test]
    fn the_planners_plans_are_told_from_spoiled_ones() {
        let table = table();
        let tmp = tempfile::tempdir().unwrap();
        for (name, files) in &table.notebooks {
            for (rel, text) in files {
                let file = tmp.path().join(name).join(rel);
                fs::create_dir_all(file.parent().unwrap()).unwrap();
                fs::write(file, text).unwrap();
            }
        }
        let mut wrong = Vec::new();
        for case in &table.cases {
            let files = &table.notebooks[&case.notebook];
            let Said { page, to, name, is_new, version, before, text } = &case.asked;
            let asked = Asked { page, to, name: name.as_deref(), is_new: *is_new, version, before, text: text.as_deref() };
            let fits = fits(&tmp.path().join(&case.notebook), &asked, &case.moves, &case.writes, |page| files.get(page).cloned());
            if fits != case.fits {
                wrong.push(format!("{}: {}", if case.fits { "refused" } else { "let through" }, case.name));
            }
        }
        assert!(table.cases.iter().filter(|case| case.fits).count() > 20 && table.cases.len() > 200, "{}", table.cases.len());
        assert_eq!(wrong, Vec::<String>::new());
    }

    #[test]
    fn the_pages_that_name_what_moves_are_the_ones_the_table_says() {
        let table = table();
        let mut seen = 0;
        for case in &table.cases {
            let Some(expected) = &case.follows else { continue };
            let Said { page, to, name, is_new, .. } = &case.asked;
            // (`to` is where it is when it doesn't move; a text alone names nothing.)
            let moves = (*to != *page).then_some(to.as_str());
            let moving = Moving::of(page, moves, name.as_deref(), *is_new, table.notebooks[&case.notebook].keys().map(String::as_str));
            let mut follows: Vec<&String> = table.notebooks[&case.notebook]
                .iter()
                .filter(|(at, text)| at.ends_with(MD) && moving.as_ref().is_some_and(|moving| moving.concerns(at, text)))
                .map(|(at, _)| at)
                .collect();
            follows.sort();
            assert_eq!(follows, expected.iter().collect::<Vec<_>>(), "{}", case.name);
            seen += follows.len();
        }
        assert!(seen > 60, "{seen}");
        assert_eq!(sum_of("a\u{e9}\u{1f600}\n"), "5-9a6e1a68");
    }

    #[test]
    fn a_text_full_of_openings_is_cut_in_one_go() {
        let started = std::time::Instant::now();
        for unit in ["[", "[[a", "](<", "<a b=\"", "<a b='", "[a](", "\\"] {
            let text = unit.repeat(1_000_000 / unit.len());
            let whole: usize = pieces(&text).iter().map(|p| match p { Piece::Text(t) | Piece::Label(t) | Piece::Link(_, t) => t.len() }).sum();
            assert_eq!(whole, text.len(), "{unit}");
        }
        assert!(started.elapsed().as_secs() < 20, "{:?}", started.elapsed());
    }
}
