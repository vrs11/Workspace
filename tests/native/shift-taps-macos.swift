// Target only the disposable desktop fixture PID supplied by its test runner.
import AppKit
import ApplicationServices

guard CommandLine.arguments.count == 2, let pid = Int32(CommandLine.arguments[1]),
      AXIsProcessTrusted() else { fatalError("Native keyboard test unavailable") }
let source = CGEventSource(stateID: .privateState)
for _ in 0..<2 {
    for down in [true, false] {
        let event = CGEvent(keyboardEventSource: source, virtualKey: 56, keyDown: down)!
        event.type = .flagsChanged
        event.flags = down ? .maskShift : []
        event.postToPid(pid)
        Thread.sleep(forTimeInterval: 0.04)
    }
}
