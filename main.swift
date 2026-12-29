// Kaiwa：两行高的日语会话打字小窗。界面和比对在网页里（kaiwa.html / kaiwa.js），
// 这里只管窗口、全局快捷键、输入法切换、右键菜单和保存状态。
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
  var panel: Panel!
  var web: WKWebView!
  var groups: [[String: Any]] = []
  var currentTitle = ""
  var previousSource: TISInputSource?
  var menuOpen = false
  var hotKey: EventHotKeyRef?

  var fontSize: Int { defaults.object(forKey: "fontSize") as? Int ?? 13 }
  var opacity: Double { defaults.object(forKey: "opacity") as? Double ?? 0.85 }
  var panelHeight: CGFloat { CGFloat(fontSize) * 1.45 * 2 + 10 }

  func applicationDidFinishLaunching(_ note: Notification) {
    buildMainMenu()
    buildPanel()
    registerHotKey()
    installMouseMonitor()
    showPanel()
  }

  func applicationWillTerminate(_ note: Notification) { restoreSource() }

  // 点 Dock 图标，或再打开一次程序，都叫出小窗
  func applicationShouldHandleReopen(_ app: NSApplication, hasVisibleWindows: Bool) -> Bool {
    showPanel()
    return false
  }

  // 顶部菜单：退出，以及拷贝粘贴的快捷键
  func buildMainMenu() {
    let main = NSMenu(), appMenu = NSMenu(), edit = NSMenu(title: "编辑")
    add(appMenu, "退出 Kaiwa", #selector(quit), nil).keyEquivalent = "q"
    for (title, action, key) in [("撤销", Selector(("undo:")), "z"), ("剪切", #selector(NSText.cut(_:)), "x"),
                                 ("拷贝", #selector(NSText.copy(_:)), "c"), ("粘贴", #selector(NSText.paste(_:)), "v"),
                                 ("全选", #selector(NSText.selectAll(_:)), "a")] {
      edit.addItem(withTitle: title, action: action, keyEquivalent: key)
    }
    main.addItem(withTitle: "", action: nil, keyEquivalent: "").submenu = appMenu
    main.addItem(withTitle: "编辑", action: nil, keyEquivalent: "").submenu = edit
    NSApp.mainMenu = main
  }

  // ---------- 窗口 ----------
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

    let config = WKWebViewConfiguration()
    let state = defaults.string(forKey: "state") ?? "{}"
    config.userContentController.addUserScript(WKUserScript(
      source: "window.SAVED = \(state);", injectionTime: .atDocumentStart, forMainFrameOnly: true))
    config.userContentController.add(self, name: "app")
    web = WKWebView(frame: .zero, configuration: config)
    panel.contentView = web
    let res = Bundle.main.resourceURL!
    web.loadFileURL(res.appendingPathComponent("kaiwa.html"), allowingReadAccessTo: res)

    let area = NSScreen.main?.visibleFrame ?? .zero
    panel.setFrameOrigin(NSPoint(x: area.maxX - 440, y: area.minY + 120))
    panel.setFrameUsingName("panel")
    panel.setFrameAutosaveName("panel")
    applyHeight()
  }

  func applyHeight() {
    var f = panel.frame
    f.size.height = panelHeight
    panel.minSize = NSSize(width: 260, height: panelHeight)
    panel.maxSize = NSSize(width: 900, height: panelHeight)
    panel.setFrame(f, display: true)
  }

  func showPanel() {
    if NSApp.isHidden { NSApp.unhideWithoutActivation() }
    if !panel.isVisible { previousSource = TISCopyCurrentKeyboardInputSource().takeRetainedValue() }
    panel.makeKeyAndOrderFront(nil)
    panel.makeFirstResponder(web)
    web.evaluateJavaScript("window.kaiwa && kaiwa.focus()")
    selectJapanese()
  }

  func hidePanel() {
    guard panel.isVisible else { return }
    panel.orderOut(nil)
    restoreSource()
    // 从 Dock 打开时本程序是当前程序，要让位，焦点才会回到原来的程序
    if NSApp.isActive { NSApp.hide(nil) }
  }

  // 输入法的选词框高约 140 点：下方放得下就弹在下面，放不下就弹在上面。
  // 弹在上面时把例句换到输入行下面，免得被挡住
  var flipped: Bool {
    guard let screen = panel.screen ?? NSScreen.main else { return false }
    return panel.frame.minY - screen.visibleFrame.minY < 150
  }
  func updateFlip() { web.evaluateJavaScript("window.kaiwa && kaiwa.flip(\(flipped))") }
  func windowDidMove(_ note: Notification) { updateFlip() }

  // 点到别的窗口就收起
  func windowDidResignKey(_ note: Notification) {
    if !menuOpen { hidePanel() }
  }

  // ---------- 输入法：出现时切到系统日语罗马字输入，收起时换回原来的 ----------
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
      if me.panel.isVisible && me.panel.isKeyWindow { me.hidePanel() } else { me.showPanel() }
      return noErr
    }, 1, &spec, Unmanaged.passUnretained(self).toOpaque(), nil)
    let status = RegisterEventHotKey(UInt32(kVK_ANSI_J), UInt32(controlKey | optionKey),
                                     EventHotKeyID(signature: 0x4B41_4957, id: 1), GetApplicationEventTarget(), 0, &hotKey)
    if status != noErr { NSLog("Kaiwa: 注册快捷键失败 \(status)") }
  }

  // ---------- 鼠标：拖例句那行移动窗口，右键出菜单 ----------
  func installMouseMonitor() {
    NSEvent.addLocalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown]) { [weak self] event in
      guard let self, event.window === self.panel else { return event }
      if event.type == .rightMouseDown {
        self.showMenu()
        return nil
      }
      let p = event.locationInWindow, size = self.panel.frame.size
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
    menu.addItem(withTitle: "不透明度", action: nil, keyEquivalent: "").submenu = alpha
    menu.addItem(withTitle: "字号", action: nil, keyEquivalent: "").submenu = size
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
  @objc func hideFromMenu() { hidePanel() }
  @objc func quit() { NSApp.terminate(nil) }

  // ---------- 网页发来的消息 ----------
  func userContentController(_ c: WKUserContentController, didReceive message: WKScriptMessage) {
    guard let body = message.body as? [String: Any], let type = body["type"] as? String else { return }
    switch type {
    case "hide": hidePanel()
    case "menu":
      groups = body["groups"] as? [[String: Any]] ?? []
      web.evaluateJavaScript("kaiwa.fontSize(\(fontSize))")
      updateFlip()
    case "state":
      currentTitle = body["title"] as? String ?? ""
      if let data = try? JSONSerialization.data(withJSONObject: body) {
        defaults.set(String(decoding: data, as: UTF8.self), forKey: "state")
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
