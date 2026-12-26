/* Local renderer for normalized boxes, using real browser text shaping and layout. */
const { chromium } = require('playwright-core')
const fs = require('node:fs')
async function render() {
  const input = JSON.parse(fs.readFileSync(0, 'utf8'))
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, offline: true })
    await page.route('**/*', (r) => r.abort())
    await page.setContent(`<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
    <style>*{box-sizing:border-box;}body{margin:0;width:1280px;height:720px;overflow:hidden;font-family:Arial,"PingFang SC",sans-serif}
    .box{position:absolute;overflow:hidden;white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.15} img{object-fit:contain}</style>`)
    const report = await page.evaluate(async ({ boxes, background, keywords }) => {
      document.body.style.backgroundColor = background
      const rects = [],
        nodes = []
      for (const b of boxes) {
        const item = document.createElement(b.image ? 'img' : 'div')
        item.className = 'box'
        Object.assign(item.style, {
          left: b.x + 'px',
          top: b.y + 'px',
          width: b.w + 'px',
          height: b.h + 'px',
          fontSize: b.size + 'px',
          fontWeight: b.bold ? 'bold' : 'normal',
          backgroundColor: b.fill,
          color: b.color,
        })
        if (b.image) item.src = b.image
        else item.textContent = b.text
        document.body.append(item)
        nodes.push(item)
      }
      await Promise.all(Array.from(document.images, (img) => img.decode().catch(() => null)))
      await document.fonts.ready
      const overflow = [],
        overlaps = [],
        outside = [],
        small = [],
        images = []
      for (let i = 0; i < nodes.length; i++) {
        const item = nodes[i],
          r = item.getBoundingClientRect(),
          b = boxes[i]
        if (r.left < -0.01 || r.top < -0.01 || r.right > 1280.01 || r.bottom > 720.01)
          outside.push(i + 1)
        if (b.image && !item.naturalWidth) images.push(i + 1)
        if (b.text) {
          if (item.scrollWidth > item.clientWidth + 1 || item.scrollHeight > item.clientHeight + 1)
            overflow.push(i + 1)
          if (b.size < 16) small.push(i + 1)
          for (const { rect, idx } of rects) {
            const area =
              Math.max(0, Math.min(r.right, rect.right) - Math.max(r.left, rect.left)) *
              Math.max(0, Math.min(r.bottom, rect.bottom) - Math.max(r.top, rect.top))
            if (area > 32 && overlaps.length < 100) overlaps.push([idx, i + 1])
          }
          rects.push({ rect: r, idx: i + 1 })
        }
      }
      const text = boxes.map((b) => b.text).join('\n')
      const titles = boxes.filter((b) => b.role === 'title' && b.text),
        body = boxes.filter((b) => b.role !== 'title' && b.text)
      const hierarchy =
        titles.length === 1 && body.length > 0 && titles[0].size > Math.max(...body.map((b) => b.size))
      return {
        overflow,
        overlaps,
        outside,
        small,
        images,
        hierarchy,
        missing: keywords.filter((k) => !text.includes(k)),
        elements: boxes.length,
      }
    }, input)
    const png = await page.screenshot({ type: 'png', animations: 'disabled' })
    process.stdout.write(JSON.stringify({ ...report, png: png.toString('base64') }))
  } finally {
    await browser.close()
  }
}
render().catch(() => {
  console.error('Browser rendering error')
  process.exit(1)
})
