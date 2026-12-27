// What the running app costs, asked of macOS itself (no sudo): one command per
// line on stdin, the answer as one line of JSON, for weight.mjs.
//
//   family PID              the app's process and the web processes that belong to it:
//                           name, processor time (ms), graphics time (ms), memory (bytes),
//                           bytes written, wakeups, instructions, each since the process began
//   windowserver            processor and graphics time (ms) of macOS's own window drawing
//   device                  the graphics chip's "Device Utilization %", all programs together
//   usable PID TEXT         waits until the window shows TEXT; ms since the process began
//   window PID              the id and frame of its main window
//   front PID               whether that app has the keyboard
//   focus PID               the role of what has the keyboard in that app
//   cover X Y W H           a plain window of this program over that frame, in front
//   uncover                 takes it away
//   behind PID KIND [FILE]  a plain window of this program right under that app's window, a
//                           little larger than it: `photo FILE`, `video FILE` (looped,
//                           muted) or `none` (takes it away)
//   press PID TEXT          presses the button, link or choice of that app whose name holds TEXT,
//                           as a screen reader does: no mouse, and nothing in front is touched
//   type PID MS TEXT        types TEXT into that app alone, a letter each MS ms
//   key PID CODE [cmd] [shift] [opt] [ctrl]
//   move X Y                the pointer goes there
//   wheel DY N MS           N turns of the wheel where the pointer is, DY points each
//   pointer                 where the pointer is

import AppKit
import AVFoundation
import CoreGraphics
import Darwin
import Foundation

var timebase = mach_timebase_info_data_t()
mach_timebase_info(&timebase)
let toMs = { (ticks: UInt64) in Double(ticks) * Double(timebase.numer) / Double(timebase.denom) / 1e6 }

func usage(_ pid: pid_t) -> rusage_info_v6? {
  var info = rusage_info_v6()
  let ok = withUnsafeMutablePointer(to: &info) {
    $0.withMemoryRebound(to: rusage_info_t?.self, capacity: 1) { proc_pid_rusage(pid, RUSAGE_INFO_V6, $0) }
  }
  return ok == 0 ? info : nil
}

/// Whom macOS holds responsible for a process: the app, for its web processes.
typealias Responsible = @convention(c) (pid_t) -> pid_t
let responsible = unsafeBitCast(dlsym(UnsafeMutableRawPointer(bitPattern: -2), "responsibility_get_pid_responsible_for_pid"), to: Responsible.self)

func pids() -> [pid_t] {
  var all = [pid_t](repeating: 0, count: 8192)
  let bytes = proc_listallpids(&all, Int32(all.count * MemoryLayout<pid_t>.size))
  return all.prefix(Int(max(0, bytes))).filter { $0 > 0 }
}

func name(_ pid: pid_t) -> String {
  var buffer = [CChar](repeating: 0, count: 4096)
  return proc_pidpath(pid, &buffer, 4096) > 0 ? (String(cString: buffer) as NSString).lastPathComponent : "?"
}

/// Graphics time of every process (ms), as the graphics driver counts it.
func graphics() -> [pid_t: Double] {
  var out: [pid_t: Double] = [:]
  var iterator: io_iterator_t = 0
  guard let match = IOServiceMatching("IOAccelerator"), IOServiceGetMatchingServices(kIOMainPortDefault, match, &iterator) == KERN_SUCCESS else { return out }
  while case let service = IOIteratorNext(iterator), service != 0 {
    var children: io_iterator_t = 0
    IORegistryEntryGetChildIterator(service, kIOServicePlane, &children)
    while case let child = IOIteratorNext(children), child != 0 {
      if let creator = IORegistryEntryCreateCFProperty(child, "IOUserClientCreator" as CFString, nil, 0)?.takeRetainedValue() as? String,
        let pid = pid_t(creator.dropFirst(4).prefix { $0 != "," }),
        let used = IORegistryEntryCreateCFProperty(child, "AppUsage" as CFString, nil, 0)?.takeRetainedValue() as? [[String: Any]] {
        out[pid, default: 0] += used.reduce(0) { $0 + (($1["accumulatedGPUTime"] as? NSNumber)?.doubleValue ?? 0) } / 1e6
      }
      IOObjectRelease(child)
    }
    IOObjectRelease(children)
    IOObjectRelease(service)
  }
  IOObjectRelease(iterator)
  return out
}

func device() -> Int? {
  var iterator: io_iterator_t = 0
  guard let match = IOServiceMatching("IOAccelerator"), IOServiceGetMatchingServices(kIOMainPortDefault, match, &iterator) == KERN_SUCCESS else { return nil }
  defer { IOObjectRelease(iterator) }
  while case let service = IOIteratorNext(iterator), service != 0 {
    defer { IOObjectRelease(service) }
    let stats = IORegistryEntryCreateCFProperty(service, "PerformanceStatistics" as CFString, nil, 0)?.takeRetainedValue() as? [String: Any]
    if let used = stats?["Device Utilization %"] as? NSNumber { return used.intValue }
  }
  return nil
}

func ask(_ el: AXUIElement, _ attribute: String) -> AnyObject? {
  var v: AnyObject?
  return AXUIElementCopyAttributeValue(el, attribute as CFString, &v) == .success ? v : nil
}

func holds(_ el: AXUIElement, _ text: String, _ depth: Int) -> Bool {
  if (ask(el, kAXValueAttribute) as? String)?.contains(text) == true { return true }
  guard depth > 0 else { return false }
  return ((ask(el, kAXChildrenAttribute) as? [AXUIElement]) ?? []).contains { holds($0, text, depth - 1) }
}

/// The app's window that is on the screen, the largest (WebKit has empty ones of its own that never show).
func mainWindow(_ owner: pid_t) -> (id: Int, frame: [Double])? {
  let list = (CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]) ?? []
  let own = list.filter { ($0[kCGWindowOwnerPID as String] as? Int) == Int(owner) && ($0[kCGWindowLayer as String] as? Int) == 0 }
  let framed = own.map { w -> (id: Int, frame: [Double]) in
    let b = w[kCGWindowBounds as String] as? [String: Double] ?? [:]
    return (w[kCGWindowNumber as String] as? Int ?? 0, [b["X"] ?? 0, b["Y"] ?? 0, b["Width"] ?? 0, b["Height"] ?? 0])
  }
  return framed.max { $0.frame[2] * $0.frame[3] < $1.frame[2] * $1.frame[3] }
}

func flags(_ words: ArraySlice<String>) -> CGEventFlags {
  var out: CGEventFlags = []
  if words.contains("cmd") { out.insert(.maskCommand) }
  if words.contains("shift") { out.insert(.maskShift) }
  if words.contains("opt") { out.insert(.maskAlternate) }
  if words.contains("ctrl") { out.insert(.maskControl) }
  return out
}

func answer(_ value: [String: Any]) {
  let data = try! JSONSerialization.data(withJSONObject: value, options: [.sortedKeys])
  print(String(data: data, encoding: .utf8)!)
  fflush(stdout)
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
var covering: NSWindow?
var behind: NSWindow?
var playing: (AVQueuePlayer, AVPlayerLooper)?

func run(_ line: String) {
  let words = line.split(separator: " ").map(String.init)
  guard let command = words.first else { return answer([:]) }
  let pid = words.count > 1 ? pid_t(words[1]) ?? 0 : 0
  switch command {
  case "family":
    let gpu = graphics()
    let mine = pids().filter { $0 == pid || responsible($0) == pid }
    answer(["processes": mine.compactMap { p -> [String: Any]? in
      guard let u = usage(p) else { return nil }
      return [
        "pid": Int(p), "name": name(p), "cpu": toMs(u.ri_user_time + u.ri_system_time), "gpu": gpu[p] ?? 0,
        "memory": u.ri_phys_footprint, "most": u.ri_lifetime_max_phys_footprint, "written": u.ri_diskio_byteswritten, "instructions": u.ri_instructions, "wakeups": u.ri_pkg_idle_wkups + u.ri_interrupt_wkups,
      ]
    }])
  case "windowserver":
    let gpu = graphics()
    let server = pids().first { name($0) == "WindowServer" } ?? 0
    answer(["pid": Int(server), "gpu": gpu[server] ?? 0])
  case "device":
    answer(["percent": device() ?? -1])
  case "usable":
    let text = words[2...].joined(separator: " ")
    let element = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(element, 2)
    let until = Date().addingTimeInterval(60)
    while Date() < until {
      if ((ask(element, kAXWindowsAttribute) as? [AXUIElement]) ?? []).contains(where: { holds($0, text, 30) }), let u = usage(pid) {
        return answer(["ms": toMs(mach_absolute_time() - u.ri_proc_start_abstime)])
      }
      usleep(10_000)
    }
    answer(["error": "the window never showed it"])
  case "window":
    if let w = mainWindow(pid) { answer(["id": w.id, "frame": w.frame]) } else { answer(["error": "no window"]) }
  case "front":
    answer(["front": NSWorkspace.shared.frontmostApplication?.processIdentifier == pid])
  case "focus":
    let focused = ask(AXUIElementCreateApplication(pid), kAXFocusedUIElementAttribute)
    answer(["role": focused.flatMap { ask($0 as! AXUIElement, kAXRoleAttribute) as? String } ?? ""])
  case "cover":
    // (AppKit counts from the bottom of the main screen.)
    let n = words[1...].compactMap(Double.init)
    let height = NSScreen.screens[0].frame.height
    let window = NSWindow(contentRect: NSRect(x: n[0] - 10, y: height - n[1] - n[3] - 10, width: n[2] + 20, height: n[3] + 20), styleMask: [.borderless], backing: .buffered, defer: false)
    window.backgroundColor = .darkGray
    window.isOpaque = true
    window.orderFrontRegardless()
    app.activate(ignoringOtherApps: true)
    covering = window
    answer(["ok": true])
  case "uncover":
    covering?.orderOut(nil)
    covering = nil
    answer(["ok": true])
  case "behind":
    playing?.0.pause()
    playing = nil
    behind?.orderOut(nil)
    behind = nil
    guard words.count > 2, words[2] != "none" else { return answer(["ok": true]) }
    guard let over = mainWindow(pid) else { return answer(["error": "no window"]) }
    let file = words.count > 3 ? words[3...].joined(separator: " ") : ""
    let (n, height) = (over.frame, NSScreen.screens[0].frame.height)
    let window = NSWindow(contentRect: NSRect(x: n[0] - 60, y: height - n[1] - n[3] - 60, width: n[2] + 120, height: n[3] + 120), styleMask: [.borderless], backing: .buffered, defer: false)
    window.isOpaque = true
    window.backgroundColor = .gray
    let view = NSView(frame: NSRect(origin: .zero, size: window.frame.size))
    view.wantsLayer = true
    if words[2] == "video" {
      let player = AVQueuePlayer()
      let looper = AVPlayerLooper(player: player, templateItem: AVPlayerItem(url: URL(fileURLWithPath: file)))
      player.isMuted = true
      let layer = AVPlayerLayer(player: player)
      layer.frame = view.bounds
      layer.videoGravity = .resizeAspectFill
      view.layer?.addSublayer(layer)
      player.play()
      playing = (player, looper)
    } else {
      view.layer?.contents = NSImage(contentsOfFile: file)
      view.layer?.contentsGravity = .resizeAspectFill
    }
    window.contentView = view
    // (Never in front: right under the app's own window.)
    window.order(.below, relativeTo: over.id)
    behind = window
    answer(["ok": true])
  case "press":
    let text = words[2...].joined(separator: " ")
    let element = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(element, 2)
    func named(_ el: AXUIElement, _ depth: Int) -> AXUIElement? {
      if depth == 0 { return nil }
      if ["AXButton", "AXLink", "AXRadioButton", "AXCheckBox"].contains(ask(el, kAXRoleAttribute) as? String ?? ""),
        [kAXTitleAttribute, kAXDescriptionAttribute].contains(where: { (ask(el, $0) as? String)?.contains(text) == true }) || holds(el, text, 4) { return el }
      for child in (ask(el, kAXChildrenAttribute) as? [AXUIElement]) ?? [] {
        if let hit = named(child, depth - 1) { return hit }
      }
      return nil
    }
    for window in (ask(element, kAXWindowsAttribute) as? [AXUIElement]) ?? [] {
      if let hit = named(window, 40) { return answer(["ok": AXUIElementPerformAction(hit, kAXPressAction as CFString) == .success]) }
    }
    answer(["error": "nothing to press is named \(text)"])
  case "type":
    let pause = UInt32(words[2])! * 1000
    let text = String(line.split(separator: " ", maxSplits: 3)[3])
    for unit in text.utf16 {
      for down in [true, false] {
        let e = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: down)
        var one = unit
        e?.keyboardSetUnicodeString(stringLength: 1, unicodeString: &one)
        e?.flags = []
        e?.postToPid(pid)
      }
      usleep(pause)
    }
    answer(["ok": true])
  case "key":
    for down in [true, false] {
      let e = CGEvent(keyboardEventSource: nil, virtualKey: CGKeyCode(words[2])!, keyDown: down)
      e?.flags = flags(words[3...])
      e?.postToPid(pid)
      usleep(20_000)
    }
    answer(["ok": true])
  case "move":
    CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: CGPoint(x: Double(words[1])!, y: Double(words[2])!), mouseButton: .left)?.post(tap: .cghidEventTap)
    answer(["ok": true])
  case "wheel":
    let n = words[1...].compactMap(Double.init)
    for _ in 0..<Int(n[1]) {
      CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 1, wheel1: Int32(n[0]), wheel2: 0, wheel3: 0)?.post(tap: .cghidEventTap)
      usleep(UInt32(n[2] * 1000))
    }
    answer(["ok": true])
  case "pointer":
    let p = CGEvent(source: nil)?.location ?? .zero
    answer(["x": p.x, "y": p.y])
  default:
    answer(["error": "unknown \(command)"])
  }
}

// The commands are read on a thread of their own and done on the main one, where the
// covering window lives; between them the main thread sleeps.
Thread.detachNewThread {
  while let line = readLine() {
    DispatchQueue.main.sync { run(line) }
  }
  exit(0)
}
app.run()
