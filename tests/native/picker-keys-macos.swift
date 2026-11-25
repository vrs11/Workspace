// Send keys only to the disposable fixture selected by its test runner.
import AppKit
import ApplicationServices
let keys: [String: CGKeyCode] = ["ArrowDown": 125, "ArrowUp": 126, "Enter": 36, "Escape": 53]
guard CommandLine.arguments.count == 3,
      let pid = Int32(CommandLine.arguments[1]),
      let key = keys[CommandLine.arguments[2]], AXIsProcessTrusted()
else { fatalError("A fixture PID, supported key and existing Accessibility permission are required") }
let source = CGEventSource(stateID: .privateState)
for down in [true, false] {
    let event = CGEvent(keyboardEventSource: source, virtualKey: key, keyDown: down)!
    event.flags = []
    event.postToPid(pid)
    Thread.sleep(forTimeInterval: 0.03)
}
