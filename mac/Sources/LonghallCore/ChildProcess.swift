import Foundation
import Darwin

/// A child process the app keeps running, like a launchd job with KeepAlive: its own process group (so the ssh and node
/// children of the tunnel script go with it), stdout and stderr appended to the job's log, restarted after it exits, never
/// sooner than `throttle` seconds after the previous start. All calls on the main thread.
public final class ChildProcess {
    public let spec: ServiceSpec
    public let pidFile: URL?
    public private(set) var pid: pid_t = 0
    public private(set) var startedAt: Date?
    public private(set) var lastExit: (status: Int32, at: Date)?
    public private(set) var lastError: String?
    public var onChange: (() -> Void)?

    private var wanted = false
    private var exitSource: DispatchSourceProcess?
    private var pendingStart: Timer?
    private var exitPoll: Timer?
    private var pendingKill: Timer?
    private var stopWaiters: [() -> Void] = []
    private var restartAfterStop = false
    private let baseEnv: [String: String]

    public init(spec: ServiceSpec, pidFile: URL? = nil, baseEnvironment: [String: String] = ChildProcess.loginEnvironment()) {
        self.spec = spec; self.pidFile = pidFile; self.baseEnv = baseEnvironment
    }

    public var isRunning: Bool { pid > 0 }
    public var isWanted: Bool { wanted }

    /// What launchd gives a user agent besides its EnvironmentVariables.
    public static func loginEnvironment(_ env: [String: String] = ProcessInfo.processInfo.environment) -> [String: String] {
        var out: [String: String] = [:]
        for k in ["HOME", "USER", "LOGNAME", "SHELL", "TMPDIR"] { if let v = env[k] { out[k] = v } }
        if out["HOME"] == nil { out["HOME"] = NSHomeDirectory() }
        return out
    }

    public func start() {
        reap()
        wanted = true
        restartAfterStop = false
        guard pid == 0, pendingStart == nil else { return }
        spawn()
    }

    /// Stops the process group (SIGTERM, SIGKILL after `grace`); `done` runs when it has exited.
    public func stop(grace: TimeInterval = 4, done: (() -> Void)? = nil) {
        wanted = false
        restartAfterStop = false
        pendingStart?.invalidate(); pendingStart = nil
        reap()
        guard pid > 0 else { done?(); return }
        if let done { stopWaiters.append(done) }
        terminate(grace: grace)
    }

    /// Stops and starts again at once (no throttle): Restart in the menu, a network change with an old tunnel script.
    public func restart() {
        reap()
        wanted = true
        pendingStart?.invalidate(); pendingStart = nil
        if pid > 0 { restartAfterStop = true; terminate(grace: 4) } else { spawn() }
    }

    /// A signal to the process itself (not its group), e.g. SIGUSR2 for the tunnel script.
    @discardableResult public func signal(_ sig: Int32) -> Bool { pid > 0 && kill(pid, sig) == 0 }

    private func terminate(grace: TimeInterval) {
        let p = pid
        guard p > 0 else { return }
        kill(-p, SIGTERM); kill(p, SIGTERM)
        pendingKill?.invalidate()
        pendingKill = timer(after: grace) { [weak self] in
            guard let self, self.pid == p else { return }
            self.reap()
            guard self.pid == p else { return }
            kill(-p, SIGKILL); kill(p, SIGKILL)
        }
    }

    private func spawn() {
        pendingStart = nil
        let args = spec.arguments
        guard let exe = args.first else { lastError = "no program"; return }
        logLine("starting: \(args.joined(separator: " "))")

        var fileActions: posix_spawn_file_actions_t? = nil
        posix_spawn_file_actions_init(&fileActions)
        defer { posix_spawn_file_actions_destroy(&fileActions) }
        posix_spawn_file_actions_addopen(&fileActions, 0, "/dev/null", O_RDONLY, 0)
        if let log = spec.logPath {
            try? FileManager.default.createDirectory(atPath: (log as NSString).deletingLastPathComponent, withIntermediateDirectories: true)
            posix_spawn_file_actions_addopen(&fileActions, 1, log, O_WRONLY | O_APPEND | O_CREAT, 0o644)
            posix_spawn_file_actions_adddup2(&fileActions, 1, 2)
        } else {
            posix_spawn_file_actions_addopen(&fileActions, 1, "/dev/null", O_WRONLY, 0)
            posix_spawn_file_actions_adddup2(&fileActions, 1, 2)
        }
        if let wd = spec.workingDirectory { posix_spawn_file_actions_addchdir_np(&fileActions, wd) }

        var attr: posix_spawnattr_t? = nil
        posix_spawnattr_init(&attr)
        defer { posix_spawnattr_destroy(&attr) }
        // own process group; default signal handlers and an empty mask (the app may block or ignore some)
        let flags = Int16(POSIX_SPAWN_SETPGROUP | POSIX_SPAWN_SETSIGDEF | POSIX_SPAWN_SETSIGMASK | POSIX_SPAWN_CLOEXEC_DEFAULT)
        posix_spawnattr_setflags(&attr, flags)
        posix_spawnattr_setpgroup(&attr, 0)
        var all = sigset_t(); sigfillset(&all)
        posix_spawnattr_setsigdefault(&attr, &all)
        var none = sigset_t(); sigemptyset(&none)
        posix_spawnattr_setsigmask(&attr, &none)

        var env = baseEnv
        for (k, v) in spec.environment { env[k] = v }
        let envStrings = env.map { "\($0.key)=\($0.value)" }.sorted()

        var newPid: pid_t = 0
        let rc = withCStrings(args) { argv in
            withCStrings(envStrings) { envp in
                posix_spawn(&newPid, exe, &fileActions, &attr, argv, envp)
            }
        }
        if rc != 0 {
            lastError = "could not start \(exe): \(String(cString: strerror(rc)))"
            logLine(lastError!)
            lastExit = (127, Date())
            scheduleRestart(ranFor: 0)
            onChange?()
            return
        }
        pid = newPid
        startedAt = Date()
        lastError = nil
        if let pidFile { try? "\(newPid)\n".write(to: pidFile, atomically: true, encoding: .utf8) }
        let src = DispatchSource.makeProcessSource(identifier: newPid, eventMask: .exit, queue: .main)
        src.setEventHandler { [weak self] in self?.reap() }
        exitSource = src
        src.resume()
        // A nested AppKit run loop (e.g. a modal alert called from a main-queue
        // callback) does not re-enter that dispatch queue. Keep reaping and restart
        // timers in common run-loop modes so a missed exit event cannot strand a zombie.
        exitPoll?.invalidate()
        exitPoll = timer(after: 0.25, repeats: true) { [weak self] in self?.reap() }
        reap()  // it may have exited before the source was armed
        onChange?()
    }

    private func reap() {
        guard pid > 0 else { return }
        var status: Int32 = 0
        let r = waitpid(pid, &status, WNOHANG)
        guard r == pid || (r == -1 && errno == ECHILD) else { return }
        exitSource?.cancel(); exitSource = nil
        exitPoll?.invalidate(); exitPoll = nil
        pendingKill?.invalidate(); pendingKill = nil
        let ranFor = Date().timeIntervalSince(startedAt ?? Date())
        let code: Int32 = (status & 0x7f) == 0 ? (status >> 8) & 0xff : 128 + (status & 0x7f)
        // the group may still have members (ssh started by the script) - they go too
        if r > 0 { kill(-pid, SIGTERM) }
        logLine("exited (\(code)) after \(Int(ranFor)) s")
        pid = 0
        lastExit = (code, Date())
        if let pidFile { try? FileManager.default.removeItem(at: pidFile) }
        let waiters = stopWaiters; stopWaiters = []
        waiters.forEach { $0() }
        if restartAfterStop { restartAfterStop = false; spawn(); return }
        if wanted { scheduleRestart(ranFor: ranFor) }
        onChange?()
    }

    private func scheduleRestart(ranFor: TimeInterval) {
        guard wanted else { return }
        let delay = max(0.5, spec.throttle - ranFor)
        pendingStart?.invalidate()
        pendingStart = timer(after: delay) { [weak self] in
            guard let self, self.wanted, self.pid == 0 else { return }
            self.spawn()
        }
    }

    private func timer(after delay: TimeInterval, repeats: Bool = false, _ action: @escaping () -> Void) -> Timer {
        let timer = Timer(timeInterval: delay, repeats: repeats) { _ in action() }
        RunLoop.main.add(timer, forMode: .common)
        return timer
    }

    /// Reconcile the tracked PID even if its exit notification was missed.
    public func refresh() { reap() }

    deinit { pendingStart?.invalidate(); exitPoll?.invalidate(); pendingKill?.invalidate(); exitSource?.cancel() }

    public func logLine(_ s: String) {
        guard let log = spec.logPath else { return }
        let f = DateFormatter(); f.dateFormat = "yyyy-MM-dd'T'HH:mm:ss"
        let line = "\(f.string(from: Date())) longhall-app: \(spec.role.rawValue) \(s)\n"
        if let h = FileHandle(forWritingAtPath: log) { h.seekToEndOfFile(); h.write(Data(line.utf8)); try? h.close() }
        else { try? line.write(toFile: log, atomically: false, encoding: .utf8) }
    }

    /// A child left behind by an app that crashed or was killed: its pid file names it. Killed (with its group) only when
    /// the process still runs the same program, so a reused pid is never hit.
    public static func killLeftover(pidFile: URL, expecting needle: String) -> Bool {
        guard let s = try? String(contentsOf: pidFile, encoding: .utf8), let p = pid_t(s.trimmingCharacters(in: .whitespacesAndNewlines)), p > 1 else { return false }
        defer { try? FileManager.default.removeItem(at: pidFile) }
        guard kill(p, 0) == 0 else { return false }
        let cmd = runTool("/bin/ps", ["-o", "command=", "-p", "\(p)"]).output
        guard cmd.contains(needle) else { return false }
        kill(-p, SIGTERM); kill(p, SIGTERM)
        for _ in 0..<40 { if kill(p, 0) != 0 { return true }; usleep(100_000) }
        kill(-p, SIGKILL); kill(p, SIGKILL)
        return true
    }
}

private func withCStrings<R>(_ strings: [String], _ body: (UnsafePointer<UnsafeMutablePointer<CChar>?>) -> R) -> R {
    var ptrs: [UnsafeMutablePointer<CChar>?] = strings.map { strdup($0) }
    ptrs.append(nil)
    defer { ptrs.forEach { free($0) } }
    return ptrs.withUnsafeBufferPointer { body($0.baseAddress!) }
}
