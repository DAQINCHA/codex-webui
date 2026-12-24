import AppKit
import WebKit

final class ShellWindowController: NSObject, NSWindowDelegate, WKNavigationDelegate, WKDownloadDelegate, WKUIDelegate {
    private let windowId: String
    let window: NSWindow
    private let webView: WKWebView
    private(set) var host: HostProfile
    private(set) var isChoosingHost = false

    var onLocal: ((ShellWindowController) -> Void)?
    var onRemote: ((ShellWindowController, NSButton) -> Void)?
    var onRetry: ((ShellWindowController) -> Void)?
    var onRequestHostMenu: ((ShellWindowController) -> NSMenu)?
    var onBecomeKey: ((ShellWindowController) -> Void)?
    var onClose: ((ShellWindowController) -> Void)?

    private let overlay = NSView()
    private let welcome = NSStackView()
    private let issueRow = NSStackView()
    private var localIssue: String?
    private let statusLabel = NSTextField(wrappingLabelWithString: "")
    private let spinner = NSProgressIndicator()
    private let retryButton = NSButton(title: "重试", target: nil, action: nil)
    private let switchHostButton = NSButton(title: "切换设备…", target: nil, action: nil)
    private let buttonRow = NSStackView()
    private let dragStrip = DragStripView()
    private var dragHeight: NSLayoutConstraint?
    private var lightLeft: CGFloat = 16
    private var lightCenter: CGFloat = 23
    private var controlsEnd: CGFloat = 84
    private var windowedControlsEnd: CGFloat = 84
    private var nativeOrigins: [UInt: NSPoint] = [:]
    private var changingFullScreen = false
    private var destinations: [ObjectIdentifier: URL] = [:]
    private var appURL: URL?

    init(host: HostProfile, isPrimaryWindow: Bool = true) {
        let windowId = UUID().uuidString
        self.windowId = windowId
        self.host = host
        window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 1240, height: 840),
            styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
            backing: .buffered,
            defer: false
        )
        let handler = ShellScriptHandler()
        let bridge = NotificationBridge.shared
        let config = WKWebViewConfiguration()
        let scripts = config.userContentController
        scripts.add(handler, name: "shellLayout")
        scripts.add(handler, name: "shellHosts")
        scripts.addScriptMessageHandler(bridge.makeMessageHandler(windowId: windowId),
                                        contentWorld: .page, name: NotificationBridge.messageName)
        scripts.addUserScript(bridge.userScript())
        webView = WKWebView(frame: .zero, configuration: config)
        super.init()
        handler.controller = self
        window.delegate = self
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.allowsBackForwardNavigationGestures = false
        bridge.register(
            windowId: windowId,
            webView: webView,
            isAppURL: { [weak self] url in self?.isAppURL(url) == true },
            hostNameProvider: { [weak self] in
                guard let self, !self.host.isLocal else { return nil }
                return self.host.name
            },
            activate: { [weak self] in self?.window.makeKeyAndOrderFront(nil) }
        )

        window.minSize = NSSize(width: 760, height: 560)
        window.isReleasedWhenClosed = false
        window.center()
        if isPrimaryWindow { window.setFrameAutosaveName("CodexWebUIWindow") }
        window.titlebarAppearsTransparent = true
        window.titleVisibility = .hidden
        window.titlebarSeparatorStyle = .none
        window.collectionBehavior.insert(.fullScreenPrimary)
        buildLayout()
    }

    func setHost(_ nextHost: HostProfile) {
        if appURL != nil {
            appURL = nil
            webView.stopLoading()
            // 换设备时及时断开旧页面的事件流，即使新设备暂时离线。
            webView.loadHTMLString("", baseURL: nil)
        }
        host = nextHost
        updateWindowTitle()
    }

    private var hostScriptArguments: String {
        let tip = host.isLocal ? "本机，点击切换设备" : "\(host.name) · \(host.urlString)\n点击切换设备"
        return [host.name, tip, host.kind.rawValue].map(jsLiteral).joined(separator: ", ")
    }

    func updateHostLabel(_ nextHost: HostProfile) {
        host = nextHost
        updateWindowTitle()
        webView.evaluateJavaScript("window.__codexShell?.updateHost(\(hostScriptArguments))")
    }

    private func updateWindowTitle() {
        window.title = host.isLocal ? "Codex WebUI" : "Codex WebUI · \(host.name)"
    }

    // 红黄绿按钮和网页分属不同视图。统一换算到窗口坐标，保留系统原有间距。
    private static let lights: [NSWindow.ButtonType] = [.closeButton, .miniaturizeButton, .zoomButton]

    func alignTrafficLights() {
        guard !changingFullScreen, !window.styleMask.contains(.fullScreen),
              let content = window.contentView, let close = window.standardWindowButton(.closeButton)
        else { return }
        let bounds = content.convert(content.bounds, to: nil)
        let first = close.convert(close.bounds, to: nil)
        let dx = bounds.minX + lightLeft - first.minX
        let dy = bounds.maxY - lightCenter - first.midY
        var right = lightLeft
        for kind in Self.lights {
            guard let button = window.standardWindowButton(kind), let bar = button.superview else { continue }
            if nativeOrigins[kind.rawValue] == nil { nativeOrigins[kind.rawValue] = button.frame.origin }
            let target = button.convert(button.bounds, to: nil).offsetBy(dx: dx, dy: dy)
            button.setFrameOrigin(bar.convert(target, from: nil).origin)
            right = max(right, target.maxX - bounds.minX)
        }
        windowedControlsEnd = ceil(right) + 12
        setControlsEnd(windowedControlsEnd)
    }

    private func setControlsEnd(_ value: CGFloat) {
        guard value != controlsEnd else { return }
        controlsEnd = value
        if appURL != nil {
            webView.evaluateJavaScript("window.__codexShell?.inset(\(Int(value)))")
        }
    }

    func windowDidResize(_ notification: Notification) { alignTrafficLights() }
    func windowDidBecomeKey(_ notification: Notification) {
        alignTrafficLights()
        onBecomeKey?(self)
    }

    func windowWillEnterFullScreen(_ notification: Notification) {
        changingFullScreen = true
        for kind in Self.lights {
            if let original = nativeOrigins[kind.rawValue] {
                window.standardWindowButton(kind)?.setFrameOrigin(original)
            }
        }
    }

    func windowDidEnterFullScreen(_ notification: Notification) {
        changingFullScreen = false
        setControlsEnd(8)
    }

    func windowWillExitFullScreen(_ notification: Notification) {
        changingFullScreen = true
        setControlsEnd(windowedControlsEnd)
    }

    func windowDidExitFullScreen(_ notification: Notification) {
        changingFullScreen = false
        alignTrafficLights()
    }

    func windowDidFailToEnterFullScreen(_ window: NSWindow) {
        changingFullScreen = false
        alignTrafficLights()
    }

    func windowDidFailToExitFullScreen(_ window: NSWindow) {
        changingFullScreen = false
        setControlsEnd(8)
    }

    func windowWillClose(_ notification: Notification) {
        appURL = nil
        webView.stopLoading()
        webView.configuration.userContentController.removeAllScriptMessageHandlers()
        NotificationBridge.shared.unregister(windowId: windowId)
        onClose?(self)
    }

    fileprivate func handleShellMessage(_ message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, message.webView === webView,
              let url = message.frameInfo.request.url, isAppURL(url),
              let body = message.body as? [String: Any] else { return }
        if message.name == "shellHosts" {
            guard let menu = onRequestHostMenu?(self),
                  let x = body["x"] as? Double, let y = body["y"] as? Double,
                  (0...webView.bounds.width).contains(CGFloat(x)), (0...100).contains(y) else { return }
            let point = NSPoint(x: x, y: webView.isFlipped ? CGFloat(y) : webView.bounds.height - CGFloat(y))
            menu.popUp(positioning: nil, at: point, in: webView)
            return
        }
        guard let height = body["height"] as? Double, (32...80).contains(height),
              let center = body["center"] as? Double, (16...40).contains(center) else { return }
        lightCenter = CGFloat(center)
        if let left = body["left"] as? Double, (8...32).contains(left) { lightLeft = CGFloat(left) }
        alignTrafficLights()
        dragHeight?.constant = CGFloat(height)
        dragStrip.isHidden = body["modal"] as? Bool == true
        if let rects = body["hotRects"] as? [[String: Double]] {
            dragStrip.hotRects = rects.compactMap { rect in
                guard let x = rect["x"], let y = rect["y"],
                      let w = rect["w"], let h = rect["h"] else { return nil }
                return NSRect(x: x, y: y, width: w, height: h)
            }
        }
    }

    private func buildLayout() {
        let container = NSView()
        webView.translatesAutoresizingMaskIntoConstraints = false
        overlay.translatesAutoresizingMaskIntoConstraints = false
        overlay.wantsLayer = true
        overlay.layer?.backgroundColor = NSColor.windowBackgroundColor.cgColor
        dragStrip.translatesAutoresizingMaskIntoConstraints = false
        container.addSubview(webView)
        container.addSubview(overlay)
        container.addSubview(dragStrip)

        spinner.style = .spinning
        spinner.controlSize = .small
        spinner.translatesAutoresizingMaskIntoConstraints = false

        statusLabel.alignment = .center
        statusLabel.isSelectable = true
        statusLabel.textColor = .secondaryLabelColor
        statusLabel.translatesAutoresizingMaskIntoConstraints = false

        retryButton.target = self
        retryButton.action = #selector(retry)
        retryButton.bezelStyle = .rounded

        switchHostButton.target = self
        switchHostButton.action = #selector(openHostMenuFromOverlay)
        switchHostButton.bezelStyle = .rounded

        buttonRow.orientation = .horizontal
        buttonRow.alignment = .centerY
        buttonRow.spacing = 10
        buttonRow.addArrangedSubview(retryButton)
        buttonRow.addArrangedSubview(switchHostButton)
        buttonRow.isHidden = true
        buttonRow.translatesAutoresizingMaskIntoConstraints = false

        buildWelcome()

        let stack = NSStackView(views: [welcome, spinner, statusLabel, buttonRow])
        stack.orientation = .vertical
        stack.alignment = .centerX
        stack.spacing = 14
        stack.translatesAutoresizingMaskIntoConstraints = false
        overlay.addSubview(stack)

        let height = dragStrip.heightAnchor.constraint(equalToConstant: 46)
        dragHeight = height

        NSLayoutConstraint.activate([
            webView.leadingAnchor.constraint(equalTo: container.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: container.trailingAnchor),
            webView.topAnchor.constraint(equalTo: container.topAnchor),
            webView.bottomAnchor.constraint(equalTo: container.bottomAnchor),
            overlay.leadingAnchor.constraint(equalTo: container.leadingAnchor),
            overlay.trailingAnchor.constraint(equalTo: container.trailingAnchor),
            overlay.topAnchor.constraint(equalTo: container.topAnchor),
            overlay.bottomAnchor.constraint(equalTo: container.bottomAnchor),
            dragStrip.leadingAnchor.constraint(equalTo: container.leadingAnchor),
            dragStrip.trailingAnchor.constraint(equalTo: container.trailingAnchor),
            dragStrip.topAnchor.constraint(equalTo: container.topAnchor),
            height,
            stack.centerXAnchor.constraint(equalTo: overlay.centerXAnchor),
            stack.centerYAnchor.constraint(equalTo: overlay.centerYAnchor),
            stack.widthAnchor.constraint(lessThanOrEqualToConstant: 560),
            statusLabel.widthAnchor.constraint(lessThanOrEqualToConstant: 520),
        ])
        window.contentView = container
    }

    private func buildWelcome() {
        let iconSize: CGFloat = 88
        let icon = NSImageView(image: NSApp.applicationIconImage)
        icon.imageScaling = .scaleProportionallyUpOrDown
        icon.widthAnchor.constraint(equalToConstant: iconSize).isActive = true
        icon.heightAnchor.constraint(equalToConstant: iconSize).isActive = true
        let title = NSTextField(labelWithString: "Codex WebUI")
        title.font = .systemFont(ofSize: 24, weight: .semibold)
        let local = DeviceChoiceButton(symbol: "desktopcomputer", name: "使用这台 Mac",
                                       detail: "用本机的 Codex 处理这台电脑上的项目",
                                       target: self, action: #selector(chooseLocal))
        let remote = DeviceChoiceButton(symbol: "network", name: "连接远程设备",
                                        detail: "使用另一台电脑上的 Codex 和项目",
                                        target: self, action: #selector(chooseRemote(_:)))

        let notice = NSTextField(labelWithString: "这台 Mac 暂时无法运行 Codex")
        notice.textColor = .secondaryLabelColor
        notice.font = .systemFont(ofSize: 12)
        let details = NSButton(title: "查看原因", target: self, action: #selector(showLocalIssue))
        details.bezelStyle = .inline
        details.controlSize = .small
        issueRow.orientation = .horizontal
        issueRow.alignment = .centerY
        issueRow.addArrangedSubview(notice)
        issueRow.addArrangedSubview(details)

        welcome.orientation = .vertical
        welcome.alignment = .centerX
        welcome.spacing = 10
        // 底部留出与图标及其间距等高的空间，让标题和设备选项居中。
        welcome.edgeInsets = NSEdgeInsets(top: 0, left: 0, bottom: iconSize + welcome.spacing, right: 0)
        for view in [icon, title, local, remote, issueRow] as [NSView] { welcome.addArrangedSubview(view) }
        welcome.setCustomSpacing(24, after: title)
        welcome.setCustomSpacing(16, after: remote)
        welcome.isHidden = true
    }

    func showWelcome(localIssue: String? = nil) {
        setHost(.localDefault)
        self.localIssue = localIssue
        issueRow.isHidden = localIssue == nil
        isChoosingHost = true
        window.title = "Codex WebUI"
        welcome.isHidden = false
        spinner.stopAnimation(nil)
        spinner.isHidden = true
        statusLabel.isHidden = true
        buttonRow.isHidden = true
        dragStrip.isHidden = false
        dragStrip.hotRects = []
        overlay.isHidden = false
    }

    @objc private func chooseLocal() { onLocal?(self) }
    @objc private func chooseRemote(_ sender: NSButton) { onRemote?(self, sender) }

    @objc private func showLocalIssue() {
        guard let localIssue else { return }
        let alert = NSAlert()
        alert.messageText = "无法在这台 Mac 上运行 Codex"
        alert.informativeText = localIssue
        alert.addButton(withTitle: "知道了")
        alert.beginSheetModal(for: window, completionHandler: nil)
    }

    func showStarting() {
        isChoosingHost = false
        welcome.isHidden = true
        statusLabel.isHidden = false
        statusLabel.stringValue = host.isLocal ? "正在启动本机 Codex WebUI 服务…" : "正在连接 \(host.name)（\(host.urlString)）…"
        statusLabel.textColor = .secondaryLabelColor
        buttonRow.isHidden = true
        dragStrip.isHidden = false
        dragStrip.hotRects = []
        spinner.isHidden = false
        spinner.startAnimation(nil)
        overlay.isHidden = false
    }

    func showFailure(_ message: String) {
        guard !isChoosingHost else { return }
        spinner.stopAnimation(nil)
        spinner.isHidden = true
        statusLabel.stringValue = message
        statusLabel.textColor = .labelColor
        buttonRow.isHidden = false
        overlay.isHidden = false
    }

    @objc private func retry() { onRetry?(self) }

    @objc private func openHostMenuFromOverlay() {
        guard let menu = onRequestHostMenu?(self) else { return }
        menu.popUp(positioning: nil, at: NSPoint(x: 0, y: switchHostButton.bounds.height + 4), in: switchHostButton)
    }

    func load(_ url: URL) {
        appURL = url
        webView.load(URLRequest(url: url))
    }

    func reload() {
        guard !isChoosingHost else { return }
        if webView.url == nil || !overlay.isHidden { onRetry?(self) } else { webView.reload() }
    }

    func focusSearch() {
        webView.evaluateJavaScript("""
        (() => {
          if (document.querySelector('dialog[open], #app[inert], .topbar[inert]')) return;
          if (document.getElementById('sidebarSearchPanel')?.hidden) {
            document.getElementById('sidebarSearchButton')?.click();
          } else {
            document.getElementById('threadSearch')?.select();
          }
        })()
        """)
    }

    private func sameServer(_ url: URL) -> Bool {
        guard let appURL, url.user == nil, url.password == nil else { return false }
        func port(_ url: URL) -> Int { url.port ?? (url.scheme == "https" ? 443 : 80) }
        return url.scheme?.lowercased() == appURL.scheme?.lowercased()
            && url.host?.lowercased() == appURL.host?.lowercased() && port(url) == port(appURL)
    }

    private func isAppURL(_ url: URL) -> Bool {
        sameServer(url) && ["", "/", "/index.html"].contains(url.path)
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { decisionHandler(.cancel); return }
        if url.absoluteString == "about:blank" { decisionHandler(.allow); return }
        guard ["http", "https"].contains(url.scheme?.lowercased() ?? "") else {
            decisionHandler(.cancel); return
        }
        // 网站预览沿用网页自己的 iframe 沙盒，没有主窗口的原生权限。
        if let frame = action.targetFrame, !frame.isMainFrame {
            decisionHandler(.allow); return
        }
        if action.sourceFrame.isMainFrame, sameServer(url),
           action.shouldPerformDownload || url.path == "/api/files/download" {
            decisionHandler(.download); return
        }
        if action.targetFrame != nil, isAppURL(url) {
            decisionHandler(.allow); return
        }
        if action.navigationType == .linkActivated {
            NSWorkspace.shared.open(url)
        } else if !overlay.isHidden && action.targetFrame?.isMainFrame == true {
            showFailure("服务跳转到了其他地址。请检查设备地址，并使用 Codex WebUI 的直接访问地址。")
        }
        decisionHandler(.cancel)
    }

    private static func resource(_ ext: String) -> String? {
        guard let url = Bundle.main.url(forResource: "shell", withExtension: ext) else { return nil }
        return try? String(contentsOf: url, encoding: .utf8)
    }

    // 登录完成或手动刷新时，遮住还没给原生按钮留出空间的新页面。
    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        guard overlay.isHidden, let url = webView.url, isAppURL(url) else { return }
        showStarting()
        statusLabel.stringValue = "正在载入 Codex WebUI…"
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard let url = webView.url, isAppURL(url) else { return }
        guard let css = Self.resource("css"), let script = Self.resource("js") else {
            showFailure("缺少窗口界面资源，请重新编译 Codex WebUI。")
            return
        }
        alignTrafficLights()
        let source = "\(script)(\(jsLiteral(css)), \(hostScriptArguments), \(Int(controlsEnd)))"
        webView.evaluateJavaScript(source) { [weak self] result, error in
            guard let self, self.isAppURL(url) else { return }
            guard error == nil, result as? Bool == true else {
                self.showFailure("没有找到 Codex WebUI 顶栏，请确认服务地址和网页版本。")
                return
            }
            self.spinner.stopAnimation(nil)
            self.overlay.isHidden = true
        }
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { reportLoadFailure(error) }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { reportLoadFailure(error) }

    private func reportLoadFailure(_ error: Error) {
        guard appURL != nil, (error as NSError).code != NSURLErrorCancelled else { return }
        showFailure(
            host.isLocal
                ? "本机服务无法打开。\n\(error.localizedDescription)\n\n点「重试」重新连接，或切换到其他设备。"
                : "无法连接到「\(host.name)」。\n\(error.localizedDescription)\n\n请检查地址、网络和远程服务。"
        )
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        showFailure("页面意外关闭，请重试。")
    }

    // WebKit 默认会取消 confirm。归档、删除和退出登录都应交由用户确认。
    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        guard frame.isMainFrame, let url = frame.request.url, isAppURL(url) else {
            completionHandler(false); return
        }
        let alert = NSAlert()
        alert.messageText = host.isLocal ? "Codex WebUI" : host.name
        alert.informativeText = message
        alert.addButton(withTitle: "取消")
        alert.addButton(withTitle: "确定")
        alert.beginSheetModal(for: window) { completionHandler($0 == .alertSecondButtonReturn) }
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        guard frame.isMainFrame, let url = frame.request.url, isAppURL(url) else {
            completionHandler(); return
        }
        let alert = NSAlert()
        alert.messageText = host.isLocal ? "Codex WebUI" : host.name
        alert.informativeText = message
        alert.addButton(withTitle: "好")
        alert.beginSheetModal(for: window) { _ in completionHandler() }
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        guard frame.isMainFrame, let url = frame.request.url, isAppURL(url) else {
            completionHandler(nil); return
        }
        let panel = NSOpenPanel()
        panel.canChooseFiles = true
        panel.canChooseDirectories = parameters.allowsDirectories
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.canCreateDirectories = false
        panel.prompt = "选择"
        panel.message = "选择要上传的文件"
        panel.beginSheetModal(for: window) { response in
            completionHandler(response == .OK ? panel.urls : nil)
        }
    }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
        let folder = FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask).first ?? URL(fileURLWithPath: NSHomeDirectory())
        let name = (suggestedFilename as NSString).lastPathComponent
        guard !["", ".", "..", "/"].contains(name) else { completionHandler(nil); return }
        let target = Self.uniqueURL(in: folder, filename: name)
        destinations[ObjectIdentifier(download)] = target
        completionHandler(target)
    }

    func downloadDidFinish(_ download: WKDownload) {
        guard let target = destinations.removeValue(forKey: ObjectIdentifier(download)) else { return }
        NSWorkspace.shared.activateFileViewerSelecting([target])
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        destinations.removeValue(forKey: ObjectIdentifier(download))
        let alert = NSAlert()
        alert.messageText = "下载失败"
        alert.informativeText = error.localizedDescription
        alert.addButton(withTitle: "好")
        alert.runModal()
    }

    private static func uniqueURL(in folder: URL, filename: String) -> URL {
        let fm = FileManager.default
        let base = (filename as NSString).deletingPathExtension
        let ext = (filename as NSString).pathExtension
        var candidate = folder.appendingPathComponent(filename)
        var index = 2
        while fm.fileExists(atPath: candidate.path) {
            candidate = folder.appendingPathComponent(ext.isEmpty ? "\(base) \(index)" : "\(base) \(index).\(ext)")
            index += 1
        }
        return candidate
    }
}

/// 整行是一个原生按钮，键盘焦点、读屏和点击区域一致。
private final class DeviceChoiceButton: NSButton {
    private var hovered = false { didSet { needsDisplay = true } }

    init(symbol: String, name: String, detail: String, target: AnyObject, action: Selector) {
        super.init(frame: .zero)
        self.target = target
        self.action = action
        title = ""
        isBordered = false
        focusRingType = .exterior
        setAccessibilityLabel(name)
        setAccessibilityHelp(detail)

        let icon = NSImageView()
        icon.image = NSImage(systemSymbolName: symbol, accessibilityDescription: nil)
        icon.symbolConfiguration = .init(pointSize: 22, weight: .regular)
        icon.contentTintColor = .labelColor
        let heading = NSTextField(labelWithString: name)
        heading.font = .systemFont(ofSize: 15, weight: .semibold)
        let caption = NSTextField(labelWithString: detail)
        caption.font = .systemFont(ofSize: 12)
        caption.textColor = .secondaryLabelColor
        let text = NSStackView(views: [heading, caption])
        text.orientation = .vertical
        text.alignment = .leading
        text.spacing = 4
        let arrow = NSImageView()
        arrow.image = NSImage(systemSymbolName: "chevron.right", accessibilityDescription: nil)
        arrow.symbolConfiguration = .init(pointSize: 12, weight: .medium)
        arrow.contentTintColor = .secondaryLabelColor
        for view in [icon, text, arrow] as [NSView] {
            view.translatesAutoresizingMaskIntoConstraints = false
            addSubview(view)
            view.centerYAnchor.constraint(equalTo: centerYAnchor).isActive = true
        }
        translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([
            widthAnchor.constraint(equalToConstant: 388),
            heightAnchor.constraint(equalToConstant: 74),
            icon.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 18),
            icon.widthAnchor.constraint(equalToConstant: 32),
            text.leadingAnchor.constraint(equalTo: icon.trailingAnchor, constant: 14),
            text.trailingAnchor.constraint(lessThanOrEqualTo: arrow.leadingAnchor, constant: -10),
            arrow.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -18)
        ])
        addTrackingArea(NSTrackingArea(rect: .zero, options: [.inVisibleRect, .mouseEnteredAndExited, .activeInKeyWindow],
                                       owner: self, userInfo: nil))
    }

    required init?(coder: NSCoder) { return nil }

    override func hitTest(_ point: NSPoint) -> NSView? { super.hitTest(point) == nil ? nil : self }
    override func mouseEntered(with event: NSEvent) { hovered = true }
    override func mouseExited(with event: NSEvent) { hovered = false }

    private var outline: NSBezierPath {
        NSBezierPath(roundedRect: bounds.insetBy(dx: 0.5, dy: 0.5), xRadius: 14, yRadius: 14)
    }

    override var focusRingMaskBounds: NSRect { bounds }
    override func drawFocusRingMask() { outline.fill() }
    override func draw(_ dirtyRect: NSRect) {
        let shape = outline
        let pressed = cell?.isHighlighted == true
        NSColor.controlBackgroundColor.setFill()
        shape.fill()
        if hovered || pressed {
            NSColor.controlAccentColor.withAlphaComponent(pressed ? 0.15 : 0.06).setFill()
            shape.fill()
        }
        (hovered || pressed ? NSColor.controlAccentColor.withAlphaComponent(0.55) : NSColor.separatorColor).setStroke()
        shape.stroke()
    }
}

private final class DragStripView: NSView {
    override var isFlipped: Bool { true }
    override var mouseDownCanMoveWindow: Bool { true }
    var hotRects: [NSRect] = []

    override func hitTest(_ point: NSPoint) -> NSView? {
        guard let parent = superview, !isHidden else { return nil }
        let local = convert(point, from: parent)
        guard bounds.contains(local) else { return nil }
        for rect in hotRects where rect.insetBy(dx: -3, dy: -3).contains(local) { return nil }
        return self
    }

    override func mouseDown(with event: NSEvent) { window?.performDrag(with: event) }
}

private final class ShellScriptHandler: NSObject, WKScriptMessageHandler {
    weak var controller: ShellWindowController?
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        controller?.handleShellMessage(message)
    }
}
