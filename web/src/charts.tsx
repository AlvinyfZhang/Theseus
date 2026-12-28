import { useState, useEffect } from 'react'
import { Activity, BarChart3, Rows3, ScatterChart, CircleStop } from 'lucide-react'
import { active, Run, api, dur, labels, pc, message } from './types'
import { Button, Picker, Badge, Empty, Warning } from './ui'
import { ParetoChart, RadarCompare } from './vizAdvanced'
import './charts.css'

export const paint = (i: number) =>
  ['#14213D', '#0E6B6B', '#C2593F', '#B88635', '#2B5B84', '#2F6F4E', '#8B3A62', '#5C6470'][i] ||
  'hsl(' + Math.round((i * 137.507) % 360) + ' 42% 38%)'
const fmt = (n: number) =>
  n.toLocaleString('zh-CN', { maximumFractionDigits: Math.abs(n) > 1 ? 2 : 7 })
const modeName = (r: Run) =>
  r.mode === 'direct'
    ? r.raw
      ? 'Raw 原始补全'
      : '基座直测'
    : r.mode === 'fixed'
      ? '固定 Agent'
      : 'Agent 评测'
type D = { id: string; label: string; unit: string; direction?: number }
type R = {
  id: string
  agent: string
  planned: number
  metrics: Record<string, { value: number | null; n: number }>
  rows: {
    id: string
    task: string
    values: Record<string, number | null>
    meta: { source: string; finish?: string }
  }[]
}
const phaseNames: Record<string, string> = { request: '等待首段', stream: '生成中', verify: '已返回' }
export function ProcessChart({ runs, refresh }: { runs: Run[]; refresh: () => void }) {
  const [now, update] = useState(Date.now() / 1000)
  const [busy, setBusy] = useState(false)
  const [err, fail] = useState('')
  const [hoverRun, setHoverRun] = useState<string | null>(null)
  const live = runs.filter(active)
  const start = runs.length ? Math.min(...runs.map((r) => r.created)) : 0
  const end = runs.length ? Math.max(...runs.map((r) => r.ended || now)) : 1
  const absSpan = Math.max(1, end - start)
  const [relative, setRelative] = useState(() => !live.length && absSpan > 900)
  useEffect(() => {
    if (!live.length) return
    const t = setInterval(() => update(Date.now() / 1000), 500)
    return () => clearInterval(t)
  }, [live.length])
  if (!runs.length) return null
  const relSpan = Math.max(
    1,
    ...runs.map((r) => Math.max(0.1, (r.ended ?? now) - (r.started ?? r.created))),
  )
  const span = relative ? relSpan : absSpan
  const count = runs.reduce((n, r) => n + r.count, 0)
  const total = runs.reduce((n, r) => n + r.total, 0)
  const passed = runs.reduce((n, r) => n + r.counts.pass, 0)
  const bad = runs.reduce((n, r) => n + r.counts.fail, 0)
  const errors = Math.max(0, count - passed - bad)
  const running = live.filter((r) => r.status === 'running').length
  const queued = live.filter((r) => r.status === 'queued').length
  const width = (n: number) => (total > 0 ? Math.min(100, (100 * n) / total) : 0) + '%'
  async function stop() {
    setBusy(true)
    try {
      await Promise.all(live.map((r) => api('runs/' + r.id + '/stop', {})))
      refresh()
    } catch (e) {
      fail(message(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="card ticks">
      <div className="card-head wrap">
        <h2 className="with-icon">
          <Activity />
          {live.length ? '实时执行' : '执行时间线'}
        </h2>
        <div className="actions wrap">
          {runs.length > 1 && (
            <div className="tabs">
              <button className={!relative ? 'chosen' : ''} onClick={() => setRelative(false)}>
                绝对时间轴
              </button>
              <button className={relative ? 'chosen' : ''} onClick={() => setRelative(true)}>
                对齐耗时
              </button>
            </div>
          )}
          {live.length > 0 && (
            <>
              <span className="progressNow">
                {running} 执行　{queued} 排队
              </span>
              <Button disabled={busy} onClick={stop} kind="danger">
                <CircleStop />
                停止所选运行
              </Button>
            </>
          )}
          <small>
            {runs.length} 组 · {count} / {total} 次试验 · {relative ? '最长耗时' : '总跨度'}{' '}
            {dur(span)}
          </small>
        </div>
      </div>
      <Warning error={err} />
      <div className="timelineBody">
        <div className="totalTrack">
          {[passed, bad, errors].map((n, i) => (
            <span
              key={i}
              style={{ width: width(n), background: ['#0E6B6B', '#C98A2E', '#C24641'][i] }}
            />
          ))}
        </div>
        <div className="chartLegend">
          {['通过 ' + passed, '未通过 ' + bad, '异常 ' + errors, '未完成 ' + Math.max(0, total - count)].map(
            (v, i) => (
              <small key={v}>
                <i style={{ background: ['#0E6B6B', '#C98A2E', '#C24641', '#dedbd2'][i] }} />
                {v}
              </small>
            ),
          )}
          <b>{total > 0 ? pc(count / total) : '—'} 完成</b>
        </div>
        <div className="timeLine ruler stickyRuler">
          <span>{relative ? '按启动对齐' : '灰色为队列等待'}</span>
          <div>
            {[0, 0.25, 0.5, 0.75, 1].map((frac) => (
              <small key={frac}>{dur(frac * span)}</small>
            ))}
          </div>
        </div>
        <div className="chartScroll">
          <div className="timeRows">
            {runs.map((r, i) => {
              const ended = r.ended ?? now
              const from = r.started ?? ended
              const runDur = Math.max(0, ended - from)
              const note = r.live
                ?.map(
                  (s) =>
                    (phaseNames[s.phase] || s.phase) +
                    ' ' +
                    (s.characters ? s.characters + ' 字' : '') +
                    (s.first != null ? ' · 首段 ' + fmt(s.first) + ' ms' : ''),
                )
                .join(' / ')
              const waitDur = Math.max(0, from - r.created)
              return (
                <div
                  className={'timeLine ' + (hoverRun === r.id ? 'hot' : '')}
                  key={r.id}
                  onMouseEnter={() => setHoverRun(r.id)}
                  onMouseLeave={() => setHoverRun(null)}
                >
                  <a href={'#runs/' + r.id} title={r.name}>
                    <i style={{ background: paint(i) }} />
                    {r.agent_label || r.name}
                  </a>
                  <a
                    href={'#runs/' + r.id}
                    className="range"
                    title={'等待 ' + dur(waitDur) + ' · 运行 ' + dur(runDur) + ' · 点击查看详情'}
                  >
                    {!relative && (
                      <span
                        style={{
                          left: (100 * (r.created - start)) / span + '%',
                          width: Math.max(0, (100 * waitDur) / span) + '%',
                        }}
                      />
                    )}
                    {r.started && (
                      <span
                        className={active(r) ? 'moving' : ''}
                        style={{
                          backgroundColor: paint(i),
                          left: relative ? '0%' : (100 * (from - start)) / span + '%',
                          width: Math.max(0.5, (100 * runDur) / span) + '%',
                        }}
                      />
                    )}
                  </a>
                  <small>
                    {r.count}/{r.total} · {dur(runDur)}
                  </small>
                  <Badge status={r.status} />
                  {active(r) && (
                    <small className="liveDetail">
                      {note || (r.status === 'running' ? '已派发，等待返回数据' : labels[r.status])}
                    </small>
                  )}
                </div>
              )
            })}
          </div>
        </div>
        {(() => {
          const hr = runs.find((x) => x.id === hoverRun)
          if (!hr) return null
          const hEnd = hr.ended ?? now
          const hFrom = hr.started ?? hEnd
          return (
            <div className="vizReadout">
              <span>
                <b>{hr.agent_label || hr.name}</b> · 队列等待 {dur(Math.max(0, hFrom - hr.created))} ·
                执行 {dur(Math.max(0, hEnd - hFrom))} · 通过 {hr.counts.pass} / 未通过 {hr.counts.fail}{' '}
                / 异常 {hr.counts.error}
              </span>
              <a href={'#runs/' + hr.id}>查看运行详情 ↗</a>
            </div>
          )
        })()}
      </div>
    </section>
  )
}

function Distribution({
  reports,
  defs,
  lookup,
}: {
  reports: R[]
  defs: D[]
  lookup: Map<string, string>
}) {
  const [selected, pick] = useState('latency')
  const [hoverDot, setHoverDot] = useState<{
    runId: string
    agent: string
    color: string
    task: string
    v: number
    mean: number | null
  } | null>(null)
  const [pinDot, setPinDot] = useState<typeof hoverDot>(null)
  const choices = defs.filter((d) => reports.some((r) => r.rows.some((t) => t.values[d.id] != null)))
  const current = choices.find((d) => d.id === selected) || choices[0]
  if (!current) return <Empty>等待第一个有效试验</Empty>
  const data = reports.map((r) =>
    r.rows
      .map((t) => ({ task: t.task, v: t.values[current.id] }))
      .filter((t): t is { task: string; v: number } => t.v != null && Number.isFinite(t.v)),
  )
  const flat = data.flatMap((a) => a.map((x) => x.v))
  const rawMin = flat.length ? Math.min(...flat) : 0
  const rawMax = flat.length ? Math.max(...flat) : 1
  const xMin = current.unit === '%' ? 0 : rawMin === rawMax ? Math.max(0, rawMin * 0.9) : rawMin
  const xMax = current.unit === '%' ? 100 : rawMax === xMin ? xMin + 1 : rawMax
  const pos = (n: number) => 2 + (96 * (n - xMin)) / Math.max(1e-9, xMax - xMin) + '%'
  const activeDot = hoverDot ?? pinDot
  return (
    <section className="card">
      <div className="card-head wrap">
        <h2 className="with-icon">
          <ScatterChart />
          逐次数据分布
        </h2>
        <Picker
          label="分布指标"
          options={Object.fromEntries(choices.map((d) => [d.id, d.label]))}
          value={current.id}
          set={(v) => {
            pick(v)
            setPinDot(null)
          }}
        />
      </div>
      <div className="vizRow stickyAxis">
        <small>{current.unit || '数值'}</small>
        <div className="between">
          <small>{fmt(xMin)}</small>
          <small>{fmt(xMax)}</small>
        </div>
        <small>平均</small>
      </div>
      <div className="vizList">
        {reports.map((r, i) => {
          const pts = data[i]
          const step = pts.length > 60 ? Math.ceil(pts.length / 60) : 1
          const shown = step > 1 ? pts.filter((_, idx) => idx % step === 0) : pts
          const mean = r.metrics[current.id]?.value ?? null
          return (
            <div key={r.id} className="vizRow">
              <a className="vizAgentLink" href={'#runs/' + r.id} title={r.agent}>
                {r.agent}
              </a>
              <div className="stripDots">
                {mean != null && (
                  <span className="stripMean" style={{ left: pos(mean) }} title={'均值 ' + fmt(mean)} />
                )}
                {shown.map((p, k) => {
                  const isAct = activeDot?.runId === r.id && activeDot?.task === p.task && activeDot?.v === p.v
                  const dotInfo = { runId: r.id, agent: r.agent, color: paint(i), task: p.task, v: p.v, mean }
                  return (
                    <button
                      type="button"
                      key={k}
                      className={'stripDot ' + (isAct ? 'on' : '')}
                      aria-label={r.agent + ' ' + (lookup.get(p.task) || p.task) + ' ' + fmt(p.v)}
                      title={(lookup.get(p.task) || p.task) + ' · ' + fmt(p.v) + ' ' + current.unit}
                      style={{ left: pos(p.v), background: paint(i), top: 7 + (k % 3) * 4 }}
                      onMouseEnter={() => setHoverDot(dotInfo)}
                      onMouseLeave={() => setHoverDot(null)}
                      onClick={() =>
                        setPinDot((cur) => (cur?.runId === r.id && cur?.task === p.task && cur?.v === p.v ? null : dotInfo))
                      }
                    />
                  )
                })}
              </div>
              <b>{mean != null ? fmt(mean) : '—'}</b>
            </div>
          )
        })}
        <div className="vizReadout">
          {activeDot ? (
            <>
              <span>
                <i style={{ background: activeDot.color }} />
                <b>{activeDot.agent}</b> · {lookup.get(activeDot.task) || activeDot.task} ·{' '}
                <strong>
                  {fmt(activeDot.v)} {current.unit}
                </strong>
                {activeDot.mean != null && activeDot.mean !== 0 && (
                  <small>
                    （较均值 {activeDot.v >= activeDot.mean ? '+' : ''}
                    {(((activeDot.v - activeDot.mean) / Math.abs(activeDot.mean)) * 100).toFixed(1)}%）
                  </small>
                )}
              </span>
              <a href={'#runs/' + activeDot.runId}>详情 ↗</a>
            </>
          ) : (
            <small>悬停或点击任意散点查看单次试验任务、精确数值及均值偏差；竖线表示均值。</small>
          )}
        </div>
      </div>
    </section>
  )
}
function Breakdown({ reports }: { reports: R[] }) {
  const [kind, set] = useState('time')
  const [hoverIdx, setHoverIdx] = useState<number | null>(null)
  const [pinIdx, setPinIdx] = useState<number | null>(null)
  const [hoverSeg, setHoverSeg] = useState<0 | 1 | null>(null)
  const fields = kind === 'time' ? ['ttft', 'latency'] : ['input', 'output']
  const segLabels = kind === 'time' ? ['首段等待', '返回余下内容'] : ['输入', '输出']
  const unitLabel = kind === 'time' ? 'ms' : 'token'
  const values = reports.map((r) => {
    const a = r.metrics[fields[0]]?.value ?? null
    const b = r.metrics[fields[1]]?.value ?? null
    if (kind === 'time') {
      if (a != null && b != null) return [a, Math.max(0, b - a), b]
      return [null, null, b]
    }
    const tot = r.metrics.tokens?.value ?? null
    return [a, b, a != null && b != null ? a + b : tot]
  })
  const max = Math.max(1e-7, ...values.map((v) => v[2] || 0))
  const actIdx = hoverIdx ?? pinIdx
  const actRow = actIdx != null ? reports[actIdx] : null
  const actVal = actIdx != null ? values[actIdx] : null
  return (
    <section className="card">
      <div className="card-head wrap">
        <h2 className="with-icon">
          <BarChart3 />
          消耗构成
        </h2>
        <div className="tabs">
          {['time', 'tokens'].map((v, i) => (
            <button
              key={v}
              onClick={() => {
                set(v)
                setPinIdx(null)
              }}
              className={kind === v ? 'chosen' : ''}
            >
              {['响应时间', 'Tokens'][i]}
            </button>
          ))}
        </div>
      </div>
      <div className="vizList">
        {values.map(([a, b, n], i) => {
          const isAct = actIdx === i
          return (
            <div
              className={'vizRow interactiveRow ' + (isAct ? 'hot' : '')}
              key={reports[i].id}
              onMouseEnter={() => setHoverIdx(i)}
              onMouseLeave={() => {
                setHoverIdx(null)
                setHoverSeg(null)
              }}
              onClick={() => setPinIdx((cur) => (cur === i ? null : i))}
            >
              <a
                className="vizAgentLink"
                href={'#runs/' + reports[i].id}
                onClick={(e) => e.stopPropagation()}
                title={reports[i].agent}
              >
                {reports[i].agent}
              </a>
              <div className="sumbar" title={a == null ? '仅有合计' : fmt(a) + ' + ' + fmt(b || 0)}>
                {a == null ? (
                  <i style={{ width: ((n || 0) * 100) / max + '%', background: '#9498a3' }} />
                ) : (
                  <>
                    <i
                      className={hoverSeg === 1 ? 'dim' : ''}
                      style={{ width: (a * 100) / max + '%' }}
                      onMouseEnter={() => setHoverSeg(0)}
                    />
                    <i
                      className={hoverSeg === 0 ? 'dim' : ''}
                      style={{ width: ((b || 0) * 100) / max + '%' }}
                      onMouseEnter={() => setHoverSeg(1)}
                    />
                  </>
                )}
              </div>
              <b>{n == null ? '—' : fmt(n)}</b>
            </div>
          )
        })}
        <div className="chartLegend">
          {segLabels.map((lbl, si) => (
            <button
              type="button"
              key={lbl}
              className={'legendBtn ' + (hoverSeg === si ? 'on' : '')}
              onMouseEnter={() => setHoverSeg(si as 0 | 1)}
              onMouseLeave={() => setHoverSeg(null)}
            >
              <i style={{ background: si ? '#0E6B6B' : '#14213D' }} />
              {lbl}
            </button>
          ))}
          <small>平均 · {kind === 'time' ? '毫秒' : 'token'}</small>
        </div>
        <div className="vizReadout">
          {actRow && actVal ? (
            <>
              <span>
                <b>{actRow.agent}</b>
                {actVal[0] != null && actVal[2] ? (
                  <>
                    {' · '}
                    {segLabels[0]} <strong>{fmt(actVal[0])}</strong> {unitLabel} (
                    {((actVal[0] / actVal[2]) * 100).toFixed(1)}%) · {segLabels[1]}{' '}
                    <strong>{fmt(actVal[1] || 0)}</strong> {unitLabel} (
                    {(((actVal[1] || 0) / actVal[2]) * 100).toFixed(1)}%)
                  </>
                ) : (
                  <>
                    {' · 合计 '}
                    <strong>{actVal[2] != null ? fmt(actVal[2]) : '—'}</strong> {unitLabel}（仅提供总量）
                  </>
                )}
              </span>
              <a href={'#runs/' + actRow.id}>详情 ↗</a>
            </>
          ) : (
            <small>悬停或点击任意行/图例查看两段拆分占比与精确数值。</small>
          )}
        </div>
      </div>
    </section>
  )
}
export function VisualResults({
  data,
  runs,
}: {
  data: { reports: R[]; definitions: D[] }
  runs: Run[]
}) {
  const [view, set] = useState('pass_rate')
  const [hoverCell, setHoverCell] = useState<{ task: string; col: number } | null>(null)
  const [sortCol, setSortCol] = useState<{ idx: number; dir: 1 | -1 } | null>(null)
  const { reports, definitions } = data
  const rawTasks = [...new Set(reports.flatMap((r) => r.rows.map((t) => t.task)))]
  const choices = definitions.filter((d) =>
    reports.some((r) => r.rows.some((t) => t.values[d.id] != null)),
  )
  const selected = choices.find((d) => d.id === view) || choices[0]
  const truncations = reports.reduce(
    (s, r) => s + r.rows.filter((t) => t.meta.finish === 'length').length,
    0,
  )
  if (!rawTasks.length || !selected) return null
  const lookup = new Map(runs.flatMap((r) => r.cases.map((c) => [c.id, c.title] as const)))
  const values = reports.map((r) => {
    const map = new Map<string, number[]>()
    for (const t of r.rows) {
      const n = t.values[selected.id]
      if (n != null) {
        if (!map.has(t.task)) map.set(t.task, [])
        map.get(t.task)!.push(n)
      }
    }
    return Object.fromEntries([...map].map(([k, v]) => [k, v.reduce((a, b) => a + b, 0) / v.length]))
  })
  const tasks = sortCol
    ? [...rawTasks].sort((a, b) => {
        const va = values[sortCol.idx]?.[a]
        const vb = values[sortCol.idx]?.[b]
        if (va == null && vb == null) return 0
        if (va == null) return 1
        if (vb == null) return -1
        return (va - vb) * sortCol.dir
      })
    : rawTasks
  const max = values.reduce(
    (n, m) => Object.values(m).reduce((x, v) => Math.max(x, Math.abs(v)), n),
    selected.unit === '%' ? 100 : 1e-7,
  )
  const lowerBetter = selected.direction === -1
  const hVal = hoverCell ? values[hoverCell.col]?.[hoverCell.task] : undefined
  const hRowVals = hoverCell
    ? reports.map((_, i) => values[i][hoverCell.task]).filter((v): v is number => v != null)
    : []
  const hBest = hRowVals.length ? (lowerBetter ? Math.min(...hRowVals) : Math.max(...hRowVals)) : null
  return (
    <>
      {truncations > 0 && (
        <div className="note">
          {truncations} 次输出触及生成上限。判分以实际返回内容为准，建议增加输出预算后复核。
        </div>
      )}
      <div className="twinCharts">
        <RadarCompare reports={reports} paint={paint} />
        <ParetoChart reports={reports} paint={paint} />
      </div>
      <div className="twinCharts">
        <Breakdown reports={reports} />
        <Distribution reports={reports} defs={definitions} lookup={lookup} />
      </div>
      <section className="card">
        <div className="card-head wrap">
          <h2 className="with-icon">
            <Rows3 />
            逐题热力图
          </h2>
          <div className="actions wrap">
            <small>
              {lowerBetter ? '越低越优（矿石青更佳 · 赤陶偏高）' : '越高越优（深色更佳）'} ·{' '}
              {selected.unit || '均值'}
            </small>
            <Picker
              label="热图指标"
              value={selected.id}
              set={(v) => {
                set(v)
                setSortCol(null)
              }}
              options={Object.fromEntries(choices.map((d) => [d.id, d.label]))}
            />
          </div>
        </div>
        <div className="vizReadout heatReadout">
          {hoverCell && reports[hoverCell.col] ? (
            <>
              <span>
                <i style={{ background: paint(hoverCell.col) }} />
                <b>{reports[hoverCell.col].agent}</b> · {lookup.get(hoverCell.task) || hoverCell.task} ·{' '}
                {selected.label}：
                <strong>
                  {hVal != null ? fmt(hVal) + (selected.unit === '%' ? '%' : ' ' + selected.unit) : '—'}
                </strong>
                {hVal != null && hBest != null && hRowVals.length > 1 && (
                  <small>
                    （{Math.abs(hVal - hBest) < 1e-9 ? '本题最优' : '本题最优 ' + fmt(hBest) + (selected.unit === '%' ? '%' : '')}）
                  </small>
                )}
              </span>
              <a href={'#runs/' + reports[hoverCell.col].id}>查看该运行 ↗</a>
            </>
          ) : (
            <small>悬停任意色块查看该题精确数值与同题最优对比；点击列标题按该组排序，点击色块直达原记录。</small>
          )}
        </div>
        <div className="scroll heatWrap">
          <table className="heatTable" onMouseLeave={() => setHoverCell(null)}>
            <thead>
              <tr>
                <th>任务 / 组</th>
                {reports.map((r, i) => {
                  const sorted = sortCol?.idx === i
                  return (
                    <th
                      key={r.id}
                      className={'heatColHead ' + (hoverCell?.col === i ? 'colHot ' : '') + (sorted ? 'sorted' : '')}
                      onClick={() =>
                        setSortCol((cur) =>
                          cur?.idx === i
                            ? cur.dir === -1
                              ? { idx: i, dir: 1 }
                              : null
                            : { idx: i, dir: lowerBetter ? 1 : -1 },
                        )
                      }
                      title="点击按此列排序"
                    >
                      <i style={{ background: paint(i) }} />
                      {r.agent}
                      {sorted ? (sortCol.dir === 1 ? ' ↑' : ' ↓') : ''}
                    </th>
                  )
                })}
              </tr>
            </thead>
            <tbody>
              {tasks.map((id) => (
                <tr key={id} className={hoverCell?.task === id ? 'rowHot' : ''}>
                  <td>{lookup.get(id) || id}</td>
                  {reports.map((r, i) => {
                    const value = values[i][id]
                    const ratio = value == null ? 0 : Math.min(1, Math.abs(value) / max)
                    const bg = lowerBetter
                      ? ratio <= 0.35
                        ? 'rgba(14,107,107,' + (0.12 + (0.35 - ratio) * 0.55) + ')'
                        : 'rgba(194,89,63,' + (0.1 + ratio * 0.62) + ')'
                      : 'rgba(14,107,107,' + (0.07 + 0.76 * ratio) + ')'
                    const fg = lowerBetter
                      ? ratio > 0.7
                        ? '#fdfcfa'
                        : '#3e2d24'
                      : ratio > 0.6
                        ? '#fdfcfa'
                        : '#133d3d'
                    const colHot = hoverCell?.col === i
                    return (
                      <td
                        key={r.id}
                        className={colHot ? 'colHot' : ''}
                        onMouseEnter={() => setHoverCell({ task: id, col: i })}
                      >
                        {value == null ? (
                          '—'
                        ) : (
                          <a
                            href={'#runs/' + r.id}
                            style={{ background: bg, color: fg }}
                            title={r.agent + ' · ' + (lookup.get(id) || id)}
                          >
                            {fmt(value)}
                            {selected.unit === '%' ? '%' : ''}
                          </a>
                        )}
                      </td>
                    )
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </>
  )
}
export function ModeLabel({ run }: { run: Run }) {
  return <small className="runKind">{modeName(run)}</small>
}
