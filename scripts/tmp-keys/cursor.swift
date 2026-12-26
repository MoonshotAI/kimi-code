import CoreGraphics
import Foundation
let dir = CommandLine.arguments[1]
let codes: [CGKeyCode] = [0, 11, 8, 2, 14, 3, 5, 4, 34, 38, 40, 37, 46, 45, 31, 35, 12, 15, 1, 17, 32, 9, 13, 7, 16, 6]
let source = CGEventSource(stateID: .hidSystemState)
func mouse(_ type: CGEventType, _ p: CGPoint) { CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: p, mouseButton: .left)?.post(tap: .cghidEventTap) }
while true {
  if FileManager.default.fileExists(atPath: dir + "/cmd.txt") {
    usleep(10_000)
    let n = try! String(contentsOfFile: dir + "/cmd.txt", encoding: .utf8).split(separator: " ").map { Int($0.trimmingCharacters(in: .whitespacesAndNewlines))! }
    try? FileManager.default.removeItem(atPath: dir + "/cmd.txt")
    let input = CGPoint(x: n[0], y: n[1])
    if n[0] != -1 {
    mouse(.mouseMoved, input); usleep(40_000)
    mouse(.leftMouseDown, input); mouse(.leftMouseUp, input); usleep(60_000)
    mouse(.mouseMoved, CGPoint(x: n[2], y: n[3]))
    }
    for i in 0..<n[4] {
      CGEvent(keyboardEventSource: source, virtualKey: codes[i % 26], keyDown: true)?.post(tap: .cghidEventTap)
      CGEvent(keyboardEventSource: source, virtualKey: codes[i % 26], keyDown: false)?.post(tap: .cghidEventTap)
      usleep(30_000)
    }
    try! "done".write(toFile: dir + "/done.txt", atomically: true, encoding: .utf8)
  }
  usleep(10_000)
}
