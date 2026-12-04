import Foundation
import Darwin

public struct AgentControlError: Error, CustomStringConvertible {
    public let description: String
    public init(_ message: String) { description = message }
}

public struct AgentRestartSnapshot {
    public let pid: pid_t
    /// Sessions an agent restart interrupts: Codex turns and questions of an older, agent-owned Codex runtime.
    /// Informational only - no session blocks restarting the agent. Claude permission dialogs are not listed:
    /// their hooks reconnect to the new agent with the same card (0.16.9).
    public let interrupted: [String]
    public let codexIndependent: Bool
    /// false = the session list did not answer in time (busy or hung agent); the restart is still offered.
    public let sessionsKnown: Bool

    public init(info: [String: Any], sessions: [[String: Any]]?, paths: Paths) throws {
        guard let pid = info["pid"] as? Int, pid > 1, pid <= Int(Int32.max),
              info["installDir"] as? String == paths.shareDir.path,
              info["stateDir"] as? String == paths.stateDir.path else {
            throw AgentControlError("The agent identity does not match this installation. No process was stopped.")
        }
        self.pid = pid_t(pid)
        let independent = (info["features"] as? [String] ?? []).contains("codex-independent-runtime")
        self.codexIndependent = independent
        self.sessionsKnown = sessions != nil
        self.interrupted = independent ? [] : (sessions ?? []).compactMap { s in
            let state = s["state"] as? String ?? "unknown"
            guard s["tool"] as? String == "codex", s["managed"] as? Bool == true,
                  !["idle", "waiting", "ended"].contains(state) else { return nil }
            return s["name"] as? String ?? "Codex thread"
        }
    }

    /// The agent's identity is required (never stop a guessed PID); its session list is not: a hung or busy
    /// session must not lock the app out of restarting the agent.
    public static func read(_ paths: Paths, sessionsTimeout: TimeInterval = 5) throws -> AgentRestartSnapshot {
        guard let info = try AgentProber.rpcSync(socket: paths.agentSocket.path, method: "machine.info") as? [String: Any] else {
            throw AgentControlError("The agent did not identify itself. No process was stopped.")
        }
        let sessions = (try? AgentProber.rpcSync(socket: paths.agentSocket.path, method: "sessions.list", params: ["tools": ["codex"]], timeout: sessionsTimeout)) as? [[String: Any]]
        return try AgentRestartSnapshot(info: info, sessions: sessions, paths: paths)
    }

    /// Text for the confirmation: what the restart keeps and what it interrupts. Never a reason to refuse.
    public var restartNote: String {
        if codexIndependent { return "Codex turns and open Codex questions keep running in the independent Codex runtime." }
        var note = interrupted.isEmpty ? "" : "This interrupts \(interrupted.count) Codex thread(s) of the agent-owned Codex runtime: \(interrupted.prefix(5).joined(separator: ", "))\(interrupted.count > 5 ? ", ..." : ""). Their history stays; send again after the restart."
        if !sessionsKnown { note = "The session list did not answer; running Codex turns of the agent-owned Codex runtime would be interrupted." }
        return note
    }

    /// Revalidate the identity immediately before a manually confirmed recovery. A stale PID
    /// file never authorizes stopping another process. No SIGKILL fallback here. Busy sessions do not block it.
    public func stopExternal(_ paths: Paths) throws {
        let current = try Self.read(paths)
        guard current.pid == pid else { throw AgentControlError("A different agent answers now. No process was stopped.") }
        let command = runTool("/bin/ps", ["-o", "command=", "-p", "\(pid)"])
        guard command.status == 0, command.output.contains(" \(paths.agentScript.path) serve") else {
            throw AgentControlError("The process does not match the installed agent. No process was stopped.")
        }
        guard kill(pid, SIGTERM) == 0 else { throw AgentControlError("Could not stop the confirmed agent.") }
        for _ in 0..<50 { if kill(pid, 0) != 0 { return }; usleep(100_000) }
        throw AgentControlError("The agent did not exit within 5 seconds. It was not forcibly killed; check its log.")
    }
}
