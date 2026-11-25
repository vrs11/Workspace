// Target only the disposable desktop fixture supplied by its test runner.
import AppKit
import ApplicationServices

guard CommandLine.arguments.count == 6,
      let pid = Int32(CommandLine.arguments[1]), AXIsProcessTrusted(),
      let sx = Double(CommandLine.arguments[2]), let sy = Double(CommandLine.arguments[3]),
      let ex = Double(CommandLine.arguments[4]), let ey = Double(CommandLine.arguments[5])
else { fatalError("A fixture PID, coordinates and existing Accessibility permission are required") }
let source = CGEventSource(stateID: .privateState)
// Mouse events need normal WindowServer routing to reach WebKit. Refuse to
// post unless both endpoints hit this fixture's frontmost ordinary window.
func fixtureOwns(_ x: Double, _ y: Double) -> Bool {
    let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as! [[String: Any]]
    for window in windows where (window[kCGWindowLayer as String] as? Int) == 0 {
        guard let bounds = window[kCGWindowBounds as String] as? [String: Double],
              let left = bounds["X"], let top = bounds["Y"],
              let width = bounds["Width"], let height = bounds["Height"] else { continue }
        if CGRect(x: left, y: top, width: width, height: height).contains(CGPoint(x: x, y: y)) {
            return (window[kCGWindowOwnerPID as String] as? Int) == Int(pid)
        }
    }
    return false
}
guard fixtureOwns(sx, sy), fixtureOwns(ex, ey) else { fatalError("Native mouse points are not on the foreground fixture") }
func shift(_ down: Bool) {
    let event = CGEvent(keyboardEventSource: source, virtualKey: 56, keyDown: down)!
    event.type = .flagsChanged
    event.flags = down ? .maskShift : []
    event.postToPid(pid)
}
func mouse(_ type: CGEventType, _ x: Double, _ y: Double) {
    let event = CGEvent(mouseEventSource: source, mouseType: type,
                        mouseCursorPosition: CGPoint(x: x, y: y), mouseButton: .left)!
    event.flags = .maskShift
    event.setIntegerValueField(.mouseEventClickState, value: 1)
    event.post(tap: .cghidEventTap)
    Thread.sleep(forTimeInterval: 0.025)
}
shift(true)
mouse(.mouseMoved, sx, sy)
mouse(.leftMouseDown, sx, sy)
for step in 1...12 {
    let ratio = Double(step) / 12
    mouse(.leftMouseDragged, sx + (ex - sx) * ratio, sy + (ey - sy) * ratio)
}
mouse(.leftMouseUp, ex, ey)
shift(false)
