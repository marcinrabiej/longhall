import XCTest
import Darwin
@testable import LonghallCore

final class RecoveryTests: XCTestCase {
    func testExternalRecoveryRechecksIdentityNotBusyStateAndStopsOnlyTheVerifiedFixture() throws {
        let t = try TempHome()
        let node = ["/opt/homebrew/bin/node", "/usr/local/bin/node", "/usr/bin/node"].first { FileManager.default.isExecutableFile(atPath: $0) }
        try XCTSkipIf(node == nil, "Node is needed for the isolated socket fixture")
        // Use a short socket path; Darwin's sockaddr_un path is limited to 104 bytes.
        let socketDir = URL(fileURLWithPath: "/tmp/lh-recovery-\(UUID().uuidString.prefix(8))")
        try FileManager.default.createDirectory(at: socketDir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: socketDir) }
        var paths = t.paths; paths.stateDir = socketDir
        let state = socketDir.appendingPathComponent("sessions.json")
        try "[]".write(to: state, atomically: true, encoding: .utf8)
        let quoted = { (s: String) in String(data: try! JSONSerialization.data(withJSONObject: s, options: [.fragmentsAllowed]), encoding: .utf8)! }
        let script = """
        const net = require('net'), fs = require('fs');
        net.createServer(s => { let buf = ''; s.on('data', d => { buf += d; if (!buf.includes('\\n')) return; const q = JSON.parse(buf.split('\\n')[0]); const raw = fs.readFileSync(\(quoted(state.path)), 'utf8'); if (q.method !== 'machine.info' && raw === 'HANG') return; const result = q.method === 'machine.info' ? {pid:process.pid,installDir:\(quoted(paths.shareDir.path)),stateDir:\(quoted(paths.stateDir.path))} : JSON.parse(raw); s.end(JSON.stringify({jsonrpc:'2.0',id:q.id,result})+'\\n'); }); }).listen(\(quoted(paths.agentSocket.path)));
        """.replacingOccurrences(of: "require('net')", with: "(await import('node:net')).default").replacingOccurrences(of: "require('fs')", with: "(await import('node:fs')).default")
        try script.write(to: paths.agentScript, atomically: true, encoding: .utf8)
        let child = Process(); child.executableURL = URL(fileURLWithPath: node!); child.arguments = [paths.agentScript.path, "serve"]
        child.standardOutput = FileHandle.nullDevice; child.standardError = FileHandle.nullDevice
        try child.run()
        defer { if child.isRunning { child.terminate(); child.waitUntilExit() } }
        for _ in 0..<100 { if FileManager.default.fileExists(atPath: paths.agentSocket.path) { break }; usleep(20_000) }
        let snapshot = try AgentRestartSnapshot.read(paths)
        XCTAssertTrue(snapshot.interrupted.isEmpty)
        XCTAssertTrue(snapshot.sessionsKnown)
        // a hung session list does not prevent the restart: identity is enough
        try "HANG".write(to: state, atomically: true, encoding: .utf8)
        let hung = try AgentRestartSnapshot.read(paths, sessionsTimeout: 0.5)
        XCTAssertFalse(hung.sessionsKnown)
        XCTAssertEqual(hung.pid, child.processIdentifier)
        XCTAssertTrue(hung.restartNote.contains("did not answer"))
        try "\(child.processIdentifier)\n".write(to: paths.pidFile(.agent), atomically: true, encoding: .utf8)
        let services = ChildServices(specs: [.agent: ServiceSpec(role: .agent, arguments: [node!, paths.agentScript.path, "serve"], environment: [:], workingDirectory: nil, logPath: nil, throttle: 5)], paths: paths)
        services.start()
        XCTAssertFalse(services.isRunning(.agent), "opening the app must not kill or duplicate an existing agent")
        XCTAssertTrue(child.isRunning)
        try #"[{"name":"Synthetic busy turn","tool":"codex","managed":true,"state":"working"}]"#.write(to: state, atomically: true, encoding: .utf8)
        let stale = try AgentRestartSnapshot(info: ["pid": Int(child.processIdentifier) + 100_000, "installDir": paths.shareDir.path, "stateDir": paths.stateDir.path], sessions: [], paths: paths)
        XCTAssertThrowsError(try stale.stopExternal(paths), "a different answering agent is never stopped")
        XCTAssertTrue(child.isRunning)
        // a busy session does not block recovery once the identity is verified again
        try snapshot.stopExternal(paths)
        child.waitUntilExit()
        XCTAssertFalse(child.isRunning)
    }

    func testRestartSnapshotChecksIdentityAndOnlyListsInterruptedCodexTurns() throws {
        let t = try TempHome()
        let info: [String: Any] = ["pid": 1234, "installDir": t.paths.shareDir.path, "stateDir": t.paths.stateDir.path]
        let sessions: [[String: Any]] = [
            ["name": "Running", "tool": "codex", "managed": true, "state": "working"],
            ["name": "Unknown", "tool": "codex", "managed": true, "state": "unknown"],
            ["name": "Permission", "tool": "claude", "managed": true, "state": "permission"],
            ["name": "Idle", "tool": "codex", "managed": true, "state": "idle"],
            ["name": "Foreign", "tool": "codex", "managed": false, "state": "working"],
            ["name": "Terminal", "tool": "claude", "managed": true, "state": "working"],
        ]
        let question: [String: Any] = ["name": "Codex question", "tool": "codex", "managed": true, "state": "permission"]
        let s = try AgentRestartSnapshot(info: info, sessions: sessions + [question], paths: t.paths)
        XCTAssertEqual(s.interrupted, ["Running", "Unknown", "Codex question"], "agent-owned Codex work is listed; Claude permission dialogs survive a restart (hook reconnect)")
        XCTAssertEqual(s.pid, 1234)
        XCTAssertTrue(s.restartNote.contains("interrupts 3 Codex thread(s)"))
        var independentInfo = info
        independentInfo["features"] = ["codex-independent-runtime"]
        let independent = try AgentRestartSnapshot(info: independentInfo, sessions: sessions + [question], paths: t.paths)
        XCTAssertTrue(independent.codexIndependent)
        XCTAssertEqual(independent.interrupted, [], "independent Codex turns and questions are not interrupted")
        XCTAssertTrue(independent.restartNote.contains("keep running"))
        let unknown = try AgentRestartSnapshot(info: info, sessions: nil, paths: t.paths)
        XCTAssertFalse(unknown.sessionsKnown)
        XCTAssertEqual(unknown.interrupted, [])
        XCTAssertThrowsError(try AgentRestartSnapshot(info: ["pid": 1], sessions: [], paths: t.paths))
        var other = info; other["stateDir"] = "/some-other-install"
        XCTAssertThrowsError(try AgentRestartSnapshot(info: other, sessions: [], paths: t.paths))
    }

    func testManualRestartWorksInsideNestedMainLoop() throws {
        let c = ChildProcess(spec: ServiceSpec(role: .agent, arguments: ["/bin/sleep", "30"], environment: [:], workingDirectory: nil, logPath: nil, throttle: 30))
        let checked = expectation(description: "restart in nested loop")
        DispatchQueue.main.async {
            c.start(); let first = c.pid
            c.restart()
            RunLoop.main.run(until: Date().addingTimeInterval(1))
            XCTAssertTrue(c.isRunning)
            XCTAssertNotEqual(c.pid, first)
            c.stop()
            RunLoop.main.run(until: Date().addingTimeInterval(0.5))
            XCTAssertFalse(c.isRunning)
            checked.fulfill()
        }
        wait(for: [checked], timeout: 5)
        c.stop()
    }

    /// AppKit can run a nested run loop inside a main-queue callback. Main-queue
    /// process-exit callbacks cannot re-enter it, while common-mode timers can.
    func testChildExitIsReapedAndRestartedInsideNestedMainLoop() throws {
        let t = try TempHome()
        let pidFile = t.home.appendingPathComponent("owned.pid")
        let c = ChildProcess(spec: ServiceSpec(role: .agent, arguments: ["/bin/sleep", "30"], environment: [:], workingDirectory: nil, logPath: nil, throttle: 0.1), pidFile: pidFile)
        let checked = expectation(description: "nested loop recovers")
        DispatchQueue.main.async {
            c.start()
            let first = c.pid
            XCTAssertGreaterThan(first, 1)
            kill(first, SIGTERM)
            RunLoop.main.run(until: Date().addingTimeInterval(2))
            XCTAssertTrue(c.isRunning)
            XCTAssertNotEqual(c.pid, first, "the dead child must not remain the owned PID")
            XCTAssertNotEqual(kill(first, 0), 0, "the dead child must be reaped, not left as a zombie")
            c.stop()
            RunLoop.main.run(until: Date().addingTimeInterval(1))
            checked.fulfill()
        }
        wait(for: [checked], timeout: 7)
        c.stop()
    }
}
