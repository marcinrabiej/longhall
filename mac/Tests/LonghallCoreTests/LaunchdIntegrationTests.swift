import XCTest
@testable import LonghallCore

/// Real launchctl, opt-in: LONGHALL_LAUNCHD_IT=1 swift test --filter LaunchdIntegration
/// Uses only its own throwaway job (label dev.longhall.o163test.<n>, a script that sleeps) in a temporary directory -
/// the real Longhall jobs are only read (discovery), never stopped.
final class LaunchdIntegrationTests: XCTestCase {
    override func setUpWithError() throws {
        try XCTSkipUnless(ProcessInfo.processInfo.environment["LONGHALL_LAUNCHD_IT"] == "1", "set LONGHALL_LAUNCHD_IT=1")
    }

    func testRealPlistsAreRecognizedReadOnly() {
        let jobs = LaunchdJob.discover(in: Paths.standard().launchAgentsDir)
        for j in jobs { print("found \(j.spec.role.rawValue): \(j.label) -> \(j.spec.arguments.joined(separator: " ")) throttle \(j.spec.throttle)") }
        XCTAssertEqual(Set(jobs.map(\.spec.role)).count, jobs.count, "at most one job per role")
    }

    func testTakeoverAndHandbackWithRealLaunchctl() throws {
        let t = try TempHome()
        let label = "dev.longhall.o163test.\(getpid())"
        let script = t.home.appendingPathComponent("longhall-tunnel.sh")
        try "#!/bin/bash\nexec sleep 600\n".write(to: script, atomically: true, encoding: .utf8)
        try t.writePlist(label, args: ["/bin/bash", script.path], env: [:], throttle: 10, log: t.home.appendingPathComponent("job.log").path)
        let plist = t.paths.launchAgentsDir.appendingPathComponent("\(label).plist")
        let ctl = SystemLaunchctl(), domain = "gui/\(getuid())"
        defer { ctl.run(["bootout", "\(domain)/\(label)"]) }
        XCTAssertEqual(ctl.run(["bootstrap", domain, plist.path]).status, 0)
        Thread.sleep(forTimeInterval: 1)
        XCTAssertTrue(LaunchdJobState.parse(ctl.run(["print", "\(domain)/\(label)"]).output).running)

        let tk = LaunchdTakeover(paths: t.paths, launchctl: ctl, domain: domain)
        let m = try tk.takeover()
        XCTAssertEqual(m.jobs.map(\.label), [label])
        XCTAssertNotEqual(ctl.run(["print", "\(domain)/\(label)"]).status, 0, "the job is gone from launchd")
        XCTAssertFalse(FileManager.default.fileExists(atPath: plist.path))

        XCTAssertEqual(try tk.handback(), [label])
        Thread.sleep(forTimeInterval: 1)
        let st = LaunchdJobState.parse(ctl.run(["print", "\(domain)/\(label)"]).output)
        XCTAssertTrue(st.running, "back under launchd and running")
        XCTAssertTrue(FileManager.default.fileExists(atPath: plist.path))
    }
}
