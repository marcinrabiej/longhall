import Foundation

/// Where Longhall keeps things on this Mac (docs/architecture.md, "State on the machine"). Same defaults and variables as
/// the agent (agent/src/paths.mts) and the tunnel script: ~/.config/longhall, ~/.local/state/longhall, ~/.local/share/longhall.
public struct Paths: Equatable {
    public var home: URL
    public var configDir: URL
    public var stateDir: URL
    public var shareDir: URL
    public var launchAgentsDir: URL

    public init(home: URL, configDir: URL, stateDir: URL, shareDir: URL, launchAgentsDir: URL) {
        self.home = home; self.configDir = configDir; self.stateDir = stateDir; self.shareDir = shareDir
        self.launchAgentsDir = launchAgentsDir
    }

    public static func standard(env: [String: String] = ProcessInfo.processInfo.environment,
                                home: URL = FileManager.default.homeDirectoryForCurrentUser) -> Paths {
        func dir(_ key: String, _ fallback: String) -> URL {
            if let v = env[key], !v.isEmpty { return URL(fileURLWithPath: expandHome(v, home: home)) }
            return home.appendingPathComponent(fallback)
        }
        return Paths(home: home,
                     configDir: dir("LONGHALL_CONFIG_DIR", ".config/longhall"),
                     stateDir: dir("LONGHALL_STATE_DIR", ".local/state/longhall"),
                     shareDir: dir("LONGHALL_HOME", ".local/share/longhall"),
                     launchAgentsDir: home.appendingPathComponent("Library/LaunchAgents"))
    }

    public var tunnelEnv: URL { configDir.appendingPathComponent("tunnel.env") }
    public var agentJSON: URL { configDir.appendingPathComponent("agent.json") }
    public var tunnelScript: URL { shareDir.appendingPathComponent("longhall-tunnel.sh") }
    public var agentScript: URL { shareDir.appendingPathComponent("agent.mjs") }
    public var agentSocket: URL { stateDir.appendingPathComponent("agent.sock") }
    public var tunnelState: URL { stateDir.appendingPathComponent("tunnel.state.json") }
    public var tunnelLog: URL { stateDir.appendingPathComponent("tunnel.log") }
    public var agentLog: URL { stateDir.appendingPathComponent("agent.log") }
    /// Present while the app runs the tunnel and the agent instead of launchd (read by agent/install.sh and server/tunnel/install.sh).
    public var managedMarker: URL { configDir.appendingPathComponent("mac-app.managed") }
    public var launchdBackupDir: URL { configDir.appendingPathComponent("launchd-backup") }
    /// pid of the child the app runs, so an installer can restart it (the app starts it again) and a new app instance can
    /// clean up after a crashed one.
    public func pidFile(_ role: ServiceRole) -> URL { stateDir.appendingPathComponent("app-\(role.rawValue).pid") }
}

public enum ServiceRole: String, CaseIterable, Codable {
    case tunnel, agent
    public var title: String { self == .tunnel ? "Tunnel" : "Agent" }
}

public func expandHome(_ p: String, home: URL = FileManager.default.homeDirectoryForCurrentUser) -> String {
    if p == "~" { return home.path }
    if p.hasPrefix("~/") { return home.appendingPathComponent(String(p.dropFirst(2))).path }
    return p
}

/// tunnel.env is a shell file sourced by the tunnel script. The app only reads plain `KEY=value` lines from it (optionally
/// `export`, quotes, trailing comments) - enough for the port and the hub name; the script itself still sources the file.
public enum EnvFile {
    public static func parse(_ text: String) -> [String: String] {
        var out: [String: String] = [:]
        for raw in text.components(separatedBy: .newlines) {
            var line = raw.trimmingCharacters(in: .whitespaces)
            if line.isEmpty || line.hasPrefix("#") { continue }
            if line.hasPrefix("export ") { line = String(line.dropFirst(7)).trimmingCharacters(in: .whitespaces) }
            guard let eq = line.firstIndex(of: "=") else { continue }
            let key = String(line[..<eq])
            guard !key.isEmpty, key.allSatisfy({ $0.isLetter || $0.isNumber || $0 == "_" }), !(key.first!.isNumber) else { continue }
            var value = String(line[line.index(after: eq)...])
            if let q = value.first, q == "\"" || q == "'" {
                value.removeFirst()
                if let end = value.firstIndex(of: q) { value = String(value[..<end]) }
            } else {
                if let hash = value.range(of: " #") { value = String(value[..<hash.lowerBound]) }
                value = value.trimmingCharacters(in: .whitespaces)
            }
            out[key] = value
        }
        return out
    }

    public static func load(_ url: URL) -> [String: String] {
        guard let text = try? String(contentsOf: url, encoding: .utf8) else { return [:] }
        return parse(text)
    }
}

/// What the app needs from tunnel.env and agent.json. Nothing new is stored: both files stay as they are.
public struct LonghallSettings: Equatable {
    public var panelPort: Int
    public var hub: String?
    public var machine: String?

    public static func load(_ paths: Paths) -> LonghallSettings {
        let env = EnvFile.load(paths.tunnelEnv)
        var machine = env["LONGHALL_TUNNEL_MACHINE"]
        if machine == nil || machine == "",
           let data = try? Data(contentsOf: paths.agentJSON),
           let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
            machine = obj["name"] as? String
        }
        let hub = env["LONGHALL_REMOTE"].map { $0.split(separator: "@").last.map(String.init) ?? $0 }
        return LonghallSettings(panelPort: Int(env["LONGHALL_LOCAL_PORT"] ?? "") ?? 8740, hub: hub, machine: machine)
    }
}
