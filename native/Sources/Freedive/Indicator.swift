import AppKit
import QuartzCore

import PresenceCore

@MainActor
final class Indicator {
    let canvas = CALayer()
    private let center = CGPoint(x: 22, y: 22)

    init() {
        canvas.frame = CGRect(x: 12, y: 6, width: 44, height: 44)
    }

    func clear() {
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        canvas.removeAllAnimations()
        for group in canvas.sublayers ?? [] {
            group.sublayers?.forEach { $0.removeAllAnimations() }
            group.removeAllAnimations()
            group.removeFromSuperlayer()
        }
        CATransaction.commit()
    }

    func show(_ phase: Phase, transition: Bool, reduced: Bool) {
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        defer { CATransaction.commit() }

        // Each phase has its own local clock and the same fixed origin.
        let group = CALayer()
        group.frame = canvas.bounds
        group.beginTime = canvas.convertTime(CACurrentMediaTime(), from: nil)
        if transition && !reduced {
            let fade = CATransition()
            fade.type = .fade
            fade.duration = 0.2
            fade.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
            canvas.add(fade, forKey: "phase")
        } else {
            canvas.removeAllAnimations()
        }
        canvas.sublayers = [group]
        switch phase {
        case .idle:
            let tint = NSColor(srgbRed: 0.62, green: 0.85, blue: 1, alpha: 1)
            let halo = glow(group, tint, diameter: 40)
            let core = circle(group, tint, diameter: reduced ? 15 : 18)
            if !reduced {
                breathe(core, "transform.scale", 2.0 / 3, 1, period: 2.8)
                breathe(halo, "transform.scale", 0.68, 1, period: 2.8)
                breathe(halo, "opacity", 0.45, 1, period: 2.8)
            }
        case .listen:
            for (index, height) in [9, 15, 21, 27, 34, 27, 21, 15, 9].enumerated() {
                let bar = CALayer()
                bar.bounds = CGRect(x: 0, y: 0, width: 3, height: height)
                bar.position = CGPoint(x: 6 + 4 * index, y: 22)
                bar.cornerRadius = 1.5
                bar.backgroundColor = NSColor.systemMint.cgColor
                group.addSublayer(bar)
                if !reduced {
                    breathe(bar, "bounds.size.height", 5, Double(height),
                            period: 1.12, offset: Double(index) * 0.105)
                }
            }
        case .observe:
            let tint = NSColor(srgbRed: 0.36, green: 0.68, blue: 1, alpha: 1)
            _ = circle(group, tint, diameter: 8)
            for index in 0..<2 {
                let ring = circle(group, .clear, diameter: reduced && index == 0 ? 22 : 40)
                ring.borderWidth = 1.5
                ring.borderColor = tint.cgColor
                ring.opacity = index == 0 ? 0.85 : 0.4
                if !reduced {
                    let expand = CABasicAnimation(keyPath: "transform.scale")
                    expand.fromValue = 0.2
                    expand.toValue = 1
                    let fade = CABasicAnimation(keyPath: "opacity")
                    fade.fromValue = 1
                    fade.toValue = 0
                    let wave = CAAnimationGroup()
                    expand.duration = 2
                    fade.duration = 2
                    wave.animations = [expand, fade]
                    wave.duration = 2
                    wave.timeOffset = Double(index)
                    wave.repeatCount = .infinity
                    ring.add(wave, forKey: "wave")
                }
            }
        case .collaborate:
            let colors: [NSColor] = [.systemBlue, .systemPurple, .systemPink]
            for (index, color) in colors.enumerated() {
                let cloud = glow(group, color, diameter: 26)
                let period = [3.1, 4.3, 3.7][index]
                let x = [15.0, 22, 29][index]
                let y = [19.0, 29, 19][index]
                cloud.position = CGPoint(x: x, y: y)
                if !reduced {
                    breathe(cloud, "position.x", x, 44 - x + (index == 1 ? 6 : 0), period: period)
                    breathe(cloud, "position.y", y, 44 - y, period: period * 1.24)
                    breathe(cloud, "transform.scale.x", 0.7, 1.12, period: period * 0.83)
                    breathe(cloud, "transform.scale.y", 1.12, 0.75, period: period)
                }
            }
        }
    }

    private func circle(_ group: CALayer, _ tint: NSColor, diameter: CGFloat) -> CALayer {
        let layer = CALayer()
        layer.bounds = CGRect(x: 0, y: 0, width: diameter, height: diameter)
        layer.position = center
        layer.cornerRadius = diameter / 2
        layer.backgroundColor = tint.cgColor
        group.addSublayer(layer)
        return layer
    }

    private func glow(_ group: CALayer, _ tint: NSColor, diameter: CGFloat) -> CALayer {
        let layer = CAGradientLayer()
        layer.bounds = CGRect(x: 0, y: 0, width: diameter, height: diameter)
        layer.position = center
        layer.type = .radial
        layer.startPoint = CGPoint(x: 0.5, y: 0.5)
        layer.endPoint = CGPoint(x: 1, y: 1)
        layer.colors = [tint.cgColor, tint.withAlphaComponent(0.65).cgColor,
                        tint.withAlphaComponent(0).cgColor]
        layer.locations = [0, 0.36, 1]
        group.addSublayer(layer)
        return layer
    }

    private func breathe(_ layer: CALayer, _ path: String, _ from: Double, _ to: Double,
                         period: Double, offset: Double = 0) {
        let animation = CABasicAnimation(keyPath: path)
        animation.fromValue = from
        animation.toValue = to
        animation.duration = period / 2
        animation.autoreverses = true
        animation.timeOffset = offset
        animation.repeatCount = .infinity
        animation.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
        layer.add(animation, forKey: path)
    }
}
