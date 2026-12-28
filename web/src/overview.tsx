import { useState } from 'react'
import {
  CalendarDays,
  ArrowRight,
  Layers3,
  CheckCheck,
  Timer,
  Boxes,
  Activity,
  Filter,
} from 'lucide-react'
import { Run, pc, dur, num, active, goto, providers } from './types'
import { Empty, New, PageTitle, Picker, RunsTable } from './ui'

function Trend({ data }: { data: Run[] }) {
  const [key, setKey] = useState<'rate' | 'mean' | 'seconds'>('rate')
  const [hover, setHover] = useState<number>()
  const runs = data
    .filter((r) => r.status === 'done' && r[key] != null)
    .slice(0, 12)
    .reverse()
  const vals = runs.map((r) => r[key] as number)
  const max = key === 'seconds' ? Math.ceil(Math.max(...vals, 1) / 4) * 4 : Math.max(1, ...vals)
  const min = Math.min(0, ...vals)
  const fmt = (x: number) => (key === 'rate' ? pc(x) : key === 'seconds' ? dur(x) : num(x))
  const pts = vals.map((v, i) => ({
    x: vals.length === 1 ? 300 : (600 * i) / (vals.length - 1),
    y: ((max - v) / (max - min)) * 156,
  }))
  let line = pts.length ? 'M ' + pts[0].x + ' ' + pts[0].y : ''
  pts.slice(1).forEach(({ x, y }, i) => {
    const prev = pts[i],
      dx = (x - prev.x) * 0.4
    line += ' C ' + (prev.x + dx) + ' ' + prev.y + ' ' + (x - dx) + ' ' + y + ' ' + x + ' ' + y
  })
  return (
    <section className="card trend">
      <div className="card-head">
        <h2>评测趋势</h2>
        <div className="tabs">
          {(['rate', 'mean', 'seconds'] as const).map((k) => (
            <button key={k} className={key === k ? 'chosen' : ''} onClick={() => setKey(k)}>
              {{ rate: '通过率', mean: '平均奖励', seconds: '耗时' }[k]}
            </button>
          ))}
        </div>
      </div>
      {pts.length ? (
        <div className="plot" onMouseLeave={() => setHover(undefined)}>
          {[0, 0.25, 0.5, 0.75, 1].map((y) => (
            <div className="gridline" key={y} style={{ top: y * 100 + '%' }}>
              <span>{fmt(max - y * (max - min))}</span>
            </div>
          ))}
          <svg className="lines" viewBox="0 0 600 156" preserveAspectRatio="none">
            <defs>
              <linearGradient id="fill" x1="0" x2="0" y1="0" y2="1">
                <stop stopColor="#14213D" stopOpacity=".13" />
                <stop offset="1" stopColor="#14213D" stopOpacity=".008" />
              </linearGradient>
            </defs>
            <path d={line + ' L600 156 L0 156 Z'} fill={pts.length > 1 ? 'url(#fill)' : 'none'} />
            <path
              d={line}
              fill="none"
              stroke="#14213D"
              strokeWidth="2.2"
              vectorEffect="non-scaling-stroke"
            />
          </svg>
          {hover != null && pts[hover] && (
            <div className="trendGuide" style={{ left: pts[hover].x / 6 + '%' }} />
          )}
          {pts.map(({ x, y }, i) => (
            <button
              className={'point ' + (hover === i ? 'on' : '')}
              aria-label={runs[i].name + ' ' + fmt(vals[i])}
              key={i}
              onFocus={() => setHover(i)}
              onBlur={() => setHover(undefined)}
              onMouseEnter={() => setHover(i)}
              onClick={() => goto('runs/' + runs[i].id)}
              style={{ left: x / 6 + '%', width: Math.min(100 / pts.length, 14) + '%' }}
            >
              <i style={{ top: y / 1.56 + '%' }} />
              <small>{'#' + String(i + 1).padStart(2, '0')}</small>
              {hover === i && (
                <span
                  className={'tooltip ' + (x > 365 ? 'right' : '')}
                  style={{ top: Math.min(y / 1.56, 65) + '%' }}
                >
                  {runs[i].name}
                  <strong>{fmt(vals[i])}</strong>
                  <em>点击查看详情 ↗</em>
                </span>
              )}
            </button>
          ))}
        </div>
      ) : (
        <Empty>完成评测后即可查看趋势</Empty>
      )}
    </section>
  )
}

function Breakdown({ data }: { data: Run[] }) {
  const [hover, setHover] = useState<'pass' | 'fail' | 'error' | null>(null)
  const [pinned, setPinned] = useState<'pass' | 'fail' | 'error' | null>(null)
  const n = data.reduce((s, r) => s + r.count, 0)
  let start = 0
  const parts = (
    [
      ['pass', '通过', '#0E6B6B'],
      ['fail', '未通过', '#C98A2E'],
      ['error', '异常', '#C24641'],
    ] as const
  ).map(([k, label, color]) => {
    const count = data.reduce((s, r) => s + r.counts[k], 0),
      part = n ? count / n : 0,
      offset = start
    start += part
    return { k, label, color, count, part, offset }
  })
  const focused = parts.find((p) => p.k === (hover ?? pinned))
  return (
    <section className="card breakdown">
      <div className="card-head">
        <h2>试验结果分布</h2>
        <span className="small-muted">{focused ? focused.label + ' · ' + pc(focused.part) : '悬停或点击分段查看'}</span>
      </div>
      <div className="distribution">
        <div className="donut">
          <svg viewBox="0 0 120 120">
            {!n && <circle cx={60} cy={60} r={50} stroke="#e7e4dc" strokeWidth={11} fill="none" />}
            {parts
              .filter((p) => p.count)
              .map((p) => {
                const isAct = focused?.k === p.k
                const dim = focused && !isAct
                return (
                  <circle
                    key={p.k}
                    cx={60}
                    cy={60}
                    r={50}
                    stroke={p.color}
                    strokeWidth={isAct ? 14 : 11}
                    opacity={dim ? 0.28 : 1}
                    style={{ cursor: 'pointer', transition: 'stroke-width 0.16s, opacity 0.16s' }}
                    fill="none"
                    pathLength={100}
                    transform="rotate(-90 60 60)"
                    strokeDasharray={Math.max(0.05, 100 * p.part - (p.part === 1 ? 0 : 0.8)) + ' 100'}
                    strokeDashoffset={-100 * p.offset}
                    onMouseEnter={() => setHover(p.k)}
                    onMouseLeave={() => setHover(null)}
                    onClick={() => setPinned((cur) => (cur === p.k ? null : p.k))}
                  >
                    <title>
                      {p.label}：{p.count} ({pc(p.part)})
                    </title>
                  </circle>
                )
              })}
          </svg>
          <div>
            <strong style={focused ? { color: focused.color } : undefined}>
              {focused ? focused.count : n}
            </strong>
            <small>{focused ? focused.label + ' · ' + pc(focused.part) : '试验总数'}</small>
          </div>
        </div>
        <div className="legend">
          {parts.map((p) => {
            const isAct = focused?.k === p.k
            return (
              <button
                type="button"
                key={p.k}
                className={'donutRow ' + (isAct ? 'on' : '')}
                onMouseEnter={() => setHover(p.k)}
                onMouseLeave={() => setHover(null)}
                onClick={() => setPinned((cur) => (cur === p.k ? null : p.k))}
              >
                <span>
                  <i style={{ background: p.color }} />
                  {p.label}
                </span>
                <b>{p.count}</b>
                <small>{pc(p.part)}</small>
              </button>
            )
          })}
        </div>
      </div>
    </section>
  )
}

export function Overview({ runs, start }: { runs: Run[]; start: () => void }) {
  const [range, setRange] = useState('7'),
    [who, setWho] = useState('all')
  const [mode, setMode] = useState('all')
  const data = runs.filter(
    (r) =>
      (mode === 'all' || mode === (r.mode || 'agent')) &&
      (who === 'all' || who === r.provider) &&
      (range === 'all' || Date.now() / 1000 - r.created <= Number(range) * 86400),
  )
  const done = data.filter((r) => r.status === 'done'),
    trials = data.flatMap((r) => r.trials),
    passed = trials.filter((t) => t.status === 'pass').length
  const valid = trials.filter((t) => t.score != null),
    tasks = new Set(trials.map((t) => t.task)).size
  const avg = done.length ? done.reduce((a, b) => a + (b.seconds || 0), 0) / done.length : null
  const stats = [
    {
      label: '评测运行',
      icon: Layers3,
      value: data.length,
      hint: done.length + ' 次已完成 · ' + data.filter(active).length + ' 次进行中',
      color: 'iris',
    },
    {
      label: '覆盖任务',
      icon: Boxes,
      value: tasks,
      hint: '共执行 ' + trials.length + ' 次试验',
      color: 'sky',
    },
    {
      label: '整体通过率',
      icon: CheckCheck,
      value: pc(valid.length ? passed / valid.length : null),
      hint: passed + ' / ' + valid.length + ' 次有效试验通过',
      color: 'mint',
    },
    { label: '平均运行耗时', icon: Timer, value: dur(avg), hint: '按已完成的评测计算', color: 'amber' },
  ]
  return (
    <>
      <PageTitle title="评测总览">
        <Picker
          label="评测模式"
          value={mode}
          set={setMode}
          options={{ all: '全部场景', agent: 'Agent 评测', direct: '基座直测', fixed: '固定 Agent' }}
        />
        <Picker
          label="选择 Agent"
          value={who}
          set={setWho}
          options={{ all: '全部入口', ...providers }}
          icon={<Filter />}
        />
        <Picker
          label="时间范围"
          value={range}
          set={setRange}
          options={{ 1: '最近 24 小时', 7: '近 7 天', 30: '近 30 天', all: '全部时间' }}
          icon={<CalendarDays />}
        />
        <New onClick={start} />
      </PageTitle>
      {!runs.length && (
        <div className="welcome">
          <Activity />
          <div>
            <b>开始第一次本地评测</b>
            <p>选择 Oracle 参考解检查评分流程，或用 Codex CLI 测试真实任务。</p>
          </div>
          <New onClick={start} />
        </div>
      )}
      <div className="stats">
        {stats.map(({ label, icon: Icon, value, hint, color }) => (
          <section key={label} className="card stat">
            <div className={'stat-icon ' + color}>
              <Icon />
            </div>
            <span>{label}</span>
            <strong>{value}</strong>
            <small>{hint}</small>
          </section>
        ))}
      </div>
      <div className="charts">
        <Trend data={data} />
        <Breakdown data={data} />
      </div>
      <section className="card">
        <div className="card-head">
          <h2>最近运行</h2>
          <a href="#runs" className="text-link">
            查看全部 <ArrowRight />
          </a>
        </div>
        <RunsTable data={data} recent />
      </section>
    </>
  )
}
