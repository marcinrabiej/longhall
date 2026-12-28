import AppKit
import LonghallCore
import UserNotifications

/// The menu bar icon: the Longhall hall mark (HallMark). All well = the plain template mark, which follows the menu bar's
/// look; otherwise the mark is dimmed and gets a dot: red when the hub is out of reach (no network, tunnel down), orange
/// when the hub's server or the agent is down or the hub answers slowly. Still checking = dimmed, no dot.
enum StatusIcon {
    static func image(for state: Overall?) -> NSImage {
        let size = NSSize(width: 18, height: 18)
        if state == .ok {
            let img = NSImage(size: size, flipped: false) { r in drawMark(r, color: .black); return true }
            img.isTemplate = true
            img.accessibilityDescription = "Longhall: hub reachable"
            return img
        }
        // drawn at display time, so labelColor follows the menu bar's light or dark look
        let img = NSImage(size: size, flipped: false) { r in
            // dimmed as a whole (a transparency layer), so the overlapping strokes do not show darker seams
            let ctx = NSGraphicsContext.current!.cgContext
            ctx.saveGState(); ctx.setAlpha(state == nil ? 0.45 : 0.6); ctx.beginTransparencyLayer(auxiliaryInfo: nil)
            drawMark(r, color: .labelColor)
            ctx.endTransparencyLayer(); ctx.restoreGState()
            if let state { drawBadge(r, color: (state == .agentDown || state == .hubServerDown || state == .slow) ? .systemOrange : .systemRed) }
            return true
        }
        img.accessibilityDescription = "Longhall: \(state?.rawValue ?? "checking")"
        return img
    }

    static func dot(_ o: Overall) -> String {
        switch o {
        case .ok: return "●"
        case .agentDown, .hubServerDown, .slow: return "◐"
        default: return "○"
        }
    }

    /// The hall figure fitted into the 18 pt square (its 52 x 47.5 units become 17 pt wide), centred.
    private static func drawMark(_ r: NSRect, color: NSColor) {
        let fb = HallMark.figureBounds
        let s = 17 / fb.width
        let x = r.midX - (fb.midX) * s
        let maxY = r.midY + fb.midY * s
        HallMark.drawFigure(in: NSRect(x: x, y: maxY - 64 * s, width: 64 * s, height: 64 * s), color: color)
    }

    /// A dot in the lower right corner, cut out of the mark so it reads on any background.
    private static func drawBadge(_ r: NSRect, color: NSColor) {
        let d: CGFloat = 7.5
        let dot = NSRect(x: r.maxX - d, y: r.minY, width: d, height: d)
        NSGraphicsContext.current?.compositingOperation = .clear
        NSBezierPath(ovalIn: dot.insetBy(dx: -1.2, dy: -1.2)).fill()
        NSGraphicsContext.current?.compositingOperation = .sourceOver
        color.setFill()
        NSBezierPath(ovalIn: dot).fill()
    }
}

/// macOS notifications (only from a real .app bundle: UNUserNotificationCenter needs one).
final class Notifier: NSObject, UNUserNotificationCenterDelegate {
    private var available: Bool { Bundle.main.bundleURL.pathExtension == "app" && Bundle.main.bundleIdentifier != nil }

    func prepare() {
        guard available else { return }
        let c = UNUserNotificationCenter.current()
        c.delegate = self
        c.requestAuthorization(options: [.alert, .sound]) { _, _ in }
    }

    func post(_ e: AlertPolicy.Event, test: Bool) {
        let title: String, body: String
        switch e {
        case .hubLost(let h, let d): title = "Longhall: connection lost"; body = [h, d].compactMap { $0 }.joined(separator: ". ")
        case .hubBack(let t): title = "Longhall: connection back"; body = "The hub is reachable again after \(describeDuration(t))."
        case .agentLost(let h): title = "Longhall: agent down"; body = h
        case .agentBack(let t): title = "Longhall: agent back"; body = "The agent answers again after \(describeDuration(t))."
        }
        guard available else { FileHandle.standardError.write(Data("notification: \(title) - \(body)\n".utf8)); return }
        let n = UNMutableNotificationContent()
        n.title = test ? "[test] \(title)" : title
        n.body = body
        if case .hubLost = e { n.sound = .default }
        let req = UNNotificationRequest(identifier: UUID().uuidString, content: n, trigger: nil)
        UNUserNotificationCenter.current().add(req)
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        completionHandler([.banner, .sound])
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                withCompletionHandler completionHandler: @escaping () -> Void) {
        DispatchQueue.main.async { (NSApp.delegate as? AppController)?.openPanel() }
        completionHandler()
    }
}
