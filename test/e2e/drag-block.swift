// Drags the first block of the open page below the second one, in the real
// Relievo window, with real (system) mouse events. Needs Accessibility
// permission for the terminal running it.
//
// usage: drag-block <report.json> <app pid>
// The app writes the report in debug builds (src-tauri/src/e2e.rs).

import AppKit
import CoreGraphics
import Foundation

struct Rect: Decodable { let x, y, width, height: Double }
struct Block: Decodable { let text: String?; let rect: Rect? }
struct Mouse: Decodable { let x, y: Double; let type: String; let seq: Int }
struct Page: Decodable { let blocks: [Block]; let handleShown: Bool; let grip: Rect?; let status: String?; let lastMouse: Mouse? }
struct Report: Decodable { let contentX, contentY: Double; let page: Page }

let args = CommandLine.arguments
guard args.count == 3, let pid = pid_t(args[2]) else {
  print("usage: drag-block <report.json> <app pid>"); exit(2)
}
let reportURL = URL(fileURLWithPath: args[1])

func report() -> Report? {
  guard let data = try? Data(contentsOf: reportURL) else { return nil }
  return try? JSONDecoder().decode(Report.self, from: data)
}

func wait(_ what: String, timeout: Double = 30, _ ok: (Report) -> Bool) -> Report {
  let end = Date().addingTimeInterval(timeout)
  while Date() < end {
    if let r = report(), ok(r) { return r }
    usleep(100_000)
  }
  print("TIMEOUT waiting for \(what)"); exit(1)
}

/// Where the page's (0, 0) is on screen. Starts from what the app reports,
/// then is corrected by where the page actually sees the mouse (the title
/// bar height isn't part of the reported position on every macOS).
var origin = CGPoint.zero

func point(_ rect: Rect, dx: Double = 0.5, dy: Double = 0.5) -> CGPoint {
  CGPoint(x: origin.x + rect.x + rect.width * dx, y: origin.y + rect.y + rect.height * dy)
}

/** Where this driver last put the pointer. */
var lastPosted: CGPoint? = nil

/** Exit code 5: the mouse moved by hand, so this run says nothing about the app. */
func stopIfMovedByHand() {
  guard let want = lastPosted, let at = CGEvent(source: nil)?.location else { return }
  if hypot(at.x - want.x, at.y - want.y) > 3 {
    print("MOUSE MOVED BY HAND: expected", want, "found", at)
    exit(5)
  }
}

func post(_ type: CGEventType, _ p: CGPoint) {
  stopIfMovedByHand()
  CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: p, mouseButton: .left)?.post(tap: .cghidEventTap)
  lastPosted = p
  usleep(10_000)
}

guard AXIsProcessTrusted() else { print("NO ACCESSIBILITY PERMISSION"); exit(3) }

func textBlocks(_ r: Report) -> [Block] { r.page.blocks.filter { !($0.text ?? "").isEmpty && $0.rect != nil } }

var r = wait("the page") { textBlocks($0).count >= 3 && $0.page.status == "clean" }
print("BEFORE:", textBlocks(r).map { $0.text! })

NSRunningApplication(processIdentifier: pid)?.activate()
usleep(600_000)

// Calibrate: send the mouse to a point on the page and see where it lands.
// Only an event newer than the last one counts (WebKit sends mousemoves of
// its own), and two points must agree, so a stray event can't skew it.
origin = CGPoint(x: r.contentX, y: r.contentY)
let first = textBlocks(r)[0].rect!

func originSeen(at probe: CGPoint) -> CGPoint {
  let before = report()?.page.lastMouse?.seq ?? 0
  // Sent again until it's seen: one lost event made a whole run fail, and that
  // run couldn't say why (2026-11-03, once in 12 runs, never reproduced).
  let end = Date().addingTimeInterval(5)
  while Date() < end {
    post(.mouseMoved, probe)
    usleep(400_000)
    if let seen = report()?.page.lastMouse, seen.seq > before, seen.type == "mousemove" {
      return CGPoint(x: probe.x - seen.x, y: probe.y - seen.y)
    }
  }
  let front = NSWorkspace.shared.frontmostApplication
  print("TIMEOUT: the page didn't see the mouse. Frontmost:", front?.localizedName ?? "?", "| app active:", NSRunningApplication(processIdentifier: pid)?.isActive ?? false, "| last seen:", report()?.page.lastMouse.map { "\($0.type) #\($0.seq) at \($0.x),\($0.y)" } ?? "nothing")
  exit(1)
}

var calibrated: CGPoint? = nil
for _ in 1...3 {
  let a = originSeen(at: point(first, dx: 0.3))
  let b = originSeen(at: point(first, dx: 0.6))
  if abs(a.x - b.x) <= 1 && abs(a.y - b.y) <= 1 { calibrated = b; break }
  print("CALIBRATION UNSTABLE:", a, b, "- was the mouse moved by hand? Retrying.")
  usleep(300_000)
}
guard let calibrated else { print("CALIBRATION FAILED"); exit(1) }
origin = calibrated
// The title bar is the only expected difference from what the app reports.
print("page origin on screen:", origin, "(app reported", r.contentX, r.contentY, ")")

// Hover the first block so its handle shows.
post(.mouseMoved, point(first, dx: 0.35))
r = wait("the block handle", timeout: 5) { $0.page.handleShown && $0.page.grip != nil }
// It slides 0.2 s to a new block (Crepe's CSS): a position read on the way misses it.
usleep(350_000)
r = wait("the block handle to settle", timeout: 5) { $0.page.handleShown && $0.page.grip != nil }

let start = point(r.page.grip!)
let target = point(textBlocks(r)[1].rect!, dx: 0.4, dy: 0.85)
post(.mouseMoved, start)
usleep(200_000)
post(.leftMouseDown, start)
usleep(150_000)
let steps = 30
for i in 1...steps {
  let t = Double(i) / Double(steps)
  post(.leftMouseDragged, CGPoint(x: start.x + (target.x - start.x) * t, y: start.y + (target.y - start.y) * t))
  usleep(25_000)
}
usleep(300_000)
post(.leftMouseUp, target)
usleep(500_000)
stopIfMovedByHand()

r = wait("the page after the drop", timeout: 5) { _ in true }
print("page saw last:", r.page.lastMouse.map { "\($0.type) \($0.x),\($0.y)" } ?? "nothing")
print("AFTER:", textBlocks(r).map { $0.text! })
