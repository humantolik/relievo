// Black-box driver: the macOS accessibility tree, the keyboard and the real
// mouse, nothing else. It knows nothing about Relievo: it reads what any
// accessibility client reads and posts the events a person's hands would.
//
// A long-lived process: one JSON command per stdin line, one JSON reply per
// stdout line. Built and cached by test/blackbox/lib/driver.mjs.

import AppKit
import ApplicationServices
import Foundation

setvbuf(stdout, nil, _IOLBF, 0)

func reply(_ obj: Any) {
  let data = try! JSONSerialization.data(withJSONObject: obj, options: [])
  FileHandle.standardOutput.write(data)
  FileHandle.standardOutput.write("\n".data(using: .utf8)!)
}

// MARK: accessibility

func attr(_ el: AXUIElement, _ name: String) -> AnyObject? {
  var v: AnyObject?
  let err = AXUIElementCopyAttributeValue(el, name as CFString, &v)
  return err == .success ? v : nil
}

func str(_ v: AnyObject?) -> String? {
  if let s = v as? String { return s }
  if let n = v as? NSNumber { return n.stringValue }
  if let u = v as? URL { return u.absoluteString }
  return nil
}

func frame(_ el: AXUIElement) -> [Double]? {
  guard let p = attr(el, kAXPositionAttribute), let s = attr(el, kAXSizeAttribute) else { return nil }
  var pt = CGPoint.zero
  var sz = CGSize.zero
  AXValueGetValue(p as! AXValue, .cgPoint, &pt)
  AXValueGetValue(s as! AXValue, .cgSize, &sz)
  return [Double(pt.x), Double(pt.y), Double(sz.width), Double(sz.height)]
}

func children(_ el: AXUIElement) -> [AXUIElement] {
  return (attr(el, kAXChildrenAttribute) as? [AXUIElement]) ?? []
}

func actionNames(_ el: AXUIElement) -> [String] {
  var names: CFArray?
  AXUIElementCopyActionNames(el, &names)
  return (names as? [String]) ?? []
}

let valueLimit = 4000

func describe(_ el: AXUIElement, depth: Int, maxDepth: Int, withActions: Bool) -> [String: Any] {
  var n: [String: Any] = [:]
  n["r"] = str(attr(el, kAXRoleAttribute)) ?? ""
  if let v = str(attr(el, kAXSubroleAttribute)) { n["sr"] = v }
  if let v = str(attr(el, kAXTitleAttribute)), !v.isEmpty { n["t"] = v }
  if let v = str(attr(el, kAXDescriptionAttribute)), !v.isEmpty { n["d"] = v }
  if let v = str(attr(el, kAXRoleDescriptionAttribute)), !v.isEmpty { n["rd"] = v }
  if let v = str(attr(el, kAXHelpAttribute)), !v.isEmpty { n["h"] = v }
  if let v = str(attr(el, kAXIdentifierAttribute)), !v.isEmpty { n["id"] = v }
  if let v = str(attr(el, kAXValueAttribute)), !v.isEmpty {
    // A page's whole text (the text area) is never cut: the checks look for
    // typed text at its end.
    let limit = (n["r"] as? String) == "AXTextArea" ? 4_000_000 : valueLimit
    n["v"] = v.count > limit ? String(v.prefix(limit)) : v
  }
  if let v = str(attr(el, "AXPlaceholderValue")), !v.isEmpty { n["ph"] = v }
  if let v = str(attr(el, "AXURL")), !v.isEmpty { n["url"] = v }
  if let v = attr(el, kAXFocusedAttribute) as? Bool, v { n["foc"] = true }
  if let v = attr(el, kAXEnabledAttribute) as? Bool, !v { n["dis"] = true }
  if let v = attr(el, kAXSelectedAttribute) as? Bool, v { n["sel"] = true }
  if let v = attr(el, kAXExpandedAttribute) as? Bool { n["exp"] = v }
  if let v = attr(el, "AXDisclosing") as? Bool { n["exp"] = v }
  if let f = frame(el) { n["f"] = f }
  if withActions {
    let a = actionNames(el).filter { !$0.hasPrefix("AXShowMenu") || true }
    if !a.isEmpty { n["a"] = a }
  }
  if depth < maxDepth {
    let kids = children(el)
    if !kids.isEmpty {
      n["c"] = kids.map { describe($0, depth: depth + 1, maxDepth: maxDepth, withActions: withActions) }
    }
  }
  return n
}

func appElement(_ pid: pid_t) -> AXUIElement {
  let app = AXUIElementCreateApplication(pid)
  AXUIElementSetMessagingTimeout(app, 5.0)
  return app
}

// A path is a list of child indexes from the application element.
func resolve(_ pid: pid_t, _ path: [Int]) -> AXUIElement? {
  var el = appElement(pid)
  for i in path {
    let kids = children(el)
    if i < 0 || i >= kids.count { return nil }
    el = kids[i]
  }
  return el
}

// MARK: events

let src = CGEventSource(stateID: .hidSystemState)
var lastMouse: CGPoint? = nil

func currentMouse() -> CGPoint {
  return CGEvent(source: nil)?.location ?? .zero
}

func flagsFrom(_ names: [String]) -> CGEventFlags {
  var f: CGEventFlags = []
  for n in names {
    switch n {
    case "cmd": f.insert(.maskCommand)
    case "shift": f.insert(.maskShift)
    case "alt", "opt": f.insert(.maskAlternate)
    case "ctrl": f.insert(.maskControl)
    case "fn": f.insert(.maskSecondaryFn)
    default: break
    }
  }
  return f
}

func postMouse(_ type: CGEventType, _ p: CGPoint, _ button: CGMouseButton, clickState: Int64 = 1, flags: CGEventFlags = []) {
  let e = CGEvent(mouseEventSource: src, mouseType: type, mouseCursorPosition: p, mouseButton: button)!
  e.setIntegerValueField(.mouseEventClickState, value: clickState)
  e.flags = flags
  e.post(tap: .cghidEventTap)
  lastMouse = p
}

func moveTo(_ p: CGPoint, steps: Int = 8) {
  let start = currentMouse()
  for i in 1...max(1, steps) {
    let t = Double(i) / Double(max(1, steps))
    let q = CGPoint(x: start.x + (p.x - start.x) * t, y: start.y + (p.y - start.y) * t)
    postMouse(.mouseMoved, q, .left)
    usleep(8000)
  }
}

func click(_ p: CGPoint, button: String, count: Int, flags: CGEventFlags) {
  moveTo(p)
  usleep(60000)
  let b: CGMouseButton = button == "right" ? .right : .left
  let down: CGEventType = button == "right" ? .rightMouseDown : .leftMouseDown
  let up: CGEventType = button == "right" ? .rightMouseUp : .leftMouseUp
  for i in 1...max(1, count) {
    postMouse(down, p, b, clickState: Int64(i), flags: flags)
    usleep(40000)
    postMouse(up, p, b, clickState: Int64(i), flags: flags)
    usleep(60000)
  }
}

func drag(_ a: CGPoint, _ b: CGPoint, steps: Int, holdMs: Int) {
  moveTo(a)
  usleep(80000)
  postMouse(.leftMouseDown, a, .left)
  usleep(UInt32(holdMs) * 1000)
  for i in 1...max(1, steps) {
    let t = Double(i) / Double(max(1, steps))
    let q = CGPoint(x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t)
    postMouse(.leftMouseDragged, q, .left)
    usleep(16000)
  }
  usleep(150000)
  postMouse(.leftMouseUp, b, .left)
}

func key(_ code: CGKeyCode, flags: CGEventFlags) {
  let d = CGEvent(keyboardEventSource: src, virtualKey: code, keyDown: true)!
  d.flags = flags
  d.post(tap: .cghidEventTap)
  usleep(15000)
  let u = CGEvent(keyboardEventSource: src, virtualKey: code, keyDown: false)!
  u.flags = flags
  u.post(tap: .cghidEventTap)
  usleep(25000)
}

func typeText(_ text: String, delayMs: Int) {
  for ch in text {
    if ch == "\n" { key(36, flags: []); usleep(UInt32(delayMs) * 1000); continue }
    let units = Array(String(ch).utf16)
    let d = CGEvent(keyboardEventSource: src, virtualKey: 0, keyDown: true)!
    d.flags = []
    units.withUnsafeBufferPointer { d.keyboardSetUnicodeString(stringLength: units.count, unicodeString: $0.baseAddress) }
    d.post(tap: .cghidEventTap)
    usleep(8000)
    let u = CGEvent(keyboardEventSource: src, virtualKey: 0, keyDown: false)!
    u.flags = []
    units.withUnsafeBufferPointer { u.keyboardSetUnicodeString(stringLength: units.count, unicodeString: $0.baseAddress) }
    u.post(tap: .cghidEventTap)
    usleep(UInt32(delayMs) * 1000)
  }
}

let keyCodes: [String: CGKeyCode] = [
  "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9, "b": 11,
  "q": 12, "w": 13, "e": 14, "r": 15, "y": 16, "t": 17, "1": 18, "2": 19, "3": 20, "4": 21,
  "6": 22, "5": 23, "=": 24, "9": 25, "7": 26, "-": 27, "8": 28, "0": 29, "]": 30, "o": 31,
  "u": 32, "[": 33, "i": 34, "p": 35, "return": 36, "l": 37, "j": 38, "'": 39, "k": 40,
  ";": 41, "\\": 42, ",": 43, "/": 44, "n": 45, "m": 46, ".": 47, "tab": 48, "space": 49,
  "`": 50, "delete": 51, "escape": 53, "fwddelete": 117, "home": 115, "end": 119,
  "pageup": 116, "pagedown": 121, "left": 123, "right": 124, "down": 125, "up": 126,
  "f2": 120,
]

// MARK: windows

func cgWindows(_ pid: pid_t?) -> [[String: Any]] {
  let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
  var out: [[String: Any]] = []
  for w in list {
    let owner = (w[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value ?? -1
    if let pid = pid, owner != pid { continue }
    let b = w[kCGWindowBounds as String] as? [String: Any] ?? [:]
    out.append([
      "id": (w[kCGWindowNumber as String] as? NSNumber)?.intValue ?? 0,
      "pid": Int(owner),
      "owner": w[kCGWindowOwnerName as String] as? String ?? "",
      "name": w[kCGWindowName as String] as? String ?? "",
      "layer": (w[kCGWindowLayer as String] as? NSNumber)?.intValue ?? 0,
      "f": [b["X"] ?? 0, b["Y"] ?? 0, b["Width"] ?? 0, b["Height"] ?? 0],
    ])
  }
  return out
}

// A drag along several points: press at the first, move through the rest
// (stepping between them), pause at the last so the page under it sees the
// drag arrive, release. What a hand does when it drags something somewhere.
func dragPath(_ pts: [CGPoint], holdMs: Int, stepMs: Int, steps: Int, pauseMs: Int) {
  guard let first = pts.first else { return }
  moveTo(first)
  usleep(80000)
  postMouse(.leftMouseDown, first, .left)
  usleep(UInt32(holdMs) * 1000)
  var cur = first
  for p in pts.dropFirst() {
    for i in 1...max(1, steps) {
      let t = Double(i) / Double(max(1, steps))
      let q = CGPoint(x: cur.x + (p.x - cur.x) * t, y: cur.y + (p.y - cur.y) * t)
      postMouse(.leftMouseDragged, q, .left)
      usleep(UInt32(stepMs) * 1000)
    }
    cur = p
  }
  // A few small moves at the end, as a hand never stops dead.
  for d in [1.0, -1.0, 0.0] {
    postMouse(.leftMouseDragged, CGPoint(x: cur.x + d, y: cur.y), .left)
    usleep(UInt32(pauseMs / 3) * 1000)
  }
  postMouse(.leftMouseUp, cur, .left)
}

// MARK: the clipboard (the owner's comes back afterwards, every type of it)

var savedClipboard: [[(NSPasteboard.PasteboardType, Data)]]? = nil

func saveClipboard() -> Int {
  let pb = NSPasteboard.general
  var items: [[(NSPasteboard.PasteboardType, Data)]] = []
  for it in pb.pasteboardItems ?? [] {
    var kinds: [(NSPasteboard.PasteboardType, Data)] = []
    for t in it.types { if let d = it.data(forType: t) { kinds.append((t, d)) } }
    items.append(kinds)
  }
  savedClipboard = items
  return items.count
}

func restoreClipboard() -> Bool {
  guard let items = savedClipboard else { return false }
  let pb = NSPasteboard.general
  pb.clearContents()
  if !items.isEmpty {
    let objs: [NSPasteboardItem] = items.map { kinds in
      let it = NSPasteboardItem()
      for (t, d) in kinds { it.setData(d, forType: t) }
      return it
    }
    pb.writeObjects(objs)
  }
  savedClipboard = nil
  return true
}

// MARK: quitting the way the system does

// The quit Apple event, sent to one process (never by name), with the
// reason the system adds at logout or shutdown ("why?": rlgo, rrst, rsdn…).
// Only when this process may send it without asking anyone: the permission
// is checked first, and nothing is sent if it would show a consent prompt.
func quitEvent(_ pid: pid_t, reason: String?) -> [String: Any] {
  let target = NSAppleEventDescriptor(processIdentifier: pid)
  let perm = AEDeterminePermissionToAutomateTarget(target.aeDesc, AEEventClass(kCoreEventClass), AEEventID(kAEQuitApplication), false)
  if perm != noErr { return ["ok": false, "error": "not permitted without a prompt", "code": Int(perm)] }
  let ev = NSAppleEventDescriptor.appleEvent(withEventClass: AEEventClass(kCoreEventClass), eventID: AEEventID(kAEQuitApplication),
                                             targetDescriptor: target, returnID: AEReturnID(kAutoGenerateReturnID),
                                             transactionID: AETransactionID(kAnyTransactionID))
  if let r = reason, r.utf8.count == 4 {
    let code = r.utf8.reduce(UInt32(0)) { ($0 << 8) | UInt32($1) }
    ev.setParam(NSAppleEventDescriptor(enumCode: code), forKeyword: AEKeyword(kAEQuitReason))
  }
  let err = AESendMessage(ev.aeDesc, nil, AESendMode(kAENoReply), kAEDefaultTimeout)
  return ["ok": err == noErr, "code": Int(err)]
}

// MARK: loop

func num(_ v: Any?) -> Double { (v as? NSNumber)?.doubleValue ?? 0 }

while let line = readLine(strippingNewline: true) {
  guard let data = line.data(using: .utf8),
        let cmd = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
        let op = cmd["op"] as? String
  else { reply(["ok": false, "error": "bad command"]); continue }
  let pid = pid_t((cmd["pid"] as? NSNumber)?.int32Value ?? 0)
  switch op {
  case "trusted":
    reply(["ok": true, "trusted": AXIsProcessTrusted()])
  case "front":
    // NSWorkspace only refreshes frontmostApplication when the run loop
    // turns, and this process blocks in readLine: turn it first. The
    // accessibility system's focused application is asked too.
    RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.02))
    var fpid: pid_t = -1
    if let fa = attr(AXUIElementCreateSystemWide(), kAXFocusedApplicationAttribute) {
      AXUIElementGetPid(fa as! AXUIElement, &fpid)
    }
    let ws = NSWorkspace.shared.frontmostApplication
    if fpid <= 0 { fpid = ws?.processIdentifier ?? -1 }
    let name = NSRunningApplication(processIdentifier: fpid)?.localizedName ?? ""
    reply(["ok": true, "pid": Int(fpid), "name": name, "wsPid": Int(ws?.processIdentifier ?? -1)])
  case "mouse":
    let p = currentMouse()
    var r: [String: Any] = ["ok": true, "x": p.x, "y": p.y]
    if let l = lastMouse { r["lastX"] = l.x; r["lastY"] = l.y }
    reply(r)
  case "windows":
    reply(["ok": true, "windows": cgWindows(cmd["pid"] == nil ? nil : pid)])
  case "tree":
    let path = (cmd["path"] as? [Int]) ?? []
    guard let el = resolve(pid, path) else { reply(["ok": false, "error": "no element"]); break }
    let depth = (cmd["depth"] as? NSNumber)?.intValue ?? 60
    let acts = (cmd["actions"] as? Bool) ?? false
    reply(["ok": true, "tree": describe(el, depth: 0, maxDepth: depth, withActions: acts)])
  case "focused":
    // The element with the keyboard focus; with "depth", its subtree too, and
    // its selected children (a panel's file list: its rows aren't reachable
    // as children of the panel's column view).
    let app = appElement(pid)
    let depth = (cmd["depth"] as? NSNumber)?.intValue ?? 0
    if let f = attr(app, kAXFocusedUIElementAttribute) {
      let el = f as! AXUIElement
      var r: [String: Any] = ["ok": true, "el": describe(el, depth: 0, maxDepth: depth, withActions: depth == 0)]
      if depth > 0 {
        let sel = (attr(el, kAXSelectedChildrenAttribute) as? [AXUIElement]) ?? (attr(el, kAXSelectedRowsAttribute) as? [AXUIElement]) ?? []
        r["selected"] = sel.map { describe($0, depth: 0, maxDepth: 3, withActions: false) }
      }
      reply(r)
    } else { reply(["ok": true, "el": NSNull()]) }
  case "press", "action":
    let path = (cmd["path"] as? [Int]) ?? []
    guard let el = resolve(pid, path) else { reply(["ok": false, "error": "no element"]); break }
    let name = (cmd["action"] as? String) ?? kAXPressAction
    let err = AXUIElementPerformAction(el, name as CFString)
    reply(["ok": err == .success, "error": "\(err.rawValue)"])
  case "setattr":
    let path = (cmd["path"] as? [Int]) ?? []
    guard let el = resolve(pid, path) else { reply(["ok": false, "error": "no element"]); break }
    let name = cmd["name"] as? String ?? ""
    var val: CFTypeRef = kCFBooleanTrue
    if let b = cmd["value"] as? Bool { val = (b ? kCFBooleanTrue : kCFBooleanFalse) }
    else if let s = cmd["value"] as? String { val = s as CFString }
    let err = AXUIElementSetAttributeValue(el, name as CFString, val)
    reply(["ok": err == .success, "error": "\(err.rawValue)"])
  case "click":
    click(CGPoint(x: num(cmd["x"]), y: num(cmd["y"])), button: cmd["button"] as? String ?? "left",
          count: (cmd["count"] as? NSNumber)?.intValue ?? 1, flags: flagsFrom(cmd["flags"] as? [String] ?? []))
    reply(["ok": true])
  case "move":
    moveTo(CGPoint(x: num(cmd["x"]), y: num(cmd["y"])))
    reply(["ok": true])
  case "drag":
    drag(CGPoint(x: num(cmd["x1"]), y: num(cmd["y1"])), CGPoint(x: num(cmd["x2"]), y: num(cmd["y2"])),
         steps: (cmd["steps"] as? NSNumber)?.intValue ?? 20, holdMs: (cmd["holdMs"] as? NSNumber)?.intValue ?? 300)
    reply(["ok": true])
  case "key":
    let name = (cmd["key"] as? String ?? "").lowercased()
    guard let code = keyCodes[name] else { reply(["ok": false, "error": "unknown key \(name)"]); break }
    key(code, flags: flagsFrom(cmd["flags"] as? [String] ?? []))
    reply(["ok": true])
  case "type":
    typeText(cmd["text"] as? String ?? "", delayMs: (cmd["delayMs"] as? NSNumber)?.intValue ?? 25)
    reply(["ok": true])
  case "dragpath":
    let pts = ((cmd["points"] as? [[NSNumber]]) ?? []).map { CGPoint(x: $0[0].doubleValue, y: $0[1].doubleValue) }
    dragPath(pts, holdMs: (cmd["holdMs"] as? NSNumber)?.intValue ?? 300, stepMs: (cmd["stepMs"] as? NSNumber)?.intValue ?? 16,
             steps: (cmd["steps"] as? NSNumber)?.intValue ?? 12, pauseMs: (cmd["pauseMs"] as? NSNumber)?.intValue ?? 300)
    reply(["ok": true])
  case "clipsave":
    reply(["ok": true, "items": saveClipboard()])
  case "cliprestore":
    reply(["ok": restoreClipboard()])
  case "clipimage":
    // A PNG file's bytes on the clipboard, as a screenshot puts them there.
    guard let d = FileManager.default.contents(atPath: cmd["path"] as? String ?? "") else { reply(["ok": false, "error": "no file"]); break }
    let pb = NSPasteboard.general
    pb.clearContents()
    let ok = pb.setData(d, forType: .png)
    reply(["ok": ok])
  case "bookmark":
    // A folder's bookmark data (base64), the form in which an open panel
    // keeps the folder it starts in (NSOSPLastRootDirectory). Only made
    // here; the harness writes it into the test copy's own domain.
    let url = URL(fileURLWithPath: cmd["file"] as? String ?? "")
    if let d = try? url.bookmarkData() {
      reply(["ok": true, "data": d.base64EncodedString()])
    } else { reply(["ok": false, "error": "no bookmark for \(url.path)"]) }
  case "quitevent":
    reply(quitEvent(pid, reason: cmd["reason"] as? String))
  case "displays":
    // Every display's frame, in global points with y down (as window frames).
    var count: UInt32 = 0
    var ids = [CGDirectDisplayID](repeating: 0, count: 16)
    CGGetActiveDisplayList(16, &ids, &count)
    let frames = ids.prefix(Int(count)).map { id -> [Double] in
      let d = CGDisplayBounds(id)
      return [Double(d.origin.x), Double(d.origin.y), Double(d.size.width), Double(d.size.height)]
    }
    reply(["ok": true, "displays": frames])
  case "sheets":
    // The sheets the accessibility tree lists on the app's windows (an open
    // panel shown as a sheet), each with its window's frame.
    var found: [[String: Any]] = []
    for window in (attr(appElement(pid), kAXWindowsAttribute) as? [AXUIElement]) ?? [] {
      for child in children(window) where str(attr(child, kAXRoleAttribute)) == "AXSheet" {
        found.append(["f": frame(child) ?? [], "window": frame(window) ?? [], "title": str(attr(window, kAXTitleAttribute)) ?? ""])
      }
    }
    reply(["ok": true, "sheets": found])
  case "terminate":
    // NSRunningApplication's terminate: the standard quit request.
    let ok = NSRunningApplication(processIdentifier: pid)?.terminate() ?? false
    reply(["ok": ok])
  default:
    reply(["ok": false, "error": "unknown op \(op)"])
  }
}
