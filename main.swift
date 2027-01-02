// Kaiwa：日语会话打字。有两种模式：两行高的小窗，和显示整段对话的普通窗口。
// 界面和比对在网页里（kaiwa.html / kaiwa.js），两种模式共用同一个网页，切换时把它挪到另一个窗口里。
// 这里只管窗口、全局快捷键、输入法切换、菜单和保存状态。
import AppKit
import Carbon.HIToolbox
import UniformTypeIdentifiers
import WebKit

let japaneseSourceID = "com.apple.inputmethod.Kotoeri.RomajiTyping.Japanese"

// 无边框窗口默认不能接收键盘，这里放开
final class Panel: NSPanel {
  override var canBecomeKey: Bool { true }
}

final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate, WKScriptMessageHandler, NSMenuDelegate {
  let defaults = UserDefaults.standard
  var panel: Panel!      // 小窗
  var window: NSWindow!  // 普通窗口
  var web: WKWebView!
  var modeItem: NSMenuItem!
  var switching = false  // 正在切换模式：这期间旧窗口失去焦点不算「收起」
  var groups: [[String: Any]] = []
  var favCount = 0, reviewCount = 0 // 「收藏的句子」「需要复习」里各有几句
  var contentVersion = 0            // 正在用的训练内容的版本
  var contentNote = "还没检查过更新" // 上一次检查更新的结果，显示在菜单里
  var checking = false
  var afterCheck: [() -> Void] = []  // 这次内容检查结束后要接着做的事
  var dialogOpen = false            // 正开着存文件、选文件的对话框：这期间小窗失去焦点不算「收起」
  var pageReady = false             // 页面加载完了（收到它发来的第一条消息）
  var currentTitle = ""
  var previousSource: TISInputSource?
  var menuOpen = false
  var hotKey: EventHotKeyRef?

  var fontSize: Int { defaults.object(forKey: "fontSize") as? Int ?? 13 }
  var opacity: Double { defaults.object(forKey: "opacity") as? Double ?? 0.85 }
  var panelHeight: CGFloat { CGFloat(fontSize) * 1.45 * 2 + 10 }
  var isWindow: Bool { defaults.string(forKey: "mode") == "window" }
  var active: NSWindow { isWindow ? window : panel }
  var toggleTitle: String { isWindow ? "切换到小窗（⌘↩）" : "切换到普通窗口（⌘↩）" }

  func applicationDidFinishLaunching(_ note: Notification) {
    buildWeb()
    buildPanel()
    buildWindow()
    active.contentView = web
    buildMainMenu()
    registerHotKey()
    installMouseMonitor()
    show()
  }

  func applicationWillTerminate(_ note: Notification) { restoreSource() }

  // 点 Dock 图标，或再打开一次程序，都叫出窗口
  func applicationShouldHandleReopen(_ app: NSApplication, hasVisibleWindows: Bool) -> Bool {
    show()
    return false
  }

  // 顶部菜单：退出，拷贝粘贴的快捷键，切换模式
  func buildMainMenu() {
    let main = NSMenu(), appMenu = NSMenu(), file = NSMenu(title: "文件"), edit = NSMenu(title: "编辑"), win = NSMenu(title: "窗口")
    add(file, "导出学习记录…", #selector(exportRecords), nil)
    add(file, "导入学习记录…", #selector(importRecords), nil)
    add(appMenu, "退出 Kaiwa", #selector(quit), nil).keyEquivalent = "q"
    for (title, action, key) in [("撤销", Selector(("undo:")), "z"), ("剪切", #selector(NSText.cut(_:)), "x"),
                                 ("拷贝", #selector(NSText.copy(_:)), "c"), ("粘贴", #selector(NSText.paste(_:)), "v"),
                                 ("全选", #selector(NSText.selectAll(_:)), "a")] {
      edit.addItem(withTitle: title, action: action, keyEquivalent: key)
    }
    main.addItem(withTitle: "", action: nil, keyEquivalent: "").submenu = appMenu
    main.addItem(withTitle: "文件", action: nil, keyEquivalent: "").submenu = file
    main.addItem(withTitle: "编辑", action: nil, keyEquivalent: "").submenu = edit
    // ⌘↩ 不设成菜单快捷键：由网页接收，这样输入法变换中按下不会切换
    modeItem = add(win, toggleTitle, #selector(toggleMode), nil)
    add(win, "收起", #selector(hideFromMenu), nil).keyEquivalent = "w"
    main.addItem(withTitle: "窗口", action: nil, keyEquivalent: "").submenu = win
    NSApp.mainMenu = main
  }

  // ---------- 窗口 ----------
  func buildWeb() {
    let config = WKWebViewConfiguration()
    // 页面启动前注入三样：内容库、学习记录（data，结算和收藏时存）、练习现场（state，每次按键都存）
    let state = defaults.string(forKey: "state") ?? "{}"
    let data = defaults.string(forKey: "data") ?? "{}"
    config.userContentController.addUserScript(WKUserScript(
      source: "window.CONTENT = \(loadContent()); window.DATA = \(data); window.SAVED = \(state); window.MODE = '\(isWindow ? "window" : "mini")';",
      injectionTime: .atDocumentStart, forMainFrameOnly: true))
    config.userContentController.add(self, name: "app")
    web = WKWebView(frame: .zero, configuration: config)
    let res = Bundle.main.resourceURL!
    web.loadFileURL(res.appendingPathComponent("kaiwa.html"), allowingReadAccessTo: res)
  }

  // ---------- 训练内容 ----------
  // 网页版的 content.json 是唯一的标准库。程序里带一份当初始内容，之后在后台从网页版同步：
  // 启动时、叫出窗口时（离上次超过 6 小时）、菜单里手动检查。失败就接着用手头的，不打扰。
  // 想换地址（比如指到预览环境）：defaults write <程序标识> contentSource <网址>
  var contentSource: URL {
    URL(string: defaults.string(forKey: "contentSource") ?? "https://happy-learn-park.pages.dev/games/nihongo/content.json")!
  }
  // 同步下来的那份存在这里
  var downloadedContent: URL {
    FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
      .appendingPathComponent(Bundle.main.bundleIdentifier ?? "Kaiwa").appendingPathComponent("content.json")
  }
  // 整个请求最多等 10 秒
  lazy var contentSession: URLSession = {
    let config = URLSessionConfiguration.ephemeral
    config.timeoutIntervalForRequest = 10
    config.timeoutIntervalForResource = 10
    return URLSession(configuration: config)
  }()

  // 检查一份内容库能不能用；能用就返回版本号和重新整理过的 JSON 文字。
  // 外面来的内容不直接信：结构要对得上，句子 id 要是 UUID，对话 id 只能是字母数字（它们会写进页面的属性里）
  func parseContent(_ data: Data) -> (version: Int, json: String)? {
    let text = { (v: Any?) -> Bool in (v as? String)?.isEmpty == false }
    guard let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          let version = obj["version"] as? Int, version >= 1,
          let groups = obj["groups"] as? [[String: Any]], !groups.isEmpty,
          obj["variants"] is [[String]] else { return nil }
    for g in groups {
      guard text(g["name"]), let scenes = g["scenes"] as? [[String: Any]] else { return nil }
      for s in scenes {
        guard text(s["name"]), text(s["icon"]), let dialogues = s["dialogues"] as? [[String: Any]] else { return nil }
        for d in dialogues {
          guard let id = d["id"] as? String, id.range(of: "^[A-Za-z0-9_-]+$", options: .regularExpression) != nil,
                text(d["title"]), let lines = d["lines"] as? [[String: Any]], !lines.isEmpty else { return nil }
          for l in lines {
            guard let lineID = l["id"] as? String, UUID(uuidString: lineID) != nil,
                  text(l["who"]), text(l["ja"]), text(l["zh"]) else { return nil }
          }
        }
      }
    }
    guard let out = try? JSONSerialization.data(withJSONObject: obj) else { return nil }
    return (version, String(decoding: out, as: UTF8.self))
  }

  // 启动时用哪一份：程序里带的和同步下来的，取版本号大的
  func loadContent() -> String {
    let bundled = Bundle.main.resourceURL!.appendingPathComponent("content.json")
    let found = [bundled, downloadedContent].compactMap { (try? Data(contentsOf: $0)).flatMap(parseContent) }
    let best = found.max { $0.version < $1.version }! // 程序里带的那份一定在、一定能用
    contentVersion = best.version
    return best.json
  }

  // 在后台查一次有没有更新的内容。manual：用户从菜单点的，结果要告诉他。
  // 页面加载完之前不查：新内容要交给页面，它还没好的话交不出去（启动时的那一次在页面就绪时发起）
  // then：这次检查结束后（不管成没成）要接着做的事；正好有一次检查在进行，就等那一次
  func checkContent(manual: Bool = false, then: (() -> Void)? = nil) {
    if let then { afterCheck.append(then) }
    if checking || !pageReady { return }
    checking = true
    var request = URLRequest(url: contentSource)
    request.cachePolicy = .reloadIgnoringLocalCacheData
    // 服务器上那份如果就是我们已经拿过的，让它回一句「没变」就行，不用重发。
    // 记下的标记只在手头的内容不比它旧时才用（同步下来的文件被删掉之后要能重新拿）
    if let tag = defaults.string(forKey: "contentETag"), defaults.integer(forKey: "contentETagVersion") <= contentVersion {
      request.setValue(tag, forHTTPHeaderField: "If-None-Match")
    }
    contentSession.dataTask(with: request) { data, response, error in
      DispatchQueue.main.async { self.contentChecked(data, response as? HTTPURLResponse, error, manual: manual) }
    }.resume()
  }

  func contentChecked(_ data: Data?, _ response: HTTPURLResponse?, _ error: Error?, manual: Bool) {
    checking = false
    var reached = false // 连上了服务器并拿到了明确的答复
    let result: String
    if let error {
      result = "没连上：\(error.localizedDescription)"
    } else if response?.statusCode == 304 {
      reached = true
      result = "已是最新"
    } else if response?.statusCode == 200, let data, let content = parseContent(data) {
      reached = true
      if let tag = response?.value(forHTTPHeaderField: "ETag") {
        defaults.set(tag, forKey: "contentETag")
        defaults.set(content.version, forKey: "contentETagVersion")
      }
      if content.version > contentVersion { // 只往新的换，不降级
        contentVersion = content.version
        let dir = downloadedContent.deletingLastPathComponent()
        do {
          try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
          try Data(content.json.utf8).write(to: downloadedContent, options: .atomic) // 先写临时文件再替换
          result = "更新到了版本 \(content.version)"
        } catch {
          result = "更新到了版本 \(content.version)，但没能存下来，下次启动还要重新拿：\(error.localizedDescription)"
        }
        web.evaluateJavaScript("kaiwa.content(\(content.json))") { _, error in
          if let error { NSLog("Kaiwa: 新内容没能交给页面：\((error as NSError).userInfo["WKJavaScriptExceptionMessage"] ?? error.localizedDescription)") }
        }
      } else {
        result = "已是最新"
      }
    } else if response?.statusCode == 200 {
      result = "拿到的内容格式不对，没有使用"
    } else {
      result = "没拿到：服务器返回 \(response?.statusCode ?? 0)"
    }
    if reached { defaults.set(Date(), forKey: "contentChecked") }
    let time = DateFormatter()
    time.dateFormat = "M月d日 HH:mm"
    contentNote = "\(time.string(from: Date())) \(result)"
    NSLog("Kaiwa: 检查内容更新：\(result)（正在用版本 \(contentVersion)）")
    if manual { note("内容版本 \(contentVersion) · \(result)") }
    let todo = afterCheck
    afterCheck = []
    todo.forEach { $0() }
  }

  // 把一段文字写成页面脚本里的字符串
  func literal(_ text: String) -> String {
    let data = try! JSONSerialization.data(withJSONObject: [text])
    return "\(String(decoding: data, as: UTF8.self))[0]"
  }
  // 在输入行右边显示一句话，开始打字就收起
  func note(_ text: String) { web.evaluateJavaScript("kaiwa.note(\(literal(text)))") }

  // ---------- 学习记录的导出和导入 ----------
  // 规则在页面那边（records.js，和网页版共用）；这里只管对话框和读写文件
  func runPanel(_ panel: NSSavePanel, then: (URL) -> Void) {
    dialogOpen = true
    NSApp.activate(ignoringOtherApps: true) // 小窗平时不激活本程序，对话框要激活了才会到前面
    let ok = panel.runModal() == .OK
    dialogOpen = false
    show()
    if ok, let url = panel.url { then(url) }
  }

  @objc func exportRecords() {
    web.evaluateJavaScript("kaiwa.recordsForExport()") { value, _ in
      guard let info = value as? [String: String], let name = info["name"], let text = info["text"] else { return }
      let panel = NSSavePanel()
      panel.nameFieldStringValue = name
      panel.allowedContentTypes = [.json]
      self.runPanel(panel) { url in
        do {
          try Data(text.utf8).write(to: url, options: .atomic)
          self.note("已导出到 \(url.lastPathComponent)：\(info["summary"] ?? "")")
        } catch {
          self.note("没能导出：\(error.localizedDescription)")
        }
      }
    }
  }

  @objc func importRecords() {
    let panel = NSOpenPanel()
    panel.allowedContentTypes = [.json]
    panel.allowsMultipleSelection = false
    runPanel(panel) { url in
      guard let text = try? String(contentsOf: url, encoding: .utf8) else { return note("读不了这个文件") }
      importText(text, last: false)
    }
  }
  // 文件如果是按更新的内容导出的，页面会回一句 newer：先同步一次内容，再导一次；还不行就由页面说明
  func importText(_ text: String, last: Bool) {
    web.evaluateJavaScript("kaiwa.importRecords(\(literal(text)), \(last))") { value, _ in
      if value as? String == "newer", !last { self.checkContent(then: { self.importText(text, last: true) }) }
    }
  }

  func buildPanel() {
    // nonactivatingPanel：小窗接收键盘时，原来的程序仍是当前程序，隐藏后焦点自然回去
    panel = Panel(contentRect: NSRect(x: 0, y: 0, width: 420, height: panelHeight),
                  styleMask: [.borderless, .nonactivatingPanel, .resizable], backing: .buffered, defer: false)
    panel.level = .floating
    panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
    panel.hidesOnDeactivate = false
    panel.isReleasedWhenClosed = false
    panel.alphaValue = opacity
    panel.delegate = self
    panel.title = "Kaiwa"

    let area = NSScreen.main?.visibleFrame ?? .zero
    panel.setFrameOrigin(NSPoint(x: area.maxX - 440, y: area.minY + 120))
    panel.setFrameUsingName("panel")
    panel.setFrameAutosaveName("panel")
    applyHeight()
  }

  func buildWindow() {
    window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 780, height: 520),
                      styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    window.minSize = NSSize(width: 520, height: 300)
    window.delegate = self
    window.title = "Kaiwa"
    window.center()
    window.setFrameUsingName("window")
    window.setFrameAutosaveName("window")
  }

  func applyHeight() {
    var f = panel.frame
    f.size.height = panelHeight
    panel.minSize = NSSize(width: 260, height: panelHeight)
    panel.maxSize = NSSize(width: 900, height: panelHeight)
    panel.setFrame(f, display: true)
  }

  // 叫出当前模式的窗口。小窗不激活本程序，普通窗口照常激活
  func show() {
    if NSApp.isHidden { NSApp.unhideWithoutActivation() }
    if isWindow { NSApp.activate(ignoringOtherApps: true) }
    active.makeKeyAndOrderFront(nil)
    active.makeFirstResponder(web)
    web.evaluateJavaScript("window.kaiwa && kaiwa.focus()")
    enterJapanese()
    // 程序常驻，只在启动时检查不够：叫出窗口时，离上次检查超过 6 小时就再查一次
    let last = defaults.object(forKey: "contentChecked") as? Date
    if pageReady, last == nil || Date().timeIntervalSince(last!) > 6 * 3600 { checkContent() }
  }

  func hide(_ w: NSWindow) {
    guard w.isVisible else { return }
    w.orderOut(nil)
    restoreSource()
    // 本程序是当前程序时（普通窗口，或从 Dock 打开的小窗）要让位，焦点才会回到原来的程序
    if NSApp.isActive { NSApp.hide(nil) }
  }

  // 两种模式互换：网页挪到另一个窗口，练习状态都在网页里，不用另外保存
  func setMode(window on: Bool) {
    guard on != isWindow, !switching else { return }
    switching = true
    // 网页一离开窗口，输入行的光标就丢了，所以先让网页记下来，show() 里的 kaiwa.focus() 再放回去
    web.evaluateJavaScript("kaiwa.keepCaret()") { [self] _, _ in
      let old = active
      defaults.set(on ? "window" : "mini", forKey: "mode")
      old.contentView = NSView()
      active.contentView = web
      web.evaluateJavaScript("kaiwa.mode('\(on ? "window" : "mini")')")
      modeItem.title = toggleTitle
      old.orderOut(nil)
      switching = false
      show()
      updateFlip()
    }
  }

  // 输入法的选词框高约 140 点：下方放得下就弹在下面，放不下就弹在上面。
  // 弹在上面时把例句换到输入行下面，免得被挡住
  var flipped: Bool {
    guard let screen = panel.screen ?? NSScreen.main else { return false }
    return panel.frame.minY - screen.visibleFrame.minY < 150
  }
  func updateFlip() { web.evaluateJavaScript("window.kaiwa && kaiwa.flip(\(flipped))") }
  func windowDidMove(_ note: Notification) { updateFlip() }

  // 失去焦点：小窗收起；普通窗口留着，只把输入法换回去
  func windowDidResignKey(_ note: Notification) {
    if menuOpen || switching || dialogOpen { return }
    if note.object as? NSWindow === panel { hide(panel) } else { restoreSource() }
  }

  // 切回普通窗口时再切到日语输入法（小窗每次都是经 show() 叫出的，不用这里管）
  func windowDidBecomeKey(_ note: Notification) {
    if note.object as? NSWindow === window { enterJapanese() }
  }

  // 普通窗口的关闭按钮只收起窗口，程序继续运行，快捷键仍有效
  func windowShouldClose(_ sender: NSWindow) -> Bool {
    hide(sender)
    return false
  }

  // ---------- 输入法：出现时切到系统日语罗马字输入，收起时换回原来的 ----------
  func enterJapanese() {
    if previousSource == nil { previousSource = TISCopyCurrentKeyboardInputSource().takeRetainedValue() }
    selectJapanese()
  }

  func selectJapanese() {
    let filter = [kTISPropertyInputSourceID as String: japaneseSourceID] as CFDictionary
    guard let list = TISCreateInputSourceList(filter, false)?.takeRetainedValue() as? [TISInputSource],
          let source = list.first else { NSLog("Kaiwa: 没有启用系统日语输入法"); return }
    let status = TISSelectInputSource(source)
    if status != noErr { NSLog("Kaiwa: 切换日语输入法失败 \(status)") }
  }

  func restoreSource() {
    if let source = previousSource { TISSelectInputSource(source) }
    previousSource = nil
  }

  // ---------- 全局快捷键 Control+Option+J ----------
  func registerHotKey() {
    var spec = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
    InstallEventHandler(GetApplicationEventTarget(), { _, _, data in
      let me = Unmanaged<AppDelegate>.fromOpaque(data!).takeUnretainedValue()
      let w = me.active
      if w.isVisible && w.isKeyWindow { me.hide(w) } else { me.show() }
      return noErr
    }, 1, &spec, Unmanaged.passUnretained(self).toOpaque(), nil)
    let status = RegisterEventHotKey(UInt32(kVK_ANSI_J), UInt32(controlKey | optionKey),
                                     EventHotKeyID(signature: 0x4B41_4957, id: 1), GetApplicationEventTarget(), 0, &hotKey)
    if status != noErr { NSLog("Kaiwa: 注册快捷键失败 \(status)") }
  }

  // ---------- 鼠标：右键出菜单；小窗里拖例句那行移动窗口 ----------
  func installMouseMonitor() {
    NSEvent.addLocalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown]) { [weak self] event in
      guard let self, let w = event.window, w === self.panel || w === self.window else { return event }
      let p = event.locationInWindow
      if event.type == .rightMouseDown {
        if p.y > w.contentLayoutRect.maxY { return event } // 标题栏的右键留给系统
        self.showMenu()
        return nil
      }
      guard w === self.panel else { return event }
      let size = self.panel.frame.size
      let onEdge = p.x < 5 || p.x > size.width - 5 // 留给左右拉宽
      let onLine = (p.y > size.height / 2) != self.flipped // 例句那一行
      if onLine && !onEdge {
        self.panel.performDrag(with: event)
        return nil
      }
      return event
    }
  }

  func showMenu() {
    let menu = NSMenu()
    menu.addItem(withTitle: currentTitle, action: nil, keyEquivalent: "")
    menu.addItem(.separator())
    // 这两项一直显示；没有句子时不能点
    for (title, id, n) in [("★ 收藏的句子", "fav", favCount), ("需要复习", "review", reviewCount)] {
      if n > 0 { add(menu, "\(title)（\(n) 句）", #selector(openDialogue), id) }
      else { menu.addItem(withTitle: "\(title)（0 句）", action: nil, keyEquivalent: "") }
    }
    menu.addItem(.separator())
    for g in groups {
      let scenes = NSMenu()
      for s in g["scenes"] as? [[String: Any]] ?? [] {
        let dialogues = NSMenu()
        for d in s["dialogues"] as? [[String: String]] ?? [] {
          add(dialogues, d["title"] ?? "", #selector(openDialogue), d["id"])
        }
        scenes.addItem(withTitle: s["name"] as? String ?? "", action: nil, keyEquivalent: "").submenu = dialogues
      }
      menu.addItem(withTitle: g["name"] as? String ?? "", action: nil, keyEquivalent: "").submenu = scenes
    }
    menu.addItem(.separator())
    let alpha = NSMenu(), size = NSMenu()
    for v in [100, 85, 70, 55, 40] {
      add(alpha, "\(v)%", #selector(setOpacity), v).state = Int((opacity * 100).rounded()) == v ? .on : .off
    }
    for v in [11, 12, 13, 15, 17] { add(size, "\(v)", #selector(setFontSize), v).state = fontSize == v ? .on : .off }
    if !isWindow { // 这两项只管小窗
      menu.addItem(withTitle: "不透明度", action: nil, keyEquivalent: "").submenu = alpha
      menu.addItem(withTitle: "字号", action: nil, keyEquivalent: "").submenu = size
    }
    add(menu, toggleTitle, #selector(toggleMode), nil)
    menu.addItem(.separator())
    menu.addItem(withTitle: "内容版本 \(contentVersion) · \(contentNote)", action: nil, keyEquivalent: "")
    add(menu, "检查内容更新", #selector(checkContentFromMenu), nil)
    add(menu, "导出学习记录…", #selector(exportRecords), nil)
    add(menu, "导入学习记录…", #selector(importRecords), nil)
    menu.addItem(.separator())
    add(menu, "收起（⌃⌥J）", #selector(hideFromMenu), nil)
    add(menu, "退出", #selector(quit), nil)
    menuOpen = true
    menu.popUp(positioning: nil, at: NSEvent.mouseLocation, in: nil)
    menuOpen = false
  }

  @discardableResult
  func add(_ menu: NSMenu, _ title: String, _ action: Selector, _ value: Any?) -> NSMenuItem {
    let item = NSMenuItem(title: title, action: action, keyEquivalent: "")
    item.target = self
    item.representedObject = value
    menu.addItem(item)
    return item
  }

  @objc func openDialogue(_ item: NSMenuItem) {
    guard let id = item.representedObject as? String else { return }
    web.evaluateJavaScript("kaiwa.open('\(id)'); kaiwa.focus()")
  }
  @objc func setOpacity(_ item: NSMenuItem) {
    defaults.set(Double(item.representedObject as! Int) / 100, forKey: "opacity")
    panel.alphaValue = opacity
  }
  @objc func setFontSize(_ item: NSMenuItem) {
    defaults.set(item.representedObject as! Int, forKey: "fontSize")
    applyHeight()
    web.evaluateJavaScript("kaiwa.fontSize(\(fontSize))")
  }
  @objc func hideFromMenu() { hide(active) }
  @objc func toggleMode() { setMode(window: !isWindow) }
  @objc func checkContentFromMenu() { checkContent(manual: true) }
  @objc func quit() { NSApp.terminate(nil) }

  // ---------- 网页发来的消息 ----------
  func userContentController(_ c: WKUserContentController, didReceive message: WKScriptMessage) {
    guard let body = message.body as? [String: Any], let type = body["type"] as? String else { return }
    switch type {
    case "hide": hide(active)
    case "toggle": toggleMode()
    case "menu":
      groups = body["groups"] as? [[String: Any]] ?? []
      if !pageReady { // 页面发来的第一条消息：它加载完了，可以做启动时的那次内容检查
        pageReady = true
        checkContent()
      }
      favCount = body["fav"] as? Int ?? 0
      reviewCount = body["review"] as? Int ?? 0
      web.evaluateJavaScript("kaiwa.fontSize(\(fontSize))")
      updateFlip()
    case "state", "data": // 消息里同名的那一项就是要存的内容
      if type == "state" { currentTitle = body["title"] as? String ?? "" }
      if let value = body[type], let json = try? JSONSerialization.data(withJSONObject: value) {
        defaults.set(String(decoding: json, as: UTF8.self), forKey: type)
      }
    default: break
    }
  }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
