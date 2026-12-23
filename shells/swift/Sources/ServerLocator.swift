import AppKit

enum ServerLocator {
    private static let defaultsKey = "codexWebUIServerDirectory"

    static func locate() -> URL? {
        if let raw = ProcessInfo.processInfo.environment["CODEX_WEBUI_DIR"] {
            let url = URL(fileURLWithPath: (raw as NSString).expandingTildeInPath)
            return isValid(url) ? url : nil
        }
        if let saved = UserDefaults.standard.url(forKey: defaultsKey), isValid(saved) {
            return saved
        }
        // 源码编译的 App 位于 shells/swift/build 下。移走后只使用用户指定的项目。
        let build = Bundle.main.bundleURL.deletingLastPathComponent()
        guard build.path.hasSuffix("/shells/swift/build") else { return nil }
        let project = build.deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        return isValid(project) ? project : nil
    }

    private static func isValid(_ directory: URL) -> Bool {
        guard directory.isFileURL,
              FileManager.default.isReadableFile(atPath: directory.appendingPathComponent("server.js").path),
              FileManager.default.isReadableFile(atPath: directory.appendingPathComponent("public/index.html").path),
              let data = try? Data(contentsOf: directory.appendingPathComponent("package.json")),
              let manifest = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
        else { return false }
        return manifest["name"] as? String == "codex-webui"
    }

    static func save(_ directory: URL) {
        UserDefaults.standard.set(directory, forKey: defaultsKey)
    }

    static func askUser() -> URL? {
        let panel = NSOpenPanel()
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.canCreateDirectories = false
        panel.prompt = "使用这个目录"
        panel.message = "选择可信的 codex-webui 项目目录。连接本机时会执行其中的 server.js。"
        guard panel.runModal() == .OK, let url = panel.url else { return nil }
        guard isValid(url) else {
            let alert = NSAlert()
            alert.messageText = "找不到完整的 codex-webui 项目"
            alert.informativeText = "请选择包含 server.js、package.json 和 public 的项目根目录。"
            alert.runModal()
            return nil
        }
        return url
    }
}

/// 从程序坞启动时没有交互式终端的 PATH。Node 和通过它启动的 codex 需要共用查找路径。
enum NodeLocator {
    static func binDirectories() -> [String] {
        let home = FileManager.default.homeDirectoryForCurrentUser
        let path = ProcessInfo.processInfo.environment["PATH"] ?? "/usr/bin:/bin:/usr/sbin:/sbin"
        var bins = path.split(separator: ":").map(String.init).filter { $0.hasPrefix("/") }
        bins += ["/opt/homebrew/bin", "/usr/local/bin", "/opt/local/bin"]
        bins += [".local/bin", ".volta/bin", ".asdf/shims", ".npm-global/bin"].map {
            home.appendingPathComponent($0).path
        }
        for (root, suffix) in [
            (".nvm/versions/node", "bin"),
            ("Library/Application Support/fnm/node-versions", "installation/bin"),
            (".local/share/fnm/node-versions", "installation/bin"),
            (".fnm/node-versions", "installation/bin"),
            (".local/share/mise/installs/node", "bin"),
        ] {
            let base = home.appendingPathComponent(root)
            guard let versions = try? FileManager.default.contentsOfDirectory(atPath: base.path) else { continue }
            for version in versions.sorted(by: { $0.compare($1, options: .numeric) == .orderedDescending }) {
                bins.append(base.appendingPathComponent(version).appendingPathComponent(suffix).path)
            }
        }
        return bins
    }

    static func locate(in bins: [String]) -> String? {
        if let raw = ProcessInfo.processInfo.environment["CODEX_WEBUI_NODE"] {
            let path = (raw as NSString).expandingTildeInPath
            return path.hasPrefix("/") && FileManager.default.isExecutableFile(atPath: path) ? path : nil
        }
        return bins.lazy.map { $0 + "/node" }.first { FileManager.default.isExecutableFile(atPath: $0) }
    }
}
