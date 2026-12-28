import { useState, useEffect, useCallback } from 'react'
import { Plus, RefreshCcw, Play, Trash2, ClipboardCheck, FolderSync, ArrowUpRight } from 'lucide-react'
import { Run, Start, api, date, pc, message } from './types'
import { Button, PageTitle, Picker, Empty, Warning } from './ui'
type Condition = [string, 'max' | 'min', number]
type Flow = {
  id: string
  name: string
  created: number
  template_name: string
  provider: string
  checks: string[]
  conditions: Condition[]
  collect: string
  total: number
}
type Execution = {
  id: string
  flow: Flow
  created: number
  status: string
  stages: { type: string; job: string }[]
  message?: string
  gates?: { metric: string; op: string; target: number; value: number | null; n: number; ok: boolean }[]
  feedback?: string[]
}
type Batch = {
  id: string
  created: number
  name: string
  reviewers: string[]
  ids: string[]
  completed: number
  agreement: number | null
  reviewed: number
}
type Model = {
  id: string
  name: string
  accuracy: number
  threshold: number
  passed: boolean
  training: number
  holdout: number
  confusion: { actual: string; predicted: string; count: number }[]
}
type Snapshot = {
  folder: string
  flows: Flow[]
  executions: Execution[]
  metrics: Record<string, string>
  batches: Batch[]
  counts: Record<string, number>
  categories: string[]
  intake: { id: string; created: number; file: string; error?: string; records?: string[] }[]
  models: Model[]
}
const stages: Record<string, string> = { oracle: '参考解', nop: '空操作', evaluate: '评测' }
const states: Record<string, string> = {
  running: '运行中',
  passed: '通过',
  error: '异常',
  blocked: '未达标',
  cancelled: '已停止',
  dispatching: '派发中',
}
export function QualityPage({ runs, start }: { runs: Run[]; start: (s: Start) => void }) {
  const [view, setView] = useState<Snapshot>(),
    [tab, switchTo] = useState('workflows'),
    [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [busy, setBusy] = useState(false)
  const [name, setName] = useState('质量回归'),
    [template, setTemplate] = useState('')
  const [oracle, setOracle] = useState(true),
    [nop, setNop] = useState(false),
    [collect, setCollect] = useState('fail'),
    [consent, setConsent] = useState('')
  const [conditions, setConditions] = useState<Condition[]>([
    ['pass_rate', 'min', 80],
    ['success', 'min', 100],
  ])
  const [category, setCategory] = useState(''),
    [reviewers, assign] = useState('本机用户'),
    [batch, setBatch] = useState('反馈抽检'),
    [number, setNumber] = useState(10),
    [overlap, setOverlap] = useState(0),
    [recheck, selectRecheck] = useState('no')
  const [model, rename] = useState('文本分类基线'),
    [minimum, quality] = useState(4),
    [threshold, gate] = useState(80)
  const load = useCallback(
    () =>
      api<Snapshot>('quality/overview')
        .then(setView)
        .catch((e) => setError(message(e))),
    [],
  )
  useEffect(() => {
    load()
    const t = setInterval(load, 5500)
    return () => clearInterval(t)
  }, [])
  async function act(path: string, data: unknown, success: string) {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await api('quality/' + path, data)
      await load()
      setNotice(success)
      setConsent('')
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }
  const eligible = runs.filter((r) => r.status === 'done')
  const base = eligible.find((r) => r.id === template) || eligible[0]
  if (!view) return error ? <Warning error={error} /> : <Empty>读取本机工作流…</Empty>
  const categoryPicker = (
    <Picker
      label="样本类别"
      value={category}
      set={setCategory}
      options={{
        '': tab === 'train' ? '选择分类数据集' : '全部分类',
        ...Object.fromEntries(view.categories.map((v) => [v, v])),
      }}
    />
  )
  return (
    <>
      <PageTitle title="流程与质检" sub="在本机复用评测流程，分派标注和抽检，验证模型版本。">
        <Button onClick={load}>
          <RefreshCcw />
          刷新
        </Button>
      </PageTitle>
      <div className="actions wrap">
        <div className="tabs lab-tabs">
          {Object.entries({ workflows: '评测工作流', batches: '采集与分派', train: '分类器训练' }).map(
            ([k, n]) => (
              <button
                key={k}
                onClick={() => {
                  switchTo(k)
                  setNotice('')
                  setError('')
                }}
                className={tab === k ? 'chosen' : ''}
              >
                {n}
              </button>
            ),
          )}
        </div>
      </div>
      <Warning error={error} />
      {notice && <div className="note">{notice}</div>}
      {tab === 'workflows' ? (
        <>
          <div className="compare">
            <section className="card padded stack">
              <h2>定义可复用流程</h2>
              <label>
                流程名称
                <input value={name} maxLength={48} onChange={(e) => setName(e.target.value)} />
              </label>
              <label>
                从运行复制任务快照、Agent 和执行方案
                <Picker
                  value={base?.id || ''}
                  label="评测模板"
                  set={setTemplate}
                  options={Object.fromEntries(
                    eligible.map((r) => [r.id, r.name + ' · ' + r.id.slice(0, 5)]),
                  )}
                />
              </label>
              <small>选择预检步骤。任一对照失败即停止，不会继续调用被测 Agent。</small>
              <div className="actions wrap">
                <label className="inline">
                  <input
                    type="checkbox"
                    checked={oracle}
                    onChange={(e) => setOracle(e.target.checked)}
                  />
                  参考解全部通过
                </label>
                <label className="inline">
                  <input type="checkbox" checked={nop} onChange={(e) => setNop(e.target.checked)} />
                  空操作全部失败
                </label>
              </div>
              <div className="between">
                <b>验收阈值</b>
                <Button
                  disabled={conditions.length >= 16}
                  onClick={() => setConditions([...conditions, ['ttft', 'max', 5000]])}
                >
                  <Plus />
                  增加条件
                </Button>
              </div>
              {conditions.map(([metric, op, val], i) => {
                const change = (c: Condition) =>
                  setConditions(conditions.map((prev, k) => (i === k ? c : prev)))
                return (
                  <div className="flowGate" key={i}>
                    <Picker
                      value={metric}
                      label="验收指标"
                      set={(v) => change([v, op, val])}
                      options={view.metrics}
                    />
                    <Picker
                      value={op}
                      set={(v) => change([metric, v === 'min' ? 'min' : 'max', val])}
                      options={{ min: '≥', max: '≤' }}
                      label="方向"
                    />
                    <input
                      type="number"
                      step="any"
                      aria-label="阈值"
                      value={val}
                      onChange={(e) => change([metric, op, +e.target.value])}
                    />
                    <button
                      aria-label="移除条件"
                      disabled={conditions.length === 1}
                      onClick={() => setConditions(conditions.filter((_, n) => n !== i))}
                    >
                      <Trash2 />
                    </button>
                  </div>
                )
              })}
              <small>
                与能力页原始单位相同。百分比填
                0–100，延迟用毫秒。所有条件需同时满足，未测得的指标不能通过。
              </small>
              <label>
                评测后接收反馈
                <Picker
                  value={collect}
                  label="回流"
                  set={setCollect}
                  options={{ fail: '只收集未通过和异常', all: '收集所有试验', off: '不收集' }}
                />
              </label>
              <Button
                kind="primary"
                disabled={busy || !base || !name.trim()}
                onClick={() =>
                  act(
                    'flows',
                    {
                      template: base.id,
                      name,
                      conditions,
                      checks: [...(oracle ? ['oracle'] : []), ...(nop ? ['nop'] : [])],
                      collect,
                    },
                    '流程已保存，点击启动执行。',
                  )
                }
              >
                保存流程
              </Button>
            </section>
            <section className="card padded stack">
              <h2>已保存流程</h2>
              {view.flows.length ? (
                view.flows.map((f) => (
                  <div key={f.id} className="bench-row stack">
                    <b>
                      {f.name} · {f.total} 次试验
                    </b>
                    <small>
                      {f.template_name} · {f.provider}
                    </small>
                    <div className="lab-tags">
                      {[...f.checks, 'evaluate'].map((c) => (
                        <span key={c}>{stages[c]}</span>
                      ))}
                      {f.conditions.map(([m, o, v], idx) => (
                        <span key={idx}>
                          {view.metrics[m]} {o === 'min' ? '≥' : '≤'} {v}
                        </span>
                      ))}
                    </div>
                    <label className="inline">
                      <input
                        type="checkbox"
                        checked={consent === f.id}
                        onChange={(e) => setConsent(e.target.checked ? f.id : '')}
                      />
                      确认任务可信，允许按模板使用相应的模型或云资源
                    </label>
                    <Button
                      disabled={busy || consent !== f.id}
                      onClick={() =>
                        act(
                          'flows/' + f.id + '/start',
                          { allow_usage: true },
                          '已启动，服务会自动推进后续步骤。',
                        )
                      }
                    >
                      <Play />
                      启动
                    </Button>
                  </div>
                ))
              ) : (
                <Empty>保存一份流程即可重复运行。</Empty>
              )}
            </section>
          </div>
          <section className="card padded stack">
            <h2>执行与门禁</h2>
            {!view.executions.length && <small>评测服务运行时每 5 秒检查进度。</small>}
            {view.executions.map((x) => (
              <div key={x.id} className="bench-row stack">
                <div className="between wrap">
                  <b>
                    {x.flow.name} · {date(x.created)}
                  </b>
                  <span
                    className={
                      x.status === 'passed' ? 'positive' : x.status === 'running' ? '' : 'negative'
                    }
                  >
                    {states[x.status]}
                  </span>
                </div>
                <div className="actions wrap">
                  {x.stages.map((s) => (
                    <a key={s.job} className="text-link" href={'#runs/' + s.job}>
                      {stages[s.type]} · {s.job.slice(0, 5)}
                      <ArrowUpRight />
                    </a>
                  ))}
                  {x.status === 'running' && (
                    <Button
                      kind="danger"
                      onClick={() => act('executions/' + x.id + '/cancel', {}, '已请求停止')}
                    >
                      停止流程
                    </Button>
                  )}
                  {x.feedback?.length ? (
                    <a className="text-link" href={'#feedback?id=' + x.feedback[0]}>
                      查看反馈 · {x.feedback.length}
                    </a>
                  ) : null}
                </div>
                {x.gates?.map((g, i) => (
                  <span key={i} className={g.ok ? 'positive' : 'negative'}>
                    {view.metrics[g.metric]}　实测 {g.value == null ? '缺失' : +g.value.toFixed(6)}（n=
                    {g.n}）　要求 {g.op === 'min' ? '≥' : '≤'} {g.target}
                  </span>
                ))}
                <Warning error={x.message || ''} />
              </div>
            ))}
          </section>
        </>
      ) : tab === 'batches' ? (
        <>
          <div className="compare">
            <section className="card padded stack">
              <h2>自动接收反馈</h2>
              <p>
                将完成写入的 JSON 或 JSONL 移入下方文件夹。本机服务每 5 秒扫描一次，去重后归档到
                accepted，格式错误的文件存放在 rejected。
              </p>
              <pre>{view.folder}</pre>
              <small>
                每批最多 100 条，单文件 10
                MB。支持从本机结果页导出的失败集。线上系统可通过本机采集器写入该目录或调用
                /api/feedback/import。
              </small>
              <Button disabled={busy} onClick={() => act('scan', {}, '扫描已完成')}>
                <FolderSync />
                立即扫描
              </Button>
              {view.intake.slice(0, 6).map((r) => (
                <div key={r.id}>
                  <b>{r.file}</b>{' '}
                  <small>
                    {date(r.created)} · {r.records?.length || 0} 条
                  </small>
                  <Warning error={r.error || ''} />
                </div>
              ))}
            </section>
            <section className="card padded stack">
              <h2>标注分派与抽检</h2>
              <label>
                批次名称
                <input value={batch} onChange={(e) => setBatch(e.target.value)} />
              </label>
              <label>
                评审人，逗号分隔
                <input value={reviewers} onChange={(e) => assign(e.target.value)} />
              </label>
              {categoryPicker}
              <Picker
                value={recheck}
                set={selectRecheck}
                label="分派方式"
                options={{ no: '分派草稿和退回样本', yes: '抽检已通过、尚未转题的样本' }}
              />
              <div className="split">
                <label>
                  样本上限
                  <input
                    type="number"
                    value={number}
                    min={1}
                    max={500}
                    onChange={(e) => setNumber(+e.target.value)}
                  />
                </label>
                <label>
                  双人复核比例 %
                  <input
                    type="number"
                    value={overlap}
                    min={0}
                    max={100}
                    onChange={(e) => setOverlap(+e.target.value)}
                  />
                </label>
              </div>
              <small>
                按批次随机取样后轮流分配。双人复核要求至少两人。重新分派会重置本轮票决并保留历史。
              </small>
              <Button
                disabled={busy || !reviewers.trim() || !batch.trim()}
                kind="primary"
                onClick={() =>
                  act(
                    'batch',
                    {
                      name: batch,
                      category,
                      reviewers: reviewers
                        .split(/[,，]/)
                        .map((r) => r.trim())
                        .filter(Boolean),
                      number,
                      overlap,
                      recheck: recheck === 'yes',
                    },
                    '已分派，请在反馈与验收中按评审人筛选',
                  )
                }
              >
                <ClipboardCheck />
                确认分派
              </Button>
            </section>
          </div>
          <section className="card padded stack">
            <div className="between">
              <h2>批次进度</h2>
              <a href="#feedback" className="text-link">
                前往反馈与验收
              </a>
            </div>
            {view.batches.map((b) => (
              <div key={b.id} className="bench-row stack">
                <b>
                  {b.name} · 已评 {b.completed}/{b.ids.length}
                </b>
                <small>
                  {b.reviewers.join('、')} · 双评 {b.reviewed} 条 · 一致率 {pc(b.agreement)}
                </small>
                <div className="actions wrap">
                  {b.ids.slice(0, 30).map((id, i) => (
                    <a key={id} className="text-link" href={'#feedback?id=' + id}>
                      #{i + 1}
                    </a>
                  ))}
                </div>
              </div>
            ))}
          </section>
        </>
      ) : (
        <>
          <div className="compare">
            <section className="card padded stack">
              <h2>本地文本分类训练</h2>
              <div className="note">
                从反馈中选择已获授权、审核通过的单行分类标签，训练多项式朴素贝叶斯分类器。训练全程本地执行。大模型微调数据请从反馈页导出
                SFT / DPO。
              </div>
              <label>
                版本名称
                <input value={model} onChange={(e) => rename(e.target.value)} />
              </label>
              {categoryPicker}
              <div className="split">
                <label>
                  最低样本质量（1–5）
                  <input
                    type="number"
                    min={1}
                    max={5}
                    value={minimum}
                    onChange={(e) => quality(+e.target.value)}
                  />
                </label>
                <label>
                  准入准确率 %
                  <input
                    type="number"
                    min={0}
                    max={100}
                    value={threshold}
                    onChange={(e) => gate(+e.target.value)}
                  />
                </label>
              </div>
              <small>
                至少两类，每类至少两条去重样本。按标签分层留出约
                20%，每类至少一条。通过留出验证的版本可选为 Agent。
              </small>
              <Button
                disabled={!model || !category || busy}
                kind="primary"
                onClick={() =>
                  act(
                    'train',
                    { name: model, category, minimum, threshold: threshold / 100 },
                    '已完成训练和留出验证',
                  )
                }
              >
                训练并验证
              </Button>
            </section>
            <section className="card padded stack">
              <h2>模型版本</h2>
              {view.models.map((m) => (
                <div key={m.id} className="bench-row stack">
                  <b>
                    {m.name} · {pc(m.accuracy)}
                  </b>
                  <small>
                    版本 {m.id} · 训练 {m.training} 条 · 留出 {m.holdout} 条 · 目标 {pc(m.threshold)}
                  </small>
                  <details>
                    <summary>混淆矩阵</summary>
                    {m.confusion.map((v, i) => (
                      <p key={i}>
                        标准 {v.actual} → 预测 {v.predicted} · {v.count} 条
                      </p>
                    ))}
                  </details>
                  {m.passed ? (
                    <Button onClick={() => start({ provider: 'classifier', model: m.id })}>
                      用该版本评测
                    </Button>
                  ) : (
                    <span className="negative">未达到准入阈值</span>
                  )}
                </div>
              ))}
              {!view.models.length && <Empty>还没有训练版本</Empty>}
            </section>
          </div>
        </>
      )}
    </>
  )
}
