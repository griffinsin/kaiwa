// Kaiwa：日语会话打字。有两种模式：两行高的小窗，和显示整段对话的普通窗口。
// 界面和比对在网页里（kaiwa.html / kaiwa.js），两种模式共用同一个网页，切换时把它挪到另一个窗口里。
// 这里只管窗口、全局快捷键、输入法切换、菜单和保存状态。
import AppKit
import Carbon.HIToolbox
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
    let main = NSMenu(), appMenu = NSMenu(), edit = NSMenu(title: "编辑"), win = NSMenu(title: "窗口")
    add(appMenu, "退出 Kaiwa", #selector(quit), nil).keyEquivalent = "q"
    for (title, action, key) in [("撤销", Selector(("undo:")), "z"), ("剪切", #selector(NSText.cut(_:)), "x"),
                                 ("拷贝", #selector(NSText.copy(_:)), "c"), ("粘贴", #selector(NSText.paste(_:)), "v"),
                                 ("全选", #selector(NSText.selectAll(_:)), "a")] {
      edit.addItem(withTitle: title, action: action, keyEquivalent: key)
    }
    main.addItem(withTitle: "", action: nil, keyEquivalent: "").submenu = appMenu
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
    // state：上次练到哪（每次按键都存）；data：练习记录（结算时才存）
    let state = defaults.string(forKey: "state") ?? "{}"
    let data = defaults.string(forKey: "data") ?? "{}"
    config.userContentController.addUserScript(WKUserScript(
      source: "window.SAVED = \(state); window.DATA = \(data); window.MODE = '\(isWindow ? "window" : "mini")';",
      injectionTime: .atDocumentStart, forMainFrameOnly: true))
    config.userContentController.add(self, name: "app")
    web = WKWebView(frame: .zero, configuration: config)
    let res = Bundle.main.resourceURL!
    web.loadFileURL(res.appendingPathComponent("kaiwa.html"), allowingReadAccessTo: res)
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
    if menuOpen || switching { return }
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
  @objc func quit() { NSApp.terminate(nil) }

  // ---------- 网页发来的消息 ----------
  func userContentController(_ c: WKUserContentController, didReceive message: WKScriptMessage) {
    guard let body = message.body as? [String: Any], let type = body["type"] as? String else { return }
    switch type {
    case "hide": hide(active)
    case "toggle": toggleMode()
    case "menu":
      groups = body["groups"] as? [[String: Any]] ?? []
      favCount = body["fav"] as? Int ?? 0
      reviewCount = body["review"] as? Int ?? 0
      web.evaluateJavaScript("kaiwa.fontSize(\(fontSize))")
      updateFlip()
    case "state", "data":
      if type == "state" { currentTitle = body["title"] as? String ?? "" }
      if let json = try? JSONSerialization.data(withJSONObject: body) {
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
