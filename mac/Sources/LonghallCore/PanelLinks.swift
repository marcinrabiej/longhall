import Foundation

/// 0.23.43: which addresses the panel window keeps. Only the panel itself (localhost or 127.0.0.1 on the panel port);
/// every other address - a web page, another localhost port (a dev server, a local stack) - goes to the default browser.
public enum PanelLinks {
    public static func isPanel(_ url: URL, panel: URL) -> Bool {
        guard ["localhost", "127.0.0.1", "::1"].contains(url.host ?? ""), url.scheme == panel.scheme else { return false }
        let def = url.scheme == "https" ? 443 : 80
        return (url.port ?? def) == (panel.port ?? def)
    }
    /// Addresses the window may load: the panel and in-page schemes (about:, blob:, data:).
    public static func staysInWindow(_ url: URL, panel: URL) -> Bool {
        isPanel(url, panel: panel) || ["about", "blob", "data"].contains(url.scheme ?? "")
    }
}
