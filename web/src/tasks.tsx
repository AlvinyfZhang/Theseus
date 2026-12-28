import { useState, useEffect } from 'react'
import {
  Plus,
  FileUp,
  BookOpen,
  Copy,
  ArrowUpRight,
  PencilLine,
  Play,
  Check,
  ChevronRight,
  Layers,
  RotateCw,
} from 'lucide-react'
import { Account, api, goto, message, providers, rules, Rule, Task, Start, usage } from './types'
import { Button, Empty, External, Find, Modal, PageTitle, Picker, Warning } from './ui'

import { RuntimeSelect } from './lab'
const advice: Record<string, string> = {
  harbor:
    '直接调用上游 Harbor 内置 Agent（50+ 主流 Coding/Terminal Agent，如 claude-code、codex、openhands、aider、terminus-2）与 41 种沙箱环境，完整保留 Harbor 原生执行与 ATIF 轨迹。',
  ollama:
    '调用本机 Ollama 已安装的模型，经 Theseus Agent 执行。请填写完整模型 ID。要移除 Agent，请改用「基座直测」。',
  oracle: '运行题目自带的参考解，检查环境和判分器，不调用模型。',
  nop: '不执行任何操作，验证空结果能否被判为失败。不调用模型。',
  submit: '提供每道题的答案，由沙箱内的判分器评分。不调用模型，仅支持文本题。',
  service:
    '使用外部服务自己的工具、检索与记忆。题面和附加指令发送到本机登记的服务，附加资料由 endpoints.json 控制。仅支持单请求回答题。',
  mlx: '使用本机通过损失门槛的微调版本。模型 ID 填写微调实验编号。',
  classifier:
    '使用在流程与质检中训练过的分类器。在模型名称处填写已通过验收的版本编号，仅适用于文本分类题。',
  'codex-stream':
    '使用官方 Codex App Server，以本机 ChatGPT 套餐实时采集首段文本延迟和 token。默认使用账号推荐模型。',
  compatible:
    '通过服务端环境变量 THESEUS_API_BASE 与 THESEUS_API_KEY 接入兼容 Chat Completions 的流式模型。需要填写模型名称。',
  codex: '使用本机 Codex 的 ChatGPT 登录，忽略用户供应商配置。将消耗套餐额度。',
  'switch-codex': '读取本机 Codex CLI 的当前配置。请先在 CC Switch 确认供应商，可能产生 API 费用。',
  claude: '通过本机 Claude Code 当前配置运行，计费方式由 CC Switch 中的供应商决定。',
  chatgpt: '使用独立授权的 ChatGPT 套餐或可用点数，通过 Responses API 直接作答。',
}
const toggle = (array: string[], id: string) =>
  array.includes(id) ? array.filter((i) => i !== id) : [...array, id]
function AccountPicker({
  list,
  account,
  set,
}: {
  list: Account[]
  account: string
  set: (s: string) => void
}) {
  return (
    <Picker
      label="ChatGPT 账号"
      value={account}
      set={set}
      options={Object.fromEntries(list.map((a) => [a.id, a.label + ' · ' + a.id.slice(0, 4)]))}
    />
  )
}

export function RunForm({
  tasks,
  preset,
  accounts,
  close,
  refresh,
}: {
  tasks: Task[]
  preset: Start
  accounts: Account[]
  close: () => void
  refresh: () => void
}) {
  const base = preset.base,
    table = base?.cases || tasks
  const [ids, setIds] = useState(preset.ids || base?.tasks || [tasks[0]?.id].filter(Boolean))
  const [provider, setProvider] = useState(preset.provider || base?.provider || 'oracle')
  const [harborAgent, setHarborAgent] = useState(base?.harbor_agent || 'claude-code')
  const [harborEnv, setHarborEnv] = useState(base?.harbor_env || 'docker')
  const [harborCaps, setHarborCaps] = useState<{ agents: string[]; environments: string[] }>()
  const [name, setName] = useState(base ? base.name.slice(0, 82) + ' · 复测' : '')
  const [runtime, setRuntime] = useState(preset.runtime ?? base?.runtime ?? '')
  const [instruction, setInstruction] = useState(base?.instruction || '')
  const [obs, setObs] = useState(base?.observations || ({} as Record<string, unknown>))
  const [model, setModel] = useState(preset.model || base?.model || '')
  const [samples, setSamples] = useState(base?.samples || 1),
    [parallel, setParallel] = useState(base?.parallel || 2)
  const [answers, setAnswers] = useState<Record<string, string>>(base?.answers || {})
  const [query, setQuery] = useState(''),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false)
  const enabled = accounts.filter((a) => a.enabled)
  const [account, setAccount] = useState(
    enabled.find((a) => a.id === localStorage.getItem('account'))?.id || enabled[0]?.id || '',
  )
  const [models, setModels] = useState<Record<string, string>>({})
  const list = table.filter((t) =>
    (t.id + t.title + t.category).toLowerCase().includes(query.toLowerCase()),
  )
  const selected = table.filter((t) => ids.includes(t.id))
  const native = selected.some((t) => t.rule === 'native' && !t.text_answer),
    plan = provider === 'chatgpt'
  const offline = ['oracle', 'nop', 'submit'].includes(provider)
  const all = list.length > 0 && list.every((t) => ids.includes(t.id))
  const placeholder = (
    selected.length === 1 ? selected[0].title : providers[provider] + ' · ' + ids.length + ' 项任务'
  ).slice(0, 90)
  useEffect(() => {
    api<{ agents: string[]; environments: string[] }>('harbor/capabilities')
      .then(setHarborCaps)
      .catch(() => {})
  }, [])
  useEffect(() => {
    if (!plan || !account) return
    let ok = true
    setModels({})
    setError('')
    api<{ id: string; name: string }[]>('models/' + account)
      .then((ms) => {
        if (!ok) return
        setModels(Object.fromEntries(ms.map((m) => [m.id, m.name])))
        setModel((current) => ms.find((m) => m.id === current)?.id || ms[0]?.id || '')
        if (!ms.length) setError('当前账号暂无可用模型')
      })
      .catch((e) => ok && setError(message(e)))
    return () => {
      ok = false
    }
  }, [provider, account])
  async function run() {
    setError('')
    setBusy(true)
    try {
      if (plan) localStorage.setItem('account', account)
      const r = await api<{ id: string }>('runs', {
        name: name.trim() || placeholder,
        tasks: ids,
        provider,
        harbor_agent: provider === 'harbor' ? harborAgent : '',
        harbor_env: provider === 'harbor' ? harborEnv : '',
        runtime,
        instruction: offline ? '' : instruction,
        agent_label: base?.provider === provider ? base?.agent_label || '' : '',
        price: base?.provider === provider && base?.model === model ? base.price : null,
        observations:
          provider === 'submit'
            ? Object.fromEntries(Object.entries(obs).filter(([id]) => ids.includes(id)))
            : {},
        samples,
        parallel,
        answers:
          provider === 'submit' ? Object.fromEntries(ids.map((id) => [id, answers[id] || ''])) : {},
        source: base?.id || '',
        account: plan ? account : '',
        model: offline ? '' : model.trim(),
      })
      close()
      refresh()
      goto('runs/' + r.id)
    } catch (e) {
      setError(message(e))
      setBusy(false)
    }
  }
  async function importAnswers(file?: File) {
    if (!file) return
    try {
      const data = JSON.parse(await file.text())
      if (
        !data ||
        Array.isArray(data) ||
        typeof data !== 'object' ||
        ids.some((id) => typeof data[id] !== 'string' && typeof data[id]?.answer !== 'string')
      )
        throw Error('文件需包含每个选中任务的编号和字符串答案')
      setAnswers(
        Object.fromEntries(
          ids.map((id) => [id, typeof data[id] === 'string' ? data[id] : data[id].answer]),
        ),
      )
      setObs(
        Object.fromEntries(
          ids.filter((id) => data[id]?.observation).map((id) => [id, data[id].observation]),
        ),
      )
      setError('')
    } catch (e) {
      setError(message(e))
    }
  }
  return (
    <Modal close={close} title={base ? '按快照复测' : '新建评测'} wide>
      <div className="modal-body setup">
        <div className="stack">
          <label>
            评测名称
            <input
              placeholder={placeholder}
              value={name}
              maxLength={90}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label>
            执行方式
            <Picker
              label="执行方式"
              value={provider}
              set={(p) => {
                setProvider(p)
                if (p === 'service') setRuntime('')
                setModel('')
                setError('')
              }}
              options={providers}
            />
          </label>
          <div className="note">
            {advice[provider]} {plan && <External url={usage}>管理用量</External>}
          </div>
          {provider === 'harbor' && (
            <div className="split">
              <label>
                Harbor 内置 Agent
                <Picker
                  label="Harbor 内置 Agent"
                  value={harborAgent}
                  set={setHarborAgent}
                  options={Object.fromEntries(
                    (harborCaps?.agents?.length
                      ? harborCaps.agents
                      : ['claude-code', 'codex', 'openhands', 'aider', 'terminus-2', 'gemini-cli', 'oracle', 'nop']
                    ).map((x) => [x, x]),
                  )}
                />
              </label>
              <label>
                Harbor 沙箱环境
                <Picker
                  label="Harbor 沙箱环境"
                  value={harborEnv}
                  set={setHarborEnv}
                  options={Object.fromEntries(
                    (harborCaps?.environments?.length
                      ? harborCaps.environments
                      : ['docker', 'daytona', 'modal', 'e2b', 'gke', 'podman']
                    ).map((x) => [x, x]),
                  )}
                />
              </label>
            </div>
          )}
          {plan &&
            (!enabled.length ? (
              <Button
                onClick={() => {
                  close()
                  goto('settings')
                }}
              >
                连接 ChatGPT <ArrowUpRight />
              </Button>
            ) : (
              <>
                <AccountPicker list={enabled} account={account} set={setAccount} />
                <label>
                  模型 · 使用 ChatGPT 套餐
                  <Picker label="可用模型" value={model} set={setModel} options={models} />
                </label>
              </>
            ))}
          {!offline && !plan && (
            <label>
              {provider === 'service'
                ? '外部 Agent 服务编号'
                : ['ollama', 'compatible', 'classifier'].includes(provider)
                  ? '模型 ID（必填）'
                  : '模型名称（可选）'}
              <input
                placeholder={
                  provider === 'service' ? '填写 endpoints.json 中的编号' : '留空使用 CLI 默认值'
                }
                value={model}
                maxLength={100}
                onChange={(e) => setModel(e.target.value)}
              />
            </label>
          )}
          {provider !== 'service' && <RuntimeSelect value={runtime} set={setRuntime} />}
          {!offline && (
            <details>
              <summary>Agent 附加指令</summary>
              <textarea
                value={instruction}
                onChange={(e) => setInstruction(e.target.value)}
                rows={3}
                maxLength={5000}
              />
            </details>
          )}
          <div className="split">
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
              并发数
              <input
                type="number"
                min={1}
                max={32}
                value={parallel || ''}
                onChange={(e) => setParallel(+e.target.value)}
              />
            </label>
          </div>
          {!!base && <small>沿用 #{base.id.slice(0, 6)} 的任务快照。CLI 使用本机当前登录与配置。</small>}
          {!offline && provider !== 'classifier' && (
            <small>
              题面将发送给所选服务。
              {native
                ? '终端任务默认最多调用 12 轮（可通过 THESEUS_MAX_TURNS 调整），并将容器反馈发给模型。'
                : '每次试验调用一次模型。'}
            </small>
          )}
          {selected.some((t) => t.source === 'native') && (
            <div className="warning">包含本地脚本。请只运行已审核的 Docker 配置和任务。</div>
          )}
        </div>
        <div className="task-pick stack">
          <div className="between">
            <b>
              选择任务 · {ids.length} / {table.length}
            </b>
            <button
              className="text-link"
              onClick={() =>
                setIds(
                  all
                    ? ids.filter((id) => !list.some((t) => t.id === id))
                    : [...new Set([...ids, ...list.map((t) => t.id)])],
                )
              }
            >
              {all ? '取消全选' : '全选'}
            </button>
          </div>
          <Find value={query} set={setQuery} />
          <div className="options">
            {list.map((t) => (
              <label key={t.id} className={'option ' + (ids.includes(t.id) ? 'selected' : '')}>
                <input
                  type="checkbox"
                  checked={ids.includes(t.id)}
                  onChange={() => setIds(toggle(ids, t.id))}
                />
                <span>
                  {t.title}
                  <small>
                    {t.category} · {rules[t.rule]}
                  </small>
                </span>
              </label>
            ))}
            {!list.length && <Empty>没有匹配的任务</Empty>}
          </div>
        </div>
        {provider === 'submit' && (
          <div className="span stack">
            <div className="between">
              <b>提交答案 · 空白按空答案判分</b>
              <label className="btn upload">
                <FileUp />
                导入 JSON
                <input type="file" accept=".json" onChange={(e) => importAnswers(e.target.files?.[0])} />
              </label>
            </div>
            <small>
              以任务编号为键。值可为答案字符串，或包含 answer 和 observation
              的观测对象。编辑回答会清除该题的导入观测。
            </small>
            {selected.map((t) => (
              <label key={t.id}>
                {t.title} · {t.id}
                <small>{t.prompt}</small>
                <textarea
                  rows={2}
                  value={answers[t.id] || ''}
                  onChange={(e) => {
                    setAnswers({ ...answers, [t.id]: e.target.value })
                    setObs((old) =>
                      Object.fromEntries(Object.entries(old).filter(([id]) => id !== t.id)),
                    )
                  }}
                />
              </label>
            ))}
          </div>
        )}
      </div>
      <Warning
        error={
          error ||
          (provider === 'submit' && native
            ? '提交答案不适用于脚本判分的终端任务，请取消勾选相应任务。'
            : '')
        }
      />
      <div className="foot">
        <small>共 {ids.length * samples} 次试验</small>
        <div className="actions">
          <Button onClick={close}>取消</Button>
          <Button
            kind="primary"
            disabled={
              busy ||
              !ids.length ||
              samples < 1 ||
              samples > 50 ||
              !Number.isInteger(samples) ||
              parallel < 1 ||
              parallel > 32 ||
              !Number.isInteger(parallel) ||
              (plan && !models[model]) ||
              (native && provider === 'submit')
            }
            onClick={run}
          >
            {busy ? <RotateCw className="spin" /> : <Play />}开始评测
          </Button>
        </div>
      </div>
    </Modal>
  )
}

const blank: Task = { id: '', title: '', category: '自定义', rule: 'exact', prompt: '', expected: '' }
const example =
  '{"id":"math-add","title":"加法测试","category":"数学","prompt":"2 + 3 等于几？只回答数字。","expected":"5","rule":"number"}'
function TaskEditor({
  source,
  close,
  refresh,
}: {
  source: Task | 'batch'
  close: () => void
  refresh: () => void
}) {
  const batch = source === 'batch'
  const [form, set] = useState<Task>(batch ? blank : source)
  const [docs, setDocs] = useState(JSON.stringify(form.documents || {}, null, 2))
  const [gold, setGold] = useState(form.relevant?.join(',') || '')
  const [topK, setTopK] = useState(form.top_k || 3)
  const [scorers, setScorers] = useState<
    { name: string; rule: Rule; expected: string; version: number }[]
  >([])
  const [scorerName, setScorerName] = useState('')
  useEffect(() => {
    api<typeof scorers>('scorers')
      .then(setScorers)
      .catch((e) => setError(message(e)))
  }, [])
  const [text, setText] = useState(''),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false)
  const editing = !batch && source.source === 'custom'
  const bind = (key: 'title' | 'id' | 'category' | 'prompt' | 'expected') => ({
    value: form[key] || '',
    onChange: (e: { target: { value: string } }) => set({ ...form, [key]: e.target.value }),
  })
  async function submit() {
    setBusy(true)
    try {
      let items
      if (batch)
        items = text.trim().startsWith('[')
          ? JSON.parse(text)
          : text
              .split('\n')
              .filter((s) => s.trim())
              .map((s) => JSON.parse(s))
      else {
        const { id, title, category, rule, prompt, expected } = form
        items = [
          {
            id,
            title,
            category,
            rule,
            prompt,
            expected,
            documents: JSON.parse(docs || '{}'),
            relevant: gold
              .split(/[,，]/)
              .map((x) => x.trim())
              .filter(Boolean),
            top_k: topK,
          },
        ]
      }
      await api('tasks?edit=' + editing, items)
      refresh()
      close()
    } catch (e) {
      setError(message(e))
      setBusy(false)
    }
  }
  return (
    <Modal title={batch ? '批量导入任务' : editing ? '编辑任务' : '新建任务'} close={close}>
      <div className="modal-body stack">
        {batch ? (
          <>
            <div className="note">
              支持 JSON 数组或 JSONL，每批最多 100 题。失败集原始记录可从「反馈与验收」导入。
            </div>
            <div className="between">
              <label className="btn upload">
                <FileUp />
                读取文件
                <input
                  type="file"
                  accept=".jsonl,.json"
                  onChange={async (e) => setText((await e.target.files?.[0]?.text()) || '')}
                />
              </label>
              <button className="text-link" onClick={() => setText(example)}>
                填入示例
              </button>
            </div>
            <textarea
              rows={12}
              placeholder={example}
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
          </>
        ) : (
          <>
            <label>
              任务名称
              <input {...bind('title')} placeholder="例如 订单金额汇总" />
            </label>
            <div className="split">
              <label>
                编号
                <input disabled={editing} {...bind('id')} placeholder="order-sum" />
              </label>
              <label>
                分类
                <input {...bind('category')} />
              </label>
            </div>
            <small>编号以小写字母开头，仅限小写字母、数字和短横线，最多 48 个字符。</small>
            <label>
              题面
              <textarea rows={5} {...bind('prompt')} placeholder="描述问题、必要的输入数据和答案格式" />
            </label>
            <label>
              判分方式
              <Picker
                label="判分方式"
                value={form.rule}
                set={(r) => set({ ...form, rule: r as Rule })}
                options={Object.fromEntries(Object.entries(rules).filter(([k]) => k !== 'native'))}
              />
            </label>
            <label>
              标准答案
              <textarea rows={3} {...bind('expected')} placeholder="该内容不会出现在模型题面中" />
            </label>
            <small>文本忽略首尾空白，JSON 忽略键顺序。关键词与集合按行分隔。</small>
            <details>
              <summary>复用评分器 · {scorers.length} 个版本</summary>
              <div className="stack">
                <Picker
                  label="套用评分器"
                  value=""
                  set={(i) => {
                    if (i !== '') {
                      const s = scorers[+i]
                      set({ ...form, rule: s.rule, expected: s.expected })
                    }
                  }}
                  options={{
                    '': '选择已保存的评分规则',
                    ...Object.fromEntries(scorers.map((s, i) => [i, s.name + ' · v' + s.version])),
                  }}
                />
                <input
                  value={scorerName}
                  onChange={(e) => setScorerName(e.target.value)}
                  placeholder="评分器名称，同名将保存新版本"
                />
                <Button
                  disabled={!scorerName || !form.expected}
                  onClick={async () => {
                    try {
                      setScorers(
                        await api('scorers', {
                          name: scorerName,
                          rule: form.rule,
                          expected: form.expected,
                        }),
                      )
                      setScorerName('')
                      setError('')
                    } catch (e) {
                      setError(message(e))
                    }
                  }}
                >
                  保存当前规则及答案为模板
                </Button>
              </div>
            </details>
            <details open={!!form.documents && Object.keys(form.documents).length > 0}>
              <summary>检索与引用评测（可选）</summary>
              <div className="stack">
                <label>
                  资料库 JSON，键为资料编号
                  <textarea rows={5} value={docs} onChange={(e) => setDocs(e.target.value)} />
                </label>
                <label>
                  应召回的编号，逗号分隔
                  <input value={gold} onChange={(e) => setGold(e.target.value)} />
                </label>
                <label>
                  最多检索几份资料
                  <input
                    type="number"
                    min="1"
                    max="50"
                    value={topK}
                    onChange={(e) => setTopK(+e.target.value)}
                  />
                </label>
                <small>
                  按题面做 BM25 检索。系统提示模型使用 [ref:编号] 引用资料，评分前剥离引用标记。
                </small>
              </div>
            </details>
          </>
        )}
        <Warning error={error} />
      </div>
      <div className="foot end">
        <Button onClick={close}>取消</Button>
        <Button kind="primary" disabled={busy} onClick={submit}>
          <Check />
          {batch ? '确认导入' : '保存任务'}
        </Button>
      </div>
    </Modal>
  )
}

export function Library({
  tasks,
  start,
  refresh,
}: {
  tasks: Task[]
  start: (p: Start) => void
  refresh: () => void
}) {
  const [view, setView] = useState<Task>(),
    [edit, setEdit] = useState<Task | 'batch'>()
  const [sel, setSel] = useState<string[]>([]),
    [query, setQuery] = useState(''),
    [cat, setCat] = useState('all')
  const list = tasks.filter(
    (t) =>
      (cat === 'all' || cat === t.category) &&
      (t.title + t.id + t.prompt).toLowerCase().includes(query.toLowerCase()),
  )
  const all = list.length > 0 && list.every((t) => sel.includes(t.id))
  return (
    <>
      <PageTitle title="任务库" sub={'共 ' + tasks.length + ' 道任务 · 每次评测自动留存版本快照'}>
        <Button onClick={() => setEdit('batch')}>
          <FileUp />
          批量导入
        </Button>
        <Button kind="primary" onClick={() => setEdit(blank)}>
          <Plus />
          新建任务
        </Button>
      </PageTitle>
      <section className="card">
        <div className="card-head wrap">
          <div className="actions">
            <Find value={query} set={setQuery} hint="搜索名称、编号或题面" />
            <Picker
              label="分类"
              value={cat}
              set={setCat}
              icon={<Layers />}
              options={{
                all: '全部分类',
                ...Object.fromEntries(tasks.map((t) => [t.category, t.category])),
              }}
            />
          </div>
          <Button disabled={!sel.length} onClick={() => start({ ids: sel })}>
            <Play />
            评测所选（{sel.length}）
          </Button>
        </div>
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>
                  <input
                    type="checkbox"
                    aria-label="全选任务"
                    checked={all}
                    onChange={() =>
                      setSel(
                        all
                          ? sel.filter((id) => !list.some((t) => t.id === id))
                          : [...new Set([...sel, ...list.map((t) => t.id)])],
                      )
                    }
                  />
                </th>
                <th>任务名称</th>
                <th>分类</th>
                <th>判分方式</th>
                <th>来源</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {list.map((t) => (
                <tr key={t.id} className="linkrow" onClick={() => setView(t)}>
                  <td onClick={(e) => e.stopPropagation()}>
                    <input
                      type="checkbox"
                      aria-label={t.title}
                      checked={sel.includes(t.id)}
                      onChange={() => setSel(toggle(sel, t.id))}
                    />
                  </td>
                  <td>
                    <button className="rowname">{t.title}</button>
                    <small className="mono block">{t.id}</small>
                  </td>
                  <td>{t.category}</td>
                  <td>{rules[t.rule]}</td>
                  <td>
                    {t.source === 'builtin' ? '内置' : t.source === 'native' ? '本地 Harbor' : '自定义'}
                  </td>
                  <td>
                    <ChevronRight />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!list.length && <Empty>没有匹配的任务</Empty>}
      </section>
      {view && (
        <Modal close={() => setView(undefined)} title={view.title}>
          <div className="modal-body stack">
            <small>
              {view.id} · {view.category} · {rules[view.rule]}
            </small>
            <b className="with-icon">
              <BookOpen />
              题面
            </b>
            <pre>{view.prompt}</pre>
            {view.documents && Object.keys(view.documents).length > 0 && (
              <details>
                <summary>候选资料与标注 · Top {view.top_k}</summary>
                <pre>{JSON.stringify(view.documents, null, 2)}</pre>
                <small>相关编号 {view.relevant?.join(', ')}</small>
              </details>
            )}
            {view.rule !== 'native' ? (
              <>
                <b>标准答案</b>
                <pre>{view.expected}</pre>
              </>
            ) : (
              <div className="note">
                原生 Harbor 任务。Agent 可在容器中多轮执行命令，最后运行 tests/test.sh 判分。
              </div>
            )}
          </div>
          <div className="foot end">
            {view.rule !== 'native' && (
              <Button
                onClick={() => {
                  setEdit(
                    view.source === 'custom' ? view : { ...view, id: '', title: view.title + ' 副本' },
                  )
                  setView(undefined)
                }}
              >
                {view.source === 'custom' ? (
                  <>
                    <PencilLine />
                    编辑
                  </>
                ) : (
                  <>
                    <Copy />
                    复制为新题
                  </>
                )}
              </Button>
            )}
            <Button
              kind="primary"
              onClick={() => {
                setView(undefined)
                start({ ids: [view.id] })
              }}
            >
              <Play />
              评测此题
            </Button>
          </div>
        </Modal>
      )}
      {edit && <TaskEditor source={edit} close={() => setEdit(undefined)} refresh={refresh} />}
    </>
  )
}
