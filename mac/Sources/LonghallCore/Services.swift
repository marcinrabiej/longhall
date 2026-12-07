import Foundation
import Darwin

/// Who runs the tunnel and the agent: the app itself (child processes) or launchd (before the takeover). The menu works
/// the same either way.
public protocol ServiceControl: AnyObject {
    var managesChildren: Bool { get }
    var onChange: (() -> Void)? { get set }
    func start()
    func stop(done: @escaping () -> Void)
    func restart(_ role: ServiceRole)
    /// The network changed: drop the tunnel's connection and connect again now, also when it looks up.
    func networkChanged()
    /// "Try now" while the tunnel is down (SIGUSR1; the script keeps its fail2ban guard).
    func retryTunnel()
    func isRunning(_ role: ServiceRole) -> Bool
    func runningSince(_ role: ServiceRole) -> Date?
    /// Refresh what is not pushed (launchd job state). Called every few seconds off the main queue.
    func refresh()
}

/// Whether the installed tunnel script understands SIGUSR2 (0.18.5+: "the network changed", and LONGHALL_TUNNEL_NETWATCH).
public func tunnelScriptSupportsNetworkSignal(_ script: String) -> Bool {
    guard let text = try? String(contentsOfFile: script, encoding: .utf8) else { return false }
    return text.contains("USR2")
}

public final class ChildServices: ServiceControl {
    public let managesChildren = true
    public var onChange: (() -> Void)?
    public let children: [ServiceRole: ChildProcess]
    private let tunnelScript: String?
    private let agentSocket: String

    /// `specs` come from the saved launchd plists (or the defaults). When the script handles SIGUSR2 the app watches the
    /// network itself, so the script's own watcher (route/ifconfig every 2 s) is switched off.
    public init(specs: [ServiceRole: ServiceSpec], paths: Paths) {
        agentSocket = paths.agentSocket.path
        var made: [ServiceRole: ChildProcess] = [:]
        let script = specs[.tunnel]?.arguments.first(where: { $0.hasSuffix(".sh") })
        tunnelScript = script
        for (role, var spec) in specs {
            if role == .tunnel, let script, tunnelScriptSupportsNetworkSignal(script) {
                spec.environment["LONGHALL_TUNNEL_NETWATCH"] = "0"
            }
            made[role] = ChildProcess(spec: spec, pidFile: paths.pidFile(role))
        }
        children = made
        for c in children.values { c.onChange = { [weak self] in self?.onChange?() } }
    }

    public func start() {
        for role in ServiceRole.allCases {
            guard let c = children[role] else { continue }
            if role == .agent && AgentProber.socketInUse(agentSocket) {
                c.logLine("an existing agent owns the socket; use Recover agent supervision when idle")
                continue
            }
            // A live agent from an earlier app run may have active Codex turns.
            // Only the explicit, identity-checked recovery action can stop it.
            if role == .tunnel, let pf = c.pidFile {
                let needle = role == .tunnel ? "longhall-tunnel" : "agent.mjs"
                if ChildProcess.killLeftover(pidFile: pf, expecting: needle) { c.logLine("stopped a copy left by an earlier app run") }
            }
            c.start()
        }
    }

    public func stop(done: @escaping () -> Void) {
        let group = DispatchGroup()
        for c in children.values { group.enter(); c.stop { group.leave() } }
        group.notify(queue: .main, execute: done)
    }

    public func restart(_ role: ServiceRole) { children[role]?.restart() }

    public func networkChanged() {
        guard let t = children[.tunnel] else { return }
        if let s = tunnelScript, tunnelScriptSupportsNetworkSignal(s), t.isRunning {
            t.logLine("network changed - SIGUSR2")
            t.signal(SIGUSR2)
        } else {
            t.logLine("network changed - restarting the tunnel script")
            t.restart()
        }
    }

    public func retryTunnel() {
        guard let t = children[.tunnel] else { return }
        if t.isRunning { t.signal(SIGUSR1) } else { t.restart() }
    }

    public func isRunning(_ role: ServiceRole) -> Bool { children[role]?.isRunning ?? false }
    public func runningSince(_ role: ServiceRole) -> Date? { children[role]?.isRunning == true ? children[role]?.startedAt : nil }
    public func refresh() {
        // ServiceControl.refresh may be called from the background probe queue.
        RunLoop.main.perform { [weak self] in self?.children.values.forEach { $0.refresh() } }
    }
}

/// Before the takeover: launchd runs the jobs; the app shows their state and restarts them with launchctl.
public final class LaunchdServices: ServiceControl {
    public let managesChildren = false
    public var onChange: (() -> Void)?
    public let jobs: [ServiceRole: LaunchdJob]
    private let launchctl: Launchctl
    private let domain: String
    private let lock = NSLock()
    private var states: [ServiceRole: (LaunchdJobState, Date)] = [:]

    public init(jobs: [LaunchdJob], launchctl: Launchctl = SystemLaunchctl(), domain: String = "gui/\(getuid())") {
        var m: [ServiceRole: LaunchdJob] = [:]
        for j in jobs where m[j.spec.role] == nil { m[j.spec.role] = j }
        self.jobs = m; self.launchctl = launchctl; self.domain = domain
    }

    public func start() { DispatchQueue.global(qos: .utility).async { self.refresh() } }
    public func stop(done: @escaping () -> Void) { done() }

    public func restart(_ role: ServiceRole) {
        guard let j = jobs[role] else { return }
        DispatchQueue.global(qos: .userInitiated).async {
            self.launchctl.run(["kickstart", "-k", "\(self.domain)/\(j.label)"])
            self.refresh()
        }
    }

    public func networkChanged() {
        guard let j = jobs[.tunnel] else { return }
        let script = j.spec.arguments.first(where: { $0.hasSuffix(".sh") })
        // a 0.18.5+ script under launchd watches the network itself; an older one would wait for its ssh keepalive timeout
        if let script, tunnelScriptSupportsNetworkSignal(script) { return }
        DispatchQueue.global(qos: .userInitiated).async {
            self.launchctl.run(["kickstart", "-k", "\(self.domain)/\(j.label)"])
            self.refresh()
        }
    }

    public func retryTunnel() {
        guard let j = jobs[.tunnel] else { return }
        DispatchQueue.global(qos: .userInitiated).async { self.launchctl.run(["kill", "SIGUSR1", "\(self.domain)/\(j.label)"]) }
    }

    public func refresh() {
        var changed = false
        for (role, j) in jobs {
            let st = LaunchdJobState.parse(launchctl.run(["print", "\(domain)/\(j.label)"]).output)
            lock.lock()
            let old = states[role]
            if old?.0 != st { states[role] = (st, Date()); changed = true }
            lock.unlock()
        }
        if changed { DispatchQueue.main.async { self.onChange?() } }
    }

    public func isRunning(_ role: ServiceRole) -> Bool {
        lock.lock(); defer { lock.unlock() }
        return states[role]?.0.running ?? false
    }

    public func runningSince(_ role: ServiceRole) -> Date? {
        lock.lock(); defer { lock.unlock() }
        guard let s = states[role], s.0.running else { return nil }
        return s.1
    }
}

/// --test: a second, isolated tunnel and agent next to the real ones, so the app can be tried without touching launchd.
/// Everything lives under <state>/app-test: its own agent (LONGHALL_PREFIX, machine "<name>-apptest", its own socket),
/// its own tunnel.env (the real one plus other ports and machine name, so the hub gets <name>-apptest.sock, which no
/// server.json names) and its own tunnel state.
public struct TestSetup {
    public var paths: Paths
    public var specs: [ServiceRole: ServiceSpec]
    public var settings: LonghallSettings

    public static func prepare(real: Paths, tunnelScript: String? = nil, port: Int = 18763) throws -> TestSetup {
        let base = real.stateDir.appendingPathComponent("app-test")
        let prefix = base.appendingPathComponent("prefix")
        let conf = prefix.appendingPathComponent("config"), state = prefix.appendingPathComponent("state")
        let fm = FileManager.default
        try fm.createDirectory(at: conf, withIntermediateDirectories: true)
        try fm.createDirectory(at: state, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let realSettings = LonghallSettings.load(real)
        let machine = "\(realSettings.machine ?? "mac")-apptest"
        let agentJSON: [String: Any] = ["name": machine, "directories": [String]()]
        try JSONSerialization.data(withJSONObject: agentJSON, options: [.prettyPrinted]).write(to: conf.appendingPathComponent("agent.json"))
        var env = (try? String(contentsOf: real.tunnelEnv, encoding: .utf8)) ?? ""
        env += """

        # --- Longhall.app --test (generated): a separate tunnel next to the real one ---
        LONGHALL_LOCAL_PORT=\(port)
        LONGHALL_LOCAL_SSH_PORT=\(port + 10000)
        LONGHALL_TUNNEL_MACHINE=\(machine)
        LONGHALL_TUNNEL_STATE_DIR=\(state.path)
        LONGHALL_TUNNEL_AGENT_SOCK=\(state.appendingPathComponent("agent.sock").path)

        """
        try env.write(to: conf.appendingPathComponent("tunnel.env"), atomically: true, encoding: .utf8)
        let paths = Paths(home: real.home, configDir: conf, stateDir: state, shareDir: real.shareDir,
                          launchAgentsDir: base.appendingPathComponent("LaunchAgents-unused"))
        var tunnel = ServiceSpec.defaults(.tunnel, paths: paths)
        tunnel.arguments = ["/bin/bash", tunnelScript ?? real.tunnelScript.path]
        tunnel.environment["LONGHALL_TUNNEL_ENV"] = paths.tunnelEnv.path
        tunnel.logPath = state.appendingPathComponent("tunnel.log").path
        var agent = ServiceSpec.defaults(.agent, paths: real)
        agent.environment["LONGHALL_PREFIX"] = prefix.path
        agent.logPath = state.appendingPathComponent("agent.log").path
        return TestSetup(paths: paths, specs: [.tunnel: tunnel, .agent: agent],
                         settings: LonghallSettings(panelPort: port, hub: realSettings.hub, machine: machine))
    }
}

/// Read-only view of the children a running app instance keeps (their pid files) - for `--status`.
public final class PidFileServices: ServiceControl {
    public let managesChildren = true
    public var onChange: (() -> Void)?
    private let paths: Paths
    public init(paths: Paths) { self.paths = paths }
    public func start() {}
    public func stop(done: @escaping () -> Void) { done() }
    public func restart(_ role: ServiceRole) {}
    public func networkChanged() {}
    public func retryTunnel() {}
    public func refresh() {}
    public func isRunning(_ role: ServiceRole) -> Bool {
        guard let s = try? String(contentsOf: paths.pidFile(role), encoding: .utf8),
              let p = pid_t(s.trimmingCharacters(in: .whitespacesAndNewlines)), p > 1 else { return false }
        return kill(p, 0) == 0
    }
    public func runningSince(_ role: ServiceRole) -> Date? { nil }
}
