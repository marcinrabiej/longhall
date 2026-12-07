import AppKit

/// The Longhall mark from longhall.ai (`mark.svg`, 64x64): a hall with two dragon heads on the roof and a diamond under
/// the gable, dark on gold. Drawn from the same paths for the app icon and the menu bar icon.
enum HallMark {
    static let gold = NSColor(srgbRed: 0xD9 / 255.0, green: 0xAE / 255.0, blue: 0x74 / 255.0, alpha: 1)
    static let ink = NSColor(srgbRed: 0x17 / 255.0, green: 0x20 / 255.0, blue: 0x1F / 255.0, alpha: 1)

    /// The figure without the background, in the mark's 64-unit space (y down, as in the SVG): bounds x 6...58, y 8...55.5.
    static let figureBounds = NSRect(x: 6, y: 8, width: 52, height: 47.5)

    /// Draws the figure so that the 64-unit square maps onto `rect`, in the current colour.
    static func drawFigure(in rect: NSRect, color: NSColor) {
        let s = rect.width / 64
        // SVG y grows down: flip into the rect
        func p(_ x: CGFloat, _ y: CGFloat) -> NSPoint { NSPoint(x: rect.minX + x * s, y: rect.maxY - y * s) }
        func poly(_ pts: [(CGFloat, CGFloat)]) -> NSBezierPath {
            let b = NSBezierPath(); b.move(to: p(pts[0].0, pts[0].1))
            for q in pts.dropFirst() { b.line(to: p(q.0, q.1)) }
            b.close(); return b
        }
        color.setFill(); color.setStroke()
        // dragons: m22 30-9-8H6v-7h7l1-7 9 6 2 8 6 4Z and its mirror
        poly([(22, 30), (13, 22), (6, 22), (6, 15), (13, 15), (14, 8), (23, 14), (25, 22), (31, 26)]).fill()
        poly([(42, 30), (51, 22), (58, 22), (58, 15), (51, 15), (50, 8), (41, 14), (39, 22), (33, 26)]).fill()
        // diamond: m32 28 4 5-4 5-4-5Z
        poly([(32, 28), (36, 33), (32, 38), (28, 33)]).fill()
        // roof, walls and door: stroke 5, round caps and joins
        for line in [[(11.0, 34.0), (32.0, 20.0), (53.0, 34.0)],
                     [(16.0, 32.0), (16.0, 53.0), (48.0, 53.0), (48.0, 32.0)],
                     [(26.0, 53.0), (26.0, 40.0), (38.0, 40.0), (38.0, 53.0)]] {
            let b = NSBezierPath(); b.move(to: p(line[0].0, line[0].1))
            for q in line.dropFirst() { b.line(to: p(q.0, q.1)) }
            b.lineWidth = 5 * s; b.lineCapStyle = .round; b.lineJoinStyle = .round
            b.stroke()
        }
    }

    /// The app icon on the macOS grid: the gold tile takes 824 of 1024 px, centred, with the mark's corner radius.
    static func drawAppIcon(size px: CGFloat) {
        let side = px * 824 / 1024, inset = (px - side) / 2
        let tile = NSRect(x: inset, y: inset, width: side, height: side)
        NSGraphicsContext.saveGraphicsState()
        let shadow = NSShadow()
        shadow.shadowColor = NSColor.black.withAlphaComponent(0.28)
        shadow.shadowOffset = NSSize(width: 0, height: -px * 0.01)
        shadow.shadowBlurRadius = px * 0.02
        shadow.set()
        gold.setFill()
        NSBezierPath(roundedRect: tile, xRadius: side * 15 / 64, yRadius: side * 15 / 64).fill()
        NSGraphicsContext.restoreGraphicsState()
        drawFigure(in: tile, color: ink)
    }

    /// `Longhall --render-icon DIR`: writes the .iconset that build-app.sh turns into Longhall.icns.
    static func writeIconset(to dir: URL) throws {
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        for base in [16, 32, 128, 256, 512] {
            for scale in [1, 2] {
                let px = base * scale
                let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: px, pixelsHigh: px, bitsPerSample: 8,
                                           samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
                                           bytesPerRow: 0, bitsPerPixel: 0)!
                NSGraphicsContext.saveGraphicsState()
                NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
                drawAppIcon(size: CGFloat(px))
                NSGraphicsContext.restoreGraphicsState()
                let name = scale == 1 ? "icon_\(base)x\(base).png" : "icon_\(base)x\(base)@2x.png"
                try rep.representation(using: .png, properties: [:])!.write(to: dir.appendingPathComponent(name))
            }
        }
    }
}
