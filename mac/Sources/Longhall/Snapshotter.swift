import AppKit
import WebKit
import LonghallCore

/// --snapshot DIR (test runs): loads the panel in an offscreen window and writes what it shows, then the outage notice for
/// each kind of outage, as PNG files - a check of the window without putting anything on the screen or in a browser.
final class Snapshotter {
    let controller: AppController
    let dir: URL
    private var panel: PanelWindowController!

    init(controller: AppController, dir: URL) { self.controller = controller; self.dir = dir }

    func run() {
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        panel = PanelWindowController(controller: controller, offscreen: true)
        panel.window?.orderBack(nil)
        waitForHub(deadline: Date().addingTimeInterval(60))
    }

    private func waitForHub(deadline: Date) {
        if controller.assessment?.hub == .reachable || Date() > deadline {
            report("hub: \(controller.assessment?.hub.rawValue ?? "unknown")")
            panel.load()
            DispatchQueue.main.asyncAfter(deadline: .now() + 6) { self.shootPanel() }
            return
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 1) { self.waitForHub(deadline: deadline) }
    }

    private func shootPanel() {
        let cfg = WKSnapshotConfiguration()
        panel.webView.takeSnapshot(with: cfg) { img, err in
            if let img { self.write(img, "panel.png") } else { self.report("panel snapshot failed: \(err.map { "\($0)" } ?? "?")") }
            self.report("panel url: \(self.panel.webView.url?.absoluteString ?? "-") title: \(self.panel.webView.title ?? "-")")
            self.shootOverlays()
        }
    }

    private func shootOverlays() {
        let since = Date().addingTimeInterval(-95)
        let cases: [(String, Observation)] = [
            ("overlay-tunnel-down.png", Observation(networkUp: true,
                tunnel: TunnelState(state: "unreachable", since: since, detail: "The hub does not answer from this network (the connection attempt timed out after 8 s).",
                                    error: "ssh: connect to host hub port 22: Operation timed out", attempt: 3, next: Date().timeIntervalSince1970 + 4),
                tunnelRunning: true, panel: .tunnelDown, agent: .ok, agentRunning: true)),
            ("overlay-offline.png", Observation(networkUp: false, tunnel: TunnelState(state: "offline", since: since),
                tunnelRunning: true, panel: .tunnelDown, agent: .ok, agentRunning: true)),
            ("overlay-hub-server.png", Observation(networkUp: true, tunnel: TunnelState(state: "up", since: since),
                tunnelRunning: true, panel: .hubServerDown, agent: .ok, agentRunning: true)),
        ]
        let view = panel.overlay
        view.isHidden = false
        for (name, o) in cases {
            view.show(Assessor.assess(o), since: since, test: false)
            view.layoutSubtreeIfNeeded()
            guard let rep = view.bitmapImageRepForCachingDisplay(in: view.bounds) else { continue }
            view.cacheDisplay(in: view.bounds, to: rep)
            if let data = rep.representation(using: .png, properties: [:]) {
                try? data.write(to: dir.appendingPathComponent(name)); report("wrote \(name)")
            }
        }
        shootIcons()
        shootAbout()
        RunLoop.main.perform { NSApp.terminate(nil) }   // outside any main-queue block (see AppController)
    }

    /// The menu bar icon in every state, on a light and a dark bar, 4x.
    private func shootIcons() {
        let states: [Overall?] = [.ok, .slow, .offline, .tunnelDown, .hubServerDown, .agentDown, nil]
        let scale: CGFloat = 4, cell: CGFloat = 26
        let size = NSSize(width: cell * CGFloat(states.count) * scale, height: cell * 2 * scale)
        let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(size.width), pixelsHigh: Int(size.height), bitsPerSample: 8,
                                   samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
        for (row, dark) in [false, true].enumerated() {
            let appearance = NSAppearance(named: dark ? .darkAqua : .aqua)!
            appearance.performAsCurrentDrawingAppearance {
                let y = CGFloat(1 - row) * cell * scale
                (dark ? NSColor(white: 0.16, alpha: 1) : NSColor(white: 0.93, alpha: 1)).setFill()
                NSRect(x: 0, y: y, width: size.width, height: cell * scale).fill()
                for (i, st) in states.enumerated() {
                    let img = StatusIcon.image(for: st)
                    let r = NSRect(x: (CGFloat(i) * cell + 4) * scale, y: y + 4 * scale, width: 18 * scale, height: 18 * scale)
                    if img.isTemplate {
                        // a template image is tinted by the bar: here by hand, with the label colour
                        let tinted = NSImage(size: img.size, flipped: false) { b in
                            img.draw(in: b); NSColor.labelColor.set(); b.fill(using: .sourceAtop); return true }
                        tinted.draw(in: r)
                    } else { img.draw(in: r) }
                }
            }
        }
        NSGraphicsContext.restoreGraphicsState()
        if let d = rep.representation(using: .png, properties: [:]) { try? d.write(to: dir.appendingPathComponent("menubar-icons.png")); report("wrote menubar-icons.png (ok, slow, offline, tunnelDown, hubServerDown, agentDown, checking)") }
    }

    private func shootAbout() {
        controller.showAbout()
        guard let w = NSApp.windows.first(where: { $0.isVisible && $0 !== panel.window && $0.className.contains("Panel") }) ?? NSApp.windows.first(where: { $0.isVisible && $0 !== panel.window }),
              let v = w.contentView, let rep = v.bitmapImageRepForCachingDisplay(in: v.bounds) else { report("about: no window"); return }
        v.cacheDisplay(in: v.bounds, to: rep)
        if let d = rep.representation(using: .png, properties: [:]) { try? d.write(to: dir.appendingPathComponent("about.png")); report("wrote about.png") }
        w.close()
    }

    private func write(_ img: NSImage, _ name: String) {
        guard let tiff = img.tiffRepresentation, let rep = NSBitmapImageRep(data: tiff),
              let data = rep.representation(using: .png, properties: [:]) else { return }
        try? data.write(to: dir.appendingPathComponent(name)); report("wrote \(name)")
    }

    private func report(_ s: String) { print("snapshot: \(s)"); fflush(stdout) }
}
