import { useEffect, useState } from 'react'
import {
  Activity,
  ArrowUpRight,
  Coins,
  Download,
  FileText,
  Layers,
  Plus,
  Trash2,
  Users,
  Zap,
  ChevronDown,
} from 'lucide-react'
import { api, Run, Task, Start, Account, providers, message, goto } from './types'
import { Button, Modal, PageTitle, Picker, Warning, Empty, Find, Badge } from './ui'
import { ProcessChart, VisualResults, paint } from './charts'
import { ModelModal } from './modelTest'
import { RuntimeSelect } from './lab'
import { printable } from './metricsExport'
import './metrics.css'

type Price = { input: number; output: number; cached?: number | null }
type Config = {
  _uid?: string
  label: string
  provider: string
  harbor_agent?: string
  harbor_env?: string
  model: string
  instruction: string
  runtime: string
  price?: Price | null
  account: string
}
type Definition = {
  id: string
  label: string
  note: string
  direction: number
  target: number
  unit: string
}
type Datum = { value: number | null; n: number }
type Row = {
  id: string
  task: string
  values: Record<string, number | null>
  meta: {
    source: string
    price: string
    model: string
    retrieval: string
    retrieved?: string[]
    citations?: string[]
  }
}
type Report = {
  id: string
  name: string
  provider: string
  model: string
  agent: string
  status: string
  tasks: number
  samples: number
  planned: number
  price?: Price | null
  rows: Row[]
  metrics: Record<string, Datum>
}
type Analysis = { definitions: Definition[]; reports: Report[]; categories: string[]; shared: number }
type Props = {
  runs: Run[]
  id?: string
  tasks: Task[]
  start: (p: Start) => void
  refresh: () => void
  accounts: Account[]
  multi: boolean
  mode?: 'agent' | 'direct' | 'fixed'
}
const templates: Config[] = [
  {
    label: 'Codex 简明',
    provider: 'codex-stream',
    model: '',
    instruction: '尽量简洁，严格遵守输出格式和引用要求。',
    runtime: '',
    account: '',
  },
  {
    label: 'Codex 核验',
    provider: 'codex-stream',
    model: '',
    instruction: '核实资料的有效期、编号、实体和单位后，严格按要求输出答案并标注实际用到的资料。',
    runtime: '',
    account: '',
  },
  { label: 'Oracle 参考解', provider: 'oracle', model: '', instruction: '', runtime: '', account: '' },
  { label: 'Nop 空操作', provider: 'nop', model: '', instruction: '', runtime: '', account: '' },
]
const formats = (n: number | null | undefined, unit: string) => {
  if (n == null) return '—'
  if (n > 0 && n < 0.000001) return n.toExponential(2)
  return (
    n.toLocaleString('zh-CN', { maximumFractionDigits: unit === 'USD' ? 7 : unit === 'ms' ? 1 : 3 }) +
    (unit === '%' ? '%' : '')
  )
}
function reason(d: Definition, r: Report) {
  if (!r.planned) return '无共同题目'
  if (!r.rows.length) return '等待试验'
  if (['recall', 'precision', 'mrr', 'f1', 'retrieved'].includes(d.id)) return '缺少检索或标注'
  if (d.id.startsWith('citation')) return '缺少相关资料标注'
  if (d.id.startsWith('ttft')) return '无首段事件'
  if (d.id === 'answer_recall') return '需要关键词或集合题'
  if (d.id === 'unsupported') return '尚未人工核验'
  if (d.id === 'accuracy') return '无有效回答题'
  if (d.id === 'per_pass' || d.id === 'tokens_per_pass') return '消耗不全或未通过'
  if (d.unit === 'USD') return '费用未提供'
  if (['length', 'refs'].includes(d.id)) return '无回答文本'
  return '未采集'
}

function Rates({ price, set }: { price?: Price | null; set: (p: Price | null) => void }) {
  return (
    <div className="meterPrice">
      <label className="inline">
        <input
          type="checkbox"
          checked={!!price}
          onChange={(e) => set(e.target.checked ? { input: 0, output: 0 } : null)}
        />
        自定义单价估算 · USD / 百万 token
      </label>
      {price && (
        <div className="rateInputs">
          {(['input', 'output', 'cached'] as const).map((k, i) => (
            <label key={k}>
              {['输入', '输出', '缓存'][i]}
              <input
                type="number"
                min="0"
                step="any"
                placeholder={i === 2 ? '同输入' : '单价'}
                value={price[k] ?? ''}
                onChange={(e) =>
                  set({ ...price, [k]: e.target.value === '' && i === 2 ? null : +e.target.value })
                }
              />
            </label>
          ))}
        </div>
      )}
    </div>
  )
}
function AgentEditor({
  a,
  change,
  accounts,
  saved,
  save,
  harborCaps,
}: {
  a: Config
  change: (a: Config) => void
  accounts: Account[]
  saved: Config[]
  save: () => void
  harborCaps?: { agents: string[]; environments: string[] }
}) {
  const [models, setModels] = useState<Record<string, string>>({}),
    [err, setErr] = useState('')
  const isPlan = a.provider === 'chatgpt'
  const offline = ['oracle', 'nop'].includes(a.provider)
  const available = accounts.filter((x) => x.enabled)
  useEffect(() => {
    setErr('')
    setModels({})
    if (!a.account || !isPlan) return
    let ok = true
    api<{ id: string; name: string }[]>('models/' + a.account)
      .then((ms) => {
        if (ok) setModels(Object.fromEntries(ms.map((m) => [m.id, m.name])))
      })
      .catch((e) => ok && setErr(message(e)))
    return () => {
      ok = false
    }
  }, [a.account, isPlan])
  const all = [...saved, ...templates]
  return (
    <div className="stack">
      <Picker
        value=""
        set={(v) => {
          if (v) change({ ...all[+v] })
        }}
        label="使用已保存的配置"
        options={{
          '': '套用 Agent 配置或示例',
          ...Object.fromEntries(
            all.map((item, i) => [i, item.label + ' · ' + providers[item.provider]]),
          ),
        }}
      />
      <label>
        Agent 版本名称
        <input
          maxLength={54}
          value={a.label}
          onChange={(e) => change({ ...a, label: e.target.value })}
        />
      </label>
      <Picker
        label="模型入口"
        options={Object.fromEntries(Object.entries(providers).filter(([k]) => k !== 'submit'))}
        value={a.provider}
        set={(provider) =>
          change({
            ...a,
            provider,
            harbor_agent: provider === 'harbor' ? a.harbor_agent || 'claude-code' : '',
            harbor_env: provider === 'harbor' ? a.harbor_env || 'docker' : '',
            runtime: provider === 'service' ? '' : a.runtime,
            model: '',
            account: provider === 'chatgpt' ? available[0]?.id || '' : '',
          })
        }
      />
      {a.provider === 'harbor' && (
        <div className="split">
          <Picker
            label="Harbor 内置 Agent"
            value={a.harbor_agent || 'claude-code'}
            set={(harbor_agent) => change({ ...a, harbor_agent })}
            options={Object.fromEntries(
              (harborCaps?.agents?.length
                ? harborCaps.agents
                : ['claude-code', 'codex', 'openhands', 'aider', 'terminus-2', 'gemini-cli', 'oracle', 'nop']
              ).map((x) => [x, x]),
            )}
          />
          <Picker
            label="Harbor 沙箱环境"
            value={a.harbor_env || 'docker'}
            set={(harbor_env) => change({ ...a, harbor_env })}
            options={Object.fromEntries(
              (harborCaps?.environments?.length
                ? harborCaps.environments
                : ['docker', 'daytona', 'modal', 'e2b', 'gke', 'podman']
              ).map((x) => [x, x]),
            )}
          />
        </div>
      )}
      {isPlan ? (
        available.length ? (
          <>
            <Picker
              label="账号"
              options={Object.fromEntries(available.map((x) => [x.id, x.label]))}
              value={a.account}
              set={(account) => change({ ...a, account, model: '' })}
            />
            <Picker
              label="直连模型"
              value={a.model}
              options={{ '': '选择可用模型', ...models }}
              set={(model) => change({ ...a, model })}
            />
          </>
        ) : (
          <small>请先在模型与环境授权 ChatGPT 套餐。</small>
        )
      ) : (
        !offline && (
          <input
            aria-label="模型名称"
            value={a.model}
            placeholder={
              a.provider === 'service'
                ? '填写 endpoints.json 中的服务编号'
                : ['compatible', 'classifier'].includes(a.provider)
                  ? '填写模型 ID'
                  : '留空使用默认模型'
            }
            onChange={(e) => change({ ...a, model: e.target.value })}
          />
        )
      )}
      {!offline && (
        <textarea
          aria-label="Agent 指令"
          maxLength={5000}
          rows={3}
          placeholder="可选的 Agent 附加指令"
          value={a.instruction}
          onChange={(e) => change({ ...a, instruction: e.target.value })}
        />
      )}
      {a.provider === 'service' ? (
        <small>向已登记的 Agent 发送题面。服务独立执行检索与工具调用，回传结果并由 Harbor 评分。</small>
      ) : (
        <RuntimeSelect value={a.runtime} set={(runtime) => change({ ...a, runtime })} />
      )}
      {a.provider === 'compatible' && (
        <small>从启动环境读取 THESEUS_API_BASE 和 THESEUS_API_KEY。</small>
      )}
      {!offline && <Rates price={a.price} set={(price) => change({ ...a, price })} />}
      <Warning error={err} />
      <Button onClick={save}>保存为新配置</Button>
    </div>
  )
}

export function MatrixModal({
  tasks,
  multi,
  accounts,
  close,
  refresh,
  preset,
}: {
  tasks: Task[]
  multi: boolean
  accounts: Account[]
  close: () => void
  refresh: () => void
  preset?: Start
}) {
  const base = preset?.base,
    table = base?.cases || tasks
  const [agents, setAgents] = useState<Config[]>(() =>
    templates.slice(0, multi ? 2 : 1).map((t, idx) => ({ ...t, _uid: 'init-' + idx })),
  )
  const [harborCaps, setHarborCaps] = useState<{ agents: string[]; environments: string[] }>()
  const [saved, setSaved] = useState<Config[]>([]),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [notice, setNotice] = useState('')
  const [ids, setIds] = useState(
    preset?.ids ||
      base?.tasks ||
      table
        .filter((t) => t.category === '检索问答')
        .slice(0, 2)
        .map((t) => t.id),
  )
  const [name, setName] = useState(multi ? 'Agent 横评' : '能力测试'),
    [samples, setSamples] = useState(1),
    [parallel, setParallel] = useState(2)
  const [concurrency, setConcurrency] = useState(3)
  const [q, setQ] = useState('')
  const filtered = table.filter((t) =>
    (t.title + t.id + t.category).toLowerCase().includes(q.toLowerCase()),
  )
  const toggle = (id: string) => setIds(ids.includes(id) ? ids.filter((t) => t !== id) : [...ids, id])
  const edit = (n: number, a: Config) => setAgents(agents.map((b, i) => (i === n ? a : b)))
  useEffect(() => {
    api<Config[]>('agents')
      .then(setSaved)
      .catch((e) => setError(message(e)))
    api<{ agents: string[]; environments: string[] }>('harbor/capabilities')
      .then(setHarborCaps)
      .catch(() => {})
  }, [])
  async function save(a: Config) {
    try {
      const { _uid: _, ...clean } = a
      setSaved(await api('agents', clean))
      setNotice(a.label + ' 已保存')
      setError('')
    } catch (e) {
      setError(message(e))
    }
  }
  async function launch() {
    setBusy(true)
    setError('')
    try {
      const info = await api<{ ids: string[]; group: string }>('matrix', {
        agents: agents.map(({ _uid: _, ...rest }) => rest),
        tasks: ids,
        name,
        samples,
        parallel,
        concurrency,
        mode: 'agent',
        source: base?.id || '',
      })
      await refresh()
      close()
      goto(multi ? 'matrix/' + info.group : 'ability/' + info.ids[0])
    } catch (e) {
      setError(message(e))
      setBusy(false)
    }
  }
  const billable = agents.filter((a) => !['oracle', 'nop', 'classifier'].includes(a.provider)).length
  return (
    <Modal title={multi ? '新建多 Agent 横评' : '新建单 Agent 能力测试'} close={close} wide>
      <div className="modal-body stack">
        <div className="matrixSettings">
          <label>
            实验名称
            <input value={name} maxLength={30} onChange={(e) => setName(e.target.value)} />
          </label>
          <label>
            每题次数
            <input
              type="number"
              min={1}
              max={50}
              value={samples || ''}
              onChange={(e) => setSamples(+e.target.value)}
            />
          </label>
          <label>
            组内题目并发
            <input
              type="number"
              min={1}
              max={32}
              value={parallel || ''}
              onChange={(e) => setParallel(+e.target.value)}
            />
          </label>
        </div>
        {multi && (
          <div className="between wrap">
            <label className="inline">
              并行 Agent 数
              <input
                style={{ width: 88 }}
                type="number"
                min={0}
                max={200}
                value={concurrency}
                onChange={(e) => setConcurrency(+e.target.value)}
              />
            </label>
            <small>0 表示全部，超出并发的 Agent 会排队。</small>
          </div>
        )}
        <div className="between wrap">
          <b>共用任务快照 · 已选 {ids.length} 题</b>
          <Find value={q} set={setQ} />
          <button
            className="text-link"
            onClick={() => setIds([...new Set([...ids, ...filtered.map((t) => t.id)])])}
          >
            选择当前结果
          </button>
          <button className="text-link" onClick={() => setIds([])}>
            清空
          </button>
        </div>
        <div className="options matrixChoices">
          {filtered.map((t) => (
            <label className={'option ' + (ids.includes(t.id) ? 'selected' : '')} key={t.id}>
              <input type="checkbox" checked={ids.includes(t.id)} onChange={() => toggle(t.id)} />
              {t.title}
            </label>
          ))}
        </div>
        <div className="between">
          <b>评测配置 · {agents.length} 组</b>
          {multi && (
            <Button
              onClick={() =>
                setAgents([
                  ...agents,
                  {
                    ...templates[0],
                    _uid: 'a-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
                    label: 'Agent ' + (agents.length + 1),
                    instruction: '',
                  },
                ])
              }
            >
              <Plus />
              添加 Agent
            </Button>
          )}
        </div>
        <div className={multi ? 'compare' : 'stack'}>
          {agents.map((a, i) => (
            <div className="agentConfig stack" key={a._uid || i}>
              <div className="between">
                <b className="with-icon">
                  <i style={{ background: paint(i) }} />
                  {a.label}
                </b>
                {multi && agents.length > 2 && (
                  <button aria-label="移除" onClick={() => setAgents(agents.filter((_, n) => n !== i))}>
                    <Trash2 />
                  </button>
                )}
              </div>
              <AgentEditor
                a={a}
                change={(next) => edit(i, { ...next, _uid: a._uid })}
                accounts={accounts}
                saved={saved}
                save={() => save(a)}
                harborCaps={harborCaps}
              />
            </div>
          ))}
        </div>
        <small>
          支持 Harbor 全部内置 Agent、本地 CLI、兼容 API 与外部 Agent 服务，可任意增加多组并行评测。请仅运行可信原生任务。
        </small>
        {notice && <div className="note">{notice}</div>}
      </div>
      <Warning error={error} />
      <div className="foot">
        <small>
          共 {agents.length * samples * ids.length} 次试验 · {billable * samples * ids.length} 次涉及模型
        </small>
        <Button
          kind="primary"
          disabled={
            busy ||
            !ids.length ||
            !Number.isInteger(samples) ||
            samples < 1 ||
            samples > 50 ||
            !Number.isInteger(parallel) ||
            parallel < 1 ||
            parallel > 32 ||
            concurrency < 0 ||
            concurrency > 200 ||
            !name.trim()
          }
          onClick={launch}
        >
          {busy ? '创建中…' : '开始评测'}
        </Button>
      </div>
    </Modal>
  )
}

const presets: Record<string, number> = {
  accuracy: 40,
  recall: 20,
  ttft: 10,
  tps: 10,
  tokens: 10,
  citation_recall: 10,
}
const groups = [
  [
    '质量与可靠性',
    'accuracy',
    'effective_accuracy',
    'answer_recall',
    'unsupported',
    'pass_rate',
    'effective_pass_rate',
    'macro_pass_rate',
    'success',
    'mean_reward',
    'error_rate',
  ],
  [
    '检索与引用',
    'recall',
    'precision',
    'f1',
    'mrr',
    'refs',
    'retrieved',
    'citation_recall',
    'citation_precision',
  ],
  ['速度与延迟', 'ttft', 'ttft95', 'decode_tps', 'tpot', 'tps', 'cps', 'latency', 'p50', 'p95', 'duration'],
  ['长度与用量', 'tokens', 'input', 'output', 'cache', 'length', 'calls', 'tools'],
  ['成本与效率', 'cost', 'total_cost', 'per_pass', 'tokens_per_pass'],
]
type Weight = { weight: number; target: number; direction: number }
type Weights = Record<string, Weight>

function readSavedWeights(): Weights {
  try {
    const raw = JSON.parse(localStorage.getItem('theseusWeights') || '{}')
    return raw && typeof raw === 'object' ? raw : {}
  } catch {
    return {}
  }
}

function scoreDetails(report: Report, defs: Definition[], weights: Weights) {
  let numerator = 0,
    denominator = 0
  const missed: string[] = [],
    parts: Record<string, number> = {}
  for (const def of defs) {
    const cfg = weights[def.id],
      metric = report.metrics[def.id]
    if (!cfg || !Number.isFinite(cfg.weight) || cfg.weight <= 0) continue
    const direction = cfg.direction ?? def.direction
    const badTarget =
      !Number.isFinite(cfg.target) ||
      cfg.target < 0 ||
      (cfg.target === 0 && direction !== -1)
    if (!metric || metric.value == null || !Number.isFinite(metric.value) || badTarget) {
      missed.push(def.label)
      continue
    }
    const ratio =
      direction === 0
        ? 1 - Math.abs(metric.value - cfg.target) / cfg.target
        : direction === 1
          ? metric.value / cfg.target
          : cfg.target === 0
            ? metric.value <= 0
              ? 1
              : 0
            : metric.value <= 0
              ? 1
              : cfg.target / metric.value
    parts[def.id] = Math.min(1, Math.max(0, ratio)) * 100
    numerator += cfg.weight * parts[def.id]
    denominator += cfg.weight
  }
  return { missed, parts, score: denominator ? numerator / denominator : null }
}
function Scoring({
  report,
  defs,
  weights,
  set,
}: {
  report: Report
  defs: Definition[]
  weights: Weights
  set: (w: Weights) => void
}) {
  const { score, missed, parts } = scoreDetails(report, defs, weights)
  return (
    <section className="card padded stack scoring">
      <div className="between wrap">
        <div>
          <h2>自定义加权分</h2>
          <small>按目标值折算至 100 分。缺失或无效目标不计权，其余权重按比例重新分配。</small>
        </div>
        <span className="aggregateScore">
          {score == null ? '—' : score.toFixed(1)} <small>/ 100</small>
        </span>
      </div>
      {missed.length > 0 && <div className="note">未计入　{missed.join('、')}</div>}
      <details>
        <summary>配置权重与目标值</summary>
        <p>
          越高越好的指标用实测值除以目标，越低越好的指标用目标除以实测值，接近目标按偏离目标的相对幅度扣分，范围均为
          0–100。目标需大于 0。权重为 0 时只展示原值。配置保存在当前浏览器中。
        </p>
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>指标</th>
                <th>方向</th>
                <th>原始值</th>
                <th>权重</th>
                <th>目标值</th>
                <th>折算分</th>
              </tr>
            </thead>
            <tbody>
              {defs.map((d) => (
                <tr key={d.id}>
                  <td>{d.label}</td>
                  <td>
                    <Picker
                      label={d.label + '计分方向'}
                      value={String(weights[d.id]?.direction ?? d.direction)}
                      set={(v) => set({ ...weights, [d.id]: { ...weights[d.id], direction: +v } })}
                      options={{ '1': '越高越好', '-1': '越低越好', '0': '接近目标' }}
                    />
                  </td>
                  <td>
                    {formats(report.metrics[d.id].value, d.unit)} {d.unit !== '%' && d.unit}
                  </td>
                  {(['weight', 'target'] as const).map((k) => (
                    <td key={k}>
                      <input
                        type="number"
                        min="0"
                        step="any"
                        aria-label={d.label + (k === 'weight' ? '权重' : '目标')}
                        value={weights[d.id]?.[k] ?? 0}
                        onChange={(e) =>
                          set({
                            ...weights,
                            [d.id]: { ...weights[d.id], [k]: Math.max(0, +e.target.value) },
                          })
                        }
                      />
                    </td>
                  ))}
                  <td>{parts[d.id]?.toFixed(1) ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <Button onClick={() => set(defaultWeights(defs))}>还原示例权重</Button>
      </details>
    </section>
  )
}
const defaultWeights = (defs: Definition[]) =>
  Object.fromEntries(
    defs.map((d) => [d.id, { weight: presets[d.id] || 0, target: d.target, direction: d.direction }]),
  )
function download(name: string, content: string, mime: string) {
  const url = URL.createObjectURL(new Blob([content], { type: mime }))
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 3000)
}
function exportCsv(data: Analysis) {
  const cells = (arr: (string | number | null)[]) =>
    arr
      .map((x) => {
        const text = String(x ?? '')
        return (
          '"' +
          (typeof x === 'string' && /^[\s]*[=+@|-]/.test(text) ? "'" : '') +
          text.replaceAll('"', '""') +
          '"'
        )
      })
      .join(',')
  const lines = [
    cells([
      '指标',
      '单位',
      '计算口径',
      ...data.reports.flatMap((r) => [r.agent + ' · ' + r.id, r.agent + ' · 样本数']),
    ]),
  ]
  for (const d of data.definitions)
    lines.push(
      cells([
        d.label,
        d.unit,
        d.note,
        ...data.reports.flatMap((r) => [r.metrics[d.id].value, r.metrics[d.id].n]),
      ]),
    )
  download('Theseus-指标清单.csv', '\ufeff' + lines.join('\r\n'), 'text/csv;charset=utf-8')
}

function Checklist({ data, multi }: { data: Analysis; multi: boolean }) {
  const [tab, setTab] = useState('全部')
  const { definitions, reports } = data
  return (
    <section className="card matrixChecklist">
      <div className="card-head wrap">
        <h2>
          {multi ? '横向对比清单' : '原始能力指标'} <small> / {definitions.length} 项</small>
        </h2>
        <Picker
          value={tab}
          set={setTab}
          options={Object.fromEntries(['全部', ...groups.map((g) => g[0])].map((k) => [k, k]))}
          label="指标类别"
        />
      </div>
      <div className="scroll">
        <table className="measureTable">
          <thead>
            <tr>
              <th>指标 / 单位</th>
              {reports.map((r, i) => (
                <th key={r.id}>
                  <a title={r.name} href={'#runs/' + r.id}>
                    <i style={{ background: paint(i) }} />
                    {r.agent} <ArrowUpRight />
                  </a>
                </th>
              ))}
            </tr>
          </thead>
          {groups
            .filter(([g]) => tab === '全部' || tab === g)
            .map(([g, ...keys]) => (
              <tbody key={g}>
                <tr className="measureGroup">
                  <td colSpan={reports.length + 1}>{g}</td>
                </tr>
                {keys.map((k) => {
                  const d = definitions.find((x) => x.id === k)
                  if (!d) return null
                  const max =
                    d.unit === '%'
                      ? 100
                      : Math.max(...reports.map((r) => Math.abs(r.metrics[k]?.value || 0)), 0.000000001)
                  const dirTag = d.direction === 1 ? ' ↑' : d.direction === -1 ? ' ↓' : ''
                  return (
                    <tr key={k}>
                      <td>
                        <b>{d.label}</b>{' '}
                        <small>
                          {d.unit}
                          {dirTag}
                        </small>
                        <div>{d.note}</div>
                      </td>
                      {reports.map((r, i) => {
                        const cell = r.metrics[k] || { value: null, n: 0 }
                        const { value, n } = cell
                        return (
                          <td key={r.id}>
                            {value != null ? (
                              <>
                                <div className="between">
                                  <b>
                                    {formats(value, d.unit)}
                                    {d.unit && d.unit !== '%' ? ' ' + d.unit : ''}
                                  </b>
                                  <small>n = {n}</small>
                                </div>
                                <div className="hbar">
                                  <span
                                    style={{
                                      width: Math.min(100, (Math.abs(value) / max) * 100) + '%',
                                      background: paint(i),
                                    }}
                                  />
                                </div>
                              </>
                            ) : (
                              <small>—　{reason(d, r)}</small>
                            )}
                          </td>
                        )
                      })}
                    </tr>
                  )
                })}
              </tbody>
            ))}
        </table>
      </div>
    </section>
  )
}

function Samples({ data }: { data: Analysis }) {
  const [selected, setSelected] = useState('')
  const [metric, setMetric] = useState('accuracy')
  const report = data.reports.find((x) => x.id === selected) || data.reports[0]
  const def = data.definitions.find((x) => x.id === metric)!
  return (
    <section className="card">
      <div className="card-head wrap">
        <h2>逐题观测明细</h2>
        <div className="actions">
          <Picker
            label="明细运行"
            value={report.id}
            set={setSelected}
            options={Object.fromEntries(data.reports.map((r) => [r.id, r.agent]))}
          />
          <Picker
            label="明细指标"
            value={metric}
            set={setMetric}
            options={Object.fromEntries(
              data.definitions
                .filter(
                  (d) =>
                    ![
                      'total_cost',
                      'per_pass',
                      'tokens_per_pass',
                      'success',
                      'effective_accuracy',
                      'effective_pass_rate',
                      'macro_pass_rate',
                      'p95',
                      'p50',
                      'ttft95',
                    ].includes(d.id),
                )
                .map((d) => [d.id, d.label]),
            )}
          />
        </div>
      </div>
      <div className="scroll">
        <table>
          <thead>
            <tr>
              <th>试验</th>
              <th>
                {def.label} {def.unit}
              </th>
              <th>首段 / 总耗时 ms</th>
              <th>检索 → 引用</th>
              <th>计时 / 计费来源</th>
            </tr>
          </thead>
          <tbody>
            {report.rows.map((row) => (
              <tr key={row.id}>
                <td>
                  <a className="text-link" href={'#runs/' + report.id}>
                    {row.task}
                  </a>
                  <small className="block">{row.id.split('__')[1]}</small>
                </td>
                <td>{formats(row.values[metric], def.unit)}</td>
                <td>
                  {formats(row.values.ttft, 'ms')} / {formats(row.values.latency, 'ms')}
                </td>
                <td className="refCell">
                  {row.meta.retrieved?.join(', ') || '—'} → {row.meta.citations?.join(', ') || '—'}
                  <small className="block">{row.meta.retrieval}</small>
                </td>
                <td>
                  {row.meta.source} / {row.meta.price}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  )
}

export function MetricsPage({
  runs: history,
  id,
  tasks,
  refresh,
  accounts,
  multi,
  mode = 'agent',
}: Props) {
  const model = mode !== 'agent'
  const runs = history.filter((r) => (r.mode || 'agent') === mode)
  const title =
    mode === 'direct'
      ? '基座直测'
      : mode === 'fixed'
        ? '固定 Agent 换模型'
        : multi
          ? '多 Agent 横评'
          : '单 Agent 能力'
  const [modal, setModal] = useState(false)
  const [data, setData] = useState<Analysis>()
  const [err, setErr] = useState('')
  const [cat, setCat] = useState('')
  const [scope, setScope] = useState('common')
  const [prices, setPrices] = useState<Record<string, Price | null>>({})
  const [priceOpen, setPriceOpen] = useState(false)
  const [weights, setWeights] = useState<Weights>({})
  const [weighted, setWeighted] = useState(false)
  const [choose, setChoose] = useState(false)
  const [q, setQ] = useState('')
  const [ids, setIds] = useState<string[]>(() => {
    const group = multi && id ? runs.filter((r) => r.group === id) : []
    if (group.length) return group.reverse().map((r) => r.id)
    if (model && id && runs.some((r) => r.id === id)) return [id]
    const focus = runs.find((r) => r.id === id) || runs[0]
    if (!focus) return []
    if (!multi) return [focus.id]
    const paired = focus.group ? runs.filter((r) => r.group === focus.group) : []
    if (model) return paired.length ? paired.reverse().map((r) => r.id) : [focus.id]
    if (paired.length > 1) return paired.reverse().map((r) => r.id)
    const overlap = (b: Run) =>
      b.cases.filter((c) => focus.cases.some((x) => x.id === c.id && x.version === c.version)).length
    const other = runs.filter((r) => r !== focus).sort((a, b) => overlap(b) - overlap(a))[0]
    return other ? [focus.id, other.id] : [focus.id]
  })
  useEffect(() => {
    if (!id) return
    const group = multi
      ? runs
          .filter((r) => r.group === id)
          .reverse()
          .map((r) => r.id)
      : runs.filter((r) => r.id === id).map((r) => r.id)
    if (group.length) setIds(group)
  }, [id, runs.filter((r) => (multi ? r.group === id : r.id === id)).length])
  const rev = runs
    .filter((r) => ids.includes(r.id))
    .map((r) => r.status + ':' + r.count + ':' + Object.keys(r.reviews || {}).length + ':' + Object.values(r.reviews || {}).map((x) => x.grounding || '').join(''))
    .join('|')
  const idsKey = ids.join(',')
  useEffect(() => {
    if (!ids.length) {
      setData(undefined)
      return
    }
    let ok = true
    api<Analysis>('analysis', { ids, scope, category: cat, prices })
      .then((res) => {
        if (!ok) return
        setData(res)
        setErr('')
        setWeights((old) =>
          Object.keys(old).length
            ? old
            : {
                ...defaultWeights(res.definitions),
                ...readSavedWeights(),
              },
        )
      })
      .catch((e) => ok && setErr(message(e)))
    return () => {
      ok = false
    }
  }, [rev, idsKey, cat, scope, prices])
  const enabled = multi && !model ? ids.length >= 2 : !!ids.length
  const ready = data && idsKey === data.reports.map((r) => r.id).join(',')
  const reports = data?.reports || []
  const selectedRuns = ids.map((key) => runs.find((r) => r.id === key)).filter((r): r is Run => !!r)
  function pick(key: string) {
    setIds(ids.includes(key) ? ids.filter((k) => k !== key) : [...ids, key])
    setCat('')
  }
  return (
    <div className="measurePage stack">
      <PageTitle
        title={title}
        sub={
          mode === 'direct'
            ? '仅提交原始题面。禁用 Agent、检索、工具、记忆与追加指令。'
            : mode === 'fixed'
              ? '用同一控制器、指令、任务快照与运行方案，观察更换模型后的变化。'
              : multi
                ? '并排查看各项实测值。条形仅表示数值大小，按行比较。'
                : '查看一次运行的质量、速度、用量与成本。可按使用场景自定权重。'
        }
      >
        {ready && enabled && (
          <>
            <Button
              onClick={() =>
                download(
                  'Theseus-指标清单.html',
                  printable(
                    data!,
                    reports.map((_, i) => paint(i)),
                    scope,
                    cat,
                    mode,
                  ),
                  'text/html;charset=utf-8',
                )
              }
            >
              <Download />
              可视化清单
            </Button>
            <Button onClick={() => exportCsv(data!)}>清单 CSV</Button>
            <Button
              onClick={() =>
                download(
                  'Theseus-观测.json',
                  JSON.stringify(
                    {
                      ...data,
                      ...(!multi && weighted
                        ? { weights, weighted: scoreDetails(reports[0], data!.definitions, weights) }
                        : {}),
                    },
                    null,
                    2,
                  ),
                  'application/json',
                )
              }
            >
              明细 JSON
            </Button>
          </>
        )}
        <Button kind="primary" onClick={() => setModal(true)}>
          <Plus />
          {model ? '新建模型评测' : multi ? '新建横评' : '新建能力测试'}
        </Button>
      </PageTitle>
      {model && (
        <div className="modeChooser">
          <a className={mode === 'direct' ? 'on' : ''} href="#models">
            基座直测
          </a>
          <a className={mode === 'fixed' ? 'on' : ''} href="#fixed">
            固定 Agent
          </a>
        </div>
      )}
      <section className="card padded stack">
        <div className="between wrap">
          {multi ? (
            <div className="actions wrap">
              <Button onClick={() => setChoose(!choose)}>
                <Users />
                选择运行 · {ids.length} <ChevronDown />
              </Button>
              <Picker
                label="切换实验组"
                value={
                  selectedRuns[0]?.group &&
                  selectedRuns.every((r) => r.group === selectedRuns[0].group) &&
                  selectedRuns.length === runs.filter((r) => r.group === selectedRuns[0].group).length
                    ? selectedRuns[0].group
                    : ''
                }
                set={(g) => {
                  if (g) {
                    setIds(
                      runs
                        .filter((r) => r.group === g)
                        .reverse()
                        .map((r) => r.id),
                    )
                    setCat('')
                  }
                }}
                options={{
                  '': '切换实验组',
                  ...Object.fromEntries(
                    runs
                      .filter((r) => r.group)
                      .map((r) => [
                        r.group!,
                        r.name.split(' · ').slice(0, -1).join(' · ').slice(0, 18) +
                          ' · ' +
                          r.group!.slice(0, 5),
                      ]),
                  ),
                }}
              />
            </div>
          ) : (
            <Picker
              label="单次运行"
              value={ids[0] || ''}
              set={(v) => {
                setIds([v])
                setCat('')
              }}
              options={Object.fromEntries(runs.map((r) => [r.id, r.name + ' · ' + r.id.slice(0, 5)]))}
            />
          )}
          <div className="actions wrap">
            {multi && (
              <Picker
                label="样本范围"
                value={scope}
                set={setScope}
                options={{ common: '相同任务及版本', all: '各自全部任务' }}
              />
            )}
            <Picker
              value={cat}
              set={setCat}
              label="任务分类"
              options={{
                '': '全部分类',
                ...Object.fromEntries((data?.categories || []).map((c) => [c, c])),
              }}
            />
            <Button onClick={() => setPriceOpen(!priceOpen)}>
              <Coins />
              成本设置
            </Button>
            {!multi && (
              <label className="inline">
                <input
                  type="checkbox"
                  checked={weighted}
                  onChange={(e) => setWeighted(e.target.checked)}
                />
                启用加权分
              </label>
            )}
          </div>
        </div>
        {choose && multi && (
          <>
            <div className="between wrap">
              <Find value={q} set={setQ} hint="搜索评测、模型或 Agent" />
              <button
                className="text-link"
                onClick={() =>
                  setIds(
                    runs
                      .filter((r) =>
                        (r.name + r.model + r.id + r.provider).toLowerCase().includes(q.toLowerCase()),
                      )
                      .map((r) => r.id),
                  )
                }
              >
                全选筛选结果
              </button>
              <button className="text-link" onClick={() => setIds([])}>
                清空
              </button>
            </div>
            <div className="options matrixChoices">
              {runs
                .filter((r) =>
                  (r.name + r.model + r.id + r.provider).toLowerCase().includes(q.toLowerCase()),
                )
                .map((r) => (
                  <label key={r.id} className={'option ' + (ids.includes(r.id) ? 'selected' : '')}>
                    <input
                      type="checkbox"
                      checked={ids.includes(r.id)}

                      onChange={() => pick(r.id)}
                    />
                    <span>
                      {r.name}
                      <small>
                        {providers[r.provider]} · {r.model || r.id.slice(0, 6)} · {r.tasks.length} 题
                      </small>
                    </span>
                  </label>
                ))}
            </div>
          </>
        )}
        {ready && (
          <div className="agentLanes">
            {reports.map((r, i) => (
              <div className="lane" key={r.id}>
                <div className="between">
                  <b>
                    <i style={{ background: paint(i) }} />
                    {r.agent}
                  </b>
                  <Badge status={r.status} />
                </div>
                <small>
                  {providers[r.provider]} ·{' '}
                  {selectedRuns[i]?.mode === 'direct'
                    ? selectedRuns[i]?.raw
                      ? 'Raw 补全 · '
                      : '单次问答 · '
                    : ''}{' '}
                  {[...new Set(r.rows.map((x) => x.meta.model).filter(Boolean))].join(', ') ||
                    r.model ||
                    '未指定模型'}{' '}
                  · {[...new Set(r.rows.map((x) => x.meta.price))].join('、') || '等待计费数据'}
                </small>
                <div className="between">
                  <small>
                    {r.tasks} 题 × {r.samples} 次 · 已完成 {r.rows.length}/{r.planned}
                  </small>
                  <a className="text-link" href={'#runs/' + r.id}>
                    原记录
                    <ArrowUpRight />
                  </a>
                </div>
              </div>
            ))}
          </div>
        )}
        {priceOpen && (
          <>
            <small>
              已上报的真实费用优先。下列价格只作用于当前分析，不代表套餐扣费。勾选后输入单价，0
              表示免费，缓存价留空按输入价。
            </small>
            {reports.map((r) => (
              <div key={r.id}>
                <b>{r.agent}</b>
                <Rates
                  price={r.id in prices ? prices[r.id] : r.price}
                  set={(v) => setPrices({ ...prices, [r.id]: v })}
                />
              </div>
            ))}
          </>
        )}
        {multi && ready && (
          <small>
            共同版本 {data!.shared} 题 ·{' '}
            {scope === 'common'
              ? '仅统计每组都选过、且快照一致的题。'
              : '各组题集可能不同，请留意样本数。'}{' '}
            n 表示该值使用的样本数量。
          </small>
        )}
      </section>
      {model && selectedRuns.length > 0 && (
        <details className="modelBanner">
          <summary>核对本次实验条件</summary>
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>目标</th>
                  <th>执行路径</th>
                  <th>运行方案</th>
                  <th>本机采样参数</th>
                  <th>任务并发</th>
                  <th>重复</th>
                </tr>
              </thead>
              <tbody>
                {selectedRuns.map((r) => (
                  <tr key={r.id}>
                    <td>{r.agent_label || r.name}</td>
                    <td>{mode === 'fixed' ? '固定控制器' : r.raw ? 'Raw 无模板' : '单次模型问答'}</td>
                    <td>{mode === 'fixed' ? r.runtime_info?.name || '默认' : '无 Agent'}</td>
                    <td>
                      {r.provider === 'ollama' && r.inference
                        ? '温度 ' +
                          r.inference.temperature +
                          ' · 种子 ' +
                          r.inference.seed +
                          ' · 输出上限 ' +
                          r.inference.num_predict
                        : '供应方设置'}
                    </td>
                    <td>{r.parallel}</td>
                    <td>{r.samples}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
      {model && new Set(selectedRuns.map((r) => r.group)).size > 1 && (
        <div className="warning">正在跨实验组查看。请核对输入模板、采样参数和控制器是否一致。</div>
      )}
      {enabled && selectedRuns.length > 0 && <ProcessChart runs={selectedRuns} refresh={refresh} />}
      <Warning error={err} />
      {!enabled || !data ? (
        <Empty>
          {model
            ? '选择已有模型实验，或新建一次模型评测。'
            : multi
              ? '请选择至少两次评测运行，或新建一次横评。'
              : '请先发起能力测试。'}
        </Empty>
      ) : !ready ? (
        <Empty>正在汇总原始观测…</Empty>
      ) : !data.shared && scope === 'common' ? (
        <Empty>没有共同版本的任务。请选择其他运行，或切换为各自全部任务。</Empty>
      ) : (
        <>
          {!multi && weighted && (
            <Scoring
              report={reports[0]}
              defs={data.definitions}
              weights={weights}
              set={(w) => {
                setWeights(w)
                localStorage.setItem('theseusWeights', JSON.stringify(w))
              }}
            />
          )}
          <div className="miniMetrics coreKpis">
            {[
              ['accuracy', '回答准确率', Activity],
              ['recall', '资料召回率', Layers],
              ['tps', '回答速度', Zap],
              ['ttft', '首 token 延迟', Zap],
              ['tokens', '平均 token 消耗', Coins],
              ['length', '平均回答长度', FileText],
              ['refs', '平均引用资料', FileText],
            ].map(([key, label, IconComp]) => {
              const idKey = key as string
              const Icon = IconComp as typeof Activity
              const def = data.definitions.find((d) => d.id === idKey)
              const unit = def?.unit || ''
              return (
                <div className="card kpiCard" key={idKey}>
                  <div className="between">
                    <span>{label as string}</span>
                    <Icon />
                  </div>
                  <div className="kpiRows">
                    {reports.slice(0, 8).map((r, i) => (
                      <div className="kpiRow" key={r.id} title={r.agent}>
                        <span className="kpiName">
                          <i style={{ background: paint(i) }} />
                          {r.agent}
                        </span>
                        <span className="kpiVal">
                          <strong>{formats(r.metrics[idKey]?.value, unit)}</strong>
                          {unit && unit !== '%' && <small> {unit}</small>}
                        </span>
                      </div>
                    ))}
                    {reports.length > 8 && (
                      <small>另有 {reports.length - 8} 组详见下方对比清单</small>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
          <VisualResults data={data} runs={selectedRuns} />
          <Checklist data={data} multi={multi} />
          <Samples data={data} />
          <small>
            {mode === 'direct'
              ? '直测不经过检索和工具。客户端响应耗时含模型加载与服务排队。使用对话 API 时服务商可能应用自己的模板。'
              : '同一内置 BM25 检索器不会因模型改变而更换检索结果。历史非流式记录没有首 token 数据。'}{' '}
            样本较少时请增加重复次数。
          </small>
        </>
      )}
      {modal && model ? (
        <ModelModal
          mode={mode}
          tasks={tasks}
          accounts={accounts}
          close={() => setModal(false)}
          refresh={refresh}
        />
      ) : (
        modal && (
          <MatrixModal
            multi={multi}
            tasks={tasks}
            accounts={accounts}
            close={() => setModal(false)}
            refresh={refresh}
          />
        )
      )}
    </div>
  )
}
