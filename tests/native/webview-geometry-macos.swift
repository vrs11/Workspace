// Read-only geometry for a disposable test window. Never activates an app.
import AppKit
import ApplicationServices
guard CommandLine.arguments.count == 2, let pid = Int32(CommandLine.arguments[1]), AXIsProcessTrusted() else { fatalError("A PID and existing Accessibility permission are required") }
func attribute(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
    var value: CFTypeRef?
    return AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success ? value : nil
}
let app = AXUIElementCreateApplication(pid)
guard let windows = attribute(app, kAXWindowsAttribute) as? [AXUIElement] else { fatalError("No accessible test window") }
var queue = windows, index = 0
while index < queue.count && index < 2000 {
    let element = queue[index]; index += 1
    if attribute(element, kAXRoleAttribute) as? String == "AXWebArea",
       let position = attribute(element, kAXPositionAttribute), let size = attribute(element, kAXSizeAttribute) {
        var point = CGPoint.zero, dimensions = CGSize.zero
        if CFGetTypeID(position) == AXValueGetTypeID(), CFGetTypeID(size) == AXValueGetTypeID(),
           AXValueGetValue(position as! AXValue, .cgPoint, &point), AXValueGetValue(size as! AXValue, .cgSize, &dimensions),
           dimensions.width > 0, dimensions.height > 0 {
            let data = try! JSONSerialization.data(withJSONObject: ["kind": "webview", "x": point.x, "y": point.y, "width": dimensions.width, "height": dimensions.height])
            FileHandle.standardOutput.write(data + Data([10])); exit(0)
        }
    }
    if let children = attribute(element, kAXChildrenAttribute) as? [AXUIElement] { queue.append(contentsOf: children) }
}
// WebKit may not expose its accessibility subtree until assistive features are
// active. Window-server bounds still provide an unscaled global-point anchor.
let list = CGWindowListCopyWindowInfo([.optionAll, .excludeDesktopElements], kCGNullWindowID) as! [[String: Any]]
let bounds = list.filter { ($0[kCGWindowOwnerPID as String] as? Int) == Int(pid) && ($0[kCGWindowLayer as String] as? Int) == 0 }
    .compactMap { $0[kCGWindowBounds as String] as? [String: Double] }
    .filter { ($0["Width"] ?? 0) > 300 && ($0["Height"] ?? 0) > 300 }
    .max { ($0["Width"]! * $0["Height"]!) < ($1["Width"]! * $1["Height"]!) }
guard let bounds else { fatalError("No native test window bounds found") }
let data = try! JSONSerialization.data(withJSONObject: ["kind": "window", "x": bounds["X"]!, "y": bounds["Y"]!, "width": bounds["Width"]!, "height": bounds["Height"]!])
FileHandle.standardOutput.write(data + Data([10]))
