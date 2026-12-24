// 生成 PWA 用的 192/512 PNG 图标（不用外部素材，自己画月牙 + 星点）。
import { PNG } from 'pngjs'
import { writeFileSync, mkdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const OUT = join(ROOT, 'public')
mkdirSync(OUT, { recursive: true })

function make(size) {
  const png = new PNG({ width: size, height: size })
  const c = (size - 1) / 2
  const R = size * 0.5
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (x - c) / R, dy = (y - c) / R
      const d = Math.sqrt(dx * dx + dy * dy)
      // 圆角矩形底色 + 径向渐变
      const edge = Math.max(Math.abs(dx), Math.abs(dy))
      let a = 1
      if (edge > 0.94) a = 0
      else if (edge > 0.88) a = Math.max(0, (0.94 - edge) / 0.06)
      const glow = Math.max(0, 1 - d * 0.9)
      let r = 7 + glow * 22, g = 11 + glow * 30, b = 21 + glow * 55
      // 外圈细环
      const ring = Math.abs(d - 0.80) < 0.008
      if (ring) { r = 90; g = 78; b = 48 }
      // 月牙：大圆减偏移小圆
      const moonOuter = d < 0.52
      const cut = Math.hypot((x - (c + size * 0.13)) / R, (y - (c - size * 0.07)) / R) < 0.45
      if (moonOuter && !cut) {
        const t = (dx + dy + 1) / 2
        r = 255 - t * 42; g = 243 - t * 60; b = 207 - t * 105
      }
      // 星点
      const stars = [[0.78, 0.26, 0.032], [0.86, 0.42, 0.020], [0.24, 0.73, 0.018]]
      for (const [sx, sy, sr] of stars) {
        if (Math.hypot(dx - (sx - 0.5) * 2, dy - (sy - 0.5) * 2) < sr) { r = 232; g = 201; b = 122 }
      }
      const i = (y * size + x) * 4
      png.data[i] = Math.max(0, Math.min(255, r))
      png.data[i + 1] = Math.max(0, Math.min(255, g))
      png.data[i + 2] = Math.max(0, Math.min(255, b))
      png.data[i + 3] = Math.round(a * 255)
    }
  }
  return PNG.sync.write(png)
}

for (const size of [192, 512]) {
  const out = join(OUT, `icon-${size}.png`)
  writeFileSync(out, make(size))
  console.log('wrote', out)
}
