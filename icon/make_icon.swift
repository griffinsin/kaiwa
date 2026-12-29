// 画 Kaiwa 的图标：靛蓝底，一个对话气泡，里面是「あ」和输入光标。
// 用法：swift make_icon.swift 输出.png（1024×1024）。一般不直接运行，用 make_icon.sh
import AppKit

let out = CommandLine.arguments[1]
let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 1024, pixelsHigh: 1024, bitsPerSample: 8,
                           samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
                           bytesPerRow: 0, bitsPerPixel: 0)!
NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
let ctx = NSGraphicsContext.current!.cgContext
func rgb(_ hex: Int, _ a: CGFloat = 1) -> NSColor {
  NSColor(srgbRed: CGFloat(hex >> 16 & 255) / 255, green: CGFloat(hex >> 8 & 255) / 255, blue: CGFloat(hex & 255) / 255, alpha: a)
}

// 底：macOS 图标的标准尺寸，1024 画布里 824 见方的圆角方块，四周留给阴影
let base = NSBezierPath(roundedRect: NSRect(x: 100, y: 100, width: 824, height: 824), xRadius: 186, yRadius: 186)
ctx.saveGState()
ctx.setShadow(offset: CGSize(width: 0, height: -10), blur: 24, color: rgb(0x000000, 0.28).cgColor)
rgb(0x2c4163).setFill()
base.fill()
ctx.restoreGState()
NSGradient(starting: rgb(0x53749f), ending: rgb(0x2a3d5e))!.draw(in: base, angle: -90)

// 对话气泡：圆角矩形加左下角的小尾巴
let bubble = NSBezierPath(roundedRect: NSRect(x: 212, y: 352, width: 600, height: 420), xRadius: 120, yRadius: 120)
let tail = NSBezierPath()
tail.move(to: NSPoint(x: 300, y: 400))
tail.curve(to: NSPoint(x: 262, y: 236), controlPoint1: NSPoint(x: 306, y: 320), controlPoint2: NSPoint(x: 292, y: 270))
tail.curve(to: NSPoint(x: 470, y: 360), controlPoint1: NSPoint(x: 350, y: 262), controlPoint2: NSPoint(x: 420, y: 300))
tail.close()
bubble.append(tail)
ctx.saveGState()
ctx.setShadow(offset: CGSize(width: 0, height: -8), blur: 18, color: rgb(0x000000, 0.22).cgColor)
rgb(0xf7f5f0).setFill()
bubble.fill()
ctx.restoreGState()

// 「あ」和它后面的输入光标
let font = NSFont(name: "HiraginoSans-W6", size: 290) ?? NSFont.boldSystemFont(ofSize: 290)
let glyph = NSAttributedString(string: "あ", attributes: [.font: font, .foregroundColor: rgb(0x2a3d5e)])
let size = glyph.size()
let caretW: CGFloat = 26, gap: CGFloat = 34
let left = 512 - (size.width + gap + caretW) / 2
glyph.draw(at: NSPoint(x: left, y: 562 - size.height / 2))
rgb(0xe2583e).setFill()
NSBezierPath(roundedRect: NSRect(x: left + size.width + gap, y: 562 - 125, width: caretW, height: 250), xRadius: 13, yRadius: 13).fill()

try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: out))
