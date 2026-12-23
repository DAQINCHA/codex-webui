import Foundation

func jsLiteral(_ text: String) -> String {
    guard let data = try? JSONEncoder().encode(text), let json = String(data: data, encoding: .utf8) else {
        return "\"\""
    }
    return json
}

enum HostKind: String, Codable {
    case local
    case remote
}

struct HostProfile: Codable, Equatable {
    // 旧版启动前就会写入 "local"，不能据此判断用户选过本机。
    // 换用只在本机服务就绪后才保存的 ID，已保存的远程 UUID 继续有效。
    static let localId = "local-ready"
    static let localDefault = HostProfile(id: localId, name: "本机", kind: .local, urlString: "")

    var id: String
    var name: String
    var kind: HostKind
    var urlString: String

    var isLocal: Bool { kind == .local }
    var remoteURL: URL? { kind == .remote ? HostStore.normalizeURL(urlString) : nil }
}

enum HostValidationError: LocalizedError {
    case emptyName
    case invalidURL

    var errorDescription: String? {
        switch self {
        case .emptyName:
            return "请填写设备名称。"
        case .invalidURL:
            return "请只填写服务地址和端口，如 http://192.168.1.10:8899。密码请在登录页输入。"
        }
    }
}

/// 持久化保存用户配置的设备列表与上次连接的设备；「本机」固定在首位且不可删除。
final class HostStore {
    static let hostsKey = "codexWebUIShellHostsV1"
    static let activeHostIdKey = "codexWebUIShellActiveHostIdV1"

    private let defaults: UserDefaults

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
    }

    private static func isValidRemote(_ host: HostProfile) -> Bool {
        host.kind == .remote && !host.id.isEmpty && host.remoteURL != nil
    }

    private static func validate(name: String, rawURL: String) -> Result<(String, URL), HostValidationError> {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return .failure(.emptyName) }
        guard let normalized = normalizeURL(rawURL) else { return .failure(.invalidURL) }
        return .success((trimmed, normalized))
    }

    func loadHosts() -> [HostProfile] {
        var remotes: [HostProfile] = []
        if let data = defaults.data(forKey: Self.hostsKey),
           let decoded = try? JSONDecoder().decode([HostProfile].self, from: data) {
            remotes = decoded.filter(Self.isValidRemote)
        }
        return [HostProfile.localDefault] + remotes
    }

    func saveRemotes(_ remotes: [HostProfile]) {
        let clean = remotes.filter(Self.isValidRemote)
        if let data = try? JSONEncoder().encode(clean) {
            defaults.set(data, forKey: Self.hostsKey)
        }
    }

    func activeHost() -> HostProfile? {
        let hosts = loadHosts()
        if let savedId = defaults.string(forKey: Self.activeHostIdKey),
           let matched = hosts.first(where: { $0.id == savedId }) {
            return matched
        }
        return nil
    }

    func setActiveHostId(_ id: String) {
        defaults.set(id, forKey: Self.activeHostIdKey)
    }

    func addRemote(name: String, rawURL: String) -> Result<HostProfile, HostValidationError> {
        switch Self.validate(name: name, rawURL: rawURL) {
        case .failure(let error):
            return .failure(error)
        case .success(let (trimmedName, normalized)):
            let profile = HostProfile(id: UUID().uuidString, name: trimmedName, kind: .remote, urlString: normalized.absoluteString)
            let existing = loadHosts().filter { !$0.isLocal }
            saveRemotes(existing + [profile])
            return .success(profile)
        }
    }

    func updateRemote(id: String, name: String, rawURL: String) -> Result<HostProfile, HostValidationError> {
        switch Self.validate(name: name, rawURL: rawURL) {
        case .failure(let error):
            return .failure(error)
        case .success(let (trimmedName, normalized)):
            var remotes = loadHosts().filter { !$0.isLocal }
            guard let index = remotes.firstIndex(where: { $0.id == id }) else {
                return addRemote(name: trimmedName, rawURL: normalized.absoluteString)
            }
            remotes[index].name = trimmedName
            remotes[index].urlString = normalized.absoluteString
            saveRemotes(remotes)
            return .success(remotes[index])
        }
    }

    func removeRemote(id: String) {
        saveRemotes(loadHosts().filter { !$0.isLocal && $0.id != id })
        if defaults.string(forKey: Self.activeHostIdKey) == id {
            defaults.removeObject(forKey: Self.activeHostIdKey)
        }
    }

    /// 规范化 http/https URL：未写协议时 .ts.net 补 https://，其余补 http://。
    static func normalizeURL(_ raw: String) -> URL? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, !trimmed.contains(where: { $0.isWhitespace }) else { return nil }

        let candidate: String
        if trimmed.contains("://") {
            candidate = trimmed
        } else {
            let hostPart = trimmed.split(separator: "/", maxSplits: 1).first.map(String.init) ?? trimmed
            let hostOnly = hostPart.split(separator: ":", maxSplits: 1).first.map(String.init)?.lowercased() ?? ""
            candidate = (hostOnly.hasSuffix(".ts.net") ? "https://" : "http://") + trimmed
        }

        guard var components = URLComponents(string: candidate),
              let scheme = components.scheme?.lowercased(),
              scheme == "http" || scheme == "https",
              components.user == nil, components.password == nil,
              components.query == nil, components.fragment == nil,
              components.path.isEmpty || components.path == "/",
              (1...65535).contains(components.port ?? 80),
              let host = components.host, !host.isEmpty else {
            return nil
        }
        components.scheme = scheme
        if components.path.isEmpty { components.path = "/" }
        return components.url
    }
}
