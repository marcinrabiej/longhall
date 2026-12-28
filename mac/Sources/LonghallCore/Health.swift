import Foundation

/// ~/.local/state/longhall/tunnel.state.json, written by longhall-tunnel.sh since 0.18.5 (v1):
/// {"v":1,"state":"up|connecting|offline|auth|refused|network|dns|lost|unreachable|hostkey|forward|error|stopped",
///  "since":ISO (down since, or up since), "stateSince":ISO, "detail":"...", "error":"...", "attempt":N, "next":epoch|null, ...}
public struct TunnelState: Decodable, Equatable {
    public var v: Int?
    public var state: String
    public var since: Date?
    public var stateSince: Date?
    public var detail: String?
    public var error: String?
    public var attempt: Int?
    public var next: Double?
    public var pid: Int32?
    public var updated: Date?

    enum CodingKeys: String, CodingKey { case v, state, since, stateSince, detail, error, attempt, next, pid, updated }

    public init(state: String, since: Date? = nil, detail: String? = nil, error: String? = nil, attempt: Int? = nil, next: Double? = nil, pid: Int32? = nil) {
        self.state = state; self.since = since; self.stateSince = since; self.detail = detail; self.error = error
        self.attempt = attempt; self.next = next; self.pid = pid
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        v = try? c.decode(Int.self, forKey: .v)
        state = (try? c.decode(String.self, forKey: .state)) ?? "unknown"
        func date(_ k: CodingKeys) -> Date? { (try? c.decode(String.self, forKey: k)).flatMap(parseISO) }
        since = date(.since); stateSince = date(.stateSince); updated = date(.updated)
        detail = try? c.decode(String.self, forKey: .detail)
        error = try? c.decode(String.self, forKey: .error)
        attempt = try? c.decode(Int.self, forKey: .attempt)
        next = try? c.decode(Double.self, forKey: .next)
        pid = try? c.decode(Int32.self, forKey: .pid)
    }

    public static func load(_ url: URL) -> TunnelState? {
        guard let data = try? Data(contentsOf: url) else { return nil }
        return try? JSONDecoder().decode(TunnelState.self, from: data)
    }

    public var isUp: Bool { state == "up" }
}

func parseISO(_ s: String) -> Date? {
    let f = ISO8601DateFormatter()
    if let d = f.date(from: s) { return d }
    f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return f.date(from: s)
}

/// What answers on the local panel port (GET /api/health).
public enum PanelProbe: Equatable {
    case hub(version: String?)   // the hub's server answered
    case hubSlow(version: String?) // it answered, but only after more than `slowAfter` seconds: a link that loses packets or is busy
    case tunnelDown              // the tunnel's panel proxy answered for it: the ssh forward is down (503, X-Longhall-Tunnel: down)
    case hubServerDown           // the tunnel is up but the hub's server does not answer (502, X-Longhall-Tunnel: up)
    case unreachable(String)     // nothing answers on the port (old tunnel script without the proxy, or the tunnel is not running)

    /// An answer that takes longer than this is a slow link, not a broken one.
    public static let slowAfter: TimeInterval = 4

    public static func classify(status: Int?, tunnelHeader: String?, body: Data?, error: String?, seconds: TimeInterval = 0) -> PanelProbe {
        guard let status else { return .unreachable(error ?? "no answer") }
        switch tunnelHeader?.lowercased() {
        case "down": return .tunnelDown
        case "up" where status == 502 || status == 503: return .hubServerDown
        default: break
        }
        var version: String?
        if let body, let o = try? JSONSerialization.jsonObject(with: body) as? [String: Any] { version = o["version"] as? String }
        return seconds > slowAfter ? .hubSlow(version: version) : .hub(version: version)
    }

    public var hubReachable: Bool {
        switch self {
        case .hub, .hubSlow: return true
        default: return false
        }
    }
    public var isSlow: Bool { if case .hubSlow = self { return true }; return false }
    public var version: String? {
        switch self {
        case .hub(let v), .hubSlow(let v): return v
        default: return nil
        }
    }
}

/// 0.26.25 (owner, 7.12: the panel "disconnected" three times a minute on a good network): a single look at the panel
/// that fails or takes over 4 s while the tunnel script says "up" keeps the last good answer; the second one in a row
/// counts. A busy ssh connection stalled requests for 2-8 s and the window covered and reloaded the panel each time.
///
/// A look with no answer at all (a timeout) is forgiven `patience` times in a row while the tunnel script says "up":
/// after the first one the app looks with `PanelProber.patientTimeout`, so an answer that needs 4-15 s on a link that
/// loses packets counts as an answer (`hubSlow`) and the panel stays open. The tunnel script notices a dead connection
/// by itself (ServerAlive) and then says so: that is taken at once, as before.
public enum PanelDebounce {
    public static let patience = 2

    /// The probe to assess and the misses so far.
    public static func effective(_ p: PanelProbe, previous: PanelProbe?, misses: Int, tunnelState: String?) -> (probe: PanelProbe, misses: Int) {
        if p.hubReachable { return (p, 0) }
        if let previous, previous.hubReachable, tunnelState == "up" {
            if misses == 0 { return (previous, 1) }
            if case .unreachable = p, misses < patience { return (.hubSlow(version: previous.version), misses + 1) }
        }
        return (p, misses + 1)
    }
}

/// The agent on its unix socket (JSON-RPC ping).
public enum AgentProbe: Equatable {
    case ok
    case down(String)
    public var isOK: Bool { self == .ok }
}

/// One look at everything, taken every couple of seconds.
public struct Observation: Equatable {
    public var networkUp: Bool
    public var tunnel: TunnelState?
    public var tunnelRunning: Bool        // the tunnel process (child or launchd job) runs
    public var panel: PanelProbe
    public var agent: AgentProbe
    public var agentRunning: Bool

    public init(networkUp: Bool, tunnel: TunnelState?, tunnelRunning: Bool, panel: PanelProbe, agent: AgentProbe, agentRunning: Bool) {
        self.networkUp = networkUp; self.tunnel = tunnel; self.tunnelRunning = tunnelRunning; self.panel = panel
        self.agent = agent; self.agentRunning = agentRunning
    }
}

/// State of the path to the hub, worst first in the icon: no network, tunnel down, hub server down, then the agent.
public enum HubHealth: String, Equatable {
    case reachable, offline, tunnelDown, hubServerDown
}

public enum Overall: String, Equatable {
    case ok, slow, offline, tunnelDown, hubServerDown, agentDown
}

public struct Assessment: Equatable {
    public var hub: HubHealth
    public var agentOK: Bool
    public var overall: Overall
    /// What is wrong, one line ("The tunnel to the hub is down"), empty when all is well.
    public var headline: String
    /// Why, from the tunnel script when it says ("The hub does not answer from this network ...").
    public var detail: String?
    /// What happens now ("Reconnecting, next try in 5 s").
    public var action: String?
}

public enum Assessor {
    public static func assess(_ o: Observation, now: Date = Date()) -> Assessment {
        let hub: HubHealth
        if o.panel.hubReachable { hub = .reachable }
        else if !o.networkUp || o.tunnel?.state == "offline" || o.tunnel?.state == "network" { hub = .offline }
        else if o.panel == .hubServerDown { hub = .hubServerDown }
        else { hub = .tunnelDown }

        let agentOK = o.agent.isOK
        let overall: Overall
        switch hub {
        case .reachable: overall = !agentOK ? .agentDown : (o.panel.isSlow ? .slow : .ok)
        case .offline: overall = .offline
        case .tunnelDown: overall = .tunnelDown
        case .hubServerDown: overall = .hubServerDown
        }

        var headline = "", detail: String?, action: String?
        switch hub {
        case .reachable:
            if !agentOK {
                headline = o.agentRunning ? "The agent on this Mac does not answer" : "The agent on this Mac is not running"
                if case .down(let why) = o.agent { detail = why }
                action = o.agentRunning ? "Waiting for it to answer; Restart agent starts it again." : "It starts again by itself in a few seconds."
            } else if o.panel.isSlow {
                headline = "The hub answers slowly"
                detail = "The tunnel is up, but an answer took more than \(Int(PanelProbe.slowAfter)) s: the connection loses packets or is busy."
                action = "The panel stays open and may lag."
            }
        case .offline:
            headline = "This Mac has no network"
            detail = "The tunnel to the hub needs a working connection."
            action = "The tunnel connects as soon as there is a network."
        case .hubServerDown:
            headline = "The hub's server is not answering"
            detail = "The tunnel is up, but the Longhall server on the hub does not answer (it is probably restarting)."
            action = "Waiting for the server; the panel reloads when it answers."
        case .tunnelDown:
            headline = "The tunnel to the hub is down"
            if let t = o.tunnel, t.state != "up" {
                detail = t.detail
                if let e = t.error, !e.isEmpty { detail = [detail, "Last error: \(e)"].compactMap { $0 }.joined(separator: " ") }
                if let n = t.next, n > now.timeIntervalSince1970 {
                    action = "Reconnecting - next try in \(Int((n - now.timeIntervalSince1970).rounded(.up))) s."
                } else if t.state == "stopped" {
                    action = o.tunnelRunning ? "Starting the tunnel." : "The tunnel is stopped."
                } else {
                    action = "Reconnecting now\((t.attempt ?? 0) > 1 ? " (attempt \(t.attempt!))" : "")."
                }
            } else if !o.tunnelRunning {
                detail = "The tunnel process is not running."
                action = "It starts again by itself in a few seconds."
            } else {
                detail = { if case .unreachable(let e) = o.panel { return "Nothing answers on the panel port (\(e))." }; return nil }()
                action = "Reconnecting."
            }
        }
        return Assessment(hub: hub, agentOK: agentOK, overall: overall, headline: headline, detail: detail, action: action)
    }
}

/// Remembers since when a value holds.
public struct Since<Value: Equatable> {
    public private(set) var value: Value?
    public private(set) var since: Date = Date()
    public init() {}
    @discardableResult public mutating func update(_ v: Value, now: Date = Date()) -> Bool {
        if v == value { return false }
        value = v; since = now
        return true
    }
}

/// macOS notifications on losing and regaining the hub and the agent. A loss is announced only after it lasts `delay`
/// seconds (a network switch that reconnects in 3 s says nothing); the return only when the loss was announced.
public struct AlertPolicy {
    public enum Event: Equatable {
        case hubLost(headline: String, detail: String?)
        case hubBack(after: TimeInterval)
        case agentLost(headline: String)
        case agentBack(after: TimeInterval)
    }

    public var hubDelay: TimeInterval
    public var agentDelay: TimeInterval
    private var hubDownSince: Date?
    private var hubAnnounced = false
    private var agentDownSince: Date?
    private var agentAnnounced = false

    public init(hubDelay: TimeInterval = 8, agentDelay: TimeInterval = 15) {
        self.hubDelay = hubDelay; self.agentDelay = agentDelay
    }

    public mutating func update(_ a: Assessment, now: Date = Date()) -> [Event] {
        var out: [Event] = []
        if a.hub == .reachable {
            if hubAnnounced, let s = hubDownSince { out.append(.hubBack(after: now.timeIntervalSince(s))) }
            hubDownSince = nil; hubAnnounced = false
        } else {
            if hubDownSince == nil { hubDownSince = now }
            if !hubAnnounced, now.timeIntervalSince(hubDownSince!) >= hubDelay {
                hubAnnounced = true
                out.append(.hubLost(headline: a.headline, detail: a.detail))
            }
        }
        // the agent is judged only while the hub is reachable: the notification about the hub covers the rest
        if a.agentOK || a.hub != .reachable {
            if a.agentOK, agentAnnounced, let s = agentDownSince { out.append(.agentBack(after: now.timeIntervalSince(s))) }
            if a.agentOK { agentDownSince = nil; agentAnnounced = false }
        } else {
            if agentDownSince == nil { agentDownSince = now }
            if !agentAnnounced, now.timeIntervalSince(agentDownSince!) >= agentDelay {
                agentAnnounced = true
                out.append(.agentLost(headline: a.headline))
            }
        }
        return out
    }
}

public func describeDuration(_ t: TimeInterval) -> String {
    let s = Int(t.rounded())
    if s < 60 { return "\(s) s" }
    if s < 3600 { return "\(s / 60) min" }
    let h = s / 3600, m = (s % 3600) / 60
    return m == 0 ? "\(h) h" : "\(h) h \(m) min"
}

/// When to pass a network change to the tunnel (SIGUSR2 = connect again at once). Each kick on a network where the hub
/// refuses the login (LTE without the second factor) counts toward the hub's fail2ban (5 refusals in 10 min = 1 h ban),
/// and NWPathMonitor may report a hotspot several times in a row. So: kicks at least `minGap` apart, and while the tunnel
/// state is `auth` at least `authGap` apart. A kick that must wait is deferred, not dropped.
public struct NetworkKickPolicy {
    public var minGap: TimeInterval
    public var authGap: TimeInterval
    public private(set) var lastKick: Date?

    public init(minGap: TimeInterval = 5, authGap: TimeInterval = 60) { self.minGap = minGap; self.authGap = authGap }

    /// 0 = kick now (and it is recorded), > 0 = ask again after that many seconds.
    public mutating func delay(tunnelState: String?, now: Date = Date()) -> TimeInterval {
        let gap = tunnelState == "auth" ? authGap : minGap
        if let last = lastKick, now.timeIntervalSince(last) < gap { return gap - now.timeIntervalSince(last) }
        lastKick = now
        return 0
    }
}
