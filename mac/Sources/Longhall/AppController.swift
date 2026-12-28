import AppKit
import LonghallCore
import ServiceManagement

/// Ties everything together: who runs the services, the network watcher, the periodic look at the hub and the agent,
/// the menu bar item, the panel window and the notifications.
final class AppController: NSObject, NSApplicationDelegate, NSMenuDelegate {
    let options: Options
    let realPaths: Paths
    private(set) var paths: Paths
    private(set) var settings: LonghallSettings
    private(set) var services: ServiceControl!
    private var testSpecs: [ServiceRole: ServiceSpec]?
    private var lock: InstanceLock?

    private let network = NetworkWatcher()
    private var statusItem: NSStatusItem?
    private let menu = NSMenu()
    private var panel: PanelWindowController?
    private let notifier = Notifier()

    private(set) var assessment: Assessment?
    private var lastObservation: Observation?
    private var overallSince = Since<Overall>()
    private var tunnelSince = Since<String>()
    private var agentSince = Since<Bool>()
    private var alerts = AlertPolicy()
    private var probing = false
    private var timer: Timer?
    private var slowTimer: Timer?
    /// 0.26.25: failed panel looks in a row (PanelDebounce)
    private var panelMisses = 0
    private var networkUp = true
    private var agentActionBusy = false

    init(options: Options, realPaths: Paths) {
        self.options = options
        self.realPaths = realPaths
        self.paths = realPaths
        self.settings = LonghallSettings.load(realPaths)
        super.init()
    }

    var isTest: Bool { options.test }
    var isManaged: Bool { services?.managesChildren == true && !isTest }
    var panelURL: URL { URL(string: "http://localhost:\(settings.panelPort)/")! }
    var agentSpec: ServiceSpec {
        if let s = testSpecs?[.agent] { return s }
        if let m = ManagedMarker.load(realPaths.managedMarker) { return m.specs(paths: realPaths)[.agent]! }
        if let j = LaunchdJob.discover(in: realPaths.launchAgentsDir).first(where: { $0.spec.role == .agent }) { return j.spec }
        return .defaults(.agent, paths: realPaths)
    }

    // MARK: start and stop

    func applicationDidFinishLaunching(_ notification: Notification) {
        if isTest {
            do {
                let t = try TestSetup.prepare(real: realPaths, tunnelScript: options.tunnelScript, port: options.port)
                paths = t.paths; settings = t.settings; testSpecs = t.specs
            } catch { fatal("could not prepare the test setup: \(error)") }
        }
        if options.status { runStatusOnce(); return }
        guard let l = InstanceLock.acquire(paths.stateDir) else {
            if options.snapshot != nil { fatal("another Longhall.app instance runs\(isTest ? " in test mode" : "")") }
            // a second launch (Finder, Spotlight) just shows the panel of the running one - it is a different process, so say so
            let a = NSAlert(); a.messageText = "Longhall is already running"
            a.informativeText = "Use the Longhall icon in the menu bar."
            a.runModal(); NSApp.terminate(nil); return
        }
        lock = l

        makeServices()
        installMainMenu()
        if options.snapshot == nil {
            let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
            item.button?.image = StatusIcon.image(for: nil)
            item.button?.toolTip = "Longhall"
            menu.delegate = self
            item.menu = menu
            statusItem = item
            notifier.prepare()
        }

        installSignalHandlers()
        network.onChange = { [weak self] prev, now in self?.networkChanged(prev, now) }
        network.start()
        NSWorkspace.shared.notificationCenter.addObserver(self, selector: #selector(didWake), name: NSWorkspace.didWakeNotification, object: nil)
        services.start()
        timer = Timer.scheduledTimer(withTimeInterval: 2, repeats: true) { [weak self] _ in self?.tick() }
        slowTimer = Timer.scheduledTimer(withTimeInterval: 5, repeats: true) { [weak self] _ in
            guard let s = self?.services else { return }
            DispatchQueue.global(qos: .utility).async { s.refresh() }
        }
        tick()

        if let dir = options.snapshot {
            Snapshotter(controller: self, dir: URL(fileURLWithPath: dir)).run()
            return
        }
        if isManaged { ensureLoginItem() }
        if !isTest { DispatchQueue.main.asyncAfter(deadline: .now() + 1) { RunLoop.main.perform { self.offerTakeoverIfNeeded() } } }
    }

    private func makeServices() {
        if let specs = testSpecs {
            services = ChildServices(specs: specs, paths: paths)
        } else if options.snapshot != nil {
            services = PidFileServices(paths: paths)   // a look only: never starts or stops anything
        } else if let marker = ManagedMarker.load(realPaths.managedMarker) {
            services = ChildServices(specs: marker.specs(paths: realPaths), paths: realPaths)
        } else {
            services = LaunchdServices(jobs: LaunchdJob.discover(in: realPaths.launchAgentsDir))
        }
        services.onChange = { [weak self] in self?.tick() }
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard let services, services.managesChildren else { return .terminateNow }
        timer?.invalidate(); slowTimer?.invalidate()
        services.stop { NSApp.reply(toApplicationShouldTerminate: true) }
        return .terminateLater
    }

    func applicationWillTerminate(_ notification: Notification) { lock?.release() }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        openPanel(); return false
    }

    private func fatal(_ s: String) -> Never {
        FileHandle.standardError.write(Data("longhall-app: \(s)\n".utf8)); exit(1)
    }

    // MARK: watching

    private func networkChanged(_ prev: NetworkWatcher.Snapshot?, _ now: NetworkWatcher.Snapshot) {
        networkUp = now.satisfied
        if let prev {
            log("network: \(prev.summary) -> \(now.summary)")
            // a new network: drop the old ssh at once instead of waiting for its keepalive timeout
            if now.satisfied { kickTunnel(reason: "network \(now.summary)") }
        }
        tick()
    }

    private var kickPolicy = NetworkKickPolicy()
    private var pendingKick: DispatchWorkItem?

    /// SIGUSR2 to the tunnel, spaced by NetworkKickPolicy (fail2ban on the hub); a deferred kick replaces an earlier one.
    func kickTunnel(reason: String) {
        pendingKick?.cancel(); pendingKick = nil
        let wait = kickPolicy.delay(tunnelState: TunnelState.load(paths.tunnelState)?.state)
        if wait == 0 { services.networkChanged(); return }
        log("\(reason): reconnect deferred \(Int(wait.rounded(.up))) s (spacing tries; the hub bans after 5 refused logins)")
        let w = DispatchWorkItem { [weak self] in self?.kickTunnel(reason: reason) }
        pendingKick = w
        DispatchQueue.main.asyncAfter(deadline: .now() + wait, execute: w)
    }

    private var signalSources: [DispatchSourceSignal] = []

    /// SIGTERM/SIGINT (pkill, the uninstall script, a terminal) quit like the menu does, so the children are stopped;
    /// in a test run SIGUSR2 to the app acts as a network change (the path NWPathMonitor takes).
    private func installSignalHandlers() {
        var sigs: [Int32] = [SIGTERM, SIGINT]
        if isTest { sigs.append(SIGUSR2) }
        for sig in sigs {
            signal(sig, SIG_IGN)
            let src = DispatchSource.makeSignalSource(signal: sig, queue: .main)
            src.setEventHandler { [weak self] in
                guard let self else { return }
                if sig == SIGUSR2 {
                    self.log("test: simulated network change")
                    self.kickTunnel(reason: "test signal"); self.tick()
                } else {
                    self.log("signal \(sig) - quitting")
                    // not from inside this main-queue block: with .terminateLater AppKit waits in a nested run loop, and
                    // the children's exit handlers (main queue) would never run
                    RunLoop.main.perform { NSApp.terminate(nil) }
                }
            }
            src.resume()
            signalSources.append(src)
        }
    }

    @objc private func didWake() {
        log("woke from sleep")
        DispatchQueue.main.asyncAfter(deadline: .now() + 2) { [weak self] in self?.kickTunnel(reason: "wake"); self?.tick() }
    }

    func tick() {
        guard !probing, let services else { return }
        probing = true
        let tunnel = TunnelState.load(paths.tunnelState)
        let tunnelRunning = services.isRunning(.tunnel)
        let agentRunning = services.isRunning(.agent)
        // after a look without an answer, and while the hub answers slowly, wait longer: a late answer is still an answer
        let patient = panelMisses > 0 || (lastObservation?.panel.isSlow ?? false)
        PanelProber.probe(port: settings.panelPort, timeout: patient ? PanelProber.patientTimeout : PanelProber.timeout) { [weak self] raw in
            guard let self else { return }
            // one failed look while the tunnel is up keeps the last good answer; further looks without an answer: PanelDebounce
            let (panel, misses) = PanelDebounce.effective(raw, previous: self.lastObservation?.panel, misses: self.panelMisses, tunnelState: tunnel?.state)
            if misses == 1 && raw != panel { self.log("panel: one look failed (\(raw)) - waiting for the next before calling it down") }
            self.panelMisses = misses
            AgentProber.probe(socket: self.paths.agentSocket.path) { agent in
                self.probing = false
                let o = Observation(networkUp: self.network.current?.satisfied ?? self.networkUp, tunnel: tunnel,
                                    tunnelRunning: tunnelRunning, panel: panel, agent: agent, agentRunning: agentRunning)
                self.apply(o)
            }
        }
    }

    private func apply(_ o: Observation) {
        let a = Assessor.assess(o)
        let prevHub = assessment?.hub
        lastObservation = o
        assessment = a
        let now = Date()
        if overallSince.update(a.overall, now: now) { log("state: \(a.overall.rawValue)\(a.headline.isEmpty ? "" : " - \(a.headline)")") }
        tunnelSince.update(o.tunnel?.state ?? (o.tunnelRunning ? "running" : "stopped"), now: now)
        agentSince.update(a.agentOK, now: now)
        for e in alerts.update(a, now: now) { notifier.post(e, test: isTest) }
        statusItem?.button?.image = StatusIcon.image(for: a.overall)
        statusItem?.button?.toolTip = a.overall == .ok ? "Longhall: hub reachable" : "Longhall: \(a.headline)"
        panel?.update(a, since: hubDownSince(a), hubCameBack: prevHub != nil && prevHub != .reachable && a.hub == .reachable)
        // look more often while something is wrong
        let interval: TimeInterval = (a.overall == .ok || a.overall == .slow) ? 2 : 1
        if timer?.timeInterval != interval {
            timer?.invalidate()
            timer = Timer.scheduledTimer(withTimeInterval: interval, repeats: true) { [weak self] _ in self?.tick() }
        }
        if menu.numberOfItems > 0 && isMenuOpen { rebuildMenu() }
    }

    /// Since when the hub is out of reach: the tunnel script knows better when it went down before the app started.
    func hubDownSince(_ a: Assessment) -> Date {
        var s = overallSince.since
        if a.hub != .reachable, let t = lastObservation?.tunnel, t.state != "up", let ts = t.since, ts < s { s = ts }
        return s
    }

    func log(_ s: String) {
        let f = DateFormatter(); f.dateFormat = "yyyy-MM-dd'T'HH:mm:ss"
        let line = "\(f.string(from: Date())) longhall-app: \(s)\n"
        let url = paths.stateDir.appendingPathComponent("app.log")
        if let h = try? FileHandle(forWritingTo: url) { h.seekToEndOfFile(); h.write(Data(line.utf8)); try? h.close() }
        else { try? line.write(to: url, atomically: false, encoding: .utf8) }
    }

    private func runStatusOnce() {
        // children are not started here: only whether a running app's child is alive (its pid file) and launchd's view
        let svc: ServiceControl
        if testSpecs != nil || ManagedMarker.load(realPaths.managedMarker) != nil {
            svc = PidFileServices(paths: paths)
        } else {
            svc = LaunchdServices(jobs: LaunchdJob.discover(in: realPaths.launchAgentsDir))
        }
        svc.refresh()
        let tunnel = TunnelState.load(paths.tunnelState)
        PanelProber.probe(port: settings.panelPort) { panel in
            AgentProber.probe(socket: self.paths.agentSocket.path) { agent in
                let o = Observation(networkUp: true, tunnel: tunnel, tunnelRunning: svc.isRunning(.tunnel), panel: panel, agent: agent, agentRunning: svc.isRunning(.agent))
                let a = Assessor.assess(o)
                let out: [String: Any] = ["overall": a.overall.rawValue, "hub": a.hub.rawValue, "agentOK": a.agentOK,
                                          "headline": a.headline, "detail": a.detail ?? NSNull(), "action": a.action ?? NSNull(),
                                          "panel": "\(panel)", "agent": "\(agent)", "tunnelState": tunnel?.state ?? NSNull(),
                                          "managedByApp": FileManager.default.fileExists(atPath: self.realPaths.managedMarker.path),
                                          "panelPort": self.settings.panelPort]
                let data = try! JSONSerialization.data(withJSONObject: out, options: [.prettyPrinted, .sortedKeys])
                print(String(decoding: data, as: UTF8.self))
                exit(a.overall == .ok || a.overall == .slow ? 0 : 3)
            }
        }
    }

    // MARK: menu

    private var isMenuOpen = false
    func menuWillOpen(_ menu: NSMenu) { isMenuOpen = true; rebuildMenu(); tick() }
    func menuDidClose(_ menu: NSMenu) { isMenuOpen = false }

    private func rebuildMenu() {
        menu.removeAllItems()
        menu.autoenablesItems = false
        let open = item("Open Longhall", #selector(openPanelAction), "o")
        menu.addItem(open)
        menu.addItem(.separator())

        let a = assessment
        let time = DateFormatter(); time.dateStyle = .none; time.timeStyle = .short
        func sinceText(_ d: Date) -> String {
            let dur = Date().timeIntervalSince(d)
            return Calendar.current.isDateInToday(d) ? "since \(time.string(from: d)) (\(describeDuration(dur)))"
                : "since \(DateFormatter.localizedString(from: d, dateStyle: .short, timeStyle: .short))"
        }
        if let a {
            let head: String
            switch a.overall {
            case .ok: head = "Hub reachable"
            default: head = a.headline
            }
            menu.addItem(info("\(StatusIcon.dot(a.overall)) \(head) \(sinceText(a.hub == .reachable && !a.agentOK ? agentSince.since : hubDownSince(a)))", bold: true))
            if let d = a.detail { for l in wrap(d, 60) { menu.addItem(info("    \(l)")) } }
            if let act = a.action { for l in wrap(act, 60) { menu.addItem(info("    \(l)")) } }
        } else {
            menu.addItem(info("Checking…", bold: true))
        }
        let who = isTest ? "test, run by the app" : (services.managesChildren ? "run by the app" : "run by launchd")
        let tState = lastObservation?.tunnel?.state ?? (services.isRunning(.tunnel) ? "running" : "not running")
        menu.addItem(info("Tunnel: \(tState) \(sinceText(tunnelSince.since)) · \(who)"))
        let agentText = (a?.agentOK ?? false) ? "answers" : (services.isRunning(.agent) ? "running, not answering" : "not running")
        menu.addItem(info("Agent: \(agentText) \(sinceText(agentSince.since))"))
        menu.addItem(info("Network: \(network.current?.summary ?? "…")  ·  panel port \(settings.panelPort)\(settings.hub.map { "  ·  hub \($0)" } ?? "")"))
        if isManaged, !LaunchdJob.discover(in: realPaths.launchAgentsDir).isEmpty {
            menu.addItem(info("⚠︎ launchd also has a Longhall job again - Hand back and take over to clean up"))
        }
        menu.addItem(.separator())

        if let a, a.hub == .tunnelDown {
            menu.addItem(item("Retry tunnel now", #selector(retryTunnel), ""))
        }
        menu.addItem(item("Restart tunnel", #selector(restartTunnel), ""))
        let outside = services.managesChildren && !services.isRunning(.agent) && (assessment?.agentOK ?? false)
        if outside { menu.addItem(info("Agent answers outside this app's supervision")) }
        let agentAction = item(outside ? "Recover agent supervision…" : services.isRunning(.agent) ? "Restart agent…" : "Start agent", #selector(restartAgent), "")
        agentAction.isEnabled = !agentActionBusy
        menu.addItem(agentAction)
        if FileManager.default.fileExists(atPath: paths.stateDir.appendingPathComponent("agent-update.pending").path) {
            menu.addItem(info("Agent update staged; use Restart agent…"))
        }
        menu.addItem(item("Sign in to the panel", #selector(signIn), ""))
        menu.addItem(.separator())

        let login = item("Start at login", #selector(toggleLogin), "")
        login.state = LoginItem.isEnabled ? .on : .off
        login.isEnabled = !isTest && LoginItem.isAvailable
        menu.addItem(login)
        if !isTest {
            if services.managesChildren {
                menu.addItem(item("Hand back to launchd…", #selector(handback), ""))
            } else {
                let t = item("Run tunnel and agent in Longhall…", #selector(takeoverAction), "")
                menu.addItem(t)
            }
        }
        menu.addItem(item("Show logs", #selector(showLogs), ""))
        menu.addItem(.separator())
        menu.addItem(item("About Longhall", #selector(showAbout), ""))
        menu.addItem(item(isTest ? "Quit Longhall (test)" : "Quit Longhall", #selector(quit), "q"))
    }

    private func item(_ title: String, _ sel: Selector, _ key: String) -> NSMenuItem {
        let i = NSMenuItem(title: title, action: sel, keyEquivalent: key)
        i.target = self
        return i
    }

    private func info(_ s: String, bold: Bool = false) -> NSMenuItem {
        let i = NSMenuItem(title: s, action: nil, keyEquivalent: "")
        i.isEnabled = false
        let font = bold ? NSFont.menuFont(ofSize: 0).withWeight(.semibold) : NSFont.menuFont(ofSize: 12)
        i.attributedTitle = NSAttributedString(string: s, attributes: [.font: font, .foregroundColor: bold ? NSColor.labelColor : NSColor.secondaryLabelColor])
        return i
    }

    private func wrap(_ s: String, _ width: Int) -> [String] {
        var lines: [String] = [], cur = ""
        for w in s.split(separator: " ") {
            if cur.count + w.count + 1 > width, !cur.isEmpty { lines.append(cur); cur = "" }
            cur += (cur.isEmpty ? "" : " ") + w
        }
        if !cur.isEmpty { lines.append(cur) }
        return Array(lines.prefix(4))
    }

    // MARK: actions

    @objc func openPanelAction() { openPanel() }

    func openPanel() {
        if panel == nil { panel = PanelWindowController(controller: self) }
        panel!.show()
        if let a = assessment { panel!.update(a, since: hubDownSince(a), hubCameBack: false) }
    }

    @objc func retryTunnel() { log("menu: retry tunnel"); services.retryTunnel(); after(1) { self.tick() } }
    @objc func restartTunnel() { log("menu: restart tunnel"); services.restart(.tunnel); after(1) { self.tick() } }
    @objc func restartAgent() {
        guard !agentActionBusy else { return }
        if let children = services as? ChildServices { children.children[.agent]?.refresh() }
        if !services.isRunning(.agent) && assessment?.agentOK != true {
            log("menu: start agent")
            services.restart(.agent)
            verifyAgentStart()
            return
        }
        agentActionBusy = true
        let paths = self.paths
        DispatchQueue.global(qos: .userInitiated).async {
            let read = Result { try AgentRestartSnapshot.read(paths) }
            RunLoop.main.perform {
                self.agentActionBusy = false
                let owned = (self.services as? ChildServices)?.children[.agent]?.pid
                // No session blocks this action: busy sessions are listed in the confirmation, never a refusal.
                guard case .success(let snapshot) = read else {
                    // A hung agent must not lock the app out: the app may always restart the process it supervises.
                    // It never stops an unverified external PID.
                    guard self.services.managesChildren, let owned, self.services.isRunning(.agent) else {
                        if case .failure(let error) = read { self.agentActionError(String(describing: error)) }
                        return
                    }
                    let alert = NSAlert()
                    alert.messageText = "Restart the unresponsive agent?"
                    alert.informativeText = "The agent this app supervises (pid \(owned)) did not answer. Restart it? An independent Codex runtime keeps its turns and questions; turns of an agent-owned Codex runtime are interrupted. The tunnel stays connected."
                    alert.addButton(withTitle: "Restart agent")
                    alert.addButton(withTitle: "Cancel")
                    guard alert.runModal() == .alertFirstButtonReturn else { return }
                    guard (self.services as? ChildServices)?.children[.agent]?.pid == owned else { self.agentActionError("The supervised agent changed. No process was stopped."); return }
                    self.log("menu: restart unresponsive supervised agent \(owned)")
                    self.services.restart(.agent)
                    self.verifyAgentStart(previousPid: owned)
                    return
                }
                let recover = self.services.managesChildren && owned != snapshot.pid
                let alert = NSAlert()
                alert.messageText = recover ? "Recover agent supervision?" : "Restart agent?"
                let note = snapshot.restartNote
                alert.informativeText = (recover
                    ? "The responding agent runs outside Longhall.app. Stop that verified agent and start the installed version under this app's supervision. The tunnel stays connected."
                    : "Start the installed agent version. The tunnel stays connected.") + (note.isEmpty ? "" : "\n\n" + note)
                alert.addButton(withTitle: recover ? "Recover agent" : "Restart agent")
                alert.addButton(withTitle: "Cancel")
                guard alert.runModal() == .alertFirstButtonReturn else { return }
                self.agentActionBusy = true
                DispatchQueue.global(qos: .userInitiated).async {
                    do {
                        if recover { try snapshot.stopExternal(paths) }
                        RunLoop.main.perform {
                            if !recover, let child = (self.services as? ChildServices)?.children[.agent], child.pid != snapshot.pid {
                                self.agentActionBusy = false
                                self.agentActionError("The owned agent changed. No further process was stopped.")
                                return
                            }
                            self.log(recover ? "menu: recover verified agent" : "menu: restart agent" + (snapshot.interrupted.isEmpty ? "" : " (interrupting \(snapshot.interrupted.count) agent-owned Codex thread(s))"))
                            self.services.restart(.agent)
                            self.verifyAgentStart(previousPid: snapshot.pid)
                        }
                    } catch { RunLoop.main.perform { self.agentActionBusy = false; self.agentActionError(String(describing: error)) } }
                }
            }
        }
    }

    private func agentActionError(_ message: String) {
        log("agent action: \(message)")
        let alert = NSAlert(); alert.messageText = "Agent action not completed"; alert.informativeText = message; alert.runModal()
    }

    private func verifyAgentStart(previousPid: pid_t? = nil, attempt: Int = 0) {
        agentActionBusy = true
        let paths = self.paths
        after(1) {
            DispatchQueue.global(qos: .utility).async {
                let info = try? AgentProber.rpcSync(socket: paths.agentSocket.path, method: "machine.info") as? [String: Any]
                RunLoop.main.perform {
                    let pid = (try? AgentRestartSnapshot(info: info ?? [:], sessions: nil, paths: paths))?.pid
                    let owned = (self.services as? ChildServices)?.children[.agent]?.pid
                    if let pid, pid != previousPid, (!self.services.managesChildren || owned == pid) {
                        try? FileManager.default.removeItem(at: paths.stateDir.appendingPathComponent("agent-update.pending"))
                        self.agentActionBusy = false; self.tick()
                    } else if attempt < 9 { self.verifyAgentStart(previousPid: previousPid, attempt: attempt + 1) }
                    else { self.agentActionBusy = false; self.agentActionError("The new supervised agent did not answer. Check the agent log; no success was assumed.") }
                }
            }
        }
    }
    @objc func signIn() { openPanel(); panel?.signIn(force: true) }
    @objc func quit() { NSApp.terminate(nil) }

    static let website = URL(string: "https://longhall.ai")!

    /// The standard About panel with the site's address (a link) and its line.
    @objc func showAbout() {
        let center = NSMutableParagraphStyle(); center.alignment = .center
        let small = NSFont.systemFont(ofSize: NSFont.smallSystemFontSize)
        let credits = NSMutableAttributedString(string: "A common hall for uncommon tools.\n",
                                                attributes: [.font: small, .foregroundColor: NSColor.secondaryLabelColor, .paragraphStyle: center])
        credits.append(NSAttributedString(string: "longhall.ai",
                                          attributes: [.font: small, .link: Self.website, .paragraphStyle: center]))
        credits.append(NSAttributedString(string: "\n\nThe menu bar app for a Mac that works with a Longhall hub.",
                                          attributes: [.font: small, .foregroundColor: NSColor.tertiaryLabelColor, .paragraphStyle: center]))
        NSApp.activate(ignoringOtherApps: true)
        let icon = NSImage(size: NSSize(width: 128, height: 128), flipped: false) { r in HallMark.drawAppIcon(size: r.width); return true }
        NSApp.orderFrontStandardAboutPanel(options: [.credits: credits, .applicationName: "Longhall", .applicationIcon: icon])
    }

    @objc func showLogs() {
        let files = [paths.tunnelLog, paths.agentLog, paths.stateDir.appendingPathComponent("app.log")]
            .filter { FileManager.default.fileExists(atPath: $0.path) }
        NSWorkspace.shared.activateFileViewerSelecting(files.isEmpty ? [paths.stateDir] : files)
    }

    private let loginDecidedKey = "loginItemDecided"

    /// While the app runs the services, nothing else starts the tunnel after a restart: Start at login goes on once (also
    /// after a takeover from the command line) unless it was switched off in the menu.
    private func ensureLoginItem() {
        guard LoginItem.isAvailable, !LoginItem.isEnabled, !UserDefaults.standard.bool(forKey: loginDecidedKey) else { return }
        UserDefaults.standard.set(true, forKey: loginDecidedKey)
        do { try LoginItem.set(true); log("start at login: on") } catch { log("start at login: \(error.localizedDescription)") }
    }

    @objc func toggleLogin() {
        UserDefaults.standard.set(true, forKey: loginDecidedKey)
        do { try LoginItem.set(!LoginItem.isEnabled) } catch { alert("Could not change Start at login", "\(error.localizedDescription)") }
    }

    private func after(_ s: TimeInterval, _ f: @escaping () -> Void) { DispatchQueue.main.asyncAfter(deadline: .now() + s, execute: f) }

    private func alert(_ title: String, _ text: String) {
        NSApp.activate(ignoringOtherApps: true)
        let a = NSAlert(); a.messageText = title; a.informativeText = text; a.runModal()
    }

    // MARK: takeover

    private let askedKey = "takeoverOffered"

    private func offerTakeoverIfNeeded() {
        guard !services.managesChildren, !UserDefaults.standard.bool(forKey: askedKey),
              !LaunchdJob.discover(in: realPaths.launchAgentsDir).isEmpty,
              Bundle.main.bundlePath.hasPrefix("/Applications/") else { return }
        UserDefaults.standard.set(true, forKey: askedKey)
        takeoverAction()
    }

    @objc func takeoverAction() {
        let jobs = LaunchdJob.discover(in: realPaths.launchAgentsDir)
        NSApp.activate(ignoringOtherApps: true)
        let a = NSAlert()
        a.messageText = "Run the tunnel and the agent in Longhall?"
        a.informativeText = """
        Longhall will run them itself instead of launchd, reconnect the tunnel as soon as the network changes and tell you when the hub is out of reach.

        The launchd jobs \(jobs.isEmpty ? "(none found)" : jobs.map(\.label).joined(separator: ", ")) are copied to \(realPaths.launchdBackupDir.path.replacingOccurrences(of: realPaths.home.path, with: "~")) and removed from LaunchAgents. Hand back to launchd (in this menu) puts them back.

        The tunnel and the agent restart once (a few seconds; sessions keep running). Start at login is turned on, so they come back after a restart.
        """
        a.addButton(withTitle: "Run in Longhall")
        a.addButton(withTitle: "Not now")
        guard a.runModal() == .alertFirstButtonReturn else { return }
        doTakeover()
    }

    private func doTakeover() {
        log("takeover from launchd")
        let t = LaunchdTakeover(paths: realPaths)
        do {
            let m = try t.takeover()
            services = ChildServices(specs: m.specs(paths: realPaths), paths: realPaths)
            services.onChange = { [weak self] in self?.tick() }
            services.start()
            ensureLoginItem()
            log("now running: \(m.jobs.map(\.label).joined(separator: ", "))")
            tick()
        } catch {
            alert("Could not take over from launchd", "\(error)\n\nHand back to launchd restores what was changed.")
            if t.isManaged {
                services = ChildServices(specs: ManagedMarker.load(realPaths.managedMarker)?.specs(paths: realPaths) ?? [:], paths: realPaths)
                services.onChange = { [weak self] in self?.tick() }
            }
        }
    }

    @objc func handback() {
        NSApp.activate(ignoringOtherApps: true)
        let a = NSAlert()
        a.messageText = "Hand the tunnel and the agent back to launchd?"
        a.informativeText = "Longhall stops them, puts the saved launchd plists back into LaunchAgents and starts them there. Longhall stays in the menu bar and only shows their state. Do this before removing Longhall.app."
        a.addButton(withTitle: "Hand back"); a.addButton(withTitle: "Cancel")
        guard a.runModal() == .alertFirstButtonReturn else { return }
        log("handback to launchd")
        services.stop { [weak self] in
            // called from a child's exit handler (main queue): the alerts below must not block that queue
            RunLoop.main.perform { self?.finishHandback() }
        }
    }

    private func finishHandback() {
        do {
            let r = try LaunchdTakeover(paths: self.realPaths).handback()
            self.log("back under launchd: \(r.joined(separator: ", "))")
        } catch {
            self.alert("Could not hand back to launchd", "\(error)\n\nThe saved plists are in \(self.realPaths.launchdBackupDir.path).")
        }
        self.services = LaunchdServices(jobs: LaunchdJob.discover(in: self.realPaths.launchAgentsDir))
        self.services.onChange = { [weak self] in self?.tick() }
        self.services.start()
        self.tick()
    }

    // MARK: main menu (key equivalents for the panel window: copy, paste, reload, close)

    private func installMainMenu() {
        let main = NSMenu()
        let appItem = NSMenuItem(); main.addItem(appItem)
        let appMenu = NSMenu()
        let about = NSMenuItem(title: "About Longhall", action: #selector(showAbout), keyEquivalent: ""); about.target = self
        appMenu.addItem(about)
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "Hide Longhall", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        appMenu.addItem(.separator())
        let q = NSMenuItem(title: "Quit Longhall", action: #selector(quit), keyEquivalent: "q"); q.target = self
        appMenu.addItem(q)
        appItem.submenu = appMenu

        let editItem = NSMenuItem(); main.addItem(editItem)
        let edit = NSMenu(title: "Edit")
        edit.addItem(withTitle: "Undo", action: Selector(("undo:")), keyEquivalent: "z")
        let redo = NSMenuItem(title: "Redo", action: Selector(("redo:")), keyEquivalent: "z"); redo.keyEquivalentModifierMask = [.command, .shift]
        edit.addItem(redo)
        edit.addItem(.separator())
        edit.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        edit.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        edit.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        edit.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        editItem.submenu = edit

        let viewItem = NSMenuItem(); main.addItem(viewItem)
        let view = NSMenu(title: "View")
        view.addItem(withTitle: "Reload", action: #selector(PanelWindowController.reloadPanel(_:)), keyEquivalent: "r")
        view.addItem(withTitle: "Actual Size", action: #selector(PanelWindowController.zoomReset(_:)), keyEquivalent: "0")
        view.addItem(withTitle: "Zoom In", action: #selector(PanelWindowController.zoomIn(_:)), keyEquivalent: "+")
        view.addItem(withTitle: "Zoom Out", action: #selector(PanelWindowController.zoomOut(_:)), keyEquivalent: "-")
        viewItem.submenu = view

        let winItem = NSMenuItem(); main.addItem(winItem)
        let win = NSMenu(title: "Window")
        win.addItem(withTitle: "Close", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        win.addItem(withTitle: "Minimize", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        winItem.submenu = win
        NSApp.mainMenu = main
        NSApp.windowsMenu = win
    }
}

extension NSFont {
    func withWeight(_ w: NSFont.Weight) -> NSFont { NSFont.systemFont(ofSize: pointSize, weight: w) }
}

/// One app per state directory (the real one, or the test one): a second copy would start a second tunnel.
final class InstanceLock {
    private let fd: Int32
    private init(fd: Int32) { self.fd = fd }
    static func acquire(_ dir: URL) -> InstanceLock? {
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let fd = open(dir.appendingPathComponent("app.lock").path, O_RDWR | O_CREAT, 0o644)
        guard fd >= 0 else { return nil }
        if flock(fd, LOCK_EX | LOCK_NB) != 0 { close(fd); return nil }
        let pid = "\(getpid())\n"
        ftruncate(fd, 0); _ = pid.withCString { write(fd, $0, strlen($0)) }
        return InstanceLock(fd: fd)
    }
    func release() { flock(fd, LOCK_UN); close(fd) }
}

/// Start at login via SMAppService (works only from a real .app bundle).
enum LoginItem {
    static var isAvailable: Bool { Bundle.main.bundleURL.pathExtension == "app" }
    static var isEnabled: Bool { isAvailable && SMAppService.mainApp.status == .enabled }
    static func set(_ on: Bool) throws {
        if on {
            try SMAppService.mainApp.register()
            // an unsigned or newly copied app may need a click in System Settings > General > Login Items
            if SMAppService.mainApp.status == .requiresApproval { SMAppService.openSystemSettingsLoginItems() }
        } else { try SMAppService.mainApp.unregister() }
    }
}
