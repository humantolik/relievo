//! Serves workspace files to the page as `relievo://localhost/<path>`, so the
//! editor can show a page's images. Only the current workspace, never hidden
//! files or folders, never anything outside (symlinks included).

use crate::fsops::{self, FsError};
use percent_encoding::percent_decode_str;
use std::fs;
use std::path::Path;

pub const SCHEME: &str = "relievo";

fn content_type(path: &str) -> &'static str {
    let ext = path.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "svg" => "image/svg+xml",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        "heic" => "image/heic",
        _ => "application/octet-stream",
    }
}

/// The file for a request path such as `/Projects%2FClient%20A%2Fphoto.png`.
pub fn workspace_file(root: &Path, uri_path: &str) -> Result<(Vec<u8>, &'static str), FsError> {
    let invalid = || FsError::InvalidPath {
        message: uri_path.to_owned(),
    };
    let rel = percent_decode_str(uri_path.trim_start_matches('/'))
        .decode_utf8()
        .map_err(|_| invalid())?;
    let path = fsops::resolve_entry_path(root, &rel)?;
    fsops::ensure_inside(root, &path)?;
    let real = fs::canonicalize(&path)?;
    if !real.is_file() {
        return Err(invalid());
    }
    Ok((fs::read(&real)?, content_type(&rel)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serves_nothing_from_a_folder_the_app_stays_out_of() {
        let ws = tempfile::tempdir().unwrap();
        fs::create_dir_all(ws.path().join("Code/app")).unwrap();
        fs::write(ws.path().join("Code/app/a.png"), b"png").unwrap();
        fs::write(ws.path().join("b.png"), b"png").unwrap();
        std::os::unix::fs::symlink("Code/app/a.png", ws.path().join("link.png")).unwrap();
        std::os::unix::fs::symlink("Code/app", ws.path().join("shortcut")).unwrap();
        let places = ["/Code/app/a.png", "/link.png", "/shortcut/a.png"];
        for place in places {
            assert!(workspace_file(ws.path(), place).is_ok(), "{place} before");
        }
        fs::write(ws.path().join(".notebookignore"), "Code/\n").unwrap();
        for place in places {
            assert!(workspace_file(ws.path(), place).is_err(), "{place} ignored");
        }
        assert!(workspace_file(ws.path(), "/b.png").is_ok());
        // In another letter case, and through an entry a line names that is a
        // link itself.
        assert!(workspace_file(ws.path(), "/code/APP/a.png").is_err());
        fs::create_dir_all(ws.path().join("Pictures")).unwrap();
        fs::write(ws.path().join("Pictures/c.png"), b"png").unwrap();
        std::os::unix::fs::symlink("Pictures", ws.path().join("Link")).unwrap();
        assert!(workspace_file(ws.path(), "/Link/c.png").is_ok());
        fs::write(ws.path().join(".notebookignore"), "Code/\nLink/\n").unwrap();
        assert!(workspace_file(ws.path(), "/Link/c.png").is_err());
        assert!(workspace_file(ws.path(), "/Pictures/c.png").is_ok());
        // A file a line names, by its name and through a link.
        fs::write(ws.path().join(".notebookignore"), "b.png\n").unwrap();
        std::os::unix::fs::symlink("b.png", ws.path().join("to b.png")).unwrap();
        assert!(workspace_file(ws.path(), "/b.png").is_err());
        assert!(workspace_file(ws.path(), "/to%20b.png").is_err());
        assert!(workspace_file(ws.path(), "/Pictures/c.png").is_ok());
        // Not known which folders it is: none is served.
        fs::write(ws.path().join(".notebookignore"), b"\xff").unwrap();
        assert!(workspace_file(ws.path(), "/b.png").is_err());
    }

    #[test]
    fn serves_files_inside_the_workspace_only() {
        let ws = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        fs::create_dir_all(ws.path().join("My Page")).unwrap();
        fs::write(ws.path().join("My Page/dot one.png"), b"png").unwrap();
        fs::create_dir_all(ws.path().join(".trash")).unwrap();
        fs::write(ws.path().join(".trash/x.png"), b"hidden").unwrap();
        fs::write(outside.path().join("secret.png"), b"secret").unwrap();
        std::os::unix::fs::symlink(outside.path(), ws.path().join("link")).unwrap();

        assert_eq!(
            workspace_file(ws.path(), "/My%20Page%2Fdot%20one.png").unwrap(),
            (b"png".to_vec(), "image/png")
        );
        assert_eq!(
            workspace_file(ws.path(), "/My%20Page/dot%20one.png")
                .unwrap()
                .0,
            b"png"
        );
        for bad in [
            "/",
            "/..%2F..%2Fetc%2Fpasswd",
            "/My%20Page/..%2F..%2Fx",
            "/.trash%2Fx.png",
            "/link%2Fsecret.png",
            "/My%20Page",
            "/%FF",
        ] {
            assert!(
                workspace_file(ws.path(), bad).is_err(),
                "{bad} must be refused"
            );
        }
    }

    #[test]
    fn serves_a_file_in_a_folder_with_a_colon() {
        // Finder stores a "/" typed in a name as ":". The page asks for the
        // path as one encoded component (blocks.browser.test.ts checks it).
        let ws = tempfile::tempdir().unwrap();
        fs::create_dir_all(ws.path().join("Q1:Q2/_assets")).unwrap();
        fs::write(ws.path().join("Q1:Q2/_assets/my photo.png"), b"png").unwrap();
        assert_eq!(
            workspace_file(ws.path(), "/Q1%3AQ2%2F_assets%2Fmy%20photo.png").unwrap(),
            (b"png".to_vec(), "image/png")
        );
    }

    #[test]
    fn serves_a_file_named_with_a_question_mark() {
        // FORMAT "Names that aren't portable": the link has it bare, and the page
        // asks for the path it reads as one encoded component.
        let ws = tempfile::tempdir().unwrap();
        fs::create_dir_all(ws.path().join("What?/_assets")).unwrap();
        fs::write(ws.path().join("What?/_assets/a?.png"), b"png").unwrap();
        assert_eq!(
            workspace_file(ws.path(), "/What%3F%2F_assets%2Fa%3F.png").unwrap(),
            (b"png".to_vec(), "image/png")
        );
    }
}
