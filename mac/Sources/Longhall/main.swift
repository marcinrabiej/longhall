import AppKit
import LonghallCore

// Longhall.app - menu bar app that runs the tunnel and the agent on this Mac (see mac/README.md).
//   Longhall                      normal run (status, panel window; runs the services itself after a takeover)
//   Longhall --test [--tunnel-script PATH] [--port N]
//                                 isolated test run next to the real tunnel and agent (never touches launchd)
//   Longhall --takeover           move the tunnel and agent from launchd to the app, then exit (the app must not run)
//   Longhall --handback           put them back under launchd, then exit
//   Longhall --status             print the state as JSON and exit
//   Longhall --render-icon DIR    write the app icon (.iconset) and exit (used by scripts/build-app.sh)
//   Longhall --snapshot DIR       render the panel and the outage notices to PNG files offscreen, then exit (with --test:
//                                 the test services; without: read-only on the real port, nothing is started or changed)

struct Options {
    var test = false
    var tunnelScript: String?
    var port = 18763
    var takeover = false
    var handback = false
    var status = false
    var snapshot: String?

    static func parse(_ args: [String]) -> Options {
        var o = Options()
        var it = args.dropFirst().makeIterator()
        while let a = it.next() {
            switch a {
            case "--test": o.test = true
            case "--tunnel-script": o.tunnelScript = it.next()
            case "--port": o.port = Int(it.next() ?? "") ?? o.port
            case "--takeover": o.takeover = true
            case "--handback": o.handback = true
            case "--status": o.status = true
            case "--snapshot": o.snapshot = it.next()
            default: break   // -NSDocumentRevisionsDebugMode and other AppKit arguments
            }
        }
        if ProcessInfo.processInfo.environment["LONGHALL_APP_TEST"] == "1" { o.test = true }
        return o
    }
}

let options = Options.parse(CommandLine.arguments)
let realPaths = Paths.standard()

func fail(_ s: String) -> Never { FileHandle.standardError.write(Data("longhall-app: \(s)\n".utf8)); exit(1) }

if let i = CommandLine.arguments.firstIndex(of: "--render-icon"), i + 1 < CommandLine.arguments.count {
    do { try HallMark.writeIconset(to: URL(fileURLWithPath: CommandLine.arguments[i + 1])); exit(0) } catch { fail("\(error)") }
}

if options.takeover || options.handback {
    if options.test { fail("--takeover/--handback do not combine with --test") }
    guard let lock = InstanceLock.acquire(realPaths.stateDir) else { fail("Longhall.app is running - use its menu, or quit it first") }
    let t = LaunchdTakeover(paths: realPaths)
    do {
        if options.takeover {
            let m = try t.takeover()
            print("taken over from launchd: \(m.jobs.map(\.label).joined(separator: ", ")); backup in \(realPaths.launchdBackupDir.path)")
            print("open Longhall.app now - it runs the tunnel and the agent from here on")
        } else {
            let r = try t.handback()
            print(r.isEmpty ? "nothing to hand back (no \(realPaths.managedMarker.path))" : "back under launchd: \(r.joined(separator: ", "))")
        }
    } catch { fail("\(error)") }
    lock.release()
    exit(0)
}

let app = NSApplication.shared
let controller = AppController(options: options, realPaths: realPaths)
app.delegate = controller
app.setActivationPolicy(options.snapshot != nil ? .prohibited : .accessory)
app.run()
