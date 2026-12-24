// 生成配对链接和二维码：node scripts/pair.mjs
import QRCode from 'qrcode'
import { writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { getConfig, DATA_DIR } from '../lib/config.mjs'

const c = getConfig()
let base = (c.server.publicUrl || '').trim().replace(/\/+$/, '')
if (!base) base = `http://127.0.0.1:${Number(c.server.port) || 8787}`
// 用 URL fragment（#t=）放配对码：浏览器不会把 # 后面的内容发给服务器/Caddy 日志。
const link = `${base}/#t=${encodeURIComponent(c.access.token)}`
const outPng = join(DATA_DIR, 'pairing.png')
const outTxt = join(DATA_DIR, 'pairing.txt')
if (!existsSync(DATA_DIR)) mkdirSync(DATA_DIR, { recursive: true })
await QRCode.toFile(outPng, link, { errorCorrectionLevel: 'M', margin: 2, width: 420, color: { dark: '#0b1220', light: '#f3efe4' } })
writeFileSync(outTxt, link + '\n', 'utf8')
console.log(link)
console.log('QR: ' + outPng)
console.log('TXT: ' + outTxt)
