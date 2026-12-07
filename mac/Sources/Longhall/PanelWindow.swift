import AppKit
import WebKit
import LonghallCore

/// The panel in its own window (WKWebView on http://localhost:<port>), size and place remembered. While the hub is out of
/// reach the app lays its own notice over the page - what failed, since when, what it is doing - and reloads the panel when
/// the hub answers again. A blip shorter than `overlayDelay` shows nothing (the panel's own banner covers it).
final class PanelWindowController: NSWindowController, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate {
    unowned let controller: AppController
    let webView: WKWebView
    let overlay = OutageOverlay()
    private var downSince: Date?
    private var overlayShown = false
    private var navFailed: String?
    private var autoSignInTried = false
    private var signingIn = false
    static let overlayDelay: TimeInterval = 3

    init(controller: AppController, offscreen: Bool = false) {
        self.controller = controller
        let cfg = WKWebViewConfiguration()
        cfg.websiteDataStore = controller.isTest ? .nonPersistent() : .default()
        cfg.preferences.javaScriptCanOpenWindowsAutomatically = true
        cfg.applicationNameForUserAgent = "LonghallMac/\(Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "dev")"
        webView = WKWebView(frame: .zero, configuration: cfg)
        webView.allowsBackForwardNavigationGestures = false
        webView.allowsMagnification = true
        if #available(macOS 13.3, *) { webView.isInspectable = true }

        let rect = NSRect(x: offscreen ? -20000 : 0, y: 0, width: 1280, height: 820)
        let win = NSWindow(contentRect: rect, styleMask: [.titled, .closable, .miniaturizable, .resizable],
                           backing: .buffered, defer: false)
        win.title = controller.isTest ? "Longhall (test, port \(controller.settings.panelPort))" : "Longhall"
        win.minSize = NSSize(width: 480, height: 360)
        win.isReleasedWhenClosed = false
        win.tabbingMode = .disallowed
        super.init(window: win)
        win.delegate = self
        if !offscreen {
            win.center()
            win.setFrameAutosaveName(controller.isTest ? "LonghallPanelTest" : "LonghallPanel")
        }

        let content = NSView()
        content.translatesAutoresizingMaskIntoConstraints = false
        webView.translatesAutoresizingMaskIntoConstraints = false
        overlay.translatesAutoresizingMaskIntoConstraints = false
        overlay.isHidden = true
        content.addSubview(webView); content.addSubview(overlay)
        NSLayoutConstraint.activate([
            webView.leadingAnchor.constraint(equalTo: content.leadingAnchor), webView.trailingAnchor.constraint(equalTo: content.trailingAnchor),
            webView.topAnchor.constraint(equalTo: content.topAnchor), webView.bottomAnchor.constraint(equalTo: content.bottomAnchor),
            overlay.leadingAnchor.constraint(equalTo: content.leadingAnchor), overlay.trailingAnchor.constraint(equalTo: content.trailingAnchor),
            overlay.topAnchor.constraint(equalTo: content.topAnchor), overlay.bottomAnchor.constraint(equalTo: content.bottomAnchor),
        ])
        win.contentView = content
        webView.navigationDelegate = self
        webView.uiDelegate = self
        overlay.onRetry = { [weak self] in self?.controller.retryTunnel(); self?.reloadSoon() }
        overlay.onRestart = { [weak self] in self?.controller.restartTunnel() }
        overlay.onLogs = { [weak self] in self?.controller.showLogs() }
        overlay.onReload = { [weak self] in self?.load() }
        load()
    }

    required init?(coder: NSCoder) { fatalError() }

    func show() {
        NSApp.setActivationPolicy(.regular)
        showWindow(nil)
        window?.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        if webView.url == nil || navFailed != nil { load() }
    }

    func windowWillClose(_ notification: Notification) {
        if NSApp.windows.filter({ $0.isVisible && $0 != window && $0.level == .normal }).isEmpty {
            NSApp.setActivationPolicy(.accessory)
        }
    }

    func load() {
        navFailed = nil
        webView.load(URLRequest(url: controller.panelURL, cachePolicy: .reloadIgnoringLocalCacheData))
    }

    private func reloadSoon() { DispatchQueue.main.asyncAfter(deadline: .now() + 3) { [weak self] in self?.controller.tick() } }

    /// Called on every look at the hub.
    func update(_ a: Assessment, since: Date, hubCameBack: Bool) {
        let now = Date()
        if a.hub == .reachable {
            downSince = nil
            if overlayShown || navFailed != nil || hubCameBack && overlayShown {
                overlayShown = false
                overlay.isHidden = true
                load()
            }
            return
        }
        if downSince == nil { downSince = now }
        guard now.timeIntervalSince(downSince!) >= Self.overlayDelay || navFailed != nil else { return }
        overlay.show(a, since: since, test: controller.isTest)
        if !overlayShown { overlayShown = true; overlay.isHidden = false }
    }

    // MARK: sign in - `longhall login --no-open` gives a one-time link; it is opened here, on this window's port

    func signIn(force: Bool) {
        guard !signingIn else { return }
        signingIn = true
        let spec = controller.agentSpec
        let port = controller.settings.panelPort
        controller.log("panel: getting a login link (\(force ? "menu" : "panel asked to log in"))")
        DispatchQueue.global(qos: .userInitiated).async {
            let node = spec.arguments.first ?? "/opt/homebrew/bin/node"
            let script = spec.arguments.dropFirst().first ?? ""
            let p = Process()
            p.executableURL = URL(fileURLWithPath: node)
            p.arguments = [script, "login", "--no-open"]
            var env = ChildProcess.loginEnvironment()
            for (k, v) in spec.environment { env[k] = v }
            p.environment = env
            let out = Pipe(), err = Pipe()
            p.standardOutput = out; p.standardError = err
            var link: URL?, problem: String?
            do {
                try p.run()
                let o = String(decoding: out.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
                let e = String(decoding: err.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
                p.waitUntilExit()
                if let line = o.split(separator: "\n").first(where: { $0.contains("/login?code=") }),
                   var c = URLComponents(string: String(line).trimmingCharacters(in: .whitespaces)) {
                    c.scheme = "http"; c.host = "localhost"; c.port = port
                    link = c.url
                } else { problem = e.trimmingCharacters(in: .whitespacesAndNewlines).split(separator: "\n").last.map(String.init) ?? "no link" }
            } catch { problem = "\(error)" }
            DispatchQueue.main.async {
                self.signingIn = false
                if let link { self.webView.load(URLRequest(url: link)) }
                else {
                    self.controller.log("panel: no login link: \(problem ?? "")")
                    if force {
                        let a = NSAlert(); a.messageText = "Could not get a login link"; a.informativeText = problem ?? ""
                        a.beginSheetModal(for: self.window!)
                    }
                }
            }
        }
    }

    private func checkLogin() {
        guard !autoSignInTried, !controller.isTest, controller.options.snapshot == nil else { return }   // a test run signs in only from the menu
        webView.callAsyncJavaScript("const r = await fetch('/api/__longhall_app_session', {credentials: 'same-origin'}); return r.status;",
                                    arguments: [:], in: nil, in: .page) { [weak self] result in
            guard let self, case .success(let v) = result, (v as? NSNumber)?.intValue == 401 else { return }
            self.autoSignInTried = true
            self.signIn(force: false)
        }
    }

    // MARK: WKNavigationDelegate

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        navFailed = nil
        if webView.url?.path.hasPrefix("/login") == false { checkLogin() }
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        let e = error as NSError
        if e.code == NSURLErrorCancelled { return }
        navFailed = e.localizedDescription
        controller.log("panel: could not load: \(e.localizedDescription)")
        overlay.showLoadError(e.localizedDescription)
        overlay.isHidden = false
        overlayShown = true
        controller.tick()
    }

    private func isPanel(_ url: URL) -> Bool { PanelLinks.isPanel(url, panel: controller.panelURL) }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { return decisionHandler(.allow) }
        // 0.23.43: only the panel itself stays in this window; every other address - also another localhost port (a dev
        // server, a local stack) - opens in the default browser instead of replacing the panel
        let local = PanelLinks.staysInWindow(url, panel: controller.panelURL)
        if !local && action.targetFrame?.isMainFrame != false {
            NSWorkspace.shared.open(url)
            return decisionHandler(.cancel)
        }
        decisionHandler(.allow)
    }

    // MARK: WKUIDelegate - new windows go to the default browser; alert/confirm/prompt/file pickers as sheets

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = action.request.url {
            if isPanel(url) { webView.load(action.request) } else { NSWorkspace.shared.open(url) }
        }
        return nil
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let a = NSAlert(); a.messageText = message
        a.beginSheetModal(for: window!) { _ in completionHandler() }
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let a = NSAlert(); a.messageText = message
        a.addButton(withTitle: "OK"); a.addButton(withTitle: "Cancel")
        a.beginSheetModal(for: window!) { completionHandler($0 == .alertFirstButtonReturn) }
    }

    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (String?) -> Void) {
        let a = NSAlert(); a.messageText = prompt
        let f = NSTextField(frame: NSRect(x: 0, y: 0, width: 300, height: 24)); f.stringValue = defaultText ?? ""
        a.accessoryView = f
        a.addButton(withTitle: "OK"); a.addButton(withTitle: "Cancel")
        a.beginSheetModal(for: window!) { completionHandler($0 == .alertFirstButtonReturn ? f.stringValue : nil) }
    }

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        let p = NSOpenPanel()
        p.allowsMultipleSelection = parameters.allowsMultipleSelection
        p.canChooseDirectories = parameters.allowsDirectories
        p.beginSheetModal(for: window!) { completionHandler($0 == .OK ? p.urls : nil) }
    }

    // MARK: View menu

    @objc func reloadPanel(_ sender: Any?) { load() }
    @objc func zoomIn(_ sender: Any?) { webView.pageZoom = min(3, webView.pageZoom + 0.1) }
    @objc func zoomOut(_ sender: Any?) { webView.pageZoom = max(0.5, webView.pageZoom - 0.1) }
    @objc func zoomReset(_ sender: Any?) { webView.pageZoom = 1 }
}

/// The notice over the panel while the hub is out of reach.
final class OutageOverlay: NSView {
    var onRetry: (() -> Void)?
    var onRestart: (() -> Void)?
    var onLogs: (() -> Void)?
    var onReload: (() -> Void)?

    private let effect = NSVisualEffectView()
    private let icon = NSImageView()
    private let title = NSTextField(labelWithString: "")
    private let detail = NSTextField(wrappingLabelWithString: "")
    private let action = NSTextField(wrappingLabelWithString: "")
    private let since = NSTextField(labelWithString: "")
    private lazy var retry = NSButton(title: "Retry now", target: self, action: #selector(retryTapped))
    private lazy var restart = NSButton(title: "Restart tunnel", target: self, action: #selector(restartTapped))
    private lazy var reload = NSButton(title: "Reload", target: self, action: #selector(reloadTapped))
    private lazy var logs = NSButton(title: "Show logs", target: self, action: #selector(logsTapped))

    override init(frame: NSRect) {
        super.init(frame: frame)
        effect.material = .windowBackground
        effect.blendingMode = .withinWindow
        effect.state = .active
        effect.translatesAutoresizingMaskIntoConstraints = false
        addSubview(effect)
        title.font = .systemFont(ofSize: 22, weight: .semibold)
        detail.font = .systemFont(ofSize: 14); detail.textColor = .labelColor
        action.font = .systemFont(ofSize: 14); action.textColor = .secondaryLabelColor
        since.font = .systemFont(ofSize: 12); since.textColor = .tertiaryLabelColor
        for f in [detail, action] { f.preferredMaxLayoutWidth = 520; f.alignment = .center }
        title.alignment = .center
        icon.symbolConfiguration = .init(pointSize: 40, weight: .light)
        icon.contentTintColor = .secondaryLabelColor
        retry.bezelStyle = .rounded; retry.keyEquivalent = "\r"
        for b in [restart, reload, logs] { b.bezelStyle = .rounded }
        let buttons = NSStackView(views: [retry, restart, reload, logs]); buttons.spacing = 10
        let stack = NSStackView(views: [icon, title, detail, action, since, buttons])
        stack.orientation = .vertical; stack.alignment = .centerX; stack.spacing = 12
        stack.setCustomSpacing(20, after: since)
        stack.translatesAutoresizingMaskIntoConstraints = false
        addSubview(stack)
        NSLayoutConstraint.activate([
            effect.leadingAnchor.constraint(equalTo: leadingAnchor), effect.trailingAnchor.constraint(equalTo: trailingAnchor),
            effect.topAnchor.constraint(equalTo: topAnchor), effect.bottomAnchor.constraint(equalTo: bottomAnchor),
            stack.centerXAnchor.constraint(equalTo: centerXAnchor), stack.centerYAnchor.constraint(equalTo: centerYAnchor, constant: -30),
            stack.widthAnchor.constraint(lessThanOrEqualToConstant: 560),
            stack.leadingAnchor.constraint(greaterThanOrEqualTo: leadingAnchor, constant: 24),
        ])
    }

    required init?(coder: NSCoder) { fatalError() }

    // the page below must not get clicks or scrolls while the notice is up
    override func hitTest(_ point: NSPoint) -> NSView? { isHidden ? nil : (super.hitTest(point) ?? self) }

    func show(_ a: Assessment, since: Date, test: Bool) {
        let symbol: String
        switch a.hub {
        case .offline: symbol = "wifi.slash"
        case .hubServerDown: symbol = "server.rack"
        default: symbol = "point.3.connected.trianglepath.dotted"
        }
        icon.image = NSImage(systemSymbolName: symbol, accessibilityDescription: nil)
        title.stringValue = (test ? "[test] " : "") + a.headline
        detail.stringValue = a.detail ?? ""
        detail.isHidden = (a.detail ?? "").isEmpty
        action.stringValue = a.action ?? ""
        action.isHidden = (a.action ?? "").isEmpty
        let f = DateFormatter(); f.dateStyle = Calendar.current.isDateInToday(since) ? .none : .short; f.timeStyle = .medium
        self.since.stringValue = "Since \(f.string(from: since)) (\(describeDuration(Date().timeIntervalSince(since)))). The panel reloads by itself when the hub answers."
        retry.isHidden = a.hub != .tunnelDown
        restart.isHidden = a.hub == .offline
        reload.isHidden = a.hub != .hubServerDown
    }

    func showLoadError(_ e: String) {
        icon.image = NSImage(systemSymbolName: "exclamationmark.triangle", accessibilityDescription: nil)
        title.stringValue = "The panel did not load"
        detail.stringValue = e; detail.isHidden = false
        action.stringValue = "Checking the tunnel and the hub…"; action.isHidden = false
        since.stringValue = ""
        retry.isHidden = true; restart.isHidden = false; reload.isHidden = false
    }

    @objc private func retryTapped() { onRetry?() }
    @objc private func restartTapped() { onRestart?() }
    @objc private func reloadTapped() { onReload?() }
    @objc private func logsTapped() { onLogs?() }
}
