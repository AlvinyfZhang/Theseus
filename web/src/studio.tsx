import { useCallback, useEffect, useState } from 'react'
import {
  ArrowRight,
  Plus,
  Play,
  RefreshCw,
  Trash2,
  ArrowUp,
  ArrowDown,
  Square,
  Download,
} from 'lucide-react'
import { api, Run, Start, date, goto, message, active, pc } from './types'
import { Button, Picker, Empty, Warning, PageTitle } from './ui'
import { RuntimeSelect } from './lab'
import './studio.css'
type Rule = { kind: string; name: string; value: string; weight: number; floor: number }
type Rubric = { id?: string; name: string; version?: number; rules: Rule[]; threshold: number }
type Grade = {
  score: number | null
  passed: boolean
  error?: string
  checks: {
    name: string
    score: number
    reason: string
    usage?: { elapsed_ms: number; model: string }
  }[]
}
type Assessment = {
  id: string
  created: number
  rubric: Rubric
  status: string
  error?: string
  pending?: string
  rounds: {
    turn: number
    job: string
    rate?: number
    total: number
    accepted: number
    instruction?: string
    trials: (Grade & { task: string; trial: string; feedback?: string })[]
  }[]
}
type Device = {
  ready: boolean
  memory: boolean
  ocr: boolean
  models: string[]
  setup: { running?: boolean; error?: string }
}
type Model = { provider: string; model: string }
type Profile = { name: string; id: string; recall: boolean; semantic: boolean }
type Context = {
  device?: Device
  perform: (path: string, body: unknown, done?: (data: any) => void) => void
  busy: boolean
  runs: Run[]
  start: (s: Start) => void
  refresh: () => void
}
const tabs: Record<string, string> = {
  judge: '组合评分',
  repair: '自动修复',
  memory: '语义记忆',
  session: '进程恢复',
  browser: '浏览器',
  trace: '反馈复现',
  ppt: '原生 PPT',
  ocr: '图片 OCR',
  training: '大模型微调',
  verify: '基准核验',
}
const obj = <T,>(items: T[], name: (r: T) => string, id: (r: T) => string) =>
  Object.fromEntries(items.map((v) => [id(v), name(v)]))
export function Studio({
  runs,
  start,
  refresh,
  tab,
}: {
  runs: Run[]
  start: (s: Start) => void
  refresh: () => void
  tab: string
}) {
  const [device, show] = useState<Device>(),
    [error, fail] = useState(''),
    [busy, set] = useState(false)
  const pane = tab.split('/')[1]?.split('?')[0] || 'judge'
  const load = useCallback(
    () =>
      api<Device>('ext/status')
        .then(show)
        .catch((e) => fail(message(e))),
    [],
  )
  useEffect(() => {
    load()
    const id = setInterval(load, 8500)
    return () => clearInterval(id)
  }, [load])
  useEffect(() => {
    fail('')
  }, [tab])
  const perform = async (path: string, body: unknown, done?: (v: any) => void) => {
    if (busy) return
    fail('')
    set(true)
    try {
      const out = await api(path, body)
      done?.(out)
      refresh()
      load()
    } catch (e) {
      fail(message(e))
    } finally {
      set(false)
    }
  }
  const ctx = { device, busy, perform, runs, start, refresh }
  return (
    <>
      <PageTitle title="评测实验室" sub="个人工作区 · 复验、调试与模型迭代">
        <Button onClick={load}>
          <RefreshCw />
          刷新
        </Button>
        <Button disabled={busy || device?.setup?.running} onClick={() => perform('ext/setup', {})}>
          {device?.setup?.running
            ? '正在安装扩展…'
            : device?.ready && device?.models?.length
              ? '检查本地扩展'
              : '准备本地扩展'}
        </Button>
      </PageTitle>
      <div className="studioNav">
        {Object.entries(tabs).map(([k, title]) => (
          <a key={k} href={'#studio/' + k} className={pane === k ? 'chosen' : ''}>
            {title}
          </a>
        ))}
      </div>
      <Warning error={error || device?.setup?.error || ''} />
      {busy && <div className="note">正在执行，请保持当前页面打开。</div>}
      <div className="studio stack" key={tab}>
        {pane === 'memory' ? (
          <Memory {...ctx} />
        ) : pane === 'session' ? (
          <Process {...ctx} />
        ) : pane === 'browser' ? (
          <Browser {...ctx} />
        ) : pane === 'trace' ? (
          <Trace {...ctx} />
        ) : pane === 'training' ? (
          <Training {...ctx} />
        ) : pane === 'ocr' || pane === 'ppt' ? (
          <DocumentTool {...ctx} ppt={pane === 'ppt'} />
        ) : pane === 'verify' ? (
          <Verification {...ctx} />
        ) : (
          <Judge {...ctx} repair={pane === 'repair'} />
        )}
      </div>
    </>
  )
}

function useRead<T>(path: string, initial: T, poll = 0) {
  const [data, set] = useState<T>(initial),
    [e, fail] = useState('')
  const reload = useCallback(async () => {
    if (!path) return
    try {
      set(await api<T>(path))
      fail('')
    } catch (err) {
      fail(message(err))
    }
  }, [path])
  useEffect(() => {
    reload()
    if (poll) {
      const id = setInterval(reload, poll)
      return () => clearInterval(id)
    }
  }, [poll, reload])
  return [data, reload, e, set] as const
}
function ModelChoice({ model, set, label }: { model: Model; set: (a: Model) => void; label: string }) {
  const [catalog] = useRead<{ ollama: { name: string }[] }>('model-catalog', { ollama: [] })
  return (
    <div className="split">
      <label>
        {label}
        <Picker
          label={label}
          value={model.provider}
          set={(provider) => set({ provider, model: '' })}
          options={{ ollama: 'Ollama 本地', 'codex-stream': 'Codex 流式', compatible: '兼容 API' }}
        />
      </label>
      <label>
        模型
        {model.provider === 'ollama' ? (
          <Picker
            label={label + '模型'}
            value={model.model}
            set={(v) => set({ ...model, model: v })}
            options={{
              '': '选择本机模型',
              ...obj(
                catalog.ollama,
                (m) => m.name,
                (m) => m.name,
              ),
            }}
          />
        ) : (
          <input
            value={model.model}
            onChange={(e) => set({ ...model, model: e.target.value })}
            placeholder={model.provider === 'codex-stream' ? '留空使用默认模型' : '填写模型 ID'}
          />
        )}
      </label>
    </div>
  )
}
const kinds: Record<string, string> = {
  exact: '文本相符',
  json: 'JSON 相符',
  number: '数值相等',
  set: '集合比对',
  contains: '包含指定内容',
  keywords: '所有关键词',
  reward: '原始奖励',
  citation: '引用召回率',
  tokens: 'Token 预算',
  latency: '耗时预算',
  python: 'Python 脚本',
  judge: '大模型裁判',
}
const standard: Rule = { name: '答案相符', kind: 'exact', weight: 1, floor: 0, value: '' }
const exampleCode =
  'def grade(case):\n    matched = case["answer"].strip() == case["expected"].strip()\n    return {"score": int(matched), "reason": "文本对照"}'
function GradeView({ result: g }: { result: Grade }) {
  return (
    <div className="stack">
      <div className="between">
        <b className={g.passed ? 'positive' : 'negative'}>
          {g.passed ? '达标' : '未达标'} · {pc(g.score)}
        </b>
      </div>
      <Warning error={g.error || ''} />
      {g.checks.map((c, i) => (
        <div key={i}>
          <div className="between">
            <b>{c.name}</b>
            <small>{pc(c.score)}</small>
          </div>
          <div className="meter full">
            <span style={{ width: pc(c.score) }} />
          </div>
          <small>
            {c.reason}{' '}
            {c.usage && ' · ' + c.usage.model + ' · ' + Math.round(c.usage.elapsed_ms) + ' ms'}
          </small>
        </div>
      ))}
    </div>
  )
}
function Judge({ runs, perform, busy, repair }: Context & { repair: boolean }) {
  const [list, load, err] = useRead<Rubric[]>('studio/rules', [])
  const [history, logs, err2] = useRead<Assessment[]>('studio/runs', [], 3000)
  const [form, edit] = useState<Rubric>({ name: '回答验收', threshold: 0.8, rules: [standard] })
  const [focus, choose] = useState(''),
    [job, pick] = useState(new URLSearchParams(location.hash.split('?')[1] || '').get('job') || ''),
    [rounds, limit] = useState(repair ? 2 : 0),
    [target, goal] = useState(100)
  const [judge, setJudge] = useState<Model>({ provider: 'ollama', model: '' }),
    [agent, setAgent] = useState<Model>({ provider: 'ollama', model: '' })
  const [opt, strategy] = useState('rules'),
    [allow, accept] = useState(false),
    [collect, toggle] = useState(false)
  const [trial, test] = useState({ prompt: '只输出 2 + 3 的结果', answer: '5', expected: '5' })
  const [res, show] = useState<Grade>(),
    [sid, view] = useState('')
  const [feedback, notice] = useState('')
  const selected = list.find((r) => r.id === focus) || list[0],
    s = history.find((v) => v.id === sid) || history[0]
  const done = runs.filter((r) => !active(r) && r.count && (!repair || r.mode !== 'direct'))
  const variants = obj(
    list,
    (r) => r.name + ' · v' + r.version,
    (r) => r.id!,
  )
  const update = (n: number, c: Partial<Rule>) =>
    edit({ ...form, rules: form.rules.map((r, i) => (i === n ? { ...r, ...c } : r)) })
  const swap = (n: number, i: number) => {
    const a = [...form.rules]
    ;[a[n], a[i]] = [a[i], a[n]]
    edit({ ...form, rules: a })
  }
  const pack = { name: form.name, threshold: form.threshold, rules: form.rules }
  const useJudge = (repair ? selected : form)?.rules.some((r) => r.kind === 'judge')
  const allowUI = (
    <label className="inline">
      <input type="checkbox" checked={allow} onChange={(e) => accept(e.target.checked)} />
      允许本轮使用所选模型、任务及沙箱资源。裁判将接收题面、答案和参考值。
    </label>
  )
  return (
    <>
      <Warning error={err || err2} />
      {feedback && <div className="note">{feedback}</div>}
      <div className="compare">
        {!repair ? (
          <section className="card padded stack">
            <div className="between">
              <h2>评分器编辑</h2>
              <Button onClick={() => edit({ ...form, rules: [...form.rules, { ...standard }] })}>
                <Plus />
                增加规则
              </Button>
            </div>
            <Picker
              label="载入评分器"
              options={{ '': '载入已保存版本', ...variants }}
              value={form.id || ''}
              set={(v) => {
                const row = list.find((x) => x.id === v)
                if (row) edit(row)
              }}
            />
            <div className="split">
              <label>
                名称
                <input value={form.name} onChange={(e) => edit({ ...form, name: e.target.value })} />
              </label>
              <label>
                通过阈值（0–1）
                <input
                  type="number"
                  step="0.05"
                  min="0"
                  max="1"
                  value={form.threshold}
                  onChange={(e) => edit({ ...form, threshold: +e.target.value })}
                />
              </label>
            </div>
            {form.rules.map((r, i) => (
              <div className="studioRule stack" key={i}>
                <div className="between">
                  <b>规则 {i + 1}</b>
                  <div className="actions">
                    <button className="icon" disabled={!i} onClick={() => swap(i, i - 1)}>
                      <ArrowUp />
                    </button>
                    <button
                      className="icon"
                      disabled={i === form.rules.length - 1}
                      onClick={() => swap(i, i + 1)}
                    >
                      <ArrowDown />
                    </button>
                    <button
                      className="icon"
                      disabled={form.rules.length === 1}
                      onClick={() => edit({ ...form, rules: form.rules.filter((_, j) => i !== j) })}
                    >
                      <Trash2 />
                    </button>
                  </div>
                </div>
                <div className="split">
                  <Picker
                    label="规则类型"
                    options={kinds}
                    value={r.kind}
                    set={(kind) =>
                      update(i, {
                        kind,
                        name: kinds[kind],
                        value:
                          kind === 'python'
                            ? exampleCode
                            : kind === 'judge'
                              ? '核对回答是否准确且遵守格式要求。'
                              : kind === 'latency'
                                ? '5000'
                                : kind === 'tokens'
                                  ? '8000'
                                  : '',
                      })
                    }
                  />
                  <input
                    value={r.name}
                    placeholder="规则名称"
                    onChange={(e) => update(i, { name: e.target.value })}
                  />
                </div>
                <div className="split">
                  <label>
                    权重
                    <input
                      type="number"
                      min={0.1}
                      step={0.1}
                      value={r.weight}
                      onChange={(e) => update(i, { weight: +e.target.value })}
                    />
                  </label>
                  <label>
                    单项最低分
                    <input
                      type="number"
                      min={0}
                      max={1}
                      step={0.05}
                      value={r.floor}
                      onChange={(e) => update(i, { floor: +e.target.value })}
                    />
                  </label>
                </div>
                {!['reward', 'citation'].includes(r.kind) && (
                  <textarea
                    rows={r.kind === 'python' ? 6 : 2}
                    className={r.kind === 'python' ? 'mono' : ''}
                    placeholder={
                      r.kind === 'latency' ? '毫秒上限' : '留空使用题目参考值，关键词每行一项'
                    }
                    value={r.value}
                    onChange={(e) => update(i, { value: e.target.value })}
                  />
                )}
                {r.kind === 'python' && (
                  <small>
                    仅在无网络、无宿主挂载的临时 Python 容器运行 grade(case)。可读取
                    prompt、answer、expected、measures。返回 0–1 或含 score、reason 的对象。
                  </small>
                )}
              </div>
            ))}
            <small>总分按相对权重求平均。任一单项未达最低分时不通过。原始奖励仍保留。</small>
            <Button
              kind="primary"
              disabled={busy}
              onClick={() =>
                perform('studio/rules', pack, (r) => {
                  notice('已保存 ' + r.name + ' v' + r.version)
                  edit(r)
                  choose(r.id)
                  load()
                })
              }
            >
              保存新版本
            </Button>
          </section>
        ) : null}
        <section className="card padded stack">
          {!repair ? (
            <>
              <h2>试打分</h2>
              {(['prompt', 'expected', 'answer'] as const).map((k, i) => (
                <label key={k}>
                  {['题面', '参考值', '实际回答'][i]}
                  <textarea
                    rows={2}
                    value={trial[k]}
                    onChange={(e) => test({ ...trial, [k]: e.target.value })}
                  />
                </label>
              ))}
              {useJudge && (
                <>
                  <ModelChoice model={judge} set={setJudge} label="裁判" />
                  {allowUI}
                </>
              )}
              <Button
                disabled={busy}
                onClick={() =>
                  perform(
                    'studio/preview',
                    {
                      ...judge,
                      ...trial,
                      allow,
                      rubric: pack,
                      measures: {
                        latency: 1000,
                        tokens: 100,
                        mean_reward: trial.answer === trial.expected ? 1 : 0,
                        citation_recall: 100,
                      },
                    },
                    show,
                  )
                }
              >
                运行预览
              </Button>
              <small>
                预览的模拟观测为 1000 ms、100 tokens、100% 引用召回。正式复评只使用原试验的实测数据。
              </small>
              {res && <GradeView result={res} />}
            </>
          ) : null}
          <h2>{repair ? '自动修复与复评' : '批量复评'}</h2>
          <label>
            已保存评分器
            <Picker options={variants} value={selected?.id || ''} label="批次评分器" set={choose} />
          </label>
          <label>
            原运行
            <Picker
              options={obj(
                done,
                (x) => x.name + ' · ' + x.id.slice(0, 5),
                (x) => x.id,
              )}
              value={job || done[0]?.id || ''}
              label="原运行"
              set={pick}
            />
          </label>
          {(selected?.rules.some((r) => r.kind === 'judge') || (repair && opt === 'model')) && (
            <ModelChoice model={judge} set={setJudge} label="裁判 / 优化器" />
          )}
          {repair && (
            <>
              <ModelChoice model={agent} set={setAgent} label="修复 Agent" />
              <Picker
                label="优化方式"
                value={opt}
                set={strategy}
                options={{ rules: '根据失败规则纠正', model: '用模型归纳失败原因并修正指令' }}
              />
              <div className="split">
                <label>
                  最多追加轮数
                  <input
                    type="number"
                    min={1}
                    max={10}
                    value={rounds}
                    onChange={(e) => limit(+e.target.value)}
                  />
                </label>
                <label>
                  目标通过率 %
                  <input
                    type="number"
                    min={1}
                    max={100}
                    value={target}
                    onChange={(e) => goal(+e.target.value)}
                  />
                </label>
              </div>
              <small>
                保留通过题，只重跑未达标任务。复用原题快照与运行方案。每轮可能多次调用模型，结果仅衡量修复过程，不能代替盲测。
              </small>
            </>
          )}
          <label className="inline">
            <input type="checkbox" checked={collect} onChange={(e) => toggle(e.target.checked)} />
            将未通过的记录送入反馈收件箱
          </label>
          {(repair || selected?.rules.some((r) => r.kind === 'judge')) && allowUI}
          <Button
            kind="primary"
            disabled={busy || !selected || !done.length}
            onClick={() =>
              perform(
                'studio/runs',
                {
                  ...judge,
                  allow,
                  repair: agent.provider,
                  repair_model: agent.model,
                  strategy: opt,
                  rounds,
                  goal: target / 100,
                  collect,
                  rubric: selected.id,
                  job: job || done[0].id,
                },
                (r) => {
                  view(r.id)
                  logs()
                },
              )
            }
          >
            <Play />
            {repair ? '启动修复循环' : '复评本次运行'}
          </Button>
        </section>
        {repair && (
          <section className="card padded stack">
            <h2>停止条件</h2>
            <p>达到目标、用完轮次、判分异常或人工停止。每轮保留输入、评分明细与修复指令。</p>
            <a href="#studio/judge" className="text-link">
              配置组合评分器 <ArrowRight />
            </a>
          </section>
        )}
      </div>
      {s && (
        <section className="card padded stack">
          <div className="between wrap">
            <h2>复评记录</h2>
            <Picker
              label="复评记录"
              value={s.id}
              set={view}
              options={obj(
                history,
                (r) => date(r.created) + ' · ' + r.rubric.name,
                (r) => r.id,
              )}
            />
            <b>
              {
                (
                  {
                    passed: '达标',
                    exhausted: '未达到目标',
                    cancelled: '已停止',
                    running: '运行中',
                    queued: '排队',
                    error: '异常',
                  } as Record<string, string>
                )[s.status]
              }
            </b>
            {['running', 'queued'].includes(s.status) && (
              <Button onClick={() => perform('studio/runs/' + s.id + '/stop', {})}>
                <Square />
                停止
              </Button>
            )}
          </div>
          <Warning error={s.error || ''} />
          {s.pending && (
            <a href={'#runs/' + s.pending} className="text-link">
              查看当前修复作业
            </a>
          )}
          {s.rounds.map((round) => (
            <div key={round.job} className="bench-row stack">
              <div className="between">
                <a className="text-link" href={'#runs/' + round.job}>
                  {round.turn ? '修复 ' + round.turn : '初评'} · {round.job}
                </a>
                <b>
                  {pc(round.rate ?? null)}　{round.accepted} / {round.total}
                </b>
              </div>
              <div className="meter full">
                <span style={{ width: pc(round.rate || 0) }} />
              </div>
              {round.instruction && <small>{round.instruction}</small>}
              {round.trials.map((t) => (
                <details key={t.trial}>
                  <summary>
                    {t.task}　{pc(t.score)} · {t.passed ? '通过' : '未通过'}
                  </summary>
                  <GradeView result={t} />
                </details>
              ))}
            </div>
          ))}
        </section>
      )}
    </>
  )
}
type Note = { id: string; source: string; at: number; text: string; score?: number }
function Memory({ busy, perform }: Context) {
  const [info, , error] = useRead<{ profiles: Profile[] }>('lab/overview', { profiles: [] })
  const [id, pick] = useState(''),
    [text, edit] = useState(''),
    [rows, set] = useState<Note[]>([])
  const profile = info.profiles.find((p) => p.id === id) || info.profiles[0]
  const query = (action: string, key = '') =>
    profile &&
    perform('ext/memory/' + profile.id, { action, text, key }, (r) => {
      set(r)
      if (action === 'save') edit('')
    })
  useEffect(() => {
    if (profile) query('list')
  }, [profile?.id])
  return (
    <section className="card padded stack">
      <div className="between wrap">
        <h2>长期记忆 · 语义与关键词混合检索</h2>
        <a className="text-link" href="#lab">
          编辑运行方案
        </a>
      </div>
      <Warning error={error} />
      <Picker
        value={profile?.id || ''}
        set={pick}
        options={obj(
          info.profiles,
          (p) => p.name,
          (p) => p.id,
        )}
        label="记忆空间"
      />
      <div className="note">
        {profile?.recall
          ? profile.semantic
            ? '已开启语义召回，使用任务题面查询，运行时冻结命中项。'
            : '当前采用近期记录。'
          : '此方案未开启自动召回。要在评测中使用记忆，请在运行方案的「上下文与记忆策略」开启。'}{' '}
        项目、执行身份和方案共同决定记忆空间。
      </div>
      <textarea
        rows={4}
        placeholder="输入查询或要保留的事实。不要记录密钥、个人信息和标准答案。"
        value={text}
        onChange={(e) => edit(e.target.value)}
      />
      <div className="actions wrap">
        <Button kind="primary" disabled={busy || !text} onClick={() => query('search')}>
          语义查询
        </Button>
        <Button disabled={busy || !text} onClick={() => query('save')}>
          写入记忆
        </Button>
        <Button onClick={() => query('list')}>查看全部</Button>
      </div>
      {rows.length ? (
        rows.map((n) => (
          <div className="bench-row" key={n.id}>
            <div className="between">
              <small>
                {date(n.at)} · {n.source}
                {n.score != null ? ' · 相关度 ' + n.score : ''}
              </small>
              <Button onClick={() => query('delete', n.id)}>删除</Button>
            </div>
            <pre>{n.text}</pre>
          </div>
        ))
      ) : (
        <Empty>暂无记录或匹配项</Empty>
      )}
    </section>
  )
}
type Session = { id: string; name: string; status: string; points: string[]; log: string }
const script =
  'import secrets, time\nmarker = secrets.token_hex(4)\ni = 0\nwhile True:\n    i += 1\n    print(marker, i)\n    time.sleep(1)'
function Process({ perform, busy }: Context) {
  const [list, load, error] = useRead<Session[]>('restore/process', [])
  const [key, pick] = useState(''),
    [pt, choose] = useState(''),
    [name, setName] = useState('Python 运行现场'),
    [code, edit] = useState(script),
    [cmd, enter] = useState('ls -la /workspace'),
    [ok, trust] = useState(false)
  const current = list.find((r) => r.id === key) || list[0]
  function run(op: string) {
    perform(
      'restore/process',
      {
        op,
        name,
        key: current?.id || '',
        point: pt || current?.points.at(-1) || '',
        script: code,
        command: cmd,
        trusted: ok,
      },
      (r) => {
        pick(r.id)
        choose('')
        load()
      },
    )
  }
  return (
    <>
      <div className="note">
        在独立 theseus-verify Linux 虚拟机中运行无网络 Python 进程。检查点保留内存、根文件系统和
        /workspace 数据卷。保存后暂停，恢复从原位置继续。关闭进程后快照仍保留在虚拟机。普通 Harbor
        试验仍采用主容器文件与 Agent 状态检查点。
      </div>
      <Warning error={error} />
      <div className="compare">
        <section className="card padded stack">
          <h2>创建进程沙箱</h2>
          <input value={name} onChange={(e) => setName(e.target.value)} />
          <textarea rows={12} className="mono" value={code} onChange={(e) => edit(e.target.value)} />
          <label className="inline">
            <input type="checkbox" checked={ok} onChange={(e) => trust(e.target.checked)} />
            确认在隔离沙箱执行已审核的代码或命令
          </label>
          <Button kind="primary" disabled={busy || !ok || !code} onClick={() => run('create')}>
            启动进程
          </Button>
        </section>
        <section className="card padded stack">
          <h2>暂停与恢复</h2>
          {current ? (
            <>
              <Picker
                value={current.id}
                set={(v) => {
                  pick(v)
                  choose('')
                }}
                label="沙箱"
                options={obj(
                  list,
                  (s) => s.name + ' · ' + s.id,
                  (s) => s.id,
                )}
              />
              <div className="actions wrap">
                <b>{current.status}</b>
                <Button disabled={busy} onClick={() => run('status')}>
                  刷新日志
                </Button>
                <Button disabled={busy || current.status !== 'running'} onClick={() => run('snapshot')}>
                  保存并暂停
                </Button>
                <Button disabled={busy || current.status !== 'running'} onClick={() => run('stop')}>
                  停止
                </Button>
              </div>
              {!!current.points.length && (
                <>
                  <Picker
                    value={pt || current.points.at(-1)!}
                    options={Object.fromEntries(
                      current.points.map((x, i) => [
                        x,
                        '检查点 ' + (i + 1) + ' · ' + date(Number(x.slice(5)) / 1e9),
                      ]),
                    )}
                    set={choose}
                    label="检查点"
                  />
                  <Button
                    kind="primary"
                    disabled={busy || current.status === 'running'}
                    onClick={() => run('restore')}
                  >
                    恢复进程与卷
                  </Button>
                </>
              )}
              <pre className="dark">{current.log || '等待输出'}</pre>
              <input value={cmd} onChange={(e) => enter(e.target.value)} />
              <Button disabled={busy || !ok || current.status !== 'running'} onClick={() => run('exec')}>
                执行调试命令
              </Button>
            </>
          ) : (
            <Empty>暂无进程记录</Empty>
          )}
        </section>
      </div>
    </>
  )
}
type Page = { id: string; title: string; url: string; updated: number; fields: number; previous: string }
function Browser({ perform, busy }: Context) {
  const [list, load, error] = useRead<Page[]>('restore/browser', [])
  const [id, pick] = useState(''),
    [url, set] = useState(location.origin + '/#guide'),
    [steps, edit] = useState('[{"action":"wait","value":"600"}]'),
    [trusted, trust] = useState(false),
    [invalid, fail] = useState('')
  const current = list.find((p) => p.id === id) || list[0]
  const capture = (old: boolean) => {
    try {
      fail('')
      perform(
        'restore/browser',
        { url, actions: JSON.parse(steps), trusted, previous: old ? current.id : '' },
        (p) => {
          pick(p.id)
          load()
          edit('[]')
        },
      )
    } catch (e) {
      fail(message(e))
    }
  }
  return (
    <>
      <Warning error={invalid || error} />
      <div className="inspector">
        <section className="card padded stack">
          <h2>浏览器会话</h2>
          <label>
            测试页面
            <input value={url} onChange={(e) => set(e.target.value)} />
          </label>
          <label>
            回放动作 JSON
            <textarea className="mono" rows={8} value={steps} onChange={(e) => edit(e.target.value)} />
          </label>
          <small>
            支持 click、fill、press、assert、wait。选择器使用 selector，文本使用
            value。恢复时只执行新填写的动作。
          </small>
          <label className="inline">
            <input type="checkbox" checked={trusted} onChange={(e) => trust(e.target.checked)} />
            已审阅操作，允许本机保存此测试会话及其 Cookie
          </label>
          <Button disabled={busy || !trusted} kind="primary" onClick={() => capture(false)}>
            新建并捕获
          </Button>
          <Button disabled={busy || !trusted || !current} onClick={() => capture(true)}>
            恢复选中会话并继续
          </Button>
        </section>
        <section className="card padded stack">
          {current ? (
            <>
              <Picker
                label="会话版本"
                value={current.id}
                set={pick}
                options={obj(
                  list,
                  (p) => p.title + ' · ' + p.id,
                  (p) => p.id,
                )}
              />
              <small>
                {current.url} · {date(current.updated)} · {current.fields} 个表单字段
              </small>
              <img
                className="slideShot"
                src={'/api/restore/browser/' + current.id + '/image'}
                alt="会话页面"
              />
              <p>
                恢复地址、会话与本地存储、IndexedDB、Cookie、普通表单和滚动位置。不会恢复已断开的远程连接或未序列化的
                JavaScript 内存。
              </p>
            </>
          ) : (
            <Empty>捕获后可查看截图</Empty>
          )}
        </section>
      </div>
    </>
  )
}
type Ticket = {
  id: string
  item: { title: string; origin: string; rule: string; prompt: string; expected: string; actual: string }
  reproduction?: string
}
function Trace({ perform, busy }: Context) {
  const query = new URLSearchParams(location.hash.split('?')[1] || '')
  const [inbox, load, e] = useRead<Ticket[]>('feedback', [])
  const [pages] = useRead<Page[]>('restore/browser', [])
  const [id, pick] = useState(query.get('id') || ''),
    [page, attach] = useState(''),
    [extra, edit] = useState('')
  const [a, model] = useState({ provider: 'ollama', model: '' }),
    [runtime, select] = useState('debug'),
    [ok, trust] = useState(false),
    [auto, toggle] = useState(true)
  const t = inbox.find((r) => r.id === id) || inbox[0]
  return (
    <section className="card padded stack">
      <div className="between">
        <h2>从 Trace 重建并重跑 Agent</h2>
        <a href="#feedback" className="text-link">
          收集反馈
        </a>
      </div>
      <Warning error={e} />
      {t ? (
        <>
          <Picker
            label="反馈记录"
            options={obj(
              inbox,
              (v) => v.item.title + ' · ' + v.id,
              (v) => v.id,
            )}
            value={t.id}
            set={pick}
          />
          <pre>{t.item.prompt}</pre>
          <small>
            原输出和参考答案不提供给 Agent。读取记录中的用户输入，重建为逐轮对话，按运行方案中的 Git
            版本、Skill 与工具初始化。原生任务使用原试验快照。
          </small>
          <ModelChoice model={a} set={model} label="执行入口" />
          <RuntimeSelect value={runtime} set={select} />
          <label>
            可选页面证据
            <Picker
              label="浏览器快照"
              value={page}
              set={attach}
              options={{
                '': '不附加页面',
                ...obj(
                  pages,
                  (k) => k.title + ' · ' + k.id,
                  (k) => k.id,
                ),
              }}
            />
          </label>
          <textarea
            placeholder="补充复现条件，不要填写标准答案"
            value={extra}
            onChange={(e) => edit(e.target.value)}
          />
          <label className="inline">
            <input type="checkbox" checked={auto} onChange={(e) => toggle(e.target.checked)} />
            从原日志提取逐轮用户消息
          </label>
          <label className="inline">
            <input type="checkbox" checked={ok} onChange={(e) => trust(e.target.checked)} />
            已审核环境，允许发送任务、所选页面文本和工具反馈给模型，并使用相应额度
          </label>
          <Button
            disabled={!ok || !runtime || busy}
            kind="primary"
            onClick={() =>
              perform(
                'restore/trace/' + t.id,
                { ...a, runtime, browser_id: page, extra, automatic: auto, trusted: ok },
                (job) => {
                  load()
                  goto('runs/' + job.id)
                },
              )
            }
          >
            生成任务并发起复现
          </Button>
          {t.reproduction && (
            <a className="text-link" href={'#runs/' + t.reproduction}>
              上次复现 · {t.reproduction}
            </a>
          )}
        </>
      ) : (
        <Empty>请先导入试验记录或对话 Trace。</Empty>
      )}
    </section>
  )
}
type Train = {
  id: string
  status: string
  train: number
  valid: number
  loss?: number
  path: string
  log: string
  error?: string
  config: { name: string; iters: number }
  points: { step: number; kind: string; loss: number }[]
}
function Training({ device, perform, busy, start }: Context) {
  const [runs, load, error] = useRead<Train[]>('finetune/jobs', [], 3800)
  const [config, set] = useState({
    name: '本地微调',
    model: 'qwen-small',
    method: 'lora',
    source: 'approved',
    data: '',
    allow: false,
    category: '',
    minimum: 4,
    layers: 2,
    batch: 1,
    iters: 10,
    rate: 0.0001,
    cutoff: 5,
    length: 512,
  })
  const [id, choose] = useState(''),
    [prompt, change] = useState(''),
    [reply, show] = useState(''),
    [hoverStep, setHoverStep] = useState<number | null>(null),
    [pinStep, setPinStep] = useState<number | null>(null)
  const r = runs.find((v) => v.id === id) || runs[0]
  const activeStep = hoverStep ?? pinStep
  const activeTrainPt = r?.points.find((p) => p.kind === 'train' && p.step === activeStep)
  const activeValidPt = r?.points.find((p) => p.kind === 'valid' && p.step === activeStep)
  const max = r ? Math.max(0.01, ...r.points.map((p) => p.loss)) : 1
  const minStep = r?.points.length ? Math.min(0, ...r.points.map((p) => p.step)) : 0
  const maxStep = Math.max(minStep + 1, r?.config.iters || 1, ...(r?.points.map((p) => p.step) || [1]))
  const X = (v: number) =>
    25 + Math.min(500, Math.max(0, ((v - minStep) * 500) / Math.max(1, maxStep - minStep)))
  return (
    <>
      <Warning error={error} />
      <div className="compare">
        <section className="card padded stack">
          <h2>MLX · 本地监督微调</h2>
          <label>
            实验名称
            <input value={config.name} onChange={(e) => set({ ...config, name: e.target.value })} />
          </label>
          <div className="split">
            <label>
              基座模型
              <Picker
                label="基座模型"
                options={Object.fromEntries((device?.models || []).map((m) => [m, m]))}
                value={config.model}
                set={(model) => set({ ...config, model })}
              />
            </label>
            <label>
              适配器
              <Picker
                label="训练方法"
                value={config.method}
                options={{ lora: 'LoRA', dora: 'DoRA' }}
                set={(method) => set({ ...config, method })}
              />
            </label>
          </div>
          <Picker
            value={config.source}
            set={(source) => set({ ...config, source })}
            options={{
              approved: '已授权、已通过的 SFT 样本',
              local: '本机 messages JSONL',
              demo: '内置算术数据 · 仅作自检',
            }}
            label="训练数据"
          />
          {config.source === 'local' ? (
            <>
              <label className="btn upload">
                读取本机 JSONL
                <input
                  type="file"
                  onChange={async (e) =>
                    set({ ...config, data: (await e.target.files?.[0]?.text()) || '' })
                  }
                />
              </label>
              <textarea
                rows={5}
                value={config.data}
                onChange={(e) => set({ ...config, data: e.target.value })}
              />
              <label className="inline">
                <input
                  type="checkbox"
                  checked={config.allow}
                  onChange={(e) => set({ ...config, allow: e.target.checked })}
                />
                已完成脱敏且拥有训练许可
              </label>
            </>
          ) : config.source === 'approved' ? (
            <label>
              数据分类（留空为全部）
              <input
                value={config.category}
                onChange={(e) => set({ ...config, category: e.target.value })}
              />
            </label>
          ) : null}
          <div className="lab-grid">
            {Object.entries({
              iters: '总步数',
              layers: '微调层数',
              batch: '批大小',
              rate: '学习率',
              length: '序列长度',
              cutoff: '验证损失上限',
              minimum: '最低质量',
            }).map(([k, label]) => (
              <label key={k}>
                {label}
                <input
                  type="number"
                  step="any"
                  value={String(config[k as keyof typeof config])}
                  onChange={(e) => set({ ...config, [k]: +e.target.value })}
                />
              </label>
            ))}
          </div>
          <small>
            仅在当前 Mac 离线训练，按固定种子留出约 20%
            样本。通过仅代表达到验证损失门槛，发布前请独立验收。
          </small>
          <Button
            kind="primary"
            disabled={busy || !device?.models.length}
            onClick={() =>
              perform('finetune/jobs', config, (v) => {
                choose(v.id)
                load()
              })
            }
          >
            启动微调
          </Button>
        </section>
        <section className="card padded stack">
          <h2>训练监控与加载</h2>
          {r ? (
            <>
              <Picker
                label="实验"
                value={r.id}
                set={(v) => {
                  choose(v)
                  show('')
                }}
                options={obj(
                  runs,
                  (t) => t.config.name + ' · ' + t.id,
                  (t) => t.id,
                )}
              />
              <div className="between wrap">
                <b>
                  {
                    (
                      {
                        passed: '通过门槛',
                        blocked: '未达标',
                        running: '训练中',
                        queued: '排队中',
                        cancelled: '已停止',
                        error: '异常',
                      } as Record<string, string>
                    )[r.status]
                  }
                </b>
                <small>
                  训练 {r.train} · 验证 {r.valid} · 验证损失 {r.loss ?? '—'}
                </small>
              </div>
              <Warning error={r.error || ''} />
              <svg
                className="lossPlot"
                viewBox="0 0 550 224"
                onMouseLeave={() => setHoverStep(null)}
              >
                {[0, 1, 2, 3, 4].map((j) => (
                  <g key={j}>
                    <line
                      x1={25}
                      x2={525}
                      y1={12 + 45 * j}
                      y2={12 + 45 * j}
                      stroke="#e8e5dd"
                      strokeDasharray={j < 4 ? '3 3' : undefined}
                    />
                    <text x={1} y={17 + 45 * j}>
                      {(max * (1 - j / 4)).toFixed(1)}
                    </text>
                  </g>
                ))}
                {activeStep != null && (
                  <line
                    x1={X(activeStep)}
                    x2={X(activeStep)}
                    y1={12}
                    y2={192}
                    stroke="#0E6B6B"
                    strokeWidth="1"
                    strokeDasharray="3 3"
                  />
                )}
                {['train', 'valid'].map((kind, i) => {
                  const vals = r.points.filter((p) => p.kind === kind),
                    color = i ? '#0E6B6B' : '#14213D'
                  return (
                    <g key={kind}>
                      <polyline
                        stroke={color}
                        strokeWidth="2.4"
                        fill="none"
                        points={vals
                          .map((p) => X(p.step) + ',' + (192 - (p.loss * 180) / max))
                          .join(' ')}
                      />
                      {vals.map((p, n) => {
                        const cx = X(p.step)
                        const cy = 192 - (p.loss * 180) / max
                        const hot = activeStep === p.step
                        return (
                          <g
                            key={n}
                            style={{ cursor: 'pointer' }}
                            onMouseEnter={() => setHoverStep(p.step)}
                            onClick={() => setPinStep((s) => (s === p.step ? null : p.step))}
                          >
                            <circle cx={cx} cy={cy} r={10} fill="transparent" />
                            <circle
                              cx={cx}
                              cy={cy}
                              r={hot ? 5 : 3.2}
                              fill={hot ? '#fdfcfa' : color}
                              stroke={color}
                              strokeWidth={hot ? 2 : 0}
                            >
                              <title>
                                Step {p.step} · {kind === 'train' ? '训练' : '验证'} {p.loss}
                              </title>
                            </circle>
                          </g>
                        )
                      })}
                    </g>
                  )
                })}
                <text x={25} y={216}>
                  1
                </text>
                <text x={232} y={216}>
                  训练步数
                </text>
                <text x={510} y={216}>
                  {r.config.iters}
                </text>
              </svg>
              <div className="chartLegend between wrap">
                <div className="actions">
                  <small>
                    <i style={{ background: '#14213D' }} />
                    训练损失
                  </small>
                  <small>
                    <i style={{ background: '#0E6B6B' }} />
                    验证损失
                  </small>
                </div>
                <small>
                  {activeStep != null
                    ? `Step ${activeStep} · 训练 ${activeTrainPt ? activeTrainPt.loss.toFixed(4) : '—'} · 验证 ${activeValidPt ? activeValidPt.loss.toFixed(4) : '—'}${pinStep != null ? '（已锁定，点击点取消）' : ''}`
                    : '悬停或点击曲线节点查看单步损失'}
                </small>
              </div>
              <details>
                <summary>运行日志</summary>
                <pre className="dark">{r.log || '等待输出'}</pre>
              </details>
              <small>{r.path}</small>
              {['running', 'queued'].includes(r.status) && (
                <Button onClick={() => perform('finetune/jobs/' + r.id + '/stop', {})}>停止训练</Button>
              )}
              {r.status === 'passed' && (
                <>
                  <textarea
                    rows={2}
                    placeholder="输入一条测试消息"
                    value={prompt}
                    onChange={(e) => change(e.target.value)}
                  />
                  <div className="actions wrap">
                    {[false, true].map((adapter) => (
                      <Button
                        key={String(adapter)}
                        disabled={busy || !prompt}
                        onClick={() =>
                          perform('finetune/jobs/' + r.id + '/generate', { prompt, adapter }, (v) =>
                            show(v.answer),
                          )
                        }
                      >
                        {adapter ? '微调后回答' : '基座回答'}
                      </Button>
                    ))}
                    <Button onClick={() => start({ model: r.id, provider: 'mlx' })}>评测该版本</Button>
                  </div>
                  {reply && <pre>{reply}</pre>}
                </>
              )}
            </>
          ) : (
            <Empty>还没有实验</Empty>
          )}
        </section>
      </div>
    </>
  )
}
type Media = {
  id: string
  updated: number
  page?: number
  engine?: string
  missing?: string[]
  score: number | null
  text: string
  blocks?: { text: string; confidence: number }[]
}
function DocumentTool({ ppt, busy, perform }: Context & { ppt: boolean }) {
  const endpoint = ppt ? 'restore/presentation' : 'restore/ocr'
  const [list, load, error] = useRead<Media[]>(endpoint, [])
  const [id, pick] = useState(''),
    [data, set] = useState(''),
    [file, name] = useState(''),
    [expected, text] = useState(''),
    [page, select] = useState(1)
  const [engine, choose] = useState('libreoffice'),
    [trusted, trust] = useState(false)
  const current = list.find((t) => t.id === id) || list[0]
  const url = endpoint + '/' + current?.id + '/'
  return (
    <>
      <Warning error={error} />
      <div className="inspector">
        <section className="card padded stack">
          <h2>{ppt ? '原生 Office 渲染' : '本机 Vision OCR'}</h2>
          <label className="btn upload">
            选择{ppt ? ' PPTX' : ' PNG / JPEG'}
            <input
              type="file"
              accept={ppt ? '.pptx' : 'image/png,image/jpeg'}
              onChange={(e) => {
                const f = e.target.files?.[0]
                if (!f) return
                const reader = new FileReader()
                reader.onload = () => {
                  set(String(reader.result).split(',')[1])
                  name(f.name)
                }
                reader.readAsDataURL(f)
              }}
            />
          </label>
          <small>{file || '尚未选择文件'}</small>
          {ppt && (
            <>
              <Picker
                label="渲染引擎"
                value={engine}
                set={choose}
                options={{
                  libreoffice: 'LibreOffice · PDF 与截图',
                  keynote: 'Keynote · PDF 与截图',
                  animation: 'Keynote · 动画视频',
                }}
              />
              <label>
                检查页码
                <input type="number" value={page} min={1} onChange={(e) => select(+e.target.value)} />
              </label>
              <small>
                Keynote 选项会启动应用，可能需要 macOS 自动化权限。不同 Office
                引擎的字体、动画和母版可能存在差异。
              </small>
              <label className="inline">
                <input type="checkbox" checked={trusted} onChange={(e) => trust(e.target.checked)} />
                仅打开已审核的可信演示文稿
              </label>
            </>
          )}
          {engine !== 'animation' && (
            <label>
              {ppt ? '核对关键词（逗号分隔）' : '参考文字（选填）'}
              <textarea rows={4} value={expected} onChange={(e) => text(e.target.value)} />
            </label>
          )}
          <Button
            kind="primary"
            disabled={!data || busy || (ppt && !trusted)}
            onClick={() =>
              perform(
                endpoint,
                ppt
                  ? { engine, page, data, trusted, keywords: expected.split(/[,，\n]/).filter(Boolean) }
                  : { data, expected },
                (v) => {
                  pick(v.id)
                  load()
                },
              )
            }
          >
            {ppt ? '渲染' : '提取文字并核对'}
          </Button>
        </section>
        <section className="card padded stack">
          {current ? (
            <>
              <Picker
                label="历史"
                options={obj(
                  list,
                  (v) => date(v.updated) + ' · ' + (v.engine || 'OCR') + ' · ' + v.id,
                  (v) => v.id,
                )}
                value={current.id}
                set={pick}
              />
              {ppt ? (
                current.engine === 'animation' ? (
                  <>
                    <video controls src={'/api/' + url + 'm4v'} />
                    <a className="btn" href={'/api/' + url + 'm4v'} download>
                      <Download />
                      下载 M4V
                    </a>
                  </>
                ) : (
                  <>
                    <img className="slideShot" alt="原生幻灯片" src={'/api/' + url + 'png'} />
                    <div className="actions wrap">
                      <a className="btn" href={'/api/' + url + 'pdf'} target="_blank" rel="noreferrer">
                        打开整份 PDF
                      </a>
                      <a className="text-link" href="#slides">
                        到验收历史中做视觉复核
                      </a>
                    </div>
                    <small>缺少关键词　{current.missing?.join('、') || '无'}</small>
                  </>
                )
              ) : (
                <>
                  <b>归一化字符准确度 {pc(current.score)}</b>
                  <small>识别到 {current.blocks?.length} 个文本块</small>
                </>
              )}
              {current.text && <pre>{current.text}</pre>}
            </>
          ) : (
            <Empty>选择文件后可对照输出。</Empty>
          )}
        </section>
      </div>
    </>
  )
}
type Evidence = {
  name: string
  total: number | null
  measured: number
  status: string
  summary: string
  revision: string
  results: { name: string; source: string; target: string; match: boolean; note: string }[]
}
function Verification({ busy, perform }: Context) {
  const [list, load, err] = useRead<Evidence[]>('verification/report', [], 10000)
  const [packs] = useRead<
    { uid: string; name: string; mode: string; tasks: { id: string; oracle: boolean }[] }[]
  >('importers/history', [])
  const [uid, choose] = useState(''),
    [trust, accept] = useState(false),
    [note, notice] = useState('')
  const official = packs.filter((r) => r.mode !== 'records')
  const item = official.find((p) => p.uid === uid) || official[0]
  return (
    <>
      <Warning error={err} />
      <section className="card padded stack">
        <div className="between">
          <h2>逐题一致性核验</h2>
          <Button onClick={load}>
            <RefreshCw />
            更新
          </Button>
        </div>
        <p>
          同一版题目的源目录与转换目录分别运行参考解，由原判分器给出结果。异常、缺失和空分不会算作正向通过。下表区分已核验题数和数据集总量。
        </p>
        {item && (
          <>
            <Picker
              label="待验证包"
              value={item.uid}
              options={obj(
                official,
                (p) => p.name + ' · ' + p.tasks.length + ' 题',
                (p) => p.uid,
              )}
              set={choose}
            />
            <label className="inline">
              <input type="checkbox" checked={trust} onChange={(e) => accept(e.target.checked)} />
              已逐项审核原包与转换包、镜像和网络访问，允许在独立虚拟机执行两侧参考解
            </label>
            <Button
              disabled={busy || !trust}
              onClick={() =>
                perform('verification/start', { uid: item.uid, trusted: trust }, (r) => {
                  notice(r.message)
                  accept(false)
                  load()
                })
              }
            >
              发起所选批次核验
            </Button>
          </>
        )}
        {note && <div className="note">{note}</div>}
      </section>
      {list.map((r) => (
        <section key={r.name} className="card padded stack">
          <div className="between wrap">
            <h2>{r.name}</h2>
            <b>{r.status}</b>
          </div>
          <div className="meter full">
            <span style={{ width: pc(r.total ? r.measured / r.total : 0) }} />
          </div>
          <small>
            {r.measured} / {r.total ?? '未知'} 题 · {r.revision}
          </small>
          <p>{r.summary}</p>
          {r.results.map((t, i) => (
            <details key={i}>
              <summary>
                {t.name} · {t.match ? '成对通过' : '待核对'}
              </summary>
              <div className="split">
                <pre>{t.source}</pre>
                <pre>{t.target}</pre>
              </div>
              <small>{t.note}</small>
            </details>
          ))}
        </section>
      ))}
    </>
  )
}
