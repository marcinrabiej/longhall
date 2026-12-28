import XCTest
import Darwin
@testable import LonghallCore

final class ConfigTests: XCTestCase {
    func testEnvFileParsesShellAssignments() {
        let env = EnvFile.parse("""
        # comment
        LONGHALL_REMOTE=dev@hub.example.com
        export LONGHALL_LOCAL_PORT=8741   # trailing comment
        LONGHALL_KEY="~/.ssh/id with space"
        LONGHALL_X='single'
        1BAD=x
        not an assignment
        """)
        XCTAssertEqual(env["LONGHALL_REMOTE"], "dev@hub.example.com")
        XCTAssertEqual(env["LONGHALL_LOCAL_PORT"], "8741")
        XCTAssertEqual(env["LONGHALL_KEY"], "~/.ssh/id with space")
        XCTAssertEqual(env["LONGHALL_X"], "single")
        XCTAssertNil(env["1BAD"])
        XCTAssertEqual(env.count, 4)
    }

    func testSettingsFromTunnelEnvAndAgentJSON() throws {
        let t = try TempHome()
        try "LONGHALL_REMOTE=dev@hub.example.com\nLONGHALL_LOCAL_PORT=9000\n".write(to: t.paths.tunnelEnv, atomically: true, encoding: .utf8)
        try #"{"name":"laptop","directories":[]}"#.write(to: t.paths.agentJSON, atomically: true, encoding: .utf8)
        let s = LonghallSettings.load(t.paths)
        XCTAssertEqual(s, LonghallSettings(panelPort: 9000, hub: "hub.example.com", machine: "laptop"))
    }

    func testSettingsDefaults() throws {
        let t = try TempHome()
        XCTAssertEqual(LonghallSettings.load(t.paths).panelPort, 8740)
    }
}

final class LaunchdTests: XCTestCase {
    func testParsesTunnelAndAgentPlistsAndSkipsOthers() throws {
        let t = try TempHome()
        try t.writePlist("net.example.longhall-tunnel", args: ["/bin/bash", "\(t.home.path)/.local/share/longhall/longhall-tunnel.sh"],
                         env: ["LONGHALL_TUNNEL_ENV": "/x/tunnel.env"], throttle: 10)
        try t.writePlist("net.example.longhall-agent", args: ["/opt/homebrew/bin/node", "\(t.home.path)/.local/share/longhall/agent.mjs", "serve"],
                         env: ["PATH": "/usr/bin"], throttle: 5, cwd: t.home.path)
        try t.writePlist("net.example.longhall-agent.test", args: ["/opt/homebrew/bin/node", "/p/share/agent.mjs", "serve"],
                         env: ["LONGHALL_PREFIX": "/p"], throttle: 5)
        try t.writePlist("com.other.thing", args: ["/usr/bin/true"], env: [:], throttle: 1)
        let jobs = LaunchdJob.discover(in: t.paths.launchAgentsDir)
        XCTAssertEqual(jobs.map(\.label), ["net.example.longhall-agent", "net.example.longhall-tunnel"])
        let agent = jobs[0].spec
        XCTAssertEqual(agent.role, .agent)
        XCTAssertEqual(agent.throttle, 5)
        XCTAssertEqual(agent.workingDirectory, t.home.path)
        XCTAssertEqual(agent.environment["PATH"], "/usr/bin")
        XCTAssertEqual(jobs[1].spec.role, .tunnel)
        XCTAssertEqual(jobs[1].spec.logPath, "/log/net.example.longhall-tunnel.log")
    }

    func testTakeoverBacksUpBootsOutAndRemovesThenHandbackRestores() throws {
        let t = try TempHome()
        try t.writePlist("net.example.longhall-tunnel", args: ["/bin/bash", "/s/longhall-tunnel.sh"], env: [:], throttle: 10)
        try t.writePlist("net.example.longhall-agent", args: ["/n/node", "/s/agent.mjs", "serve"], env: [:], throttle: 5)
        let original = try Data(contentsOf: t.paths.launchAgentsDir.appendingPathComponent("net.example.longhall-agent.plist"))
        let ctl = FakeLaunchctl()
        let tk = LaunchdTakeover(paths: t.paths, launchctl: ctl, domain: "gui/501")
        XCTAssertFalse(tk.isManaged)
        let m = try tk.takeover(now: Date(timeIntervalSince1970: 1_800_000_000))
        XCTAssertTrue(tk.isManaged)
        XCTAssertEqual(Set(m.jobs.map(\.label)), ["net.example.longhall-tunnel", "net.example.longhall-agent"])
        XCTAssertEqual(Set(ctl.calls.map { $0.joined(separator: " ") }),
                       ["bootout gui/501/net.example.longhall-tunnel", "bootout gui/501/net.example.longhall-agent"])
        XCTAssertTrue(LaunchdJob.discover(in: t.paths.launchAgentsDir).isEmpty, "plists leave LaunchAgents")
        for j in m.jobs { XCTAssertTrue(FileManager.default.fileExists(atPath: j.backup)) }
        // the app runs what launchd ran
        let specs = ManagedMarker.load(t.paths.managedMarker)!.specs(paths: t.paths)
        XCTAssertEqual(specs[.agent]?.arguments, ["/n/node", "/s/agent.mjs", "serve"])
        XCTAssertEqual(specs[.tunnel]?.arguments, ["/bin/bash", "/s/longhall-tunnel.sh"])
        XCTAssertThrowsError(try tk.takeover())

        ctl.calls = []
        let restored = try tk.handback()
        XCTAssertEqual(Set(restored), ["net.example.longhall-tunnel", "net.example.longhall-agent"])
        XCTAssertFalse(tk.isManaged)
        let back = try Data(contentsOf: t.paths.launchAgentsDir.appendingPathComponent("net.example.longhall-agent.plist"))
        XCTAssertEqual(back, original)
        // (the directory listing may name the temp dir /private/var/... instead of /var/...)
        XCTAssertTrue(ctl.calls.contains { $0.count == 3 && $0[0] == "bootstrap" && $0[1] == "gui/501"
            && $0[2].hasSuffix("/Library/LaunchAgents/net.example.longhall-agent.plist") }, "\(ctl.calls)")
        XCTAssertEqual(try tk.handback(), [], "a second handback does nothing")
    }

    func testHandbackReportsBootstrapFailureAndKeepsMarker() throws {
        let t = try TempHome()
        try t.writePlist("net.example.longhall-tunnel", args: ["/bin/bash", "/s/longhall-tunnel.sh"], env: [:], throttle: 10)
        let ctl = FakeLaunchctl()
        let tk = LaunchdTakeover(paths: t.paths, launchctl: ctl, domain: "gui/501")
        _ = try tk.takeover()
        ctl.failBootstrap = true
        XCTAssertThrowsError(try tk.handback())
        XCTAssertTrue(tk.isManaged, "the marker stays so the handback can be repeated")
    }

    func testDefaultsWithoutLaunchdJobs() throws {
        let t = try TempHome()
        let tk = LaunchdTakeover(paths: t.paths, launchctl: FakeLaunchctl(), domain: "gui/501")
        let m = try tk.takeover()
        XCTAssertTrue(m.jobs.isEmpty)
        let specs = m.specs(paths: t.paths)
        XCTAssertEqual(specs[.tunnel]?.arguments, ["/bin/bash", t.paths.tunnelScript.path])
        XCTAssertEqual(specs[.tunnel]?.throttle, 10)
        XCTAssertEqual(specs[.agent]?.arguments.dropFirst().first, t.paths.agentScript.path)
    }

    func testLaunchctlPrintParsing() {
        let out = "gui/501/x = {\n\tactive count = 1\n\tstate = running\n\tpid = 4242\n}"
        XCTAssertEqual(LaunchdJobState.parse(out), LaunchdJobState(running: true, pid: 4242))
        XCTAssertEqual(LaunchdJobState.parse("state = not running"), LaunchdJobState(running: false, pid: nil))
    }
}

final class HealthTests: XCTestCase {
    func testTunnelStateDecodesV1() throws {
        let json = #"{"v":1,"state":"unreachable","since":"2026-11-18T10:00:00Z","stateSince":"2026-11-18T10:00:05Z","detail":"The hub does not answer.","error":"timed out","attempt":3,"next":1795000000,"machine":"mac","hub":"hub","updated":"2026-11-18T10:00:06Z","pid":123}"#
        let s = try JSONDecoder().decode(TunnelState.self, from: Data(json.utf8))
        XCTAssertEqual(s.state, "unreachable")
        XCTAssertEqual(s.since, ISO8601DateFormatter().date(from: "2026-11-18T10:00:00Z"))
        XCTAssertEqual(s.attempt, 3)
        XCTAssertEqual(s.next, 1795000000)
        XCTAssertEqual(s.pid, 123)
        let nullNext = try JSONDecoder().decode(TunnelState.self, from: Data(#"{"v":1,"state":"up","next":null}"#.utf8))
        XCTAssertNil(nullNext.next)
        XCTAssertTrue(nullNext.isUp)
    }

    func testPanelProbeClassification() {
        XCTAssertEqual(PanelProbe.classify(status: 200, tunnelHeader: nil, body: Data(#"{"ok":true,"version":"0.18.5"}"#.utf8), error: nil), .hub(version: "0.18.5"))
        XCTAssertEqual(PanelProbe.classify(status: 503, tunnelHeader: "down", body: nil, error: nil), .tunnelDown)
        XCTAssertEqual(PanelProbe.classify(status: 502, tunnelHeader: "up", body: nil, error: nil), .hubServerDown)
        XCTAssertEqual(PanelProbe.classify(status: 404, tunnelHeader: nil, body: nil, error: nil), .hub(version: nil), "an older hub without the route still answers")
        XCTAssertEqual(PanelProbe.classify(status: nil, tunnelHeader: nil, body: nil, error: "Could not connect"), .unreachable("Could not connect"))
        // an answer after more than 4 s is a slow hub, still reachable
        let late = PanelProbe.classify(status: 200, tunnelHeader: nil, body: Data(#"{"ok":true,"version":"0.29.8"}"#.utf8), error: nil, seconds: 7.5)
        XCTAssertEqual(late, .hubSlow(version: "0.29.8"))
        XCTAssertTrue(late.hubReachable); XCTAssertTrue(late.isSlow)
        XCTAssertFalse(PanelProbe.hub(version: nil).isSlow)
        XCTAssertEqual(PanelProbe.classify(status: 502, tunnelHeader: "up", body: nil, error: nil, seconds: 9), .hubServerDown, "the proxy's own answer is not a slow hub")
    }

    private func obs(network: Bool = true, tunnel: TunnelState? = nil, running: Bool = true, panel: PanelProbe = .hub(version: nil),
                     agent: AgentProbe = .ok, agentRunning: Bool = true) -> Observation {
        Observation(networkUp: network, tunnel: tunnel, tunnelRunning: running, panel: panel, agent: agent, agentRunning: agentRunning)
    }

    func testAssessment() {
        let now = Date(timeIntervalSince1970: 1_000)
        XCTAssertEqual(Assessor.assess(obs()).overall, .ok)
        let off = Assessor.assess(obs(network: false, panel: .tunnelDown))
        XCTAssertEqual(off.overall, .offline)
        XCTAssertEqual(off.headline, "This Mac has no network")
        XCTAssertEqual(Assessor.assess(obs(tunnel: TunnelState(state: "offline"), panel: .tunnelDown)).hub, .offline)
        let down = Assessor.assess(obs(tunnel: TunnelState(state: "unreachable", detail: "The hub does not answer.", error: "timed out", attempt: 2, next: 1_005), panel: .tunnelDown), now: now)
        XCTAssertEqual(down.overall, .tunnelDown)
        XCTAssertEqual(down.detail, "The hub does not answer. Last error: timed out")
        XCTAssertEqual(down.action, "Reconnecting - next try in 5 s.")
        let conn = Assessor.assess(obs(tunnel: TunnelState(state: "connecting", attempt: 3), panel: .tunnelDown), now: now)
        XCTAssertEqual(conn.action, "Reconnecting now (attempt 3).")
        let old = Assessor.assess(obs(tunnel: nil, running: false, panel: .unreachable("refused")))
        XCTAssertEqual(old.overall, .tunnelDown)
        XCTAssertEqual(old.detail, "The tunnel process is not running.")
        XCTAssertEqual(Assessor.assess(obs(tunnel: TunnelState(state: "up"), panel: .hubServerDown)).overall, .hubServerDown)
        let agent = Assessor.assess(obs(agent: .down("no socket"), agentRunning: false))
        XCTAssertEqual(agent.overall, .agentDown)
        XCTAssertEqual(agent.headline, "The agent on this Mac is not running")
        // a late answer: the hub is reachable, the state says slow, and the agent outranks it
        let slow = Assessor.assess(obs(tunnel: TunnelState(state: "up"), panel: .hubSlow(version: "0.29.8")))
        XCTAssertEqual(slow.hub, .reachable)
        XCTAssertEqual(slow.overall, .slow)
        XCTAssertEqual(slow.headline, "The hub answers slowly")
        XCTAssertEqual(Assessor.assess(obs(panel: .hubSlow(version: nil), agent: .down("x"))).overall, .agentDown)
        // the hub outranks the agent
        XCTAssertEqual(Assessor.assess(obs(panel: .tunnelDown, agent: .down("x"))).overall, .tunnelDown)
    }

    func testAlertPolicyWaitsBeforeAnnouncingAndAnnouncesReturnOnlyAfterLoss() {
        var p = AlertPolicy(hubDelay: 8, agentDelay: 15)
        let ok = Assessor.assess(obs())
        let down = Assessor.assess(obs(panel: .tunnelDown))
        let t0 = Date(timeIntervalSince1970: 0)
        XCTAssertEqual(p.update(ok, now: t0), [])
        XCTAssertEqual(p.update(down, now: t0.addingTimeInterval(1)), [])
        XCTAssertEqual(p.update(ok, now: t0.addingTimeInterval(4)), [], "a 3 s blip says nothing")
        XCTAssertEqual(p.update(down, now: t0.addingTimeInterval(10)), [])
        let lost = p.update(down, now: t0.addingTimeInterval(18))
        XCTAssertEqual(lost.count, 1)
        if case .hubLost(let h, _) = lost[0] { XCTAssertEqual(h, "The tunnel to the hub is down") } else { XCTFail() }
        XCTAssertEqual(p.update(down, now: t0.addingTimeInterval(30)), [], "announced once")
        XCTAssertEqual(p.update(ok, now: t0.addingTimeInterval(70)), [.hubBack(after: 60)])
        // the agent
        let agentDown = Assessor.assess(obs(agent: .down("x")))
        XCTAssertEqual(p.update(agentDown, now: t0.addingTimeInterval(100)), [])
        XCTAssertEqual(p.update(agentDown, now: t0.addingTimeInterval(116)).count, 1)
        XCTAssertEqual(p.update(ok, now: t0.addingTimeInterval(120)), [.agentBack(after: 20)])
    }

    func testDurations() {
        XCTAssertEqual(describeDuration(42), "42 s")
        XCTAssertEqual(describeDuration(125), "2 min")
        XCTAssertEqual(describeDuration(3600), "1 h")
        XCTAssertEqual(describeDuration(3 * 3600 + 7 * 60), "3 h 7 min")
    }
}

final class ChildProcessTests: XCTestCase {
    func testKeepsAliveWithThrottleAndLogs() throws {
        let t = try TempHome()
        let log = t.home.appendingPathComponent("svc.log")
        let counter = t.home.appendingPathComponent("count")
        // exits at once; must be started again no sooner than the throttle
        let spec = ServiceSpec(role: .agent, arguments: ["/bin/sh", "-c", "echo run >> '\(counter.path)'; echo hello from child; exit 3"],
                               environment: ["FOO": "bar"], workingDirectory: t.home.path, logPath: log.path, throttle: 1)
        let c = ChildProcess(spec: spec, pidFile: t.home.appendingPathComponent("svc.pid"))
        c.start()
        spin(2.6)
        c.stop()
        let runs = (try? String(contentsOf: counter, encoding: .utf8))?.split(separator: "\n").count ?? 0
        XCTAssertTrue((2...4).contains(runs), "restarted with a 1 s throttle, got \(runs) runs")
        let text = try String(contentsOf: log, encoding: .utf8)
        XCTAssertTrue(text.contains("hello from child"))
        XCTAssertTrue(text.contains("longhall-app: agent exited (3)"))
        XCTAssertEqual(c.lastExit?.status, 3)
    }

    func testStopKillsTheWholeGroupAndPassesEnvironment() throws {
        let t = try TempHome()
        let out = t.home.appendingPathComponent("out")
        let grandchildPid = t.home.appendingPathComponent("gc.pid")
        // like the tunnel script: a shell that starts a long child of its own
        let spec = ServiceSpec(role: .tunnel, arguments: ["/bin/sh", "-c", "echo \"$FOO $HOME\" > '\(out.path)'; sleep 300 & echo $! > '\(grandchildPid.path)'; wait"],
                               environment: ["FOO": "bar"], workingDirectory: nil, logPath: nil, throttle: 10)
        let pidFile = t.home.appendingPathComponent("svc.pid")
        let c = ChildProcess(spec: spec, pidFile: pidFile)
        c.start()
        spin(0.7)
        XCTAssertTrue(c.isRunning)
        XCTAssertTrue(FileManager.default.fileExists(atPath: pidFile.path))
        XCTAssertEqual(try String(contentsOf: out, encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines), "bar \(NSHomeDirectory())")
        let gc = pid_t(try String(contentsOf: grandchildPid, encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines))!
        XCTAssertEqual(kill(gc, 0), 0)
        let stopped = expectation(description: "stopped")
        c.stop { stopped.fulfill() }
        wait(for: [stopped], timeout: 6)
        spin(0.3)
        XCTAssertFalse(c.isRunning)
        XCTAssertNotEqual(kill(gc, 0), 0, "the grandchild went with the group")
        XCTAssertFalse(FileManager.default.fileExists(atPath: pidFile.path))
    }

    func testRestartIsImmediateAndSignalReachesTheProcess() throws {
        let t = try TempHome()
        let marks = t.home.appendingPathComponent("marks")
        let spec = ServiceSpec(role: .tunnel, arguments: ["/bin/bash", "-c", "trap 'echo usr2 >> \(marks.path)' USR2; echo start >> \(marks.path); while :; do sleep 0.1; done"],
                               environment: [:], workingDirectory: nil, logPath: nil, throttle: 30)
        let c = ChildProcess(spec: spec)
        c.start(); spin(0.5)
        let first = c.pid
        XCTAssertTrue(c.signal(SIGUSR2)); spin(0.5)
        c.restart(); spin(1.0)
        XCTAssertTrue(c.isRunning)
        XCTAssertNotEqual(c.pid, first, "restart does not wait for the 30 s throttle")
        let stopped = expectation(description: "stopped"); c.stop { stopped.fulfill() }; wait(for: [stopped], timeout: 6)
        XCTAssertEqual(try String(contentsOf: marks, encoding: .utf8).split(separator: "\n"), ["start", "usr2", "start"])
    }

    func testLeftoverFromAnEarlierRunIsKilledOnlyWhenItMatches() throws {
        let t = try TempHome()
        let p = Process(); p.executableURL = URL(fileURLWithPath: "/bin/sleep"); p.arguments = ["300"]; try p.run()
        let pf = t.home.appendingPathComponent("x.pid")
        try "\(p.processIdentifier)\n".write(to: pf, atomically: true, encoding: .utf8)
        XCTAssertFalse(ChildProcess.killLeftover(pidFile: pf, expecting: "longhall-tunnel"), "another program with that pid is left alone")
        XCTAssertTrue(p.isRunning)
        try "\(p.processIdentifier)\n".write(to: pf, atomically: true, encoding: .utf8)
        XCTAssertTrue(ChildProcess.killLeftover(pidFile: pf, expecting: "sleep 300"))
        p.waitUntilExit()
        XCTAssertFalse(p.isRunning)
    }

    func testNetworkSignalSupportDetection() throws {
        let t = try TempHome()
        let new = t.home.appendingPathComponent("new.sh"), old = t.home.appendingPathComponent("old.sh")
        try "trap 'NET=1' USR2\n".write(to: new, atomically: true, encoding: .utf8)
        try "exec ssh -N host\n".write(to: old, atomically: true, encoding: .utf8)
        XCTAssertTrue(tunnelScriptSupportsNetworkSignal(new.path))
        XCTAssertFalse(tunnelScriptSupportsNetworkSignal(old.path))
        let svc = ChildServices(specs: [.tunnel: ServiceSpec(role: .tunnel, arguments: ["/bin/bash", new.path], environment: [:], workingDirectory: nil, logPath: nil, throttle: 10)], paths: t.paths)
        XCTAssertEqual(svc.children[.tunnel]?.spec.environment["LONGHALL_TUNNEL_NETWATCH"], "0", "the app watches the network for a new script")
        let svcOld = ChildServices(specs: [.tunnel: ServiceSpec(role: .tunnel, arguments: ["/bin/bash", old.path], environment: [:], workingDirectory: nil, logPath: nil, throttle: 10)], paths: t.paths)
        XCTAssertNil(svcOld.children[.tunnel]?.spec.environment["LONGHALL_TUNNEL_NETWATCH"])
    }
}

final class AgentProbeTests: XCTestCase {
    func testPingAgainstAFakeAgent() throws {
        let dir = URL(fileURLWithPath: "/tmp/lh-\(getpid())-\(Int.random(in: 0..<99999))")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let sock = dir.appendingPathComponent("a.sock").path
        XCTAssertEqual(AgentProber.pingSync(socket: sock, timeout: 1), .down("no socket at \(sock)"))
        let server = try FakeAgent(path: sock, reply: #"{"jsonrpc":"2.0","id":1,"result":{"pong":true}}"#)
        XCTAssertEqual(AgentProber.pingSync(socket: sock, timeout: 2), .ok)
        server.close()
        let mute = try FakeAgent(path: sock, reply: nil)
        if case .down(let why) = AgentProber.pingSync(socket: sock, timeout: 1) { XCTAssertTrue(why.contains("no answer")) } else { XCTFail() }
        mute.close()
    }
}

final class TestSetupTests: XCTestCase {
    func testTestRunIsIsolated() throws {
        let t = try TempHome()
        try "LONGHALL_REMOTE=dev@hub.example.com\nLONGHALL_LOCAL_PORT=8740\nLONGHALL_TUNNEL_MACHINE=mac\n".write(to: t.paths.tunnelEnv, atomically: true, encoding: .utf8)
        let s = try TestSetup.prepare(real: t.paths, tunnelScript: "/x/longhall-tunnel.sh", port: 18763)
        XCTAssertEqual(s.settings.panelPort, 18763)
        XCTAssertEqual(s.settings.machine, "mac-apptest")
        XCTAssertNotEqual(s.paths.stateDir, t.paths.stateDir)
        XCTAssertNotEqual(s.paths.configDir, t.paths.configDir)
        XCTAssertNotEqual(s.paths.managedMarker, t.paths.managedMarker)
        let env = EnvFile.load(s.paths.tunnelEnv)
        XCTAssertEqual(env["LONGHALL_LOCAL_PORT"], "18763", "the later line wins when the script sources the file")
        XCTAssertEqual(env["LONGHALL_TUNNEL_MACHINE"], "mac-apptest")
        XCTAssertEqual(env["LONGHALL_TUNNEL_AGENT_SOCK"], s.paths.agentSocket.path)
        XCTAssertEqual(env["LONGHALL_REMOTE"], "dev@hub.example.com")
        XCTAssertEqual(s.specs[.tunnel]?.arguments, ["/bin/bash", "/x/longhall-tunnel.sh"])
        XCTAssertEqual(s.specs[.tunnel]?.environment["LONGHALL_TUNNEL_ENV"], s.paths.tunnelEnv.path)
        XCTAssertNotNil(s.specs[.agent]?.environment["LONGHALL_PREFIX"])
        XCTAssertTrue(s.specs[.agent]!.logPath!.hasPrefix(s.paths.stateDir.path))
        // the real files are untouched
        XCTAssertEqual(EnvFile.load(t.paths.tunnelEnv)["LONGHALL_LOCAL_PORT"], "8740")
    }
}

// MARK: helpers

func spin(_ s: TimeInterval) { RunLoop.main.run(until: Date().addingTimeInterval(s)) }

struct TempHome {
    let home: URL
    let paths: Paths
    init() throws {
        home = FileManager.default.temporaryDirectory.appendingPathComponent("lhtest-\(UUID().uuidString)")
        paths = Paths(home: home, configDir: home.appendingPathComponent(".config/longhall"),
                      stateDir: home.appendingPathComponent(".local/state/longhall"),
                      shareDir: home.appendingPathComponent(".local/share/longhall"),
                      launchAgentsDir: home.appendingPathComponent("Library/LaunchAgents"))
        for d in [paths.configDir, paths.stateDir, paths.shareDir, paths.launchAgentsDir] {
            try FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
        }
    }

    func writePlist(_ label: String, args: [String], env: [String: String], throttle: Int, cwd: String? = nil, log: String? = nil) throws {
        var d: [String: Any] = ["Label": label, "ProgramArguments": args, "EnvironmentVariables": env, "ThrottleInterval": throttle,
                                "KeepAlive": true, "RunAtLoad": true, "StandardOutPath": log ?? "/log/\(label).log"]
        if let cwd { d["WorkingDirectory"] = cwd }
        let data = try PropertyListSerialization.data(fromPropertyList: d, format: .xml, options: 0)
        try data.write(to: paths.launchAgentsDir.appendingPathComponent("\(label).plist"))
    }
}

final class FakeLaunchctl: Launchctl {
    var calls: [[String]] = []
    var failBootstrap = false
    func run(_ args: [String]) -> (status: Int32, output: String) {
        calls.append(args)
        if failBootstrap && args.first == "bootstrap" { return (5, "Bootstrap failed: 5: Input/output error") }
        return (0, "")
    }
}

/// A unix socket server answering every line with `reply` (or never, when nil).
final class FakeAgent {
    private let fd: Int32
    private var open = true
    init(path: String, reply: String?) throws {
        unlink(path)
        fd = socket(AF_UNIX, SOCK_STREAM, 0)
        var addr = sockaddr_un(); addr.sun_family = sa_family_t(AF_UNIX)
        let bytes = Array(path.utf8)
        withUnsafeMutableBytes(of: &addr.sun_path) { $0.copyBytes(from: bytes); $0[bytes.count] = 0 }
        let len = socklen_t(MemoryLayout<sockaddr_un>.size)
        guard withUnsafePointer(to: &addr, { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(fd, $0, len) } }) == 0,
              listen(fd, 4) == 0 else { throw NSError(domain: "fake", code: Int(errno)) }
        let fd = self.fd
        Thread.detachNewThread {
            while true {
                let c = accept(fd, nil, nil)
                if c < 0 { return }
                var buf = [UInt8](repeating: 0, count: 1024)
                _ = buf.withUnsafeMutableBytes { read(c, $0.baseAddress, $0.count) }
                if let reply { let r = Array((reply + "\n").utf8); _ = r.withUnsafeBytes { write(c, $0.baseAddress, $0.count) }; Darwin.close(c) }
                else { Thread.sleep(forTimeInterval: 2); Darwin.close(c) }
            }
        }
    }
    func close() { if open { open = false; shutdown(fd, SHUT_RDWR); Darwin.close(fd) } }
}

final class NetworkKickPolicyTests: XCTestCase {
    func testSpacingAndTheFail2banGuard() {
        var p = NetworkKickPolicy(minGap: 5, authGap: 60)
        let t0 = Date(timeIntervalSince1970: 0)
        XCTAssertEqual(p.delay(tunnelState: "up", now: t0), 0)
        XCTAssertEqual(p.delay(tunnelState: "connecting", now: t0.addingTimeInterval(2)), 3, "a burst is spread out")
        XCTAssertEqual(p.delay(tunnelState: "connecting", now: t0.addingTimeInterval(5)), 0)
        XCTAssertEqual(p.delay(tunnelState: "auth", now: t0.addingTimeInterval(20)), 45, "a refused login: 60 s between tries")
        XCTAssertEqual(p.delay(tunnelState: "auth", now: t0.addingTimeInterval(65)), 0)
        XCTAssertEqual(p.lastKick, t0.addingTimeInterval(65))
    }
}

final class PanelLinksTests: XCTestCase {
    func testOnlyThePanelStaysInTheWindow() {
        let panel = URL(string: "http://localhost:8741/")!
        for s in ["http://localhost:8741/#/s/mac/x", "http://127.0.0.1:8741/api/x", "about:blank", "data:text/plain,x"] {
            XCTAssertTrue(PanelLinks.staysInWindow(URL(string: s)!, panel: panel), s)
        }
        for s in ["http://localhost:8000/", "http://localhost:8082/panel", "http://127.0.0.1/", "https://localhost:8741/", "https://www.example.com/", "http://evil.example/localhost:8741"] {
            XCTAssertFalse(PanelLinks.staysInWindow(URL(string: s)!, panel: panel), s)
        }
    }

    func testPanelDebounce() {
        let ok = PanelProbe.hub(version: "0.26.25")
        let slow = PanelProbe.unreachable("The request timed out.")
        // one failed look while the tunnel is up: still the last good answer
        var r = PanelDebounce.effective(slow, previous: ok, misses: 0, tunnelState: "up")
        XCTAssertEqual(r.probe, ok); XCTAssertEqual(r.misses, 1)
        // the second in a row without an answer: the hub counts as slow, not as gone
        r = PanelDebounce.effective(slow, previous: ok, misses: 1, tunnelState: "up")
        XCTAssertEqual(r.probe, .hubSlow(version: "0.26.25")); XCTAssertEqual(r.misses, 2)
        // the third counts
        r = PanelDebounce.effective(slow, previous: r.probe, misses: 2, tunnelState: "up")
        XCTAssertEqual(r.probe, slow); XCTAssertEqual(r.misses, 3)
        // the proxy saying the forward or the server is down is forgiven once only
        r = PanelDebounce.effective(.hubServerDown, previous: ok, misses: 1, tunnelState: "up")
        XCTAssertEqual(r.probe, .hubServerDown); XCTAssertEqual(r.misses, 2)
        // a slow hub that stops answering gets the same patience
        r = PanelDebounce.effective(slow, previous: .hubSlow(version: nil), misses: 0, tunnelState: "up")
        XCTAssertEqual(r.probe, .hubSlow(version: nil)); XCTAssertEqual(r.misses, 1)
        // the tunnel itself says it is not up (reconnecting): at once
        r = PanelDebounce.effective(.tunnelDown, previous: ok, misses: 0, tunnelState: "connecting")
        XCTAssertEqual(r.probe, .tunnelDown)
        // an answer resets
        r = PanelDebounce.effective(ok, previous: slow, misses: 3, tunnelState: "up")
        XCTAssertEqual(r.probe, ok); XCTAssertEqual(r.misses, 0)
        // no good answer before: nothing to keep
        r = PanelDebounce.effective(slow, previous: nil, misses: 0, tunnelState: "up")
        XCTAssertEqual(r.probe, slow)
    }
}
