// 把 build/icon.svg 渲染为 1024×1024 的 PNG（electron-builder 会自动转 icns / ico）
const fs = require('node:fs')
const path = require('node:path')
const { Resvg } = require('@resvg/resvg-js')

const svg = fs.readFileSync(path.join(__dirname, '../build/icon.svg'))
const png = new Resvg(svg, { fitTo: { mode: 'width', value: 1024 } }).render().asPng()
fs.writeFileSync(path.join(__dirname, '../build/icon.png'), png)
console.log('icon.png', png.length, 'bytes')
