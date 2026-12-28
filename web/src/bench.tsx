import { useEffect, useState } from 'react'
import {
  ArrowRight,
  ArrowUpRight,
  CalendarClock,
  Check,
  ClipboardCheck,
  Database,
  Download,
  FileUp,
  Filter,
  GitBranch,
  History,
  Layers,
  PencilLine,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
} from 'lucide-react'
import {
  api,
  date,
  goto,
  labels,
  message,
  pc,
  providers,
  rules,
  type Run,
  type Task,
  type Start,
} from './types'
import { Button, Empty, Find, Modal, PageTitle, Picker, Warning } from './ui'
import './bench.css'

type Props = { runs: Run[]; tasks: Task[]; start: (s: Start) => void; refresh: () => void; tab: string }
type Profile = {
  name: string
  owner: string
  request: string
  source: string
  revision: string
  criteria: string
  tasks: string[]
  reviewers: string[]
}
type State = 'draft' | 'pending' | 'approved' | 'returned' | 'conflict' | 'published'
type Vote = { reviewer: string; note: string; vote: string }
type Event = Partial<Vote> & {
  action: string
  time: number
  job?: string
  version?: string
  task?: string
  origin?: string
}
type RecordBase = {
  id: string
  status: State
  votes: Record<string, Vote>
  history: Event[]
  resolution?: Vote
}
type Release = {
  version: string
  notes: string
  profile: Profile
  time: number
  commit: string
  job: string
  digest: Record<string, string>
  verifier: string
  votes: Record<string, Vote>
  resolution?: Vote
}
type Plan = {
  version: string
  template: string
  weekday: number
  at: string
  threshold: number
  enabled: boolean
  allow_billing: boolean
}
type Bench = RecordBase & {
  profile: Profile
  active: string
  releases: Release[]
  verification: string
  modified: number
  schedule?: Plan & { next: number; error: string }
  regressions: { job: string; time: number; version: string; threshold: number; automatic: boolean }[]
}
type Signal = {
  title: string
  prompt: string
  expected: string
  actual: string
  origin: string
  category: string
  kind: 'good' | 'bad'
  rule: string
  priority: string
  quality: number
  trace: unknown
  environment: string
  notes: string
  reviewers: string[]
  sample_ok: boolean
  documents: Record<string, string>
  relevant: string[]
  top_k: number
}
type Ticket = RecordBase & {
  item: Signal
  created: number
  diagnostics?: { turns: number; calls: number; failures: number[]; repeats: number }
  duplicates: number
  task: string
  reproduction?: string
  native_id?: string
  job?: string
  trial?: string
}
type Save = (url: string, data: unknown, success?: string, done?: (res: { id: string }) => void) => void
const stateNames: Record<State, string> = {
  draft: '草稿',
  pending: '待评审',
  approved: '已通过',
  returned: '已退回',
  conflict: '待仲裁',
  published: '已发布',
}
const priorityNames: Record<string, string> = { high: '高', medium: '中', low: '低' }
const votes: Record<string, string> = {
  approve: '通过',
  return: '退回',
  accept: '仲裁通过',
  reject: '仲裁退回',
}
const days = ['周一', '周二', '周三', '周四', '周五', '周六', '周日']
const arr = (s: string) =>
  s
    .split(/[,，、\n]/)
    .map((s) => s.trim())
    .filter(Boolean)
const list = (a: string[]) => Object.fromEntries(a.map((i) => [i, i]))
const source = (key: string) => 'bench/' + key
const urlTrial = (row: Ticket) =>
  'lab/replay?job=' + row.job + '&trial=' + encodeURIComponent(row.trial || '')
function Status({ s }: { s: State }) {
  return (
    <span
      className={
        'badge ' +
        {
          draft: 'queued',
          pending: 'running',
          approved: 'done',
          returned: 'error',
          conflict: 'fail',
          published: 'done',
        }[s]
      }
    >
      <i />
      {stateNames[s]}
    </span>
  )
}
function Audit({ row }: { row: RecordBase }) {
  return (
    <details className="bench-audit">
      <summary>审核与变更记录 · {row.history.length}</summary>
      {row.history
        .slice()
        .reverse()
        .map((h, i) => (
          <div key={i}>
            <small>{date(h.time)}</small> {h.reviewer || ''} {h.vote ? votes[h.vote] : h.action}{' '}
            {h.version} {h.task} {h.job && <a href={'#runs/' + h.job}>#{h.job.slice(0, 6)}</a>}{' '}
            {h.note && <p>{h.note}</p>}
          </div>
        ))}
    </details>
  )
}
function ReviewPanel({
  row,
  users,
  save,
  url,
  busy,
}: {
  row: RecordBase
  users: string[]
  save: Save
  url: string
  busy: boolean
}) {
  const [name, setName] = useState(''),
    [note, setNote] = useState('')
  const conflict = row.status === 'conflict'
  const remaining = users.filter((u) => !row.votes[u])
  const reviewer = conflict ? name.trim() : remaining.includes(name) ? name : remaining[0]
  const submit = (yes: boolean) =>
    save(
      url,
      { reviewer, note, vote: conflict ? (yes ? 'accept' : 'reject') : yes ? 'approve' : 'return' },
      '已记录评审意见',
      () => {
        setName('')
        setNote('')
      },
    )
  return (
    <div className="bench-review stack">
      <div className="between wrap">
        <b>{conflict ? '评审存在分歧，请交由其他专家仲裁' : '专家评审'}</b>
        <small>
          {Object.keys(row.votes).length} / {users.length} 人已评审
        </small>
      </div>
      {Object.values(row.votes).map((v) => (
        <div key={v.reviewer} className="bench-vote">
          {v.reviewer} · {votes[v.vote]}　{v.note}
        </div>
      ))}
      {row.resolution && (
        <p>
          {row.resolution.reviewer} · {votes[row.resolution.vote]}　{row.resolution.note}
        </p>
      )}
      {(row.status === 'pending' || conflict) && (
        <>
          <div className="bench-fields">
            {conflict ? (
              <input placeholder="仲裁人姓名" value={name} onChange={(e) => setName(e.target.value)} />
            ) : (
              <Picker value={reviewer || ''} set={setName} label="评审人" options={list(remaining)} />
            )}
            <input placeholder="必填评审依据" value={note} onChange={(e) => setNote(e.target.value)} />
          </div>
          <div className="between wrap">
            <small>本机通过署名记录意见，不认证个人身份。</small>
            <div className="actions">
              <Button
                kind="danger"
                disabled={busy || !note.trim() || !reviewer}
                onClick={() => submit(false)}
              >
                退回
              </Button>
              <Button
                kind="primary"
                disabled={busy || !note.trim() || !reviewer}
                onClick={() => submit(true)}
              >
                <Check />
                通过
              </Button>
            </div>
          </div>
        </>
      )}
    </div>
  )
}
function Editor({
  item,
  tasks,
  close,
  save,
  error,
  busy,
  initial,
}: {
  item?: Bench
  tasks: Task[]
  close: () => void
  save: Save
  error: string
  busy: boolean
  initial?: Partial<Profile>
}) {
  const [form, set] = useState<Profile>(
    item?.profile || {
      name: '',
      request: '',
      source: '',
      revision: '',
      owner: '本机用户',
      criteria: '',
      reviewers: [],
      tasks: [],
      ...initial,
    },
  )
  const [experts, setExperts] = useState(form.reviewers.join('，'))
  const [q, setQ] = useState('')
  const visible = tasks.filter((t) =>
    (t.title + t.category + t.id).toLowerCase().includes(q.toLowerCase()),
  )
  const all = visible.length > 0 && visible.every((t) => form.tasks.includes(t.id))
  const bind = (k: 'name' | 'owner' | 'request' | 'source' | 'revision' | 'criteria') => ({
    value: form[k],
    onChange: (e: { target: { value: string } }) => set({ ...form, [k]: e.target.value }),
  })
  const select = (ids: string[]) => set({ ...form, tasks: ids })
  return (
    <Modal title={item ? '编辑 Benchmark 草稿' : '创建 Benchmark'} close={close} wide>
      <div className="modal-body setup">
        <div className="stack">
          <label>
            名称
            <input {...bind('name')} maxLength={80} placeholder="例如 客服工单回归集" />
          </label>
          <div className="split">
            <label>
              负责人
              <input {...bind('owner')} placeholder="姓名" maxLength={80} />
            </label>
            <label>
              评审人
              <input
                value={experts}
                onChange={(e) => setExperts(e.target.value)}
                placeholder="逗号分隔，默认负责人"
              />
            </label>
          </div>
          <label>
            数据来源
            <input {...bind('source')} placeholder="仓库、业务团队或数据来源" />
          </label>
          <label>
            数据版本
            <input {...bind('revision')} placeholder="源版本号或提交标识" />
          </label>
          <label>
            接入需求
            <textarea {...bind('request')} rows={2} placeholder="接入目的、依赖、题目范围" />
          </label>
          <label>
            验收标准
            <textarea {...bind('criteria')} rows={2} placeholder="记录验收器、适用场景和通过条件" />
          </label>
        </div>
        <div className="stack task-pick">
          <div className="between">
            <b>选择题目 · {form.tasks.length} / 100</b>
            <button
              className="text-link"
              onClick={() =>
                select(
                  all
                    ? form.tasks.filter((id) => !visible.some((t) => t.id === id))
                    : [...new Set([...form.tasks, ...visible.map((t) => t.id)])],
                )
              }
            >
              {all ? '取消全选' : '全部选中'}
            </button>
          </div>
          <Find value={q} set={setQ} hint="搜索分类、编号或题名" />
          <div className="options">
            {visible.map((t) => (
              <label key={t.id} className={'option ' + (form.tasks.includes(t.id) ? 'selected' : '')}>
                <input
                  type="checkbox"
                  checked={form.tasks.includes(t.id)}
                  onChange={() =>
                    select(
                      form.tasks.includes(t.id)
                        ? form.tasks.filter((k) => k !== t.id)
                        : [...form.tasks, t.id],
                    )
                  }
                />
                <span>
                  {t.title}
                  <small>
                    {t.category} · {t.id}
                  </small>
                </span>
              </label>
            ))}
            {!visible.length && <Empty>没有匹配题目</Empty>}
          </div>
          {form.tasks
            .filter((id) => !tasks.some((t) => t.id === id))
            .map((id) => (
              <button
                className="text-link"
                key={id}
                onClick={() => select(form.tasks.filter((k) => k !== id))}
              >
                移除失效任务 {id}
              </button>
            ))}
          <small>同一任务可属于多个 Benchmark。保存草稿将重置本轮评审，已发布版本保持不变。</small>
        </div>
      </div>
      <Warning error={error} />
      <div className="foot end">
        <Button onClick={close}>取消</Button>
        <Button
          kind="primary"
          disabled={
            busy ||
            !form.name.trim() ||
            !form.owner.trim() ||
            !form.tasks.length ||
            form.tasks.length > 100
          }
          onClick={() =>
            save(
              item ? source(item.id) + '/edit' : 'bench',
              { ...form, reviewers: arr(experts) },
              '草稿已保存',
              close,
            )
          }
        >
          保存草稿
        </Button>
      </div>
    </Modal>
  )
}
function Gate({
  b,
  runs,
  save,
  busy,
  launch,
}: {
  b: Bench
  runs: Run[]
  save: Save
  busy: boolean
  launch: (r: Release, multi?: boolean) => void
}) {
  const [job, setJob] = useState('')
  const [version, setVersion] = useState(''),
    [notes, setNotes] = useState('')
  const verify = b.verification && runs.find((r) => r.id === b.verification)
  const candidates = runs.filter(
    (r) =>
      r.status === 'done' &&
      r.counts.pass === r.total &&
      r.tasks.length === b.profile.tasks.length &&
      b.profile.tasks.every((k) => r.tasks.includes(k)),
  )
  const eligible = verify && verify.status === 'done' && verify.counts.pass === verify.total
  const pending = verify && ['preparing', 'queued', 'running', 'stopping'].includes(verify.status)
  return (
    <>
      <section className="stack card padded">
        <div className="between wrap">
          <b className="with-icon">
            <ShieldCheck />
            验收与发版
          </b>
          <Status s={b.status} />
        </div>
        <small>
          以 Oracle
          参考解运行整个题集，或选择同一题集且全部通过的验收记录。发布时再次核对任务内容和评审结论。
        </small>
        {b.status !== 'published' && (
          <div className="actions wrap">
            <Picker
              label="验收证据"
              value={job}
              set={setJob}
              options={{
                '': '运行 Oracle 验收',
                ...Object.fromEntries(candidates.map((r) => [r.id, r.name + ' · ' + r.id.slice(0, 6)])),
              }}
            />
            <Button
              onClick={() => save(source(b.id) + '/verify', { run: job || null }, '已提交验收')}
              disabled={busy || !!pending}
            >
              <Play />
              {job ? '使用该记录' : verify ? '重新验收' : '发起验收'}
            </Button>
          </div>
        )}
        {verify && (
          <a className="text-link" href={'#runs/' + verify.id}>
            查看验收 · {providers[verify.provider]} · {labels[verify.status]} · {verify.counts.pass}/
            {verify.total} <ArrowRight />
          </a>
        )}
        {eligible && b.status !== 'published' && (
          <ReviewPanel
            key={b.verification}
            row={b}
            users={b.profile.reviewers}
            save={save}
            url={source(b.id) + '/review'}
            busy={busy}
          />
        )}
        {b.status === 'approved' && (
          <>
            <div className="bench-fields">
              <input
                value={version}
                onChange={(e) => setVersion(e.target.value)}
                placeholder="版本号，如 v1.0"
              />
              <input
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="本次变更说明"
              />
            </div>
            <div className="between wrap">
              <small>任务与参考答案将提交至本机独立 Git 仓库。</small>
              <Button
                disabled={busy || !version || !notes.trim()}
                kind="primary"
                onClick={() => save(source(b.id) + '/publish', { version, notes }, '已发布到本机 Git')}
              >
                <GitBranch />
                发布版本
              </Button>
            </div>
          </>
        )}
        <Audit row={b} />
      </section>
      {b.releases.length > 0 && (
        <section className="card padded stack">
          <h2>版本历史</h2>
          {b.releases.map((r, i) => {
            const old = b.releases[i + 1]?.digest || {}
            const changed = Object.keys(r.digest).filter((k) => r.digest[k] !== old[k])
            const removed = Object.keys(old).filter((k) => !r.digest[k])
            return (
              <div className="bench-row stack" key={r.version}>
                <div className="between wrap">
                  <div>
                    <b>{r.version}</b>{' '}
                    {r.version === b.active && <span className="badge pass">当前版本</span>}{' '}
                    <small>
                      {r.profile.tasks.length} 题 · {date(r.time)} · Git {r.commit.slice(0, 8)}
                    </small>
                  </div>
                  <div className="actions wrap">
                    {b.active !== r.version && (
                      <Button
                        disabled={busy}
                        onClick={() =>
                          save(
                            source(b.id) + '/activate/' + r.version,
                            {},
                            '已切换当前版本，现有定时计划保持原版本',
                          )
                        }
                      >
                        <RotateCcw />
                        切换到此版本
                      </Button>
                    )}
                    <a className="btn" download href={'/api/' + source(b.id) + '/archive/' + r.version}>
                      <Download />
                      任务包
                    </a>
                    <Button onClick={() => launch(r, true)}>按版本横评</Button>
                    <Button onClick={() => launch(r)}>
                      <Play />
                      按版本评测
                    </Button>
                  </div>
                </div>
                <p>{r.notes}</p>
                <details>
                  <summary>
                    新增或变更 {changed.length} 题 · 移除 {removed.length} 题
                  </summary>
                  <pre>
                    {JSON.stringify(
                      {
                        changed,
                        removed,
                        profile: r.profile,
                        review: r.votes,
                        arbitration: r.resolution,
                        digest: r.digest,
                      },
                      null,
                      2,
                    )}
                  </pre>
                </details>
              </div>
            )
          })}
        </section>
      )}
    </>
  )
}
function Regression({ b, runs, save, busy }: { b: Bench; runs: Run[]; save: Save; busy: boolean }) {
  const [p, set] = useState<Plan>(
    b.schedule
      ? {
          version: b.schedule.version,
          template: b.schedule.template,
          weekday: b.schedule.weekday,
          at: b.schedule.at,
          enabled: b.schedule.enabled,
          threshold: b.schedule.threshold,
          allow_billing: b.schedule.allow_billing,
        }
      : {
          version: b.active,
          template: b.releases[0].job,
          weekday: 0,
          at: '09:00',
          threshold: 0.8,
          enabled: false,
          allow_billing: false,
        },
  )
  const template = runs.find((r) => r.id === p.template)
  const paid =
    template &&
    (!['oracle', 'nop', 'classifier'].includes(template.provider) ||
      (!!template.runtime_info && template.runtime_info.backend !== 'docker'))
  const valid =
    p.template && p.version && p.at && p.threshold >= 0 && p.threshold <= 1 && (!paid || p.allow_billing)
  return (
    <section className="card padded stack">
      <div className="between wrap">
        <b className="with-icon">
          <CalendarClock />
          周期回归与周报
        </b>
        <small>{b.schedule?.enabled ? '下次执行 ' + date(b.schedule.next) : '当前未启用'}</small>
      </div>
      <Warning error={b.schedule?.error || ''} />
      <div className="split">
        <label>
          固定版本
          <Picker
            label="固定版本"
            value={p.version}
            options={list(b.releases.map((r) => r.version))}
            set={(v) => set({ ...p, version: v })}
          />
        </label>
        <label>
          执行模板
          <Picker
            label="执行模板"
            value={p.template}
            options={Object.fromEntries(
              runs
                .filter((r) => r.provider !== 'submit' && r.status === 'done')
                .map((r) => [
                  r.id,
                  (providers[r.provider] || r.provider) + ' · ' + r.name + ' · ' + r.id.slice(0, 5),
                ]),
            )}
            set={(v) => set({ ...p, template: v, allow_billing: false })}
          />
        </label>
      </div>
      <div className="bench-three">
        <label>
          每周
          <Picker
            label="星期"
            value={String(p.weekday)}
            options={Object.fromEntries(days.map((d, i) => [i, d]))}
            set={(v) => set({ ...p, weekday: +v })}
          />
        </label>
        <label>
          本机时间
          <input value={p.at} type="time" onChange={(e) => set({ ...p, at: e.target.value })} />
        </label>
        <label>
          通过率下限（%）
          <input
            type="number"
            min={0}
            max={100}
            value={+(p.threshold * 100).toFixed(3)}
            onChange={(e) => set({ ...p, threshold: +e.target.value / 100 })}
          />
        </label>
      </div>
      <small>
        使用模板的
        Agent、模型及采样参数。服务运行期间按周调度，错过时在下次启动后补跑一次。切换当前版本不改变已保存计划。
      </small>
      {paid && (
        <label className="inline">
          <input
            type="checkbox"
            checked={p.allow_billing}
            onChange={(e) => set({ ...p, allow_billing: e.target.checked })}
          />
          允许使用当前供应商的额度或产生费用，每次{' '}
          {(template.samples || 1) *
            (b.releases.find((r) => r.version === p.version)?.profile.tasks.length || 0)}{' '}
          次试验。
        </label>
      )}
      <div className="between wrap">
        <label className="inline">
          <input
            type="checkbox"
            checked={p.enabled}
            onChange={(e) => set({ ...p, enabled: e.target.checked })}
          />
          启用每周执行
        </label>
        <div className="actions wrap">
          <Button
            disabled={busy || !valid}
            onClick={() => save(source(b.id) + '/regress', p, '回归已启动')}
          >
            立即运行一次
          </Button>
          <Button
            kind="primary"
            disabled={busy || (p.enabled && !valid)}
            onClick={() => save(source(b.id) + '/schedule', p, '计划已保存')}
          >
            保存计划
          </Button>
        </div>
      </div>
      {b.regressions.some((x) => x.version === p.version) && (
        <div className="bench-row stack">
          <b>当前选择版本的功能通过率 · 最近 12 次</b>
          {b.regressions
            .filter((x) => x.version === p.version)
            .slice(0, 12)
            .map((x) => {
              const r = runs.find((run) => run.id === x.job)
              return (
                r && (
                  <a className="runTrend" href={'#ability/' + r.id} key={x.job}>
                    <small>{date(x.time)}</small>
                    <div className="meter full">
                      <span
                        style={{
                          width: pc(r.rate ?? 0),
                          background: r.rate != null && r.rate >= x.threshold ? '#0ca183' : '#e89243',
                        }}
                      />
                    </div>
                    <b>{pc(r.rate)}</b>
                  </a>
                )
              )
            })}
        </div>
      )}
      {!!b.regressions.length && (
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>时间</th>
                <th>版本</th>
                <th>类型</th>
                <th>通过率</th>
                <th>告警</th>
              </tr>
            </thead>
            <tbody>
              {b.regressions.map((x) => {
                const run = runs.find((r) => r.id === x.job)
                return (
                  <tr className="linkrow" key={x.job} onClick={() => goto('runs/' + x.job)}>
                    <td>{date(x.time)}</td>
                    <td>{x.version}</td>
                    <td>{x.automatic ? '每周' : '手动'}</td>
                    <td>{pc(run?.rate ?? null)}</td>
                    <td>
                      {run?.status === 'done' ? (
                        run.rate != null && run.rate >= x.threshold ? (
                          <span className="positive">达标</span>
                        ) : (
                          <span className="negative">低于 {pc(x.threshold)}</span>
                        )
                      ) : (
                        labels[run?.status || ''] || '等待汇总'
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}

const blankSignal: Signal = {
  title: '',
  prompt: '',
  expected: '',
  actual: '',
  origin: '',
  category: '线上反馈',
  kind: 'bad',
  rule: 'exact',
  priority: 'medium',
  quality: 3,
  trace: {},
  environment: '',
  notes: '',
  reviewers: [],
  sample_ok: false,
  documents: {},
  relevant: [],
  top_k: 3,
}
function Annotate({
  row,
  close,
  save,
  error,
  busy,
}: {
  row?: Ticket
  close: () => void
  save: Save
  error: string
  busy: boolean
}) {
  const [s, set] = useState<Signal>(row?.item || blankSignal),
    [reviewers, setReviewers] = useState(s.reviewers.join('，') || '本机用户')
  const [trace, setTrace] = useState(
    typeof s.trace === 'string' ? s.trace : JSON.stringify(s.trace, null, 2),
  )
  const bind = (
    k: 'title' | 'prompt' | 'category' | 'origin' | 'actual' | 'expected' | 'environment' | 'notes',
  ) => ({
    value: s[k],
    onChange: (e: { target: { value: string } }) => set({ ...s, [k]: e.target.value }),
  })
  const submit = () => {
    let data = trace
    try {
      const parsed = JSON.parse(trace)
      if (parsed && typeof parsed === 'object') data = parsed
    } catch {
      /* plain text trace */
    }
    save(
      row ? 'feedback/' + row.id + '/edit' : 'feedback',
      { ...s, reviewers: arr(reviewers), trace: data },
      '已保存标注',
      close,
    )
  }
  return (
    <Modal title={row ? '补全任务与分派' : '录入线上反馈'} close={close} wide>
      <div className="modal-body stack">
        <div className="split">
          <label>
            反馈标题
            <input {...bind('title')} placeholder="例如 退款条件漏判" maxLength={80} />
          </label>
          <label>
            来源 / 会话 ID
            <input {...bind('origin')} placeholder="渠道、工单编号或追踪链接" />
          </label>
        </div>
        <div className="bench-three">
          <label>
            样本类型
            <Picker
              value={s.kind}
              set={(k) => set({ ...s, kind: k as Signal['kind'] })}
              options={{ good: 'Goodcase · 正例', bad: 'Badcase · 反例' }}
              label="样本类型"
            />
          </label>
          <label>
            优先级
            <Picker
              value={s.priority}
              set={(priority) => set({ ...s, priority })}
              options={priorityNames}
              label="优先级"
            />
          </label>
          <label>
            分类
            <input {...bind('category')} maxLength={24} />
          </label>
        </div>
        <label>
          原始输入 / 题面
          <textarea rows={3} {...bind('prompt')} />
        </label>
        <div className="split">
          <label>
            实际输出
            <textarea rows={4} {...bind('actual')} />
          </label>
          <label>
            用户期望 / 标准答案
            <textarea rows={4} {...bind('expected')} />
          </label>
        </div>
        <div className="split">
          <label>
            验收方式
            <Picker
              label="验收方式"
              value={s.rule}
              set={(rule) => set({ ...s, rule })}
              options={Object.fromEntries(
                Object.entries(rules).filter(([k]) => k !== 'native' || row?.native_id),
              )}
            />
          </label>
          <label>
            评审人（默认自己，可选多人）
            <input
              value={reviewers}
              onChange={(e) => setReviewers(e.target.value)}
              placeholder="分派后进入评审"
            />
          </label>
        </div>
        <label>
          环境说明 / 快照引用
          <textarea rows={2} {...bind('environment')} />
        </label>
        <label>
          根因、验收标准与标注
          <textarea rows={2} {...bind('notes')} />
        </label>
        <div className="between">
          <b>Trace / 原始对话</b>
          <label className="btn upload">
            <FileUp />
            读入文件
            <input
              type="file"
              accept=".json,.jsonl,.txt"
              onChange={async (e) => setTrace((await e.target.files?.[0]?.text()) || '')}
            />
          </label>
        </div>
        <textarea
          rows={3}
          value={trace}
          onChange={(e) => setTrace(e.target.value)}
          placeholder="可粘贴 ATIF、对话记录或线上日志，先清除敏感信息"
        />
        <div className="between wrap">
          <label className="inline">
            质量
            <Picker
              label="质量"
              value={String(s.quality)}
              set={(v) => set({ ...s, quality: +v })}
              options={list(['1', '2', '3', '4', '5'])}
            />
          </label>
          <label className="inline">
            <input
              type="checkbox"
              checked={s.sample_ok}
              onChange={(e) => set({ ...s, sample_ok: e.target.checked })}
            />
            已脱敏且允许导出用于后训练
          </label>
        </div>
        <small>
          重新保存将重置本轮评审。Trace
          仅用于分析及字段提取，工具指令不会自动执行。原生任务转题时沿用可信任务库中的脚本与题面。
        </small>
      </div>
      <Warning error={error} />
      <div className="foot end">
        <Button onClick={close}>取消</Button>
        <Button
          kind="primary"
          disabled={busy || !s.title.trim() || !s.prompt.trim() || !s.category.trim()}
          onClick={submit}
        >
          保存标注
        </Button>
      </div>
    </Modal>
  )
}

function FeedbackDetail({
  r,
  benches,
  save,
  busy,
  edit,
  start,
}: {
  r: Ticket
  benches: Bench[]
  save: Save
  busy: boolean
  edit: () => void
  start: Props['start']
}) {
  const [task, setTask] = useState(r.item.rule === 'native' ? r.native_id || '' : 'case-' + r.id)
  const [bench, setBench] = useState('')
  const s = r.item
  const steps = (s.trace as { steps?: { step_id: number; source: string; message: string }[] })?.steps
  return (
    <>
      <section className="card padded stack">
        <div className="between wrap">
          <div>
            <h2>{s.title}</h2>
            <small>
              {s.category} · {date(r.created)} · {s.origin || '本地录入'} · 重复 {r.duplicates} 次
            </small>
          </div>
          <Status s={r.status} />
        </div>
        <div className="actions wrap">
          {!r.task && (
            <Button onClick={edit}>
              <PencilLine />
              编辑与分派
            </Button>
          )}
          {s.rule !== 'native' && s.expected && (
            <Button
              disabled={busy}
              onClick={() =>
                save('feedback/' + r.id + '/reproduce', {}, '已启动原答案复验', ({ id }) =>
                  goto('runs/' + id),
                )
              }
            >
              沙箱复验原答案
            </Button>
          )}
          {r.reproduction && (
            <a className="btn" href={'#runs/' + r.reproduction}>
              复验记录
            </a>
          )}
          {r.job && (
            <>
              <a href={'#runs/' + r.job} className="btn">
                原运行
                <ArrowUpRight />
              </a>
              <a href={'#' + urlTrial(r)} className="btn">
                <History />
                沙箱回放
              </a>
            </>
          )}
          {r.task && (
            <Button onClick={() => start({ ids: [r.task] })}>
              <Play />
              评测 {r.task}
            </Button>
          )}
        </div>
        <a className="text-link" href={'#studio/trace?id=' + r.id}>
          从 Trace 重建并实际重跑 Agent <ArrowUpRight />
        </a>
        <b>用户输入</b>
        <pre>{s.prompt}</pre>
        <div className="split">
          <div>
            <b>实际输出</b>
            <pre>{s.actual || '未提交'}</pre>
          </div>
          <div>
            <b>标准答案 · {rules[s.rule as keyof typeof rules]}</b>
            <pre>{s.expected || '待补充或使用脚本验收'}</pre>
          </div>
        </div>
        {!!s.notes && <div className="note">{s.notes}</div>}
        <details>
          <summary>环境与资料</summary>
          <pre>{s.environment || '无环境记录'}</pre>
          {Object.keys(s.documents).length > 0 && (
            <pre>{JSON.stringify({ documents: s.documents, relevant: s.relevant }, null, 2)}</pre>
          )}
        </details>
        <details>
          <summary>Trace 分析{Array.isArray(steps) ? ' · ' + steps.length + ' 步' : ''}</summary>
          {r.diagnostics && (
            <div className="note">
              共 {r.diagnostics.turns} 条事件，{r.diagnostics.calls} 次工具调用。
              {r.diagnostics.failures.length
                ? '错误特征出现在第 ' + r.diagnostics.failures.join('、') + ' 步。'
                : '未发现非零退出或超时特征。'}
              重复调用同名工具 {r.diagnostics.repeats} 次。
            </div>
          )}
          {Array.isArray(steps) &&
            steps.map((step, i) => (
              <div className="trace" key={i}>
                <small>
                  {i + 1} · {String(step?.source || '事件')}
                </small>
                <pre>
                  {typeof step?.message === 'string' ? step.message : JSON.stringify(step, null, 2)}
                </pre>
              </div>
            ))}
          <pre>{typeof s.trace === 'string' ? s.trace : JSON.stringify(s.trace, null, 2)}</pre>
        </details>
        <Audit row={r} />
      </section>
      <section className="card padded stack">
        {r.status === 'draft' ? (
          <div className="note">在「编辑与分派」中补充用户预期和验收标准即可自审，无需组织账号。</div>
        ) : (
          <ReviewPanel
            row={r}
            users={s.reviewers}
            busy={busy}
            save={save}
            url={'feedback/' + r.id + '/review'}
          />
        )}
        {r.status === 'approved' && !r.task && (
          <>
            <h3>转为 Harbor 任务</h3>
            <div className="split">
              <label>
                任务编号
                <input
                  value={task}
                  onChange={(e) => setTask(e.target.value)}
                  disabled={s.rule === 'native'}
                />
              </label>
              <label>
                加入 Benchmark 草稿
                <Picker
                  label="加入 Benchmark"
                  value={bench}
                  set={setBench}
                  options={{
                    '': '仅入任务库',
                    ...Object.fromEntries(benches.map((b) => [b.id, b.profile.name])),
                  }}
                />
              </label>
            </div>
            {bench && <small>加入后将重置该 Benchmark 草稿的验收，历史版本保持不变。</small>}
            <Button
              kind="primary"
              disabled={busy || !task}
              onClick={() =>
                save(
                  'feedback/' + r.id + '/convert',
                  { task_id: task, benchmark: bench },
                  '已入库，可在任务库发起评测',
                )
              }
            >
              <Database />
              确认入库
            </Button>
          </>
        )}
        <small>
          数据质量 {s.quality} / 5 · {s.sample_ok ? '允许后训练筛选' : '未授权后训练'}
        </small>
      </section>
    </>
  )
}
function ImportFeedback({
  runs,
  save,
  close,
  error,
  busy,
  initial,
}: {
  runs: Run[]
  save: Save
  close: () => void
  error: string
  busy: boolean
  initial: URLSearchParams
}) {
  const eligible = runs.filter((r) => r.trials.length)
  const [job, setJob] = useState(initial.get('job') || eligible[0]?.id || '')
  const run = eligible.find((r) => r.id === job)
  const [trial, setTrial] = useState(initial.get('trial') || run?.trials[0]?.id || '')
  const [mode, setMode] = useState(run ? 'runs' : 'file'),
    [data, setData] = useState(''),
    [problem, setProblem] = useState('')
  const submit = () => {
    if (mode === 'runs') save('feedback/from-trial', { job, trial }, '已从试验提取反馈及 Trace', close)
    else {
      try {
        const text = data.trim()
        let records
        try {
          records = JSON.parse(text)
          if (!Array.isArray(records)) records = [records]
        } catch {
          records = text
            .split('\n')
            .filter(Boolean)
            .map((x) => JSON.parse(x))
        }
        setProblem('')
        save('feedback/import', records, '记录已导入，相同样本按内容去重', close)
      } catch (e) {
        setProblem(message(e))
      }
    }
  }
  return (
    <Modal title="导入反馈与轨迹" close={close}>
      <div className="modal-body stack">
        <div className="tabs">
          <button className={mode === 'runs' ? 'chosen' : ''} onClick={() => setMode('runs')}>
            本地试验
          </button>
          <button className={mode === 'file' ? 'chosen' : ''} onClick={() => setMode('file')}>
            JSON / JSONL
          </button>
        </div>
        {mode === 'runs' ? (
          eligible.length ? (
            <>
              <label>
                运行记录
                <Picker
                  label="运行记录"
                  value={job}
                  set={(key) => {
                    setJob(key)
                    setTrial(eligible.find((r) => r.id === key)?.trials[0].id || '')
                  }}
                  options={Object.fromEntries(
                    eligible.map((r) => [r.id, r.name + ' · ' + r.id.slice(0, 6)]),
                  )}
                />
              </label>
              <label>
                试验
                <Picker
                  label="试验"
                  value={trial}
                  set={setTrial}
                  options={Object.fromEntries(
                    (run?.trials || []).map((t) => [
                      t.id,
                      labels[t.status] +
                        ' · ' +
                        (run?.cases.find((c) => c.id === t.task)?.title || t.task) +
                        ' · ' +
                        t.id.slice(-6),
                    ]),
                  )}
                />
              </label>
              <small>通过的试验进入正例池。未通过或异常的试验进入反例池，需人工核验期望输出。</small>
            </>
          ) : (
            <Empty>暂无本地试验</Empty>
          )
        ) : (
          <>
            <small>
              可直接导入运行详情导出的失败集，或每行提供 title、prompt、expected、actual、trace、kind
              等字段。每批最多 100 条。
            </small>
            <label className="btn upload">
              <FileUp />
              读取文件
              <input
                type="file"
                accept=".json,.jsonl"
                onChange={async (e) => setData((await e.target.files?.[0]?.text()) || '')}
              />
            </label>
            <textarea
              rows={9}
              value={data}
              onChange={(e) => setData(e.target.value)}
              placeholder='{"title":"服务反馈","prompt":"2+3","actual":"3","expected":"5","trace":[]}'
            />
          </>
        )}
        <Warning error={problem || error} />
      </div>
      <div className="foot end">
        <Button onClick={close}>取消</Button>
        <Button
          kind="primary"
          disabled={busy || (mode === 'runs' ? !trial : !data.trim())}
          onClick={submit}
        >
          确认导入
        </Button>
      </div>
    </Modal>
  )
}
function DatasetExport({ records, close }: { records: Ticket[]; close: () => void }) {
  const [format, setFormat] = useState('sft'),
    [quality, setQuality] = useState('4'),
    [category, setCategory] = useState(''),
    [error, setError] = useState('')
  async function download() {
    try {
      const r = await fetch(
        '/api/feedback/export/' + format + '?' + new URLSearchParams({ minimum: quality, category }),
      )
      if (!r.ok) throw Error((await r.json()).detail || '导出失败')
      const link = document.createElement('a')
      link.href = URL.createObjectURL(await r.blob())
      link.download = 'theseus-' + format + '.jsonl'
      link.click()
      setTimeout(() => URL.revokeObjectURL(link.href), 10000)
      close()
    } catch (e) {
      setError(message(e))
    }
  }
  return (
    <Modal title="后训练数据筛选" close={close}>
      <div className="modal-body stack">
        <label>
          导出格式
          <Picker
            label="导出格式"
            value={format}
            set={setFormat}
            options={{
              sft: 'SFT · 指令与标准答案',
              dpo: 'DPO · 标准答案与错误回答',
              tasks: '任务库 JSONL',
            }}
          />
        </label>
        <div className="split">
          <label>
            质量下限
            <Picker
              label="最低质量"
              value={quality}
              set={setQuality}
              options={list(['1', '2', '3', '4', '5'])}
            />
          </label>
          <label>
            分类
            <Picker
              label="分类"
              value={category}
              set={setCategory}
              options={{ '': '全部', ...list(records.map((r) => r.item.category)) }}
            />
          </label>
        </div>
        <p>
          仅输出已获授权、评审通过且有标准答案的文本样本。同题保留质量最高的一条。DPO
          要求反例有实际错误答案。
        </p>
        <small>自动过滤常见凭据格式。请在导出前人工核对脱敏和授权范围。</small>
        <Warning error={error} />
      </div>
      <div className="foot end">
        <Button onClick={close}>取消</Button>
        <Button kind="primary" onClick={download}>
          <Download />
          导出 JSONL
        </Button>
      </div>
    </Modal>
  )
}
export function BenchPage({ tasks, runs, start, refresh, tab }: Props) {
  const initial = new URLSearchParams(location.hash.split('?')[1] || '')
  const feedback = tab.startsWith('feedback')
  const [bench, setBench] = useState<Bench[]>([]),
    [tickets, setTickets] = useState<Ticket[]>([])
  const [focus, setFocus] = useState(''),
    [query, setQuery] = useState(''),
    [filter, setFilter] = useState('all'),
    [modal, setModal] = useState('')
  const [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [busy, setBusy] = useState(false)
  const [ready, setReady] = useState(false)
  async function load() {
    try {
      const [lists, signals] = await Promise.all([api<Bench[]>('bench'), api<Ticket[]>('feedback')])
      setBench(lists)
      setTickets(signals)
      setReady(true)
    } catch (e) {
      setError(message(e))
    }
  }
  useEffect(() => {
    setFocus(initial.get('id') || '')
    setFilter('all')
    setQuery('')
    setError('')
    setNotice('')
    setModal(feedback && initial.has('job') ? 'import' : '')
    load()
    const interval = setInterval(load, 30000)
    return () => clearInterval(interval)
  }, [tab])
  const show = (s: string) => {
    setError('')
    setNotice('')
    setModal(s)
  }
  const close = () => {
    setModal('')
    setError('')
    if (initial.has('job')) history.replaceState(null, '', '#feedback')
  }
  const save: Save = async (url, data, success, done) => {
    if (busy) return
    setError('')
    setNotice('')
    setBusy(true)
    try {
      const r = await api<{ id: string }>(url, data)
      if (url === 'bench' || url === 'feedback' || url === 'feedback/from-trial') {
        setFocus(r.id)
        setQuery('')
        setFilter('all')
      }
      if (url === 'feedback/import') {
        setFocus('')
        setQuery('')
        setFilter('all')
      }
      done?.(r)
      await load()
      refresh()
      setNotice(success || '已更新')
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }
  const filtered = tickets.filter(
    (t) =>
      (filter === 'all' ||
        t.item.kind === filter ||
        t.status === filter ||
        t.item.priority === filter ||
        t.item.reviewers.includes(filter)) &&
      [t.item.prompt, t.item.title, t.item.origin, t.item.notes, t.item.category]
        .join(' ')
        .toLowerCase()
        .includes(query.toLowerCase()),
  )
  const groups = bench.filter((b) =>
    [b.profile.name, b.profile.owner, b.profile.request, b.id, ...b.profile.tasks]
      .join(' ')
      .toLowerCase()
      .includes(query.toLowerCase()),
  )
  const b = groups.find((b) => b.id === focus) || groups[0]
  const t = filtered.find((t) => t.id === focus) || filtered[0]
  const ids = feedback ? filtered.length : groups.length
  async function launch(r: Release, multi = false) {
    try {
      const base = await api<Run>('runs/' + r.job)
      start({
        base: { ...base, name: r.profile.name + ' · ' + r.version, model: '' },
        ids: r.profile.tasks,
        multi,
        provider: 'oracle',
      })
    } catch (e) {
      setError(message(e))
    }
  }
  const busyUI = { save, busy }
  const formUI = { ...busyUI, error, close }
  return (
    <>
      <PageTitle
        title={feedback ? '反馈与验收' : 'Benchmark 中心'}
        sub={
          feedback
            ? '汇集线上反馈与本地试验，完成标注、专家评审和数据筛选。'
            : '维护独立题集，用验收过的快照发布版本并安排回归。'
        }
      >
        <Button
          title="刷新"
          onClick={() => {
            load()
            refresh()
          }}
        >
          <RefreshCw />
        </Button>
        {feedback ? (
          <>
            <Button onClick={() => show('export')}>
              <Filter />
              训练筛选
            </Button>
            <Button onClick={() => show('import')}>
              <FileUp />
              导入反馈
            </Button>
          </>
        ) : null}
        <Button kind="primary" onClick={() => show('new')}>
          <Plus />
          {feedback ? '新建反馈' : '新建 Benchmark'}
        </Button>
      </PageTitle>
      {!modal && <Warning error={error} />}
      {notice && (
        <div className="note between">
          {notice}
          <button onClick={() => setNotice('')} className="text-link">
            关闭
          </button>
        </div>
      )}
      <div className="bench-layout">
        <section className="card bench-nav">
          <div className="card-head wrap">
            <h2>
              {feedback ? '反馈池' : '题集'} · {ids}
            </h2>
            <Find
              value={query}
              set={setQuery}
              hint={feedback ? '搜索反馈或来源' : '搜索题集或任务编号'}
            />
            {feedback && (
              <Picker
                label="筛选"
                value={filter}
                set={setFilter}
                options={{
                  all: '全部反馈',
                  high: '高优先级',
                  good: '正例',
                  bad: '反例',
                  draft: '待分派',
                  pending: '待评审',
                  conflict: '待仲裁',
                  returned: '已退回',
                  approved: '已通过',
                  ...Object.fromEntries(
                    tickets.flatMap((t) => t.item.reviewers.map((u) => [u, '评审人 · ' + u])),
                  ),
                }}
              />
            )}
          </div>
          {!ids && <Empty>{ready ? '暂无匹配记录' : '加载中…'}</Empty>}
          <div className="bench-list">
            {feedback
              ? filtered.map((r) => (
                  <button
                    className={'bench-select ' + (t === r ? 'selected' : '')}
                    onClick={() => {
                      setFocus(r.id)
                      setNotice('')
                      setError('')
                    }}
                    key={r.id}
                  >
                    <b>{r.item.title}</b>
                    <small>
                      {r.item.kind === 'good' ? '正例' : '反例'} · {priorityNames[r.item.priority]}优先级
                      · {r.task ? '已转题' : stateNames[r.status]}
                    </small>
                  </button>
                ))
              : groups.map((r) => (
                  <button
                    key={r.id}
                    className={'bench-select ' + (b === r ? 'selected' : '')}
                    onClick={() => {
                      setFocus(r.id)
                      setNotice('')
                      setError('')
                    }}
                  >
                    <b>{r.profile.name}</b>
                    <small>
                      {r.profile.tasks.length} 题 · {r.active || '未发布'} · {stateNames[r.status]}
                    </small>
                  </button>
                ))}
          </div>
        </section>
        <div className="stack">
          {!ids && ready ? (
            <section className="card padded stack">
              <div className="with-icon">
                <div className="engine-icon">{feedback ? <ClipboardCheck /> : <Layers />}</div>
                <h2>
                  {query || filter !== 'all'
                    ? '调整筛选条件'
                    : feedback
                      ? '从一条试验开始'
                      : '建立第一份可复测的题集'}
                </h2>
              </div>
              <p>
                {feedback
                  ? '导入通过或未通过的试验，从轨迹补全用户期望，再分派评审。支持直接读取失败集 JSONL。'
                  : '选择任务并分派评审。题目可同时加入多个题集。通过验收后可发布至独立的本机 Git 仓库。'}
              </p>
              <div className="actions wrap">
                {query || filter !== 'all' ? (
                  <Button
                    onClick={() => {
                      setQuery('')
                      setFilter('all')
                    }}
                  >
                    清除筛选
                  </Button>
                ) : feedback ? (
                  <Button onClick={() => show('import')}>
                    <FileUp />
                    导入本地试验
                  </Button>
                ) : (
                  <Button onClick={() => show('seed')}>
                    <Database />
                    使用内置任务建集
                  </Button>
                )}
              </div>
            </section>
          ) : feedback ? (
            t && (
              <FeedbackDetail
                key={t.id}
                r={t}
                benches={bench}
                edit={() => show('edit')}
                start={start}
                {...busyUI}
              />
            )
          ) : (
            b && (
              <>
                <section className="card padded stack">
                  <div className="between wrap">
                    <div>
                      <h2>{b.profile.name}</h2>
                      <small>
                        #{b.id} · 负责人 {b.profile.owner} · {date(b.modified)}
                      </small>
                    </div>
                    <div className="actions wrap">
                      <Button onClick={() => show('edit')}>
                        <PencilLine />
                        编辑草稿
                      </Button>
                      <Button onClick={() => start({ ids: b.profile.tasks, multi: true })}>
                        横评草稿
                      </Button>
                      <Button onClick={() => start({ ids: b.profile.tasks })}>
                        <Play />
                        评测草稿
                      </Button>
                    </div>
                  </div>
                  <div className="bench-summary">
                    <div>
                      <small>当前发布版本</small>
                      <b>{b.active || '未发布'}</b>
                    </div>
                    <div>
                      <small>草稿题目</small>
                      <b>{b.profile.tasks.length}</b>
                    </div>
                    <div>
                      <small>历史版本</small>
                      <b>{b.releases.length}</b>
                    </div>
                    <div>
                      <small>回归记录</small>
                      <b>{b.regressions.length}</b>
                    </div>
                  </div>
                  <details>
                    <summary>Profile · 接入需求与题目</summary>
                    <div className="stack">
                      <small>
                        数据来源　{b.profile.source || '本地'}　{b.profile.revision || ''}
                        <br />
                        评审人　{b.profile.reviewers.join('、')}
                      </small>
                      <p>接入需求　{b.profile.request || '尚未填写'}</p>
                      <p>验收标准　{b.profile.criteria || '以任务判分器为准'}</p>
                      <div className="bench-members">
                        {b.profile.tasks.map((k) => (
                          <span key={k} title={k}>
                            {tasks.find((t) => t.id === k)?.title || k}
                          </span>
                        ))}
                      </div>
                    </div>
                  </details>
                </section>
                <Gate key={b.id} b={b} runs={runs} launch={launch} {...busyUI} />
                {!!b.active && <Regression key={b.id + b.active} b={b} runs={runs} {...busyUI} />}
              </>
            )
          )}
        </div>
      </div>
      {['new', 'edit', 'seed'].includes(modal) &&
        (feedback ? (
          <Annotate row={modal === 'edit' ? t : undefined} {...formUI} />
        ) : (
          <Editor
            tasks={tasks}
            item={modal === 'edit' ? b : undefined}
            initial={
              modal === 'seed'
                ? {
                    name: '本地示例回归',
                    owner: '本机负责人',
                    tasks: tasks
                      .filter((t) => t.source === 'builtin')
                      .slice(0, 100)
                      .map((t) => t.id),
                  }
                : undefined
            }
            {...formUI}
          />
        ))}
      {modal === 'import' && <ImportFeedback runs={runs} initial={initial} {...formUI} />}
      {modal === 'export' && <DatasetExport records={tickets} close={close} />}
    </>
  )
}
