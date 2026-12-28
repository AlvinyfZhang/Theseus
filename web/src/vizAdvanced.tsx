import { useState } from 'react'
import { Compass, Crosshair } from 'lucide-react'
import { Picker } from './ui'

type Datum = { value: number | null; n: number }
type ReportLike = {
  id: string
  agent: string
  metrics: Record<string, Datum>
}

const fmtVal = (n: number | null | undefined, unit = '') => {
  if (n == null || !Number.isFinite(n)) return '—'
  const s = n.toLocaleString('zh-CN', { maximumFractionDigits: Math.abs(n) > 1 ? 2 : 5 })
  return unit === '%' ? s + '%' : unit ? s + ' ' + unit : s
}

const RADAR_AXES = [
  { id: 'accuracy', fallback: 'pass_rate', label: '准确率', dir: 1, unit: '%' },
  { id: 'recall', fallback: 'answer_recall', label: '召回率', dir: 1, unit: '%' },
  { id: 'decode_tps', fallback: 'tps', label: '回答速度', dir: 1, unit: 'tok/s' },
  { id: 'ttft', fallback: 'latency', label: '首 Token 快', dir: -1, unit: 'ms' },
  { id: 'tokens', fallback: 'length', label: 'Token 省', dir: -1, unit: 'tok' },
  { id: 'citation_recall', fallback: 'refs', label: '引用能力', dir: 1, unit: '' },
] as const

export function RadarCompare({
  reports,
  paint,
}: {
  reports: ReportLike[]
  paint: (i: number) => string
}) {
  const [hover, setHover] = useState<string | null>(null)
  const visible = reports.slice(0, 10)
  if (!visible.length) return null

  const axes = RADAR_AXES.map((ax) => {
    const primaryHasAny = visible.some((r) => r.metrics[ax.id]?.value != null)
    const activeId = primaryHasAny ? ax.id : ax.fallback
    const unit =
      activeId === 'citation_recall'
        ? '%'
        : activeId === 'refs'
          ? '份'
          : ax.unit
    const vals = visible.map((r) => r.metrics[activeId]?.value ?? null)
    const finite = vals.filter((v): v is number => v != null && Number.isFinite(v))
    const max = finite.length ? Math.max(...finite) : 1
    const min = finite.length ? Math.min(...finite) : 0
    return { ...ax, unit, vals, min, max: max || 1, active: finite.length > 0 }
  })
  if (axes.filter((a) => a.active).length < 3) return null

  const cx = 165
  const cy = 148
  const radius = 104
  const pt = (idx: number, ratio: number) => {
    const angle = (Math.PI * 2 * idx) / axes.length - Math.PI / 2
    return [cx + Math.cos(angle) * radius * ratio, cy + Math.sin(angle) * radius * ratio]
  }
  const norm = (ax: (typeof axes)[number], v: number | null) => {
    if (v == null || !Number.isFinite(v)) return 0.08
    if (ax.unit === '%') return Math.min(1, Math.max(0.08, v / 100))
    if (ax.dir === 1) return Math.min(1, Math.max(0.12, v / ax.max))
    if (v <= 0) return 1
    return Math.min(1, Math.max(0.12, (ax.min > 0 ? ax.min : 1) / v))
  }

  return (
    <section className="card">
      <div className="card-head wrap">
        <h2 className="with-icon">
          <Compass />
          多维能力雷达图
        </h2>
        <small>
          外圈表示更优（仅做视觉形状对照，不合成总分{reports.length > 10 ? ' · 显示前 10 组' : ''}）
        </small>
      </div>
      <div className="radarWrap">
        <svg viewBox="0 0 330 296" className="radarSvg" role="img" aria-label="多维能力雷达图">
          {[0.25, 0.5, 0.75, 1].map((ring) => (
            <polygon
              key={ring}
              fill="none"
              stroke="#e3e0d8"
              strokeWidth="1"
              strokeDasharray={ring < 1 ? '3 3' : undefined}
              points={axes.map((_, i) => pt(i, ring).join(',')).join(' ')}
            />
          ))}
          {axes.map((ax, i) => {
            const [x, y] = pt(i, 1)
            const [lx, ly] = pt(i, 1.2)
            return (
              <g key={ax.id}>
                <line x1={cx} y1={cy} x2={x} y2={y} stroke="#e8e5dd" strokeWidth="1" />
                <text x={lx} y={ly + 4} textAnchor="middle" fontSize="11" fontWeight="500" fill="#52555d">
                  {ax.label}
                </text>
              </g>
            )
          })}
          {visible.map((r, ri) => {
            const color = paint(ri)
            const focused = !hover || hover === r.id
            const coords = axes.map((ax, ai) => pt(ai, norm(ax, ax.vals[ri])))
            const pts = coords.map((c) => c.join(',')).join(' ')
            return (
              <g
                key={r.id}
                onMouseEnter={() => setHover(r.id)}
                onMouseLeave={() => setHover(null)}
              >
                <polygon
                  points={pts}
                  fill={color}
                  fillOpacity={focused ? 0.13 : 0.025}
                  stroke={color}
                  strokeWidth={hover === r.id ? 2.4 : 1.75}
                  strokeOpacity={focused ? 0.95 : 0.22}
                />
                {coords.map(([vx, vy], vi) => (
                  <circle
                    key={vi}
                    cx={vx}
                    cy={vy}
                    r={hover === r.id ? 3.2 : 2.3}
                    fill="#fdfcfa"
                    stroke={color}
                    strokeWidth="1.6"
                    opacity={focused ? 0.95 : 0.25}
                  />
                ))}
              </g>
            )
          })}
        </svg>
        <div className="radarLegend">
          {visible.map((r, ri) => (
            <div
              key={r.id}
              className={'radarRow ' + (hover === r.id ? 'active' : '')}
              onMouseEnter={() => setHover(r.id)}
              onMouseLeave={() => setHover(null)}
            >
              <i style={{ background: paint(ri) }} />
              <span title={r.agent}>{r.agent}</span>
              <small>{fmtVal(r.metrics.accuracy?.value ?? r.metrics.pass_rate?.value, '%')}</small>
            </div>
          ))}
        </div>
      </div>
    </section>
  )
}


export function ParetoChart({
  reports,
  paint,
}: {
  reports: ReportLike[]
  paint: (i: number) => string
}) {
  const [xMetric, setX] = useState('latency')
  const [yMetric, setY] = useState('accuracy')
  const [tip, setTip] = useState<string | null>(null)
  const xOpts: Record<string, string> = {
    latency: '平均回答耗时 (ms)',
    ttft: '首 Token 延迟 (ms)',
    tokens: '平均 Token 消耗',
    cost: '平均成本 (USD)',
  }
  const yOpts: Record<string, string> = {
    accuracy: '回答准确率 (%)',
    effective_accuracy: '回答综合准确率 (%)',
    pass_rate: '任务通过率 (%)',
    recall: '资料召回率 (%)',
    tps: '平均回答速度 (tok/s)',
  }
  const pts = reports
    .map((r, i) => ({
      id: r.id,
      agent: r.agent,
      color: paint(i),
      x: r.metrics[xMetric]?.value ?? null,
      y: r.metrics[yMetric]?.value ?? null,
    }))
    .filter(
      (p): p is { id: string; agent: string; color: string; x: number; y: number } =>
        p.x != null && p.y != null && Number.isFinite(p.x) && Number.isFinite(p.y),
    )
  if (!pts.length) return null

  const xMin = Math.min(...pts.map((p) => p.x))
  const xMax = Math.max(...pts.map((p) => p.x))
  const yMin = Math.min(...pts.map((p) => p.y), yMetric.includes('rate') || yMetric.includes('acc') ? 0 : Infinity)
  const yMax = Math.max(...pts.map((p) => p.y), yMetric.includes('rate') || yMetric.includes('acc') ? 100 : -Infinity)
  const xSpan = xMax - xMin || Math.max(1, Math.abs(xMax) * 0.2)
  const ySpan = yMax - yMin || Math.max(1, Math.abs(yMax) * 0.2)
  const padX = (x: number) => 46 + ((x - (xMin - xSpan * 0.08)) / (xSpan * 1.16)) * 310
  const padY = (y: number) => 206 - ((y - (yMin - ySpan * 0.08)) / (ySpan * 1.16)) * 176
  const activePt = pts.find((p) => p.id === tip)

  return (
    <section className="card">
      <div className="card-head wrap">
        <h2 className="with-icon">
          <Crosshair />
          质量与性价比散点图
        </h2>
        <div className="actions wrap">
          <Picker label="横轴" value={xMetric} set={setX} options={xOpts} />
          <Picker label="纵轴" value={yMetric} set={setY} options={yOpts} />
        </div>
      </div>
      <div className="paretoWrap">
        <svg viewBox="0 0 380 242" className="paretoSvg" role="img" aria-label="质量与性价比散点图">
          <rect x="46" y="30" width="155" height="88" fill="#0e6b6b" fillOpacity="0.038" />
          <text x="54" y="109" fontSize="9.5" fill="#0e6b6b" fillOpacity="0.72" fontWeight="500">
            ↖ 更优区
          </text>
          {[0, 0.25, 0.5, 0.75, 1].map((f) => {
            const y = 30 + f * 176
            return (
              <line
                key={f}
                x1="46"
                y1={y}
                x2="356"
                y2={y}
                stroke="#e8e5dd"
                strokeWidth="1"
                strokeDasharray={f < 1 ? '3 3' : undefined}
              />
            )
          })}
          <line x1="46" y1="206" x2="356" y2="206" stroke="#d0ccc2" />
          <line x1="46" y1="30" x2="46" y2="206" stroke="#d0ccc2" />
          <text x="46" y="228" fontSize="10" fill="#73767e">
            {fmtVal(xMin)}
          </text>
          <text x="356" y="228" textAnchor="end" fontSize="10" fill="#73767e">
            {fmtVal(xMax)}
          </text>
          <text x="40" y="34" textAnchor="end" fontSize="10" fill="#73767e">
            {fmtVal(yMax)}
          </text>
          <text x="40" y="209" textAnchor="end" fontSize="10" fill="#73767e">
            {fmtVal(yMin)}
          </text>
          {pts.map((p) => {
            const cx = padX(p.x)
            const cy = padY(p.y)
            return (
              <a key={p.id} href={'#runs/' + p.id}>
                <circle
                  cx={cx}
                  cy={cy}
                  r={tip === p.id ? 8 : 6}
                  fill={p.color}
                  fillOpacity="0.88"
                  stroke="#fff"
                  strokeWidth="1.5"
                  onMouseEnter={() => setTip(p.id)}
                  onMouseLeave={() => setTip(null)}
                >
                  <title>
                    {p.agent} · {xOpts[xMetric]}: {fmtVal(p.x)} · {yOpts[yMetric]}: {fmtVal(p.y)}
                  </title>
                </circle>
              </a>
            )
          })}
        </svg>
        <div className="paretoFoot">
          {activePt ? (
            <span>
              <i style={{ background: activePt.color }} />
              <b>{activePt.agent}</b> · {xOpts[xMetric]} {fmtVal(activePt.x)} · {yOpts[yMetric]}{' '}
              {fmtVal(activePt.y)}
            </span>
          ) : (
            <small>左上角代表更高质量与更低延迟/消耗。悬停查看详情，点击数据点跳转原记录。</small>
          )}
        </div>
      </div>
    </section>
  )
}
