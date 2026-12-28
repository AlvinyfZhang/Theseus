import { useCallback, useEffect, useState } from 'react'
import {
  ArrowRight,
  Box,
  Cloud,
  Copy,
  FlaskConical,
  GitBranch,
  MessageSquare,
  Pause,
  Play,
  Plus,
  RefreshCcw,
  Save,
  SquareTerminal,
  Trash2,
} from 'lucide-react'
import { Run, Task, Start, api, goto, message, providers, date } from './types'
import { PageTitle, Button, Picker, Warning, Modal, Empty } from './ui'
import './lab.css'

type Hook = { when: string; action: string; contains: string; value: string }
type Profile = {
  id: string
  name: string
  project: string
  actor: string
  uid: number
  backend: string
  retries: number
  parallel: number
  cpus: number
  memory_mb: number
  rounds: number
  context: number
  compression: string
  checkpoint: boolean
  pause_at: number
  recall: boolean
  semantic: boolean
  auto_memory: boolean
  ttl_days: number
  recall_k: number
  max_notes: number
  min_relevance: number
  notes: string
  simulator: { mode: string; persona: string; turns: string[] }
  hooks: Hook[]
  repo: string | null
  revision: string
  skill: string
  mcp: string | null
}
type Activity = {
  job: string
  trial: string
  status: string
  step: number
  updated: number
  deadline?: number
}
type Overview = {
  profiles: Profile[]
  activities: Activity[]
  storage: string
  cloud: Record<string, boolean>
  ready: Record<string, boolean>
}
type Snapshot = { step: number; image?: string; created?: number; commands?: string[] }
type Trace = {
  archived: boolean
  current?: {
    status: string
    sequence: number
    variables: Record<string, string>
    events: unknown[]
    dialogue: unknown[]
  }
  steps: { message: string }[]
  checkpoints: Snapshot[]
  locks: Record<string, string>
  profile?: Profile
}
type Session = { id: string; expires: number; log: { command: string; output: string }[] }
const hooks = {
  start: '开始',
  before_model: '模型调用前',
  after_reply: '回复后',
  before_tool: '命令执行前',
  after_tool: '工具返回后',
  finish: '完成前',
}
const actions = {
  set: '更新状态',
  require: '校验必须含有',
  reject: '阻止包含',
  prompt: '追加下一轮提示',
  exec: '沙箱命令',
  stop: '停止',
  remember: '记录记忆',
}
const backends = {
  docker: 'Docker · 本机',
  modal: 'Modal',
  daytona: 'Daytona',
  e2b: 'E2B',
  gke: 'GKE · 集群',
}
const builtin = (p: Profile) => ['debug', 'dialog'].includes(p.id)
const fresh = (p: Profile) => ({
  ...p,
  name: p.name + ' 副本',
  id: 'run-' + Math.random().toString(36).slice(2, 9),
})
const replay = (job: string, trial: string) =>
  goto('lab/replay?job=' + job + '&trial=' + encodeURIComponent(trial))

export function RuntimeSelect({ value, set }: { value: string; set: (v: string) => void }) {
  const [info, setInfo] = useState<Overview>()
  useEffect(() => {
    api<Overview>('lab/overview')
      .then(setInfo)
      .catch(() => {})
  }, [])
  const own = info?.profiles.find((p) => p.id === value)
  return (
    <label>
      运行方案
      <Picker
        value={value}
        set={set}
        label="运行方案"
        options={{
          '': '默认 · 标准任务',
          ...Object.fromEntries((info?.profiles || []).map((p) => [p.id, p.name + ' · ' + p.backend])),
        }}
      />
      {own && (
        <small>
          {own.backend !== 'docker' ? '云端执行可能产生费用。' : ''}并发上限 {own.parallel}，最多{' '}
          {own.rounds} 轮，重试 {own.retries} 次。{own.checkpoint ? '保存本机镜像检查点。' : ''}
          模拟用户与 Hook 仅对外部 Agent 生效。
        </small>
      )}
    </label>
  )
}

function Editor({
  profile,
  close,
  saved,
  data,
}: {
  profile: Profile
  close: () => void
  saved: () => void
  data: Overview
}) {
  const [p, set] = useState(profile)
  const [error, fail] = useState('')
  const [mem, setMem] = useState<string[]>([])
  const sim = p.simulator
  const field = <K extends keyof Profile>(k: K, value: Profile[K]) =>
    set((cur) => ({ ...cur, [k]: value }))
  useEffect(() => {
    if (profile.recall)
      api<string[]>('lab/memory/' + profile.id)
        .then(setMem)
        .catch(() => {})
  }, [profile])
  const updateHook = (i: number, change: Partial<Hook>) =>
    field(
      'hooks',
      p.hooks.map((h, j) => (i === j ? { ...h, ...change } : h)),
    )
  async function submit() {
    try {
      await api('lab/profiles', {
        ...p,
        simulator: { ...sim, turns: sim.turns.filter((t) => t.trim()) },
      })
      saved()
      close()
    } catch (e) {
      fail(message(e))
    }
  }
  return (
    <Modal title="运行方案" close={close} wide>
      <div className="modal-body stack lab">
        <div className="split">
          <label>
            方案名称
            <input value={p.name} onChange={(e) => field('name', e.target.value)} />
          </label>
          <label>
            标识
            <input
              value={p.id}
              disabled={data.profiles.some((old) => old.id === profile.id)}
              onChange={(e) => field('id', e.target.value)}
            />
          </label>
        </div>
        <div className="lab-grid">
          <label>
            项目空间
            <input value={p.project} onChange={(e) => field('project', e.target.value)} />
          </label>
          <label>
            执行身份
            <input value={p.actor} onChange={(e) => field('actor', e.target.value)} />
          </label>
          <label>
            容器用户 UID
            <input
              type="number"
              min={1}
              max={60000}
              value={p.uid}
              onChange={(e) => field('uid', +e.target.value)}
            />
          </label>
        </div>
        <small>
          标识、项目与身份使用小写字母开头，可含数字和短横线。项目与身份用于区分运行记忆，宿主服务仍为单用户私有环境。
        </small>
        <div className="lab-grid">
          <label>
            执行后端
            <Picker
              label="执行后端"
              options={backends}
              value={p.backend}
              set={(v) => set({ ...p, backend: v, checkpoint: v === 'docker', pause_at: 0 })}
            />
          </label>
          {(
            [
              ['parallel', '并发上限'],
              ['retries', '异常重试次数'],
              ['cpus', 'CPU 核数'],
              ['memory_mb', '内存 MB'],
              ['rounds', '最大轮数'],
            ] as const
          ).map(([k, title]) => (
            <label key={k}>
              {title}
              <input type="number" value={p[k]} onChange={(e) => field(k, +e.target.value)} />
            </label>
          ))}
        </div>
        {p.backend === 'docker' ? (
          <div className="split">
            <label className="inline">
              <input
                type="checkbox"
                checked={p.checkpoint}
                onChange={(e) => field('checkpoint', e.target.checked)}
              />
              每轮保存容器检查点
            </label>
            <label>
              第几轮暂停（0 表示关闭）
              <input
                type="number"
                value={p.pause_at}
                min={0}
                max={p.rounds}
                onChange={(e) => field('pause_at', +e.target.value)}
              />
            </label>
          </div>
        ) : (
          <div className="note">
            {data.cloud[p.backend]
              ? '已安装 SDK，启动前请确认供应商凭据。'
              : '需安装对应 Harbor 扩展并设置凭据。'}{' '}
            任务和注入数据将发送至云端并可能产生费用。
          </div>
        )}
        <details open={!!sim.turns.length}>
          <summary>模拟用户 · {sim.turns.filter(Boolean).length} 条追问</summary>
          <div className="stack">
            <label>
              交互模式
              <Picker
                value={sim.mode}
                set={(mode) => field('simulator', { ...sim, mode })}
                options={{ auto: '跟随题型', chat: '对话 · 保留最后答案', shell: '终端 · 命令反馈' }}
                label="交互模式"
              />
            </label>
            <label>
              用户角色
              <textarea
                rows={2}
                value={sim.persona}
                placeholder="例如，需要确认每一步的财务分析师"
                onChange={(e) => field('simulator', { ...sim, persona: e.target.value })}
              />
            </label>
            <label>
              每行一条追问
              <textarea
                rows={4}
                value={sim.turns.join('\n')}
                onChange={(e) => field('simulator', { ...sim, turns: e.target.value.split('\n') })}
              />
            </label>
            <small>
              初始题面后逐轮发送，可用 {'{{turn}}'} 和状态变量。自带模拟脚本的任务优先采用任务中的追问。
            </small>
          </div>
        </details>
        <details>
          <summary>上下文与记忆策略</summary>
          <div className="stack">
            <div className="split">
              <label>
                历史字符上限
                <input
                  type="number"
                  value={p.context}
                  onChange={(e) => field('context', +e.target.value)}
                />
              </label>
              <label>
                压缩方式
                <Picker
                  label="压缩方式"
                  value={p.compression}
                  set={(v) => field('compression', v)}
                  options={{
                    summary: '提取行动摘要 + 最近记录',
                    tail: '仅保留近期',
                    'head-tail': '保留开头和近期',
                  }}
                />
              </label>
            </div>
            <label>
              固定记忆
              <textarea rows={2} value={p.notes} onChange={(e) => field('notes', e.target.value)} />
            </label>
            <label className="inline">
              <input
                type="checkbox"
                checked={p.recall}
                onChange={(e) => field('recall', e.target.checked)}
              />
              启用跨运行记忆，可能影响实验可比性
            </label>
            {p.recall && (
              <>
                <label className="inline">
                  <input
                    type="checkbox"
                    checked={!!p.semantic}
                    onChange={(e) => field('semantic', e.target.checked)}
                  />
                  用本地语义向量召回
                </label>
                <label className="inline">
                  <input
                    type="checkbox"
                    checked={!!p.auto_memory}
                    onChange={(e) => field('auto_memory', e.target.checked)}
                  />
                  自动保存对话任务与工具摘要（不记录参考答案）
                </label>
                <div className="split">
                  {(['ttl_days', 'max_notes', 'recall_k', 'min_relevance'] as const).map((k, i) => (
                    <label key={k}>
                      {['有效天数', '最大记录数', '召回条数', '相似度下限'][i]}
                      <input
                        type="number"
                        step="any"
                        value={p[k]}
                        onChange={(e) => field(k, +e.target.value)}
                      />
                    </label>
                  ))}
                </div>
                <a className="text-link" href="#studio/memory">
                  查询记忆与手动维护
                </a>
              </>
            )}
            {!!mem.length && (
              <>
                <pre>{mem.join('\n')}</pre>
                <Button
                  onClick={async () => {
                    try {
                      await api('lab/memory/' + profile.id + '/clear', {})
                      setMem([])
                    } catch (e) {
                      fail(message(e))
                    }
                  }}
                >
                  清除跨运行记忆
                </Button>
              </>
            )}
          </div>
        </details>
        <details>
          <summary>工作流 Hook · {p.hooks.length} 条规则</summary>
          <div className="stack">
            <small>
              按列表顺序执行。条件为空时始终执行。用 set 动作写入如 phase=2，后续提示用 {'{{phase}}'}{' '}
              引用。命令仅在容器内执行。
            </small>
            {p.hooks.map((h, i) => (
              <div key={i} className="lab-hook">
                <div className="between wrap">
                  <Picker
                    label="触发时机"
                    value={h.when}
                    set={(when) => updateHook(i, { when })}
                    options={hooks}
                  />
                  <Picker
                    label="处理动作"
                    value={h.action}
                    set={(action) => updateHook(i, { action })}
                    options={actions}
                  />
                  <button
                    type="button"
                    aria-label="移除 Hook"
                    className="icon"
                    onClick={() =>
                      field(
                        'hooks',
                        p.hooks.filter((_, j) => i !== j),
                      )
                    }
                  >
                    <Trash2 />
                  </button>
                </div>
                <input
                  placeholder="当输入包含指定内容时执行"
                  value={h.contains}
                  onChange={(e) => updateHook(i, { contains: e.target.value })}
                />
                <textarea
                  placeholder="动作参数"
                  value={h.value}
                  onChange={(e) => updateHook(i, { value: e.target.value })}
                />
              </div>
            ))}
            <Button
              onClick={() =>
                field('hooks', [
                  ...p.hooks,
                  { when: 'start', action: 'set', value: 'phase=1', contains: '' },
                ])
              }
            >
              <Plus />
              添加 Hook
            </Button>
          </div>
        </details>
        <details>
          <summary>Git 工作区、Skill 和 MCP 工具</summary>
          <div className="stack">
            <small>
              本地资源目录 {data.storage}。仅注入已审查的代码，请先移除凭据。执行前冻结 Git
              提交树，不携带 .git 历史。
            </small>
            <div className="split">
              <label>
                repos 下的仓库名
                <input value={p.repo || ''} onChange={(e) => field('repo', e.target.value || null)} />
              </label>
              <label>
                Git 版本
                <input value={p.revision} onChange={(e) => field('revision', e.target.value)} />
              </label>
            </div>
            <label>
              Skill 内容
              <textarea rows={5} value={p.skill} onChange={(e) => field('skill', e.target.value)} />
            </label>
            <label>
              mcp 下的服务目录名
              <input value={p.mcp || ''} onChange={(e) => field('mcp', e.target.value || null)} />
            </label>
            <small>终端任务可调用服务目录内的 Python server.py，使用沙箱标准输入输出传输。</small>
          </div>
        </details>
      </div>
      <Warning error={error} />
      <div className="foot end">
        <Button onClick={close}>取消</Button>
        <Button kind="primary" onClick={submit}>
          <Save />
          保存方案
        </Button>
      </div>
    </Modal>
  )
}

function Replay({ jobs, overview }: { jobs: Run[]; overview: Overview }) {
  const params = new URLSearchParams(location.hash.split('?')[1] || '')
  const [job, setJob] = useState(params.get('job') || jobs[0]?.id || '')
  const [trial, setTrial] = useState(params.get('trial') || '')
  const [step, pick] = useState(0)
  const [trace, setTrace] = useState<Trace>()
  const [session, open] = useState<Session>()
  const [error, fail] = useState(''),
    [busy, wait] = useState(false),
    [allow, accept] = useState(false)
  const [command, enter] = useState('ls -la /tmp'),
    [instruction, change] = useState(''),
    [provider, setProvider] = useState('codex-stream')
  const [verified, mark] = useState(false)
  const current = jobs.find((j) => j.id === job)
  const trials = [
    ...new Set([
      ...(current?.trials.map((t) => t.id) || []),
      ...overview.activities.filter((a) => a.job === job).map((a) => a.trial),
    ]),
  ]
  const id = trial || trials[0]
  const path = 'lab/trace/' + job + '/' + id
  const connect = useCallback(async () => {
    if (!job || !id) return
    try {
      setTrace(await api<Trace>(path))
    } catch (e) {
      fail(message(e))
    }
  }, [path])
  useEffect(() => {
    setTrace(undefined)
    fail('')
    accept(false)
    pick(0)
    connect()
  }, [path])
  const checkpoint = trace?.checkpoints.find((p) => p.step === step) || trace?.checkpoints[0]
  const endpoint = 'lab/sessions/' + session?.id
  async function act(fn: () => Promise<void>) {
    wait(true)
    fail('')
    try {
      await fn()
    } catch (e) {
      fail(message(e))
    } finally {
      wait(false)
    }
  }
  async function shutdown() {
    if (session) {
      await api(endpoint + '/close', {})
      open(undefined)
    }
  }
  if (!jobs.length) return <Empty>先运行一组任务即可检查执行现场。</Empty>
  return (
    <>
      <section className="card padded stack">
        <div className="split">
          <label>
            原始运行
            <Picker
              value={job}
              set={(v) => {
                setJob(v)
                setTrial('')
              }}
              disabled={!!session}
              options={Object.fromEntries(jobs.map((j) => [j.id, j.name + ' · ' + j.id.slice(0, 6)]))}
              label="原始运行"
            />
          </label>
          <label>
            选择试验
            <Picker
              value={id || ''}
              set={setTrial}
              options={Object.fromEntries(trials.map((t) => [t, t]))}
              disabled={!!session}
              label="选择试验"
            />
          </label>
        </div>
        {trace ? (
          <>
            <div className="between wrap">
              <h2>{trace.archived ? '逐轮检查点' : '历史轨迹重建'}</h2>
              <div className="actions">
                <button className="icon" title="更新状态" onClick={connect}>
                  <RefreshCcw />
                </button>
                <a className="text-link" href={'#runs/' + job}>
                  查看原运行
                  <ArrowRight />
                </a>
              </div>
            </div>
            <div className="lab-timeline">
              {trace.checkpoints.map((s) => (
                <button
                  key={s.step}
                  className={checkpoint?.step === s.step ? 'selected' : ''}
                  disabled={!!session}
                  onClick={() => pick(s.step)}
                >
                  {s.step === 0 ? '初始环境' : '第 ' + s.step + ' 轮'}
                  {s.image && <small>{s.image.slice(7, 16)}</small>}
                </button>
              ))}
            </div>
            {!!checkpoint?.step && trace.steps[checkpoint.step - 1] && (
              <pre>
                {typeof trace.steps[checkpoint.step - 1].message === 'string'
                  ? trace.steps[checkpoint.step - 1].message
                  : JSON.stringify(trace.steps[checkpoint.step - 1].message, null, 2)}
              </pre>
            )}
            {trace.current && (
              <details>
                <summary>运行状态 · {trace.current.status}</summary>
                <pre>{JSON.stringify(trace.current, null, 2)}</pre>
              </details>
            )}
            {trace.current?.status === 'paused' && (
              <div className="stack">
                <label>
                  向等待中的 Agent 补充指令
                  <input value={instruction} onChange={(e) => change(e.target.value)} />
                </label>
                <Button
                  kind="primary"
                  disabled={busy}
                  onClick={() =>
                    act(async () => {
                      await api(path + '/continue', { instruction })
                      setTimeout(connect, 1000)
                    })
                  }
                >
                  解除断点并继续
                </Button>
              </div>
            )}
            {!session && (
              <>
                <div className="note">
                  {trace.archived
                    ? '恢复容器可写层和运行时状态，不恢复进程内存、外部挂载和第三方服务。'
                    : '本次没有可恢复的容器检查点。仅可尝试在原镜像重跑已记录命令或写入旧答案，结果可能不同。'}{' '}
                  回放沙箱禁用网络，不挂载本机目录，15 分钟后自动关闭。
                </div>
                {!trace.archived && (
                  <label className="inline">
                    <input type="checkbox" checked={allow} onChange={(e) => accept(e.target.checked)} />
                    已审查并同意在隔离容器中重建所选步骤
                  </label>
                )}
                <div className="actions">
                  <Button
                    kind="primary"
                    disabled={busy || (!trace.archived && !allow) || !checkpoint}
                    onClick={() =>
                      act(async () => {
                        open(
                          await api<Session>('lab/sessions', {
                            job,
                            trial: id,
                            step: checkpoint?.step,
                            accept_commands: allow,
                          }),
                        )
                        mark(false)
                      })
                    }
                  >
                    <Box />
                    打开回放沙箱
                  </Button>
                </div>
              </>
            )}
          </>
        ) : (
          <small>尚无执行记录或正在读取…</small>
        )}
        <Warning error={error} />
      </section>
      {session && (
        <section className="card padded stack">
          <div className="between wrap">
            <h2 className="with-icon">
              <SquareTerminal />
              交互终端
            </h2>
            <small>{date(session.expires)} 自动关闭</small>
            <Button disabled={busy} onClick={() => act(shutdown)}>
              关闭沙箱
            </Button>
          </div>
          <pre className="dark">
            {session.log.map((l) => '$ ' + l.command + '\n' + l.output).join('\n') ||
              '已连接。命令间共享容器文件，当前目录和环境变量不会跨命令保留。'}
          </pre>
          <textarea
            rows={3}
            aria-label="沙箱命令"
            value={command}
            onChange={(e) => enter(e.target.value)}
          />
          <div className="actions wrap">
            <Button
              kind="primary"
              disabled={!command.trim() || busy}
              onClick={() =>
                act(async () => {
                  const { output } = await api<{ output: string }>(endpoint + '/exec', { command })
                  open({ ...session, log: [...session.log, { command, output }] })
                })
              }
            >
              <Play />
              运行命令
            </Button>
            <Button
              disabled={busy}
              onClick={() =>
                act(async () => {
                  mark(true)
                  const r = await api<{ output: string; reward: string }>(endpoint + '/verify', {})
                  open({
                    ...session,
                    log: [
                      ...session.log,
                      { command: '复核 ' + id, output: r.output + '\n奖励 ' + r.reward },
                    ],
                  })
                })
              }
            >
              载入测试并复核
            </Button>
          </div>
          {verified ? (
            <div className="note">
              已载入测试文件，人工复核结果单独保存，不影响原评测。继续 Agent 之前须重新打开干净回放。
            </div>
          ) : (
            <details>
              <summary>从当前状态分支续跑</summary>
              <div className="stack">
                <label>
                  模型入口
                  <Picker
                    value={provider}
                    set={setProvider}
                    options={Object.fromEntries(
                      ['codex-stream', 'codex', 'switch-codex', 'claude'].map((p) => [
                        p,
                        providers[p] || p,
                      ]),
                    )}
                    label="续跑入口"
                  />
                </label>
                <label>
                  补充指令
                  <textarea rows={2} value={instruction} onChange={(e) => change(e.target.value)} />
                </label>
                <small>保留当前修改并创建新评测，使用所选入口的默认模型，会消耗套餐或 API 额度。</small>
                <Button
                  disabled={busy}
                  onClick={() =>
                    act(async () => {
                      const { id } = await api<{ id: string }>(endpoint + '/resume', {
                        provider,
                        instruction,
                      })
                      await shutdown()
                      goto('runs/' + id)
                    })
                  }
                >
                  <GitBranch />
                  创建续跑评测
                </Button>
              </div>
            </details>
          )}
        </section>
      )}
    </>
  )
}

export function LabPage({
  runs,
  start,
  tab,
}: {
  tasks: Task[]
  runs: Run[]
  start: (s: Start) => void
  refresh: () => void
  tab: string
}) {
  const [info, setInfo] = useState<Overview>()
  const [error, fail] = useState(''),
    [editing, edit] = useState<Profile>()
  const [pane, setPane] = useState(location.hash.includes('replay') ? 'replay' : 'profiles')
  useEffect(() => {
    if (location.hash.includes('replay')) setPane('replay')
  }, [tab])
  const load = useCallback(() => {
    api<Overview>('lab/overview')
      .then(setInfo)
      .catch((e) => fail(message(e)))
  }, [])
  useEffect(() => {
    load()
    const id = setInterval(load, 6000)
    return () => clearInterval(id)
  }, [])
  const paused =
    info?.activities.filter((a) => a.status === 'paused' && (a.deadline || 0) > Date.now() / 1000) || []
  const go = (job: string, trial: string) => {
    replay(job, trial)
    setPane('replay')
  }
  const completed = runs.filter(
    (r) => r.mode !== 'direct' && (r.count || info?.activities.some((a) => a.job === r.id)),
  )
  const alerts = runs.filter((r) => r.status === 'error' || r.counts.error > 0)
  return (
    <>
      <PageTitle title="运行与沙箱" sub="配置运行策略，检查断点或从容器副本复测。">
        {info && (
          <Button
            kind="primary"
            onClick={() => edit(fresh(info.profiles.find((p) => p.id === 'debug')!))}
          >
            <Plus />
            新建运行方案
          </Button>
        )}
      </PageTitle>
      <div className="actions">
        <div className="tabs lab-tabs">
          {Object.entries({ profiles: '运行方案', replay: '沙箱回放', health: '运行监控' }).map(
            ([id, title]) => (
              <button key={id} className={pane === id ? 'chosen' : ''} onClick={() => setPane(id)}>
                {title}
              </button>
            ),
          )}
        </div>
      </div>
      <Warning error={error} />
      {paused.map((a) => (
        <div key={a.trial} className="note between wrap">
          <b className="with-icon">
            <Pause />
            {a.trial} 正在等待断点指令
          </b>
          <Button onClick={() => go(a.job, a.trial)}>处理断点</Button>
        </div>
      ))}
      {info && pane === 'profiles' && (
        <div className="lab-profiles">
          {info.profiles.map((p) => (
            <section key={p.id} className="card padded stack">
              <div className="between">
                <h2 className="with-icon">
                  {p.backend !== 'docker' ? (
                    <Cloud />
                  ) : p.simulator.turns.length ? (
                    <MessageSquare />
                  ) : (
                    <Box />
                  )}
                  {p.name}
                </h2>
                <button type="button" className="icon" title="复制方案" onClick={() => edit(fresh(p))}>
                  <Copy />
                </button>
              </div>
              <small>
                {p.project} / {p.actor} · UID {p.uid} · {p.backend}
              </small>
              <div className="lab-tags">
                {[
                  p.rounds + ' 轮上限',
                  p.parallel + ' 并发',
                  p.retries + ' 次重试',
                  p.memory_mb + ' MB',
                  ...(p.checkpoint ? ['镜像检查点'] : []),
                  ...(p.pause_at ? ['第 ' + p.pause_at + ' 轮暂停'] : []),
                  ...(p.hooks.length ? [p.hooks.length + ' 个 Hook'] : []),
                  ...(p.simulator.turns.length ? [p.simulator.turns.length + ' 次追问'] : []),
                ].map((s) => (
                  <span key={s}>{s}</span>
                ))}
              </div>
              {p.simulator.persona && <p>{p.simulator.persona}</p>}
              <div className="actions wrap lab-end">
                <Button onClick={() => edit(builtin(p) ? fresh(p) : p)}>
                  {builtin(p) ? '复制并编辑' : '编辑方案'}
                </Button>
                <Button
                  kind="primary"
                  onClick={() => start({ runtime: p.id, provider: 'codex-stream' })}
                >
                  <FlaskConical />
                  使用此方案
                </Button>
              </div>
            </section>
          ))}
        </div>
      )}
      {info && pane === 'profiles' && (
        <div className="note">
          逐轮镜像检查点仅对本地 Docker 中的 Theseus 外部 Agent
          生效，包含任务文件和容器环境，注意磁盘占用及隐私。Oracle 和 Nop 用于独立校验，不执行模拟对话与
          Hook。跨用户记忆默认关闭。
        </div>
      )}
      {info && pane === 'replay' && <Replay jobs={completed} overview={info} key={location.hash} />}
      {info && pane === 'health' && (
        <>
          <section className="card padded stack">
            <div className="between">
              <h2>队列与环境</h2>
              <Button onClick={load}>
                <RefreshCcw />
                更新
              </Button>
            </div>
            <p>本机和云端按执行后端分别排队。云端依赖安装情况不代表凭据可用。</p>
            <div className="lab-tags">
              {Object.entries(backends).map(([k, v]) => (
                <span key={k}>
                  {v} ·{' '}
                  {k === 'docker'
                    ? '见模型与环境'
                    : info.cloud[k]
                      ? info.ready[k]
                        ? '已检测配置，未验证连接'
                        : 'SDK 已安装，未检测到配置'
                      : '缺少 SDK'}
                </span>
              ))}
            </div>
            <small>运行资源目录 {info.storage}</small>
          </section>
          <section className="card">
            <div className="card-head">
              <h2>异常告警 · {alerts.length}</h2>
            </div>
            {alerts.length ? (
              alerts.map((r) => (
                <a className="setting" key={r.id} href={'#runs/' + r.id}>
                  <span>{r.name}</span>
                  <small>
                    {r.counts.error} 个无效试验 · {r.count}/{r.total} 已返回
                  </small>
                  <ArrowRight />
                </a>
              ))
            ) : (
              <Empty>暂无异常</Empty>
            )}
          </section>
          <section className="card">
            <div className="card-head">
              <h2>运行状态</h2>
            </div>
            {info.activities.length ? (
              <div className="scroll">
                <table>
                  <thead>
                    <tr>
                      <th>试验</th>
                      <th>状态</th>
                      <th>轮次</th>
                      <th>更新</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {info.activities.map((a) => (
                      <tr key={a.job + a.trial}>
                        <td>{a.trial}</td>
                        <td>
                          {(
                            {
                              paused: '暂停',
                              running: '运行中',
                              completed: '已完成',
                              interrupted: '已中断',
                            } as Record<string, string>
                          )[a.status] || a.status}
                        </td>
                        <td>{a.step}</td>
                        <td>{date(a.updated)}</td>
                        <td>
                          <Button onClick={() => go(a.job, a.trial)}>回放</Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <Empty>使用运行方案后即可查看各轮记录。</Empty>
            )}
          </section>
        </>
      )}
      {info && editing && (
        <Editor profile={editing} data={info} close={() => edit(undefined)} saved={load} />
      )}
    </>
  )
}
