import Foundation

/// How a service is started: read from a launchd plist (ProgramArguments, EnvironmentVariables, WorkingDirectory,
/// StandardOutPath, ThrottleInterval) or built from the defaults of the installers. The app runs exactly what launchd ran.
public struct ServiceSpec: Equatable, Codable {
    public var role: ServiceRole
    public var arguments: [String]          // [0] = executable
    public var environment: [String: String]
    public var workingDirectory: String?
    public var logPath: String?
    public var throttle: TimeInterval

    public init(role: ServiceRole, arguments: [String], environment: [String: String], workingDirectory: String?,
                logPath: String?, throttle: TimeInterval) {
        self.role = role; self.arguments = arguments; self.environment = environment
        self.workingDirectory = workingDirectory; self.logPath = logPath; self.throttle = throttle
    }

    /// The defaults of server/tunnel/install.sh and agent/install.sh.
    public static func defaults(_ role: ServiceRole, paths: Paths, node: String? = findNode()) -> ServiceSpec {
        switch role {
        case .tunnel:
            return ServiceSpec(role: .tunnel, arguments: ["/bin/bash", paths.tunnelScript.path],
                               environment: ["PATH": "/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin",
                                             "LONGHALL_TUNNEL_ENV": paths.tunnelEnv.path],
                               workingDirectory: nil, logPath: paths.tunnelLog.path, throttle: 10)
        case .agent:
            return ServiceSpec(role: .agent, arguments: [node ?? "/opt/homebrew/bin/node", paths.agentScript.path, "serve"],
                               environment: ["PATH": "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:\(paths.home.path)/.local/bin",
                                             "LANG": "en_US.UTF-8"],
                               workingDirectory: paths.home.path, logPath: paths.agentLog.path, throttle: 5)
        }
    }

    public static func findNode(candidates: [String] = ["/opt/homebrew/bin/node", "/usr/local/bin/node", "/usr/bin/node"]) -> String? {
        candidates.first { FileManager.default.isExecutableFile(atPath: $0) }
    }
}

/// A user launchd job (a plist in ~/Library/LaunchAgents).
public struct LaunchdJob: Equatable {
    public var label: String
    public var plist: URL
    public var spec: ServiceSpec

    /// Recognizes the tunnel (`longhall-tunnel.sh`) and the default agent (`agent.mjs serve` without LONGHALL_PREFIX -
    /// isolated test instances are left alone).
    public static func parse(_ url: URL) -> LaunchdJob? {
        guard let data = try? Data(contentsOf: url),
              let d = try? PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any],
              let label = d["Label"] as? String else { return nil }
        let args = (d["ProgramArguments"] as? [String]) ?? ((d["Program"] as? String).map { [$0] } ?? [])
        let env = (d["EnvironmentVariables"] as? [String: String]) ?? [:]
        let role: ServiceRole
        if args.contains(where: { $0.hasSuffix("longhall-tunnel.sh") }) { role = .tunnel }
        else if args.contains(where: { $0.hasSuffix("/agent.mjs") || $0 == "agent.mjs" }) && args.last == "serve"
                    && env["LONGHALL_PREFIX"] == nil { role = .agent }
        else { return nil }
        let throttle = (d["ThrottleInterval"] as? NSNumber)?.doubleValue ?? 10
        let spec = ServiceSpec(role: role, arguments: args, environment: env,
                               workingDirectory: d["WorkingDirectory"] as? String,
                               logPath: (d["StandardOutPath"] as? String) ?? (d["StandardErrorPath"] as? String),
                               throttle: throttle)
        return LaunchdJob(label: label, plist: url, spec: spec)
    }

    public static func discover(in dir: URL) -> [LaunchdJob] {
        let files = (try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil)) ?? []
        return files.filter { $0.pathExtension == "plist" }.sorted { $0.path < $1.path }.compactMap(parse)
    }
}

/// launchctl, injectable for tests.
public protocol Launchctl {
    @discardableResult func run(_ args: [String]) -> (status: Int32, output: String)
}

public struct SystemLaunchctl: Launchctl {
    public init() {}
    public var domain: String { "gui/\(getuid())" }
    @discardableResult public func run(_ args: [String]) -> (status: Int32, output: String) {
        runTool("/bin/launchctl", args)
    }
}

@discardableResult public func runTool(_ path: String, _ args: [String]) -> (status: Int32, output: String) {
    let p = Process()
    p.executableURL = URL(fileURLWithPath: path)
    p.arguments = args
    let pipe = Pipe()
    p.standardOutput = pipe; p.standardError = pipe
    p.standardInput = FileHandle.nullDevice
    do { try p.run() } catch { return (127, "\(error)") }
    let data = pipe.fileHandleForReading.readDataToEndOfFile()
    p.waitUntilExit()
    return (p.terminationStatus, String(decoding: data, as: UTF8.self))
}

/// Record of a takeover: which launchd jobs the app replaced and where their plists were saved.
public struct ManagedMarker: Codable, Equatable {
    public struct Job: Codable, Equatable {
        public var role: ServiceRole
        public var label: String
        public var plist: String        // where it was in ~/Library/LaunchAgents (restored there by the handback)
        public var backup: String       // the copy
    }
    public var version = 1
    public var since: Date
    public var jobs: [Job]

    public static func load(_ url: URL) -> ManagedMarker? {
        guard let data = try? Data(contentsOf: url) else { return nil }
        let dec = JSONDecoder(); dec.dateDecodingStrategy = .iso8601
        return try? dec.decode(ManagedMarker.self, from: data)
    }

    public func write(_ url: URL) throws {
        let enc = JSONEncoder(); enc.dateEncodingStrategy = .iso8601; enc.outputFormatting = [.prettyPrinted, .sortedKeys]
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try enc.encode(self).write(to: url, options: .atomic)
    }

    /// The specs the app runs: from the saved plists (exactly what launchd ran), defaults for a role without a job.
    public func specs(paths: Paths) -> [ServiceRole: ServiceSpec] {
        var out: [ServiceRole: ServiceSpec] = [:]
        for role in ServiceRole.allCases {
            if let j = jobs.first(where: { $0.role == role }), let parsed = LaunchdJob.parse(URL(fileURLWithPath: j.backup)) {
                out[role] = parsed.spec
            } else {
                out[role] = .defaults(role, paths: paths)
            }
        }
        return out
    }
}

public enum TakeoverError: Error, CustomStringConvertible {
    case alreadyManaged, io(String), launchctl(String)
    public var description: String {
        switch self {
        case .alreadyManaged: return "The app already runs the tunnel and the agent."
        case .io(let s): return s
        case .launchctl(let s): return s
        }
    }
}

/// Moves the tunnel and the agent from launchd to the app and back. The takeover copies the plists to
/// ~/.config/longhall/launchd-backup/<time>/, stops the jobs and removes the plists from ~/Library/LaunchAgents (so they do
/// not come back at the next login), then writes the marker. The handback puts the plists back and bootstraps them.
public struct LaunchdTakeover {
    public var paths: Paths
    public var launchctl: Launchctl
    public var domain: String

    public init(paths: Paths, launchctl: Launchctl = SystemLaunchctl(), domain: String = "gui/\(getuid())") {
        self.paths = paths; self.launchctl = launchctl; self.domain = domain
    }

    public var isManaged: Bool { FileManager.default.fileExists(atPath: paths.managedMarker.path) }

    public func takeover(now: Date = Date()) throws -> ManagedMarker {
        if isManaged { throw TakeoverError.alreadyManaged }
        let fm = FileManager.default
        let jobs = LaunchdJob.discover(in: paths.launchAgentsDir)
        let stamp = ISO8601DateFormatter.string(from: now, timeZone: .current, formatOptions: [.withFullDate, .withTime])
        let dir = paths.launchdBackupDir.appendingPathComponent(stamp)
        var records: [ManagedMarker.Job] = []
        do {
            try fm.createDirectory(at: dir, withIntermediateDirectories: true)
            for j in jobs {
                let copy = dir.appendingPathComponent(j.plist.lastPathComponent)
                try fm.copyItem(at: j.plist, to: copy)
                records.append(.init(role: j.spec.role, label: j.label, plist: j.plist.path, backup: copy.path))
            }
        } catch { throw TakeoverError.io("Could not back up the launchd plists: \(error.localizedDescription)") }
        let marker = ManagedMarker(since: now, jobs: records)
        // The marker goes first: from here on the installers stop bootstrapping launchd, and a failure below is undone by a handback.
        do { try marker.write(paths.managedMarker) } catch { throw TakeoverError.io("Could not write \(paths.managedMarker.path): \(error.localizedDescription)") }
        for j in jobs {
            launchctl.run(["bootout", "\(domain)/\(j.label)"])   // fails harmlessly when the job is not loaded
            do { try fm.removeItem(at: j.plist) } catch {
                throw TakeoverError.io("Stopped \(j.label) but could not remove \(j.plist.path): \(error.localizedDescription)")
            }
        }
        return marker
    }

    /// Restores the plists and starts them under launchd again. The caller stops its own children first.
    @discardableResult public func handback() throws -> [String] {
        guard let marker = ManagedMarker.load(paths.managedMarker) else {
            if isManaged { try? FileManager.default.removeItem(at: paths.managedMarker) }
            return []
        }
        let fm = FileManager.default
        var restored: [String] = []
        for j in marker.jobs {
            let dest = URL(fileURLWithPath: j.plist)
            if !fm.fileExists(atPath: dest.path) {
                do {
                    try fm.createDirectory(at: dest.deletingLastPathComponent(), withIntermediateDirectories: true)
                    try fm.copyItem(at: URL(fileURLWithPath: j.backup), to: dest)
                } catch { throw TakeoverError.io("Could not restore \(dest.path) from \(j.backup): \(error.localizedDescription)") }
            }
            launchctl.run(["bootout", "\(domain)/\(j.label)"])
            let r = launchctl.run(["bootstrap", domain, dest.path])
            if r.status != 0 { throw TakeoverError.launchctl("launchctl bootstrap \(dest.lastPathComponent) failed: \(r.output.trimmingCharacters(in: .whitespacesAndNewlines))") }
            restored.append(j.label)
        }
        try? fm.removeItem(at: paths.managedMarker)
        return restored
    }
}

/// State of a launchd job from `launchctl print` (used while launchd still runs the services).
public struct LaunchdJobState: Equatable {
    public var running: Bool
    public var pid: Int32?

    public static func parse(_ out: String) -> LaunchdJobState {
        var running = false; var pid: Int32?
        for line in out.split(separator: "\n") {
            let t = line.trimmingCharacters(in: .whitespaces)
            if t == "state = running" { running = true }
            if t.hasPrefix("pid = "), let n = Int32(t.dropFirst(6)) { pid = n }
        }
        return LaunchdJobState(running: running, pid: pid)
    }
}
