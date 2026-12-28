import Foundation
import Network
import Darwin

/// GET http://127.0.0.1:<port>/api/health - the hub's unauthenticated health route, or the tunnel's panel proxy answering
/// for it while the forward is down.
public enum PanelProber {
    /// The usual look, and the one after a look without an answer (see PanelDebounce).
    public static let timeout: TimeInterval = PanelProbe.slowAfter
    public static let patientTimeout: TimeInterval = 15

    public static func probe(port: Int, timeout: TimeInterval = PanelProber.timeout, completion: @escaping (PanelProbe) -> Void) {
        let started = Date()
        var req = URLRequest(url: URL(string: "http://127.0.0.1:\(port)/api/health")!)
        req.timeoutInterval = timeout
        req.cachePolicy = .reloadIgnoringLocalAndRemoteCacheData
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        let cfg = URLSessionConfiguration.ephemeral
        cfg.timeoutIntervalForRequest = timeout
        cfg.timeoutIntervalForResource = timeout
        cfg.connectionProxyDictionary = [:]
        let session = URLSession(configuration: cfg)
        session.dataTask(with: req) { data, resp, err in
            let http = resp as? HTTPURLResponse
            let r = PanelProbe.classify(status: http?.statusCode,
                                        tunnelHeader: http?.value(forHTTPHeaderField: "X-Longhall-Tunnel"),
                                        body: data, error: err.map { ($0 as NSError).localizedDescription },
                                        seconds: Date().timeIntervalSince(started))
            session.finishTasksAndInvalidate()
            DispatchQueue.main.async { completion(r) }
        }.resume()
    }
}

/// JSON-RPC `ping` on the agent's unix socket (one JSON message per line), like `longhall ping`.
public enum AgentProber {
    /// A live socket belongs to an existing agent, even if its ping is slow. Never
    /// terminate or replace it just because the app was opened again.
    public static func socketInUse(_ path: String) -> Bool {
        let fd = Darwin.socket(AF_UNIX, SOCK_STREAM, 0)
        guard fd >= 0 else { return true }
        defer { close(fd) }
        _ = fcntl(fd, F_SETFL, O_NONBLOCK)
        var addr = sockaddr_un(); addr.sun_family = sa_family_t(AF_UNIX)
        let bytes = Array(path.utf8)
        guard bytes.count < MemoryLayout.size(ofValue: addr.sun_path) else { return true }
        withUnsafeMutableBytes(of: &addr.sun_path) { $0.copyBytes(from: bytes); $0[bytes.count] = 0 }
        let rc = withUnsafePointer(to: &addr) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { connect(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) } }
        return rc == 0 || ![ENOENT, ECONNREFUSED].contains(errno)
    }

    public static func probe(socket path: String, timeout: TimeInterval = 3, completion: @escaping (AgentProbe) -> Void) {
        DispatchQueue.global(qos: .utility).async {
            let r = pingSync(socket: path, timeout: timeout)
            DispatchQueue.main.async { completion(r) }
        }
    }

    public static func pingSync(socket path: String, timeout: TimeInterval = 3) -> AgentProbe {
        do {
            let r = try rpcSync(socket: path, method: "ping", timeout: timeout) as? [String: Any]
            return r?["pong"] as? Bool == true ? .ok : .down("unexpected answer")
        } catch { return .down(String(describing: error)) }
    }

    public static func rpcSync(socket path: String, method: String, params: [String: Any] = [:], timeout: TimeInterval = 3) throws -> Any {
        let fd = Darwin.socket(AF_UNIX, SOCK_STREAM, 0)
        guard fd >= 0 else { throw AgentControlError("socket(): \(String(cString: strerror(errno)))") }
        defer { close(fd) }
        var on: Int32 = 1
        setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &on, socklen_t(MemoryLayout<Int32>.size))
        var tv = timeval(tv_sec: Int(timeout), tv_usec: Int32((timeout - floor(timeout)) * 1_000_000))
        setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, socklen_t(MemoryLayout<timeval>.size))
        setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &tv, socklen_t(MemoryLayout<timeval>.size))
        var addr = sockaddr_un()
        addr.sun_family = sa_family_t(AF_UNIX)
        let bytes = Array(path.utf8)
        guard bytes.count < MemoryLayout.size(ofValue: addr.sun_path) else { throw AgentControlError("socket path too long") }
        withUnsafeMutableBytes(of: &addr.sun_path) { buf in
            buf.copyBytes(from: bytes); buf[bytes.count] = 0
        }
        let len = socklen_t(MemoryLayout<sockaddr_un>.size)
        let rc = withUnsafePointer(to: &addr) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { connect(fd, $0, len) } }
        if rc != 0 {
            let e = errno
            throw AgentControlError(e == ENOENT ? "no socket at \(path)" : e == ECONNREFUSED ? "nothing listens on \(path)" : "connect: \(String(cString: strerror(e)))")
        }
        let msg = Array(try JSONSerialization.data(withJSONObject: ["jsonrpc": "2.0", "id": 1, "method": method, "params": params])) + [10]
        guard msg.withUnsafeBytes({ write(fd, $0.baseAddress, $0.count) }) == msg.count else { throw AgentControlError("write failed") }
        var got = [UInt8]()
        var buf = [UInt8](repeating: 0, count: 4096)
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline && got.count < 1_048_576 {
            let n = buf.withUnsafeMutableBytes { read(fd, $0.baseAddress, $0.count) }
            if n <= 0 { break }
            got.append(contentsOf: buf[0..<n])
            if got.contains(10) { break }
        }
        let line = String(decoding: got, as: UTF8.self)
        if got.contains(10), let first = line.split(separator: "\n").first,
           let obj = try? JSONSerialization.jsonObject(with: Data(first.utf8)) as? [String: Any],
           obj["id"] as? Int == 1, obj["error"] == nil, let result = obj["result"] { return result }
        throw AgentControlError(line.isEmpty ? "no answer within \(Int(timeout)) s" : "unexpected answer")
    }
}

/// NWPathMonitor: whether there is a usable network and a signature of it (status, interfaces in use, gateways), so a
/// switch from Wi-Fi to a hotspot or to Ethernet is seen at once. Changes are coalesced for `settle` seconds.
public final class NetworkWatcher {
    public struct Snapshot: Equatable {
        public var satisfied: Bool
        public var signature: String
        public var summary: String
    }

    public private(set) var current: Snapshot?
    /// (previous, new) - previous is nil on the first report.
    public var onChange: ((Snapshot?, Snapshot) -> Void)?
    private let monitor = NWPathMonitor()
    private var pending: DispatchWorkItem?
    private let settle: TimeInterval

    public init(settle: TimeInterval = 1) { self.settle = settle }

    public func start() {
        monitor.pathUpdateHandler = { [weak self] path in
            let snap = NetworkWatcher.snapshot(path)
            DispatchQueue.main.async { self?.received(snap) }
        }
        monitor.start(queue: DispatchQueue(label: "longhall.network"))
    }

    public func stop() { monitor.cancel() }

    private func received(_ snap: Snapshot) {
        if current == nil { current = snap; onChange?(nil, snap); return }
        pending?.cancel()
        let work = DispatchWorkItem { [weak self] in
            guard let self, snap != self.current else { return }
            let prev = self.current
            self.current = snap
            self.onChange?(prev, snap)
        }
        pending = work
        DispatchQueue.main.asyncAfter(deadline: .now() + settle, execute: work)
    }

    static func snapshot(_ path: NWPath) -> Snapshot {
        let satisfied = path.status == .satisfied
        let ifaces = path.availableInterfaces.map { "\($0.name):\(typeName($0.type))" }
        let gws = path.gateways.map { "\($0)" }.sorted()
        let sig = "\(path.status) [\(ifaces.joined(separator: ","))] gw[\(gws.joined(separator: ","))]"
        let summary = satisfied ? (path.availableInterfaces.first.map { "\(typeName($0.type)) (\($0.name))" } ?? "network") : "no network"
        return Snapshot(satisfied: satisfied, signature: sig, summary: summary)
    }

    static func typeName(_ t: NWInterface.InterfaceType) -> String {
        switch t {
        case .wifi: return "Wi-Fi"
        case .wiredEthernet: return "Ethernet"
        case .cellular: return "cellular"
        case .loopback: return "loopback"
        case .other: return "other"
        @unknown default: return "other"
        }
    }
}
