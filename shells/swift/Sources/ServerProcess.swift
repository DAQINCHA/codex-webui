import Foundation

enum ServerStartResult {
    case ready
    case failed(String)
}

/// 仅管理本窗口组自己启动的 Node。复用已有服务时 process 始终为空。
final class ServerProcess {
    static let defaultPort = 8899
    let port: Int
    var baseURL: URL { URL(string: "http://127.0.0.1:\(port)/")! }
    var isProcessRunning: Bool { process?.isRunning ?? false }

    private var process: Process?
    private var completion: ((ServerStartResult) -> Void)?
    private var deadline = Date.distantFuture
    private let probes: URLSession

    private final class LocalProbe: NSObject, URLSessionTaskDelegate {
        func urlSession(_ session: URLSession, task: URLSessionTask,
                        willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                        completionHandler: @escaping (URLRequest?) -> Void) {
            completionHandler(nil)
        }
    }

    init(port: Int) {
        self.port = port
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForResource = 2
        config.waitsForConnectivity = false
        config.urlCredentialStorage = nil
        probes = URLSession(configuration: config, delegate: LocalProbe(), delegateQueue: .main)
    }

    func start(completion: @escaping (ServerStartResult) -> Void) {
        self.completion = completion
        probe()
    }

    private struct Health: Decodable {
        let ok: Bool
        let codex: Bool
        let version: String
    }

    private func probe() {
        guard completion != nil else { return }
        let url = baseURL.appendingPathComponent("api/health")
        probes.dataTask(with: url) { [weak self] data, response, error in
            guard let self, self.completion != nil else { return }
            // codex 为 false 时网页仍可打开，连接状态由页面实时显示。
            if (response as? HTTPURLResponse)?.statusCode == 200,
               let data, let health = try? JSONDecoder().decode(Health.self, from: data), health.ok {
                self.finish(.ready)
            } else if (error as? URLError)?.code != .cannotConnectToHost {
                self.finish(.failed("无法确认本机端口 \(self.port) 上的服务是 Codex WebUI。请检查端口占用情况。"))
            } else if self.process == nil {
                self.launch()
            } else if Date() >= self.deadline {
                self.finish(.failed("本机服务启动超时。请在项目目录运行 node server.js 查看原因。"))
            } else {
                self.scheduleProbe()
            }
        }.resume()
    }

    private func scheduleProbe() {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { [weak self] in self?.probe() }
    }

    private func launch() {
        guard let directory = ServerLocator.locate() else {
            finish(.failed("未找到本机 codex-webui 项目。请从「设备」菜单指定本机项目目录，或切换到远程设备。"))
            return
        }
        var bins = NodeLocator.binDirectories()
        guard let node = NodeLocator.locate(in: bins) else {
            finish(.failed("未找到 Node.js。需要 Node.js 24 或更新版本，可用 CODEX_WEBUI_NODE 指定可执行文件路径。"))
            return
        }
        bins.insert(URL(fileURLWithPath: node).deletingLastPathComponent().path, at: 0)
        guard bins.contains(where: { FileManager.default.isExecutableFile(atPath: $0 + "/codex") }) else {
            finish(.failed("未找到本机 Codex CLI。请确认已安装并登录，且 PATH 包含 codex 所在目录。"))
            return
        }

        var env = ProcessInfo.processInfo.environment
        env["PATH"] = bins.joined(separator: ":")
        env["PORT"] = String(port)
        // App 自动启动的服务只允许本机访问。
        env["HOST"] = "127.0.0.1"
        env["CODEX_WEBUI_LISTEN"] = nil
        env["CODEX_WEBUI_SETUP_HOST"] = nil

        let task = Process()
        task.executableURL = URL(fileURLWithPath: node)
        task.arguments = ["server.js"]
        task.currentDirectoryURL = directory
        task.environment = env
        task.standardInput = FileHandle.nullDevice
        task.standardOutput = FileHandle.nullDevice
        task.standardError = FileHandle.nullDevice
        task.terminationHandler = { [weak self] ended in
            DispatchQueue.main.async {
                self?.finish(.failed("本机服务启动失败（退出码 \(ended.terminationStatus)）。请确认 Node.js 版本至少为 24，并在项目目录运行 node server.js 查看原因。"))
            }
        }
        do {
            try task.run()
        } catch {
            finish(.failed("无法启动 Node.js。\(error.localizedDescription)"))
            return
        }
        process = task
        deadline = Date().addingTimeInterval(20)
        scheduleProbe()
    }

    private func finish(_ result: ServerStartResult) {
        guard let callback = completion else { return }
        completion = nil
        if case .failed = result { stopAndWait() }
        else { probes.finishTasksAndInvalidate() }
        callback(result)
    }

    func stopAndWait(timeout: TimeInterval = 8) {
        completion = nil
        probes.invalidateAndCancel()
        guard let process, process.isRunning else { return }
        // server.js 捕获 SIGTERM 后会自行停止 Codex 进程组，内部超时为 5 秒。
        process.terminate()
        let limit = Date().addingTimeInterval(timeout)
        while process.isRunning && Date() < limit { usleep(100_000) }
        if process.isRunning { kill(process.processIdentifier, SIGKILL) }
    }
}
