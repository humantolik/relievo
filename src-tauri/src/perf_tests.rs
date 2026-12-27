//! Opt-in timing (RELIEVO_PERF=1, `--release --nocapture`): what a page
//! operation reads before it plans, on 1,000 and 5,000 pages, through the
//! functions behind the commands and with their answers written as JSON, as
//! they go to the window (gate review W5, 2026-12-22). The round trips
//! themselves aren't in it: only the window has them. Prints; asserts nothing
//! about time. test/perf/operations.test.ts has the planning.

use crate::{fsops, history, pageops};
use std::fs;
use std::path::Path;
use std::time::{Duration, Instant};

/// `count` pages of about 1.5 KB with three links each, in folders of 99.
fn generate(root: &Path, count: usize) {
    let words = ["the", "notes", "plan", "client", "brief", "idea", "draft", "meeting", "review", "budget"];
    let name = |i: usize| match i % 100 {
        0 => format!("Area {:03}.md", i / 100),
        n => format!("Area {:03}/Note {n:03}.md", i / 100),
    };
    for i in 0..count {
        let mut text = format!("# Page {i}\n\n");
        for k in 0..220 {
            text.push_str(words[(i * 7 + k * 13 + k / 9) % words.len()]);
            text.push_str(if k % 40 == 39 { ".\n\n" } else { " " });
        }
        for k in 1..=3 {
            let to = name((i * 31 + k * 977) % count).replace(' ', "%20");
            text.push_str(&format!("\n- See [it]({}{to})\n", if i % 100 == 0 { "./" } else { "../" }));
        }
        let page = root.join(name(i));
        fs::create_dir_all(page.parent().unwrap()).unwrap();
        fs::write(page, text).unwrap();
    }
}

fn pages_in(entries: &[fsops::TreeEntry], out: &mut Vec<String>) {
    for entry in entries {
        match &entry.children {
            Some(children) => pages_in(children, out),
            None => out.push(entry.path.clone()),
        }
    }
}

#[test]
fn what_an_operation_reads() {
    if std::env::var_os("RELIEVO_PERF").is_none() {
        return;
    }
    for count in [1000, 5000] {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        generate(root, count);
        let mut heads = fsops::HeadCache::default();
        fsops::list_tree(root, &mut heads).unwrap();
        for round in 0..3 {
            let t = Instant::now();
            let entries = fsops::list_tree(root, &mut heads).unwrap();
            let listing = serde_json::to_string(&entries).unwrap();
            let listed = t.elapsed();
            let mut pages = Vec::new();
            pages_in(&entries, &mut pages);
            assert_eq!(pages.len(), count);

            let t = Instant::now();
            let mut bytes = 0;
            for page in &pages {
                bytes += serde_json::to_string(&fsops::read_page(root, page).unwrap()).unwrap().len();
            }
            let one_by_one = t.elapsed();
            let t = Instant::now();
            let together = serde_json::to_string(&pageops::read_pages(root, &pages)).unwrap();
            let in_one = t.elapsed();
            assert!(together.len() > bytes, "every page's text is in the one answer");
            let t = Instant::now();
            pageops::list_trash(root).unwrap();
            pageops::read_root_order(root).unwrap();
            let rest = t.elapsed();
            println!(
                "PERF {count} pages, round {round}: list_tree {listed:?} ({} KB); read_page x {count} {one_by_one:?} ({} KB); read_pages {in_one:?}; list_trash + read_root_order {rest:?}",
                listing.len() / 1024,
                bytes / 1024
            );
        }
    }
}

/// What the earlier versions of `RELIEVO_PAGES` pages (1,000 by default) take
/// at the end of a year in which each was edited every day, in `RELIEVO_SITTINGS`
/// sittings (1), and how long keeping, listing and cleaning them takes
/// (docs/history.md). `RELIEVO_DAYS` (100): the last days of that year played:
/// nothing of the ones before is left, but for a page's last five.
#[test]
fn what_a_year_of_versions_takes() {
    if std::env::var_os("RELIEVO_PERF").is_none() {
        return;
    }
    use history::Why;
    let given = |name: &str, or: i64| std::env::var(name).ok().and_then(|n| n.parse().ok()).unwrap_or(or);
    let (count, sittings, days) = (given("RELIEVO_PAGES", 1000) as usize, given("RELIEVO_SITTINGS", 1), given("RELIEVO_DAYS", 100));
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    generate(root, count);
    let mut pages = Vec::new();
    pages_in(&fsops::list_tree(root, &mut fsops::HeadCache::default()).unwrap(), &mut pages);
    let start = history::clock::at("2026-01-01 09.00.00 +0200");
    let mut keeping = Duration::ZERO;
    let mut kept = 0u32;
    for day in 0..days {
        for (i, page) in pages.iter().enumerate() {
            for sitting in 0..sittings {
                let now = start + chrono::TimeDelta::days(day) + chrono::TimeDelta::hours(sitting * 3) + chrono::TimeDelta::seconds(i as i64);
                let mut text = fs::read(root.join(page)).unwrap();
                let t = Instant::now();
                // The page as it was left the last time: kept already.
                history::keep(root, page, &text, Why::First, now).unwrap();
                keeping += t.elapsed();
                text.extend_from_slice(format!("\nWhat was written on day {day}, {sitting}.\n").as_bytes());
                if text.len() > 4000 {
                    text.drain(..2000);
                }
                fs::write(root.join(page), &text).unwrap();
                let t = Instant::now();
                history::keep(root, page, &text, Why::Left, now + chrono::TimeDelta::minutes(5)).unwrap();
                keeping += t.elapsed();
                kept += 1;
            }
        }
    }
    let of = |dir: &Path| {
        use std::os::unix::fs::MetadataExt;
        let (mut files, mut bytes, mut on_disk) = (0u64, 0u64, 0u64);
        let mut folders = vec![dir.to_path_buf()];
        while let Some(dir) = folders.pop() {
            for entry in fs::read_dir(dir).unwrap().flatten() {
                let meta = entry.metadata().unwrap();
                if meta.is_dir() {
                    if !entry.path().ends_with(".notebook-app") {
                        folders.push(entry.path());
                    }
                } else {
                    (files, bytes, on_disk) = (files + 1, bytes + meta.len(), on_disk + meta.blocks() * 512);
                }
            }
        }
        format!("{files} files, {:.1} MB, {:.1} MB on disk", bytes as f64 / 1e6, on_disk as f64 / 1e6)
    };
    println!("PERF {count} pages, {sittings} sittings a day, {days} days: the notebook {}; its versions {}", of(root), of(&root.join(".notebook-app/history")));
    println!("PERF {kept} sittings: {:?} each for its two versions", keeping / kept);
    let end = start + chrono::TimeDelta::days(days - 1) + chrono::TimeDelta::hours(12);
    for round in 0..2 {
        let t = Instant::now();
        history::clean_all(root, end).unwrap();
        println!("PERF cleaning all of it, round {round}: {:?}", t.elapsed());
    }
    let t = Instant::now();
    let listed = history::page_history(root, &pages[count / 2]).unwrap();
    println!("PERF listing the {} versions of one page: {:?}", listed.versions.len(), t.elapsed());
}

/// What keeping a version adds to a save of a 400 KB page (docs/history.md):
/// without any, the first of a sitting, and one in the middle of it, in turn.
#[test]
fn what_a_version_adds_to_a_save() {
    if std::env::var_os("RELIEVO_PERF").is_none() {
        return;
    }
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let body = "A line of an ordinary page, with a few words in it.\n\n".repeat(400 * 1024 / 53);
    let mut times: [Vec<f64>; 3] = Default::default();
    for (kind, page) in ["None.md", "First.md", "Later.md"].iter().enumerate() {
        fs::write(root.join(page), &body).unwrap();
        history::keep(root, page, b"kept a moment ago\n", history::Why::Left, history::now()).unwrap();
        times[kind].reserve(40);
    }
    let mut texts = [body.clone(), body.clone(), body];
    for round in 0..40 {
        for (kind, page) in ["None.md", "First.md", "Later.md"].iter().enumerate() {
            let was = fsops::hash_bytes(texts[kind].as_bytes());
            texts[kind].push_str(&format!("Round {round}.\n"));
            let sitting = (kind > 0).then(|| history::Sitting { first: kind == 1, now: history::now() });
            let started = Instant::now();
            fsops::write_page_keeping(root, page, &texts[kind], &was, false, "S", sitting).unwrap();
            times[kind].push(started.elapsed().as_secs_f64() * 1000.0);
        }
    }
    for (name, mut times) in ["no version", "first of a sitting", "later"].iter().zip(times) {
        times.sort_by(f64::total_cmp);
        println!("PERF {name}: {:.1} ms (middle), {:.1}–{:.1}", times[20], times[2], times[37]);
    }
}
