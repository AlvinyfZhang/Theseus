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
  const [hoverModel, setHoverModel] = useState<string | null>(null)
  const [pinnedModel, setPinnedModel] = useState<string | null>(null)
  const [hoverAxis, setHoverAxis] = useState<number | null>(null)
  const [pinnedAxis, setPinnedAxis] = useState<number | null>(null)
  const visible = reports.slice(0, 10)
  if (!visible.length) return null

  const axes = RADAR_AXES.map((ax) => {
    const primaryHasAny = visible.some((r) => r.metrics[ax.id]?.value != null)
    const activeId = primaryHasAny ? ax.id : ax.fallback
    const unit =
      activeId === 'citation_recall' ? '%' : activeId === 'refs' ? '份' : activeId === 'length' ? '字' : ax.unit
    const rawLabel =
      activeId === 'decode_tps'
        ? '解码速度'
        : activeId === 'ttft'
          ? '首 Token 延迟'
          : activeId === 'latency'
            ? '平均耗时'
            : activeId === 'tokens'
              ? 'Token 消耗'
              : activeId === 'length'
                ? '回答长度'
                : activeId === 'refs'
                  ? '平均引用'
                  : ax.label
    const vals = visible.map((r) => r.metrics[activeId]?.value ?? null)
    const finite = vals.filter((v): v is number => v != null && Number.isFinite(v))
    const max = finite.length ? Math.max(...finite) : 1
    const min = finite.length ? Math.min(...finite) : 0
    return { ...ax, activeId, rawLabel, unit, vals, min, max: max || 1, active: finite.length > 0 }
  })
  if (axes.filter((a) => a.active).length < 3) return null

  const activeModelId = hoverModel ?? pinnedModel
  const activeAxisIdx = hoverAxis ?? pinnedAxis ?? axes.findIndex((a) => a.active)
  const curAxis = axes[activeAxisIdx] ?? axes[0]
  const inspectReport = visible.find((r) => r.id === activeModelId) ?? visible[0]
  const inspectIdx = Math.max(0, visible.findIndex((r) => r.id === inspectReport.id))

  const cx = 165
  const cy = 148
  const radius = 102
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
  const tipModelIdx = hoverModel ? visible.findIndex((r) => r.id === hoverModel) : -1
  const tipPt =
    tipModelIdx >= 0 && hoverAxis != null
      ? (() => {
          const ax = axes[hoverAxis]
          const [vx, vy] = pt(hoverAxis, norm(ax, ax.vals[tipModelIdx]))
          const txt = fmtVal(ax.vals[tipModelIdx], ax.unit)
          return { x: Math.min(266, Math.max(64, vx)), y: vy > 52 ? vy - 18 : vy + 24, txt }
        })()
      : null

  return (
    <section className="card">
      <div className="card-head wrap">
        <h2 className="with-icon">
          <Compass />
          多维能力雷达图
        </h2>
        <small>
          外圈表示更优 · 悬停或点击顶点/轴名切换维度明细{reports.length > 10 ? ' · 显示前 10 组' : ''}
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
            const [lx, ly] = pt(i, 1.21)
            const onAxis = activeAxisIdx === i
            return (
              <g
                key={ax.id}
                className="radarAxis"
                onMouseEnter={() => setHoverAxis(i)}
                onMouseLeave={() => setHoverAxis(null)}
                onClick={() => setPinnedAxis((p) => (p === i ? null : i))}
              >
                <line
                  x1={cx}
                  y1={cy}
                  x2={x}
                  y2={y}
                  stroke={onAxis ? '#0e6b6b' : '#e8e5dd'}
                  strokeWidth={onAxis ? '1.5' : '1'}
                />
                <text
                  x={lx}
                  y={ly + 4}
                  textAnchor="middle"
                  fontSize="11"
                  fontWeight={onAxis ? '650' : '500'}
                  fill={onAxis ? '#0e6b6b' : '#52555d'}
                >
                  {ax.label}
                </text>
              </g>
            )
          })}
          {visible.map((r, ri) => {
            const color = paint(ri)
            const focused = !activeModelId || activeModelId === r.id
            const exact = activeModelId === r.id
            const coords = axes.map((ax, ai) => pt(ai, norm(ax, ax.vals[ri])))
            const pts = coords.map((c) => c.join(',')).join(' ')
            return (
              <g key={r.id}>
                <polygon
                  points={pts}
                  fill={color}
                  fillOpacity={exact ? 0.17 : focused ? 0.11 : 0.025}
                  stroke={color}
                  strokeWidth={exact ? 2.4 : 1.7}
                  strokeOpacity={focused ? 0.95 : 0.22}
                  style={{ cursor: 'pointer' }}
                  onMouseEnter={() => setHoverModel(r.id)}
                  onMouseLeave={() => setHoverModel(null)}
                  onClick={() => setPinnedModel((p) => (p === r.id ? null : r.id))}
                />
                {coords.map(([vx, vy], vi) => {
                  const ax = axes[vi]
                  const hot = (exact && activeAxisIdx === vi) || (hoverModel === r.id && hoverAxis === vi)
                  return (
                    <g
                      key={vi}
                      style={{ cursor: 'pointer' }}
                      onMouseEnter={() => {
                        setHoverModel(r.id)
                        setHoverAxis(vi)
                      }}
                      onMouseLeave={() => {
                        setHoverModel(null)
                        setHoverAxis(null)
                      }}
                      onClick={() => {
                        setPinnedModel(r.id)
                        setPinnedAxis(vi)
                      }}
                    >
                      <circle cx={vx} cy={vy} r="10" fill="transparent" />
                      <circle
                        cx={vx}
                        cy={vy}
                        r={hot ? 4.6 : activeAxisIdx === vi ? 3.3 : 2.3}
                        fill={hot ? color : '#fdfcfa'}
                        stroke={hot ? '#fdfcfa' : color}
                        strokeWidth={hot ? '1.8' : '1.6'}
                        opacity={focused ? 0.98 : 0.28}
                      >
                        <title>
                          {r.agent} · {ax.rawLabel}: {fmtVal(ax.vals[vi], ax.unit)}
                        </title>
                      </circle>
                    </g>
                  )
                })}
              </g>
            )
          })}
          {tipPt && (
            <g pointerEvents="none">
              <rect x={tipPt.x - 42} y={tipPt.y - 12} width="84" height="20" rx="5" fill="#141619" fillOpacity="0.92" />
              <text x={tipPt.x} y={tipPt.y + 1.5} textAnchor="middle" fontSize="10.5" fontWeight="600" fill="#fdfcfa">
                {tipPt.txt}
              </text>
            </g>
          )}
        </svg>
        <div className="radarPanel">
          <div className="radarAxisHead">
            <span>当前维度：{curAxis.rawLabel}</span>
            {pinnedAxis != null && (
              <button type="button" className="radarReset" onClick={() => setPinnedAxis(null)}>
                取消锁定
              </button>
            )}
          </div>
          <div className="radarLegend">
            {visible.map((r, ri) => {
              const isAct = activeModelId === r.id
              const isPin = pinnedModel === r.id
              return (
                <div
                  key={r.id}
                  className={'radarRow ' + (isAct ? 'active ' : '') + (isPin ? 'pinned' : '')}
                  onMouseEnter={() => setHoverModel(r.id)}
                  onMouseLeave={() => setHoverModel(null)}
                  onClick={() => setPinnedModel((p) => (p === r.id ? null : r.id))}
                >
                  <i style={{ background: paint(ri) }} />
                  <span title={r.agent}>{r.agent}</span>
                  <small>{fmtVal(curAxis.vals[ri], curAxis.unit)}</small>
                </div>
              )
            })}
          </div>
          <div className="radarDetail">
            <div className="radarDetailHead">
              <span>
                <i style={{ background: paint(inspectIdx) }} />
                {inspectReport.agent}
              </span>
              <a href={'#runs/' + inspectReport.id}>运行详情 ↗</a>
            </div>
            <div className="radarGrid">
              {axes.map((ax, ai) => (
                <button
                  key={ax.id}
                  type="button"
                  className={'radarCell ' + (activeAxisIdx === ai ? 'on' : '')}
                  onMouseEnter={() => setHoverAxis(ai)}
                  onMouseLeave={() => setHoverAxis(null)}
                  onClick={() => setPinnedAxis((p) => (p === ai ? null : ai))}
                >
                  <span>{ax.rawLabel}</span>
                  <b>{fmtVal(ax.vals[inspectIdx], ax.unit)}</b>
                </button>
              ))}
            </div>
          </div>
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
  const [pinned, setPinned] = useState<string | null>(null)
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
  const activeId = tip ?? pinned
  const activePt = pts.find((p) => p.id === activeId)
  const acx = activePt ? padX(activePt.x) : 0
  const acy = activePt ? padY(activePt.y) : 0
  const pillX = Math.min(286, Math.max(114, acx))
  const pillY = acy > 58 ? acy - 22 : acy + 24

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
          {activePt && (
            <g pointerEvents="none">
              <line x1={acx} y1={acy} x2={acx} y2={206} stroke={activePt.color} strokeOpacity="0.45" strokeDasharray="3 3" />
              <line x1={46} y1={acy} x2={acx} y2={acy} stroke={activePt.color} strokeOpacity="0.45" strokeDasharray="3 3" />
            </g>
          )}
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
            const isAct = activeId === p.id
            const dim = activeId != null && !isAct
            return (
              <g
                key={p.id}
                style={{ cursor: 'pointer' }}
                onMouseEnter={() => setTip(p.id)}
                onMouseLeave={() => setTip(null)}
                onClick={() => setPinned((cur) => (cur === p.id ? null : p.id))}
              >
                <circle cx={cx} cy={cy} r={14} fill="transparent" />
                {isAct && <circle cx={cx} cy={cy} r={11} fill={p.color} fillOpacity="0.16" />}
                <circle
                  cx={cx}
                  cy={cy}
                  r={isAct ? 7.5 : 5.8}
                  fill={p.color}
                  fillOpacity={dim ? 0.3 : 0.92}
                  stroke="#fdfcfa"
                  strokeWidth={isAct ? '2' : '1.5'}
                >
                  <title>
                    {p.agent} · {xOpts[xMetric]}: {fmtVal(p.x)} · {yOpts[yMetric]}: {fmtVal(p.y)}
                  </title>
                </circle>
              </g>
            )
          })}
          {activePt && (
            <g pointerEvents="none">
              <rect x={pillX - 66} y={pillY - 11} width="132" height="20" rx="5" fill="#141619" fillOpacity="0.93" />
              <text x={pillX} y={pillY + 2} textAnchor="middle" fontSize="9.5" fontWeight="600" fill="#fdfcfa">
                {fmtVal(activePt.x)} · {fmtVal(activePt.y, yMetric.includes('rate') || yMetric.includes('acc') || yMetric === 'recall' ? '%' : '')}
              </text>
            </g>
          )}
        </svg>
        <div className="paretoChips">
          {pts.slice(0, 8).map((p) => (
            <button
              key={p.id}
              type="button"
              className={'paretoChip ' + (activeId === p.id ? 'on' : '')}
              onMouseEnter={() => setTip(p.id)}
              onMouseLeave={() => setTip(null)}
              onClick={() => setPinned((cur) => (cur === p.id ? null : p.id))}
            >
              <i style={{ background: p.color }} />
              <span>{p.agent}</span>
            </button>
          ))}
        </div>
        <div className="paretoFoot">
          {activePt ? (
            <span className="paretoReadout">
              <i style={{ background: activePt.color }} />
              <b>{activePt.agent}</b> · {xOpts[xMetric]} {fmtVal(activePt.x)} · {yOpts[yMetric]}{' '}
              {fmtVal(activePt.y)}
              <a href={'#runs/' + activePt.id}>查看详情 ↗</a>
            </span>
          ) : (
            <small>左上角代表更高质量与更低延迟/消耗。悬停或点击圆点/图例锁定对比并跳转详情。</small>
          )}
        </div>
      </div>
    </section>
  )
}
