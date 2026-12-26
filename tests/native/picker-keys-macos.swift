// Send keys only to the disposable fixture selected by its test runner.
import AppKit
import ApplicationServices
if CommandLine.arguments == [CommandLine.arguments[0], "--available"] {
    print(AXIsProcessTrusted()); exit(0)
}
let keys: [String: CGKeyCode] = [
    "ArrowDown": 125, "ArrowUp": 126, "Enter": 36, "Escape": 53, "Cmd+A": 0, "Cmd+C": 8,
]
guard CommandLine.arguments.count == 3,
      let pid = Int32(CommandLine.arguments[1]),
      let key = keys[CommandLine.arguments[2]], AXIsProcessTrusted()
else { fatalError("A fixture PID, supported key and existing Accessibility permission are required") }
let source = CGEventSource(stateID: .privateState)
for down in [true, false] {
    let event = CGEvent(keyboardEventSource: source, virtualKey: key, keyDown: down)!
    event.flags = CommandLine.arguments[2].hasPrefix("Cmd+") ? .maskCommand : []
    event.postToPid(pid)
    Thread.sleep(forTimeInterval: 0.03)
}
