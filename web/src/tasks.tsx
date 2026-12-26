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

const advice: Record<string, string> = {
  oracle: '运行题目自带的参考解，检查环境和判分器，不调用模型。',
  nop: '不执行任何操作，验证空结果能否被判为失败。不调用模型。',
  submit: '提供每道题的答案，由沙箱内的判分器评分。不调用模型，仅支持文本题。',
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
  const [name, setName] = useState(base ? base.name.slice(0, 82) + ' · 复测' : '')
  const [model, setModel] = useState(base?.model || '')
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
  const native = selected.some((t) => t.rule === 'native'),
    plan = provider === 'chatgpt'
  const offline = ['oracle', 'nop', 'submit'].includes(provider)
  const all = list.length > 0 && list.every((t) => ids.includes(t.id))
  const placeholder = (
    selected.length === 1 ? selected[0].title : providers[provider] + ' · ' + ids.length + ' 项任务'
  ).slice(0, 90)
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
        ids.some((id) => typeof data[id] !== 'string')
      )
        throw Error('文件需包含每个选中任务的编号和字符串答案')
      setAnswers(data)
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
                setModel('')
                setError('')
              }}
              options={providers}
            />
          </label>
          <div className="note">
            {advice[provider]} {plan && <External url={usage}>管理用量</External>}
          </div>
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
              模型名称（可选）
              <input
                placeholder="留空使用 CLI 默认值"
                value={model}
                maxLength={100}
                onChange={(e) => setModel(e.target.value)}
              />
            </label>
          )}
          <div className="split">
            <label>
              每题次数
              <input
                type="number"
                min={1}
                max={10}
                value={samples || ''}
                onChange={(e) => setSamples(+e.target.value)}
              />
            </label>
            <label>
              并发数
              <input
                type="number"
                min={1}
                max={8}
                value={parallel || ''}
                onChange={(e) => setParallel(+e.target.value)}
              />
            </label>
          </div>
          {!!base && <small>沿用 #{base.id.slice(0, 6)} 的任务快照。CLI 使用本机当前登录与配置。</small>}
          {!offline && (
            <small>
              题面将发送给所选服务。
              {native
                ? '终端任务每次试验最多调用 6 轮，并将容器反馈发给模型。'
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
            <small>文件格式为 JSON 对象，键为任务编号，值为答案字符串。</small>
            {selected.map((t) => (
              <label key={t.id}>
                {t.title} · {t.id}
                <small>{t.prompt}</small>
                <textarea
                  rows={2}
                  value={answers[t.id] || ''}
                  onChange={(e) => setAnswers({ ...answers, [t.id]: e.target.value })}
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
              samples > 10 ||
              !Number.isInteger(samples) ||
              parallel < 1 ||
              parallel > 8 ||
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
  const [text, setText] = useState(''),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false)
  const editing = !batch && source.source === 'custom'
  const bind = (key: keyof Task) => ({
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
        items = [{ id, title, category, rule, prompt, expected }]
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
              支持 JSON 数组或 JSONL，每行一个对象，最多 100 道。rule 可填 exact、number 或
              json。导入前会校验全部任务。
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
                options={{ exact: rules.exact, json: rules.json, number: rules.number }}
              />
            </label>
            <label>
              标准答案
              <textarea rows={3} {...bind('expected')} placeholder="该内容不会出现在模型题面中" />
            </label>
            <small>文本忽略首尾空白，JSON 忽略对象键顺序但保留数组顺序，数值按十进制精确比较。</small>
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
