// 兰勃特等角圆锥投影（中国常用图幅），把经纬度投影到统一的「地图单位」坐标里。
const R = Math.PI / 180
const PHI1 = 25 * R
const PHI2 = 47 * R
const PHI0 = 36 * R
const LAM0 = 105 * R
const N =
  Math.log(Math.cos(PHI1) / Math.cos(PHI2)) /
  Math.log(Math.tan(Math.PI / 4 + PHI2 / 2) / Math.tan(Math.PI / 4 + PHI1 / 2))
const F = (Math.cos(PHI1) * Math.pow(Math.tan(Math.PI / 4 + PHI1 / 2), N)) / N
const RHO0 = F / Math.pow(Math.tan(Math.PI / 4 + PHI0 / 2), N)

function conic(lon, lat) {
  const rho = F / Math.pow(Math.tan(Math.PI / 4 + (lat * R) / 2), N)
  const theta = N * (lon * R - LAM0)
  return [rho * Math.sin(theta), RHO0 - rho * Math.cos(theta)]
}

const REF = conic(73, 35)
const K = 1000 / (conic(136, 35)[0] - REF[0])

export function project(lon, lat) {
  const [x, y] = conic(lon, lat)
  return [(x - REF[0]) * K, -y * K]
}

function ringArea(ring) {
  let a = 0
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    a += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1]
  }
  return a / 2
}

function ringCentroid(ring) {
  let a = 0
  let cx = 0
  let cy = 0
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const cross = ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1]
    a += cross
    cx += (ring[j][0] + ring[i][0]) * cross
    cy += (ring[j][1] + ring[i][1]) * cross
  }
  a /= 2
  if (!a) return [ring[0][0], ring[0][1]]
  return [cx / (6 * a), cy / (6 * a)]
}

// 质心常常落在凹形边界之外（如环抱北京的河北），改用扫描线找最宽的内部区间，
// 既得到稳定的标签锚点，也能量出这块地方能容纳多大的字。
function scanSpans(rings, y) {
  const xs = []
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i]
      const [xj, yj] = ring[j]
      if (yi > y !== yj > y) xs.push(((xj - xi) * (y - yi)) / (yj - yi) + xi)
    }
  }
  xs.sort((a, b) => a - b)
  const spans = []
  for (let i = 0; i + 1 < xs.length; i += 2) spans.push([xs[i], xs[i + 1]])
  return spans
}

function scanSpansV(rings, x) {
  const ys = []
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i]
      const [xj, yj] = ring[j]
      if (xi > x !== xj > x) ys.push(((yj - yi) * (x - xi)) / (xj - xi) + yi)
    }
  }
  ys.sort((a, b) => a - b)
  const spans = []
  for (let i = 0; i + 1 < ys.length; i += 2) spans.push([ys[i], ys[i + 1]])
  return spans
}

function labelAnchor(rings, bbox) {
  const cx = (bbox.minX + bbox.maxX) / 2
  const cy = (bbox.minY + bbox.maxY) / 2
  const halfW = Math.max(1, (bbox.maxX - bbox.minX) / 2)
  const halfH = Math.max(1, (bbox.maxY - bbox.minY) / 2)
  let best = null
  const steps = 36
  for (let i = 1; i < steps; i++) {
    const y = bbox.minY + ((bbox.maxY - bbox.minY) * i) / steps
    for (const [x1, x2] of scanSpans(rings, y)) {
      const w = x2 - x1
      if (w < 1) continue
      const mid = (x1 + x2) / 2
      const vSpan = scanSpansV(rings, mid).find((s) => s[0] <= y && y <= s[1])
      const h = vSpan ? vSpan[1] - vSpan[0] : 0
      // 取横竖两个方向较窄的一个，确保字不会溢出边界；超过 70 的部分不再加分
      const fit = Math.min(w, h, 70)
      const dx = Math.abs(mid - cx) / halfW
      const dy = Math.abs(y - cy) / halfH
      const dist = Math.sqrt(dx * dx + dy * dy) / Math.SQRT2
      const score = fit * (1 - 0.3 * dist)
      if (!best || score > best.score) best = { score, x: mid, y, span: fit }
    }
  }
  if (best) return { point: [best.x, best.y], span: best.span }

  let largest = rings[0]
  let maxA = Math.abs(ringArea(largest))
  for (const ring of rings) {
    const a = Math.abs(ringArea(ring))
    if (a > maxA) {
      maxA = a
      largest = ring
    }
  }
  return { point: ringCentroid(largest), span: 0 }
}

function pathOf(rings) {
  let d = ''
  for (const ring of rings) {
    d += `M${ring[0][0].toFixed(1)},${ring[0][1].toFixed(1)}`
    for (let i = 1; i < ring.length; i++) d += `L${ring[i][0].toFixed(1)},${ring[i][1].toFixed(1)}`
    d += 'Z'
  }
  return d
}

export function prepareGeo(geojson, { skip = [] } = {}) {
  const features = []
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity

  for (const f of geojson.features) {
    const adcode = String(f.properties?.adcode ?? '')
    const name = f.properties?.name ?? ''
    if (skip.includes(adcode) || !f.geometry) continue

    const polys =
      f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates
    const rings = []
    for (const poly of polys) {
      for (const ring of poly) {
        if (ring.length < 4) continue
        const pts = ring.map(([lon, lat]) => project(lon, lat))
        rings.push(pts)
      }
    }
    if (!rings.length) continue

    const bbox = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity }
    let area = 0
    for (const ring of rings) {
      const a = Math.abs(ringArea(ring))
      area = Math.max(area, a)
      for (const [x, y] of ring) {
        if (x < bbox.minX) bbox.minX = x
        if (y < bbox.minY) bbox.minY = y
        if (x > bbox.maxX) bbox.maxX = x
        if (y > bbox.maxY) bbox.maxY = y
      }
    }

    const anchor = labelAnchor(rings, bbox)

    features.push({
      adcode,
      name,
      path: pathOf(rings),
      bbox,
      area,
      anchor: anchor.point,
      span: anchor.span,
    })
    if (bbox.minX < minX) minX = bbox.minX
    if (bbox.minY < minY) minY = bbox.minY
    if (bbox.maxX > maxX) maxX = bbox.maxX
    if (bbox.maxY > maxY) maxY = bbox.maxY
  }

  return { features, bbox: { minX, minY, maxX, maxY } }
}

// 按屏幕像素留出顶栏、侧栏、HUD 的空间，避免地图内容被面板压住
export function fitArea(b, W, H, insets = {}, pad = 0.03) {
  const left = insets.left || 0
  const right = insets.right || 0
  const top = insets.top || 0
  const bottom = insets.bottom || 0
  const aw = Math.max(60, W - left - right)
  const ah = Math.max(60, H - top - bottom)
  const bw = Math.max(1, b.maxX - b.minX)
  const bh = Math.max(1, b.maxY - b.minY)
  const s = Math.min(aw / bw, ah / bh) * (1 - pad)
  const cx = left + aw / 2
  const cy = top + ah / 2
  const bx = (b.minX + b.maxX) / 2
  const by = (b.minY + b.maxY) / 2
  return { x: bx - cx / s, y: by - cy / s, w: W / s, h: H / s }
}