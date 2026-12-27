// Real (system) mouse and keyboard events for the real-window checks, one
// command per line on stdin, "ok" on stdout after each. Needs Accessibility
// permission for the terminal running it.
//
//   move X Y                 the pointer goes there
//   click X Y [cmd]          a left click, with Cmd held if asked
//   middle X Y               a click with the middle button
//   press X Y                the left button goes down there
//   dragto X Y [quick]       the pressed pointer travels there in small steps (quick: three)
//   release X Y              the left button comes up there
//   key CODE [cmd] [shift] [opt] [ctrl]   a key by its position (a virtual key code)
//   text STRING              types the rest of the line, whatever the layout
//   scroll LINES             the wheel; a negative number scrolls down
//   activate PID             brings the app to the front
//   image PATH               puts the image file on the clipboard
//   location                 prints where the pointer is
//   window PID               prints the id of that app's main window
//   windows                  prints every window on screen (id, pid, size, layer, place, owner, title)
//   sheets PID               prints each sheet on that app's windows, with the window's frame
//   act PID NAME             presses the button, radio button or menu item of that name (accessibility, no mouse): "acted ROLE" or "not found"
//   parts PID                prints what the app's windows hold: "part ROLE|NAME|VALUE" each
//   displays                 prints each display's frame (global points, y down)
//   screen                   prints "locked" or "asleep" when no window can show
//   layouts                  prints "layout ID|NAME" per enabled keyboard layout, and "current ID"
//   layout ID                selects that keyboard layout

import AppKit
import Carbon
import CoreGraphics
import Foundation

guard AXIsProcessTrusted() else {
  print("NO ACCESSIBILITY PERMISSION")
  exit(3)
}

// Mouse movement this tool didn't send: the pointer isn't where it last put it.
// It prints "foreign X Y" once, and the driver stops the run (the owner's rule,
// CLAUDE.md): a run someone moved the mouse in says nothing about the app.
let watched = NSLock()
var expected: CGPoint? = nil
var lastSent = Date()
var reported = false

func sent(_ p: CGPoint) {
  watched.lock()
  expected = p
  lastSent = Date()
  watched.unlock()
}

Thread.detachNewThread {
  while true {
    usleep(50_000)
    watched.lock()
    let want = expected
    let settled = Date().timeIntervalSince(lastSent) > 0.25
    let already = reported
    watched.unlock()
    guard let want, settled, !already, let at = CGEvent(source: nil)?.location else { continue }
    if hypot(at.x - want.x, at.y - want.y) > 3 {
      watched.lock()
      reported = true
      watched.unlock()
      print("foreign \(at.x) \(at.y), expected \(want.x) \(want.y)")
      fflush(stdout)
    }
  }
}

func mouse(_ type: CGEventType, _ p: CGPoint, flags: CGEventFlags = [], clicks: Int64 = 1, button: CGMouseButton = .left) {
  sent(p)
  guard let e = CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: p, mouseButton: button) else { return }
  e.flags = flags
  if type != .mouseMoved { e.setIntegerValueField(.mouseEventClickState, value: clicks) }
  e.post(tap: .cghidEventTap)
}

func keyFlags(_ words: ArraySlice<String>) -> CGEventFlags {
  var flags: CGEventFlags = []
  if words.contains("cmd") { flags.insert(.maskCommand) }
  if words.contains("shift") { flags.insert(.maskShift) }
  if words.contains("opt") { flags.insert(.maskAlternate) }
  if words.contains("ctrl") { flags.insert(.maskControl) }
  return flags
}

func attribute(_ el: AXUIElement, _ name: String) -> AnyObject? {
  var v: AnyObject?
  return AXUIElementCopyAttributeValue(el, name as CFString, &v) == .success ? v : nil
}

/// Every element of the app's windows (and of what hangs on them), outermost first.
func everyPart(_ pid: pid_t, _ look: (AXUIElement, String, String) -> Bool) {
  let app = AXUIElementCreateApplication(pid)
  // (A web page tells its parts only to who asks for them so.)
  AXUIElementSetAttributeValue(app, "AXManualAccessibility" as CFString, kCFBooleanTrue)
  func go(_ el: AXUIElement, _ depth: Int) -> Bool {
    let role = attribute(el, kAXRoleAttribute) as? String ?? ""
    let names = [kAXTitleAttribute, kAXDescriptionAttribute, kAXValueAttribute].compactMap { attribute(el, $0) as? String }.filter { !$0.isEmpty }
    if look(el, role, names.first ?? "") { return true }
    guard depth < 40 else { return false }
    return ((attribute(el, kAXChildrenAttribute) as? [AXUIElement]) ?? []).contains { go($0, depth + 1) }
  }
  for window in (attribute(app, kAXWindowsAttribute) as? [AXUIElement]) ?? [] where go(window, 0) { return }
}

/// Where the pressed pointer is (`press`, `dragto`).
var pressedAt = CGPoint.zero

while let line = readLine() {
  let words = line.split(separator: " ").map(String.init)
  guard let command = words.first else { continue }
  switch command {
  case "move":
    mouse(.mouseMoved, CGPoint(x: Double(words[1])!, y: Double(words[2])!))
  case "click":
    let p = CGPoint(x: Double(words[1])!, y: Double(words[2])!)
    let flags = keyFlags(words[3...])
    mouse(.mouseMoved, p)
    usleep(120_000)
    mouse(.leftMouseDown, p, flags: flags)
    usleep(60_000)
    mouse(.leftMouseUp, p, flags: flags)
  case "middle":
    // A click with the middle button (the wheel).
    let p = CGPoint(x: Double(words[1])!, y: Double(words[2])!)
    mouse(.mouseMoved, p)
    usleep(120_000)
    mouse(.otherMouseDown, p, button: .center)
    usleep(60_000)
    mouse(.otherMouseUp, p, button: .center)
  case "press":
    let p = CGPoint(x: Double(words[1])!, y: Double(words[2])!)
    mouse(.mouseMoved, p)
    usleep(120_000)
    mouse(.leftMouseDown, p)
    pressedAt = p
    usleep(120_000)
  case "dragto":
    let target = CGPoint(x: Double(words[1])!, y: Double(words[2])!)
    let steps = words.contains("quick") ? 3 : 20
    for i in 1...steps {
      let t = Double(i) / Double(steps)
      mouse(.leftMouseDragged, CGPoint(x: pressedAt.x + (target.x - pressedAt.x) * t, y: pressedAt.y + (target.y - pressedAt.y) * t))
      usleep(words.contains("quick") ? 8_000 : 20_000)
    }
    pressedAt = target
  case "release":
    mouse(.leftMouseUp, CGPoint(x: Double(words[1])!, y: Double(words[2])!))
  case "key":
    let code = CGKeyCode(words[1])!
    let flags = keyFlags(words[2...])
    for down in [true, false] {
      let e = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: down)
      // An arrow has marks of its own (fn, the number pad): without them macOS
      // doesn't take ⌃⌘→ for its own keys, and the check would prove nothing. Only
      // on an arrow: left on the next ⌘V, they made it a key no menu knows.
      e?.flags = (123...126).contains(code) ? flags.union([.maskSecondaryFn, .maskNumericPad]) : flags
      e?.post(tap: .cghidEventTap)
      usleep(30_000)
    }
  case "text":
    let text = String(line.dropFirst("text ".count))
    for scalar in text.utf16 {
      for down in [true, false] {
        let e = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: down)
        var unit = scalar
        e?.keyboardSetUnicodeString(stringLength: 1, unicodeString: &unit)
        // A Cmd from an earlier key would turn this into a shortcut.
        e?.flags = []
        e?.post(tap: .cghidEventTap)
      }
      usleep(25_000)
    }
  case "scroll":
    CGEvent(scrollWheelEvent2Source: nil, units: .line, wheelCount: 1, wheel1: Int32(words[1])!, wheel2: 0, wheel3: 0)?.post(tap: .cghidEventTap)
  case "activate":
    NSRunningApplication(processIdentifier: pid_t(words[1])!)?.activate()
  case "image":
    let path = String(line.dropFirst("image ".count))
    let board = NSPasteboard.general
    board.clearContents()
    if let image = NSImage(contentsOfFile: path) { board.writeObjects([image]) }
  case "window":
    let owner = Int(words[1])!
    let list = (CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]) ?? []
    let found = list.first { ($0[kCGWindowOwnerPID as String] as? Int) == owner && ($0[kCGWindowLayer as String] as? Int) == 0 }
    if let id = found?[kCGWindowNumber as String] as? Int { print("window \(id)") }
  case "windows":
    // Every window on screen, at every layer (a panel's layer is the panel's
    // business): "win ID PID WIDTHxHEIGHT LAYER X,Y|OWNER|TITLE".
    let list = (CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]) ?? []
    for w in list {
      let bounds = w[kCGWindowBounds as String] as? [String: Double] ?? [:]
      let id = w[kCGWindowNumber as String] as? Int ?? 0
      let pid = w[kCGWindowOwnerPID as String] as? Int ?? 0
      let layer = w[kCGWindowLayer as String] as? Int ?? 0
      print("win \(id) \(pid) \(Int(bounds["Width"] ?? 0))x\(Int(bounds["Height"] ?? 0)) \(layer) \(Int(bounds["X"] ?? 0)),\(Int(bounds["Y"] ?? 0))|\(w[kCGWindowOwnerName as String] as? String ?? "")|\(w[kCGWindowName as String] as? String ?? "")")
    }
  case "sheets":
    // The accessibility tree's sheets on the app's windows (an open panel
    // shown as a sheet): "sheet X Y W H|WINDOW X Y W H".
    let app = AXUIElementCreateApplication(pid_t(words[1])!)
    func value(_ el: AXUIElement, _ name: String) -> AnyObject? {
      var v: AnyObject?
      return AXUIElementCopyAttributeValue(el, name as CFString, &v) == .success ? v : nil
    }
    func frame(_ el: AXUIElement) -> String {
      var pt = CGPoint.zero
      var sz = CGSize.zero
      if let p = value(el, kAXPositionAttribute) { AXValueGetValue(p as! AXValue, .cgPoint, &pt) }
      if let s = value(el, kAXSizeAttribute) { AXValueGetValue(s as! AXValue, .cgSize, &sz) }
      return "\(Int(pt.x)) \(Int(pt.y)) \(Int(sz.width)) \(Int(sz.height))"
    }
    for window in (value(app, kAXWindowsAttribute) as? [AXUIElement]) ?? [] {
      for child in (value(window, kAXChildrenAttribute) as? [AXUIElement]) ?? [] where (value(child, kAXRoleAttribute) as? String) == "AXSheet" {
        print("sheet \(frame(child))|\(frame(window))")
      }
    }
  case "act":
    let name = line.split(separator: " ", maxSplits: 2)[2]
    var acted = "not found"
    everyPart(pid_t(words[1])!) { el, role, title in
      guard ["AXButton", "AXRadioButton", "AXMenuButton", "AXPopUpButton", "AXMenuItem"].contains(role), title == name || title.hasPrefix(name + "\u{2026}") else { return false }
      acted = "acted \(role)"
      return AXUIElementPerformAction(el, kAXPressAction as CFString) == .success || AXUIElementPerformAction(el, kAXShowMenuAction as CFString) == .success
    }
    print(acted)
  case "parts":
    everyPart(pid_t(words[1])!) { el, role, title in
      print("part \(role)|\(title.prefix(60))|\((attribute(el, kAXValueAttribute) as? String ?? "").prefix(60))")
      return false
    }
  case "displays":
    var count: UInt32 = 0
    var ids = [CGDirectDisplayID](repeating: 0, count: 16)
    CGGetActiveDisplayList(16, &ids, &count)
    for id in ids.prefix(Int(count)) {
      let b = CGDisplayBounds(id)
      print("display \(Int(b.origin.x)) \(Int(b.origin.y)) \(Int(b.size.width)) \(Int(b.size.height))")
    }
  case "layouts":
    func property(_ source: TISInputSource, _ key: CFString) -> String {
      guard let p = TISGetInputSourceProperty(source, key) else { return "" }
      return Unmanaged<CFString>.fromOpaque(p).takeUnretainedValue() as String
    }
    let filter = [kTISPropertyInputSourceCategory as String: kTISCategoryKeyboardInputSource as String] as CFDictionary
    for source in TISCreateInputSourceList(filter, false)?.takeRetainedValue() as? [TISInputSource] ?? [] {
      print("layout \(property(source, kTISPropertyInputSourceID))|\(property(source, kTISPropertyLocalizedName))")
    }
    print("current \(property(TISCopyCurrentKeyboardInputSource().takeRetainedValue(), kTISPropertyInputSourceID))")
  case "layout":
    let filter = [kTISPropertyInputSourceID as String: words[1]] as CFDictionary
    if let source = (TISCreateInputSourceList(filter, false)?.takeRetainedValue() as? [TISInputSource])?.first {
      TISSelectInputSource(source)
    }
  case "screen":
    let session = CGSessionCopyCurrentDictionary() as? [String: Any] ?? [:]
    if session["CGSSessionScreenIsLocked"] != nil { print("screen locked") }
    else if CGDisplayIsAsleep(CGMainDisplayID()) != 0 { print("screen asleep") }
  case "location":
    let p = CGEvent(source: nil)?.location ?? .zero
    print("at \(p.x) \(p.y)")
  default:
    print("unknown \(command)")
  }
  print("ok")
  fflush(stdout)
}
