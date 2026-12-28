import { ProcessChart, ModeLabel } from './charts'
import { useEffect, useState } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  ChevronRight,
  Download,
  RotateCcw,
  Square,
  GitCompareArrows,
  FileWarning,
  Check,
  Terminal,
  BookOpen,
  ArrowDownRight,
  ArrowUpRight,
  Copy,
} from 'lucide-react'
import {
  Run,
  Trial,
  Detail,
  Review,
  Start,
  active,
  api,
  date,
  dur,
  goto,
  labels,
  message,
  num,
  pc,
  providers,
  usage,
} from './types'
import {
  Agent,
  Badge,
  Button,
  Empty,
  External,
  Find,
  Modal,
  New,
  PageTitle,
  Picker,
  RunsTable,
  Warning,
} from './ui'

export function History({ runs, start }: { runs: Run[]; start: () => void }) {
  const [status, setStatus] = useState('all'),
    [mode, setMode] = useState('all'),
    [query, setQuery] = useState(''),
    [agent, setAgent] = useState('all')
  const data = runs.filter(
    (r) =>
      (status === 'all' || r.status === status) &&
      (mode === 'all' || (r.mode || 'agent') === mode) &&
      (agent === 'all' || r.provider === agent) &&
      (r.name + r.id + r.model).toLowerCase().includes(query.toLowerCase()),
  )
  return (
    <>
      <PageTitle title="运行记录" sub={'共 ' + runs.length + ' 次评测'}>
        <New onClick={start} />
      </PageTitle>
      <section className="card">
        <div className="card-head wrap">
          <Find hint="搜索评测名、模型或编号" value={query} set={setQuery} />
          <div className="actions wrap">
            <Picker
              label="模式"
              value={mode}
              set={setMode}
              options={{
                all: '全部模式',
                agent: 'Agent 评测',
                direct: '基座直测',
                fixed: '固定 Agent 换模型',
              }}
            />
            <Picker
              label="状态"
              value={status}
              set={setStatus}
              options={{ all: '全部状态', ...Object.fromEntries(Object.entries(labels).slice(0, 7)) }}
            />
            <Picker
              label="Agent"
              value={agent}
              set={setAgent}
              options={{ all: '全部 Agent', ...providers }}
            />
          </div>
        </div>
        <RunsTable data={data} />
      </section>
    </>
  )
}

const reviewLabels = ['答案错误', '格式错误', '环境问题', '题目问题', '评分问题', '其他']
type Inspect = { run: Run; trial: Trial }
export function TrialModal({
  item,
  close,
  refresh,
  retest,
}: {
  item: Inspect
  close: () => void
  refresh: () => void
  retest: (ids: string[]) => void
}) {
  const { run: r, trial: t } = item
  const [d, setD] = useState<Detail>(),
    [error, setError] = useState('')
  const [review, setReview] = useState<Review>(
    r.reviews[t.id] || {
      label: t.status === 'pass' ? '正例' : t.status === 'error' ? '环境问题' : '答案错误',
      note: '',
      resolved: false,
    },
  )
  const task = r.cases.find((c) => c.id === t.task) || {
    id: t.task,
    title: t.task,
    category: '',
    prompt: '',
    expected: '',
    rule: 'native' as const,
  }
  const path = 'runs/' + encodeURIComponent(r.id) + '/trials/' + encodeURIComponent(t.id)
  useEffect(() => {
    api<Detail>(path)
      .then(setD)
      .catch((e) => setError(message(e)))
  }, [path])
  const phases: Record<string, string> = {
    environment_setup: '沙箱启动',
    agent_setup: 'Agent 初始化',
    agent_execution: '执行',
    verifier: '判分',
  }
  async function save() {
    try {
      await api(path + '/review', review)
      refresh()
      close()
    } catch (e) {
      setError(message(e))
    }
  }
  return (
    <Modal title={task.title} close={close} wide>
      <div className="modal-body stack">
        <div className="wrap actions">
          <Badge status={t.status} />
          <Agent name={r.provider} />
          <span>奖励 {num(t.score)}</span>
          <span>总耗时 {dur(t.seconds)}</span>
          <small>
            #{r.id.slice(0, 6)} · {t.id}
          </small>
        </div>
        {r.mode === 'direct' ? (
          <div className="note">
            仅提交原始题面。模型请求 {dur(t.phases.agent_execution)}，本地判分 {dur(t.phases.verifier)}。
            {d?.observation?.meta.finish === 'length' ? '生成到达输出上限。' : ''}
          </div>
        ) : (
          <div className="phase">
            {Object.entries(phases).map(([key, title]) => (
              <div key={key}>
                {title}
                <b>{dur(t.phases[key])}</b>
              </div>
            ))}
          </div>
        )}
        <Warning error={error || t.error} />
        {(t.error.includes('用量') || t.error.includes('额度')) && (
          <External url={usage}>管理用量</External>
        )}
        <b className="with-icon">
          <BookOpen />
          题面
        </b>
        <pre>{task.prompt}</pre>
        {d?.check && (
          <div className="split">
            <div>
              <b>实际输出</b>
              <pre className={t.status === 'fail' ? 'wrong' : ''}>
                {d.check.actual ?? '（没有提交文件）'}
              </pre>
            </div>
            <div>
              <b>标准答案</b>
              <pre>{d.check.expected}</pre>
            </div>
          </div>
        )}
        {d?.observation && (
          <details open={!!task.documents && Object.keys(task.documents).length > 0}>
            <summary>
              单次观测 · {d.observation.meta.source}　{d.observation.meta.model}
            </summary>
            <div className="phase">
              {[
                ['latency', '总延迟 ms'],
                ['ttft', '首 token ms'],
                ['tps', 'token/s'],
                ['tokens', 'token 总数'],
                ['length', '字符'],
                ['refs', '引用数'],
                ['recall', '资料召回 %'],
                ['citation_recall', '引用召回 %'],
              ].map(([key, name]) => (
                <div key={key}>
                  {name}
                  <b>{num(d.observation!.values[key])}</b>
                </div>
              ))}
            </div>
            {task.documents && Object.keys(task.documents).length > 0 && (
              <pre>
                {'参考编号 ' +
                  task.relevant?.join(', ') +
                  '\n检索返回 ' +
                  (d.observation.meta.retrieved?.join(', ') || '—') +
                  '\n回答引用 ' +
                  (d.observation.meta.citations?.join(', ') || '—') +
                  '\n' +
                  JSON.stringify(task.documents, null, 2)}
              </pre>
            )}
          </details>
        )}
        {t.input != null && (
          <div className="note">
            输入 {t.input.toLocaleString()} tokens（含缓存 {t.cache?.toLocaleString() || 0}） · 输出{' '}
            {t.output?.toLocaleString()} tokens
          </div>
        )}
        {d?.trace && (
          <details open={task.rule === 'native'}>
            <summary>执行轨迹 · ATIF（{d.trace.steps.length} 步）</summary>
            {d.trace.steps.map((s) => {
              const renderVal = (v: unknown): string =>
                typeof v === 'string'
                  ? v
                  : Array.isArray(v)
                    ? v
                        .map((p) =>
                          typeof p === 'object' && p && 'text' in p
                            ? String((p as { text?: unknown }).text ?? '')
                            : JSON.stringify(p),
                        )
                        .join('\n')
                    : v == null
                      ? ''
                      : JSON.stringify(v, null, 2)
              const cmd = s.tool_calls?.[0]?.arguments?.command
              return (
                <div className="trace" key={s.step_id}>
                  <small>
                    {s.step_id} / {s.source}
                  </small>
                  <pre>{renderVal(cmd || s.message)}</pre>
                  {(s.observation?.results || []).map((o, i) => (
                    <pre className="dark" key={i}>
                      {renderVal(o?.content)}
                    </pre>
                  ))}
                </div>
              )
            })}
          </details>
        )}
        {d && (
          <details>
            <summary>判分输出与日志</summary>
            <pre className="dark">
              {d.verifier}
              {'\n'}
              {JSON.stringify(d.rewards)}
              {'\n'}
              {d.log}
            </pre>
            <small>任务校验值 {d.checksum}</small>
          </details>
        )}
        <label>
          事实核验 · 用于统计人工核定幻觉率
          <Picker
            label="事实核验"
            value={review.grounding || 'unknown'}
            set={(grounding) => setReview({ ...review, grounding })}
            options={{
              unknown: '未核验或不适用',
              supported: '有可核对的依据',
              unsupported: '含无依据陈述',
            }}
          />
        </label>
        {t.status === 'pass' && (
          <textarea
            rows={2}
            placeholder="记录证据与来源"
            value={review.note}
            onChange={(e) => setReview({ ...review, note: e.target.value })}
          />
        )}
        {t.status !== 'pass' && (
          <>
            <h3>失败标注</h3>
            <div className="between">
              <Picker
                value={review.label}
                set={(label) => setReview({ ...review, label })}
                label="原因"
                options={Object.fromEntries(reviewLabels.map((i) => [i, i]))}
              />
              <label className="inline">
                <input
                  type="checkbox"
                  checked={review.resolved}
                  onChange={(e) => setReview({ ...review, resolved: e.target.checked })}
                />
                已处理
              </label>
            </div>
            <textarea
              placeholder="记录根因和修复思路，下次回归时查阅"
              value={review.note}
              maxLength={3000}
              onChange={(e) => setReview({ ...review, note: e.target.value })}
            />
          </>
        )}
      </div>
      <div className="foot end wrap">
        <a className="btn" href={'#feedback?job=' + r.id + '&trial=' + t.id} onClick={close}>
          转入验收
        </a>
        {r.mode !== 'direct' && (
          <a className="btn" href={'#lab/replay?job=' + r.id + '&trial=' + t.id} onClick={close}>
            沙箱回放
          </a>
        )}
        <Button onClick={() => retest([t.task])}>
          <RotateCcw />
          单题复测
        </Button>
        <Button kind="primary" onClick={save}>
          <Check />
          保存标注
        </Button>
      </div>
    </Modal>
  )
}

export function RunPage({
  id,
  start,
  refresh,
}: {
  id: string
  start: (p: Start) => void
  refresh: () => void
}) {
  const [r, setR] = useState<Run>(),
    [error, setError] = useState(''),
    [trial, setTrial] = useState<Trial>()
  const [status, setStatus] = useState('all'),
    [stamp, reload] = useState(0),
    [copied, setCopied] = useState(false)
  useEffect(() => {
    let done = false,
      timer: number
    const update = () =>
      api<Run>('runs/' + id)
        .then((data) => {
          if (done) return
          setR(data)
          setError('')
          if (active(data)) timer = window.setTimeout(update, 1500)
          else refresh()
        })
        .catch((e) => {
          if (!done) setError(message(e))
        })
    update()
    return () => {
      done = true
      clearTimeout(timer)
    }
  }, [id, stamp])
  if (!r) return <Empty>{error || '正在读取运行记录…'}</Empty>
  const route = r.mode === 'direct' ? 'models' : r.mode === 'fixed' ? 'fixed' : 'ability'
  const live = active(r),
    bad = [...new Set(r.trials.filter((t) => t.status !== 'pass').map((t) => t.task))]
  const filtered = r.trials.filter((t) => status === 'all' || t.status === status)
  const stop = async () => {
    try {
      await api('runs/' + id + '/stop', {})
      reload(stamp + 1)
    } catch (e) {
      setError(message(e))
    }
  }
  const again = (ids?: string[]) => {
    setTrial(undefined)
    start({ base: r, ids })
  }
  return (
    <>
      <a href="#runs" className="back">
        <ArrowLeft />
        运行记录
      </a>
      <PageTitle title={r.name} sub={'#' + r.id + '  ·  ' + date(r.created)}>
        {live ? (
          <Button kind="danger" onClick={stop} disabled={r.status === 'stopping'}>
            <Square />
            停止评测
          </Button>
        ) : (
          <>
            <Button onClick={() => goto('studio/judge?job=' + r.id)}>组合复评</Button>
            <Button onClick={() => goto(route + '/' + r.id)}>能力指标</Button>
            <Button onClick={() => goto('compare/' + r.id)}>
              <GitCompareArrows />
              对比
            </Button>
            {!!bad.length && (
              <Button onClick={() => again(bad)}>
                <FileWarning />
                仅复测失败题
              </Button>
            )}
            <Button kind="primary" onClick={() => again()}>
              <RotateCcw />
              重新评测
            </Button>
          </>
        )}
      </PageTitle>
      <Warning error={error || r.message || ''} />
      <ProcessChart runs={[r]} refresh={refresh} />
      <section className="card padded stack">
        <div className="actions wrap">
          <Badge status={r.status} />
          <ModeLabel run={r} />
          <Agent name={r.provider} />
          {r.provider === 'ollama' && r.inference && (
            <small>
              上下文 {r.inference.num_ctx} · 最大输出 {r.inference.num_predict} · 温度{' '}
              {r.inference.temperature} · 种子 {r.inference.seed}
            </small>
          )}
          {r.runtime_info && (
            <small>
              {r.runtime_info.name} · {r.runtime_info.backend}
            </small>
          )}
          {r.group && (
            <a
              href={'#' + (route === 'ability' ? 'matrix' : route) + '/' + r.group}
              className="text-link"
            >
              同组横评
            </a>
          )}
          {r.model && <span>{r.model}</span>}
          <small>
            {r.tasks.length} 题 × {r.samples} 次 · 并发 {r.parallel}
          </small>
          {r.source && (
            <a className="text-link" href={'#runs/' + r.source}>
              源运行 #{r.source.slice(0, 6)}
            </a>
          )}
        </div>
        <div className="info-grid">
          {[
            ['试验进度', r.count + ' / ' + r.total],
            ['通过率', pc(r.rate)],
            ['平均奖励', num(r.mean)],
            ['总耗时', dur(r.seconds)],
            ['Tokens', r.tokens?.toLocaleString() || '—'],
          ].map(([k, v]) => (
            <div key={k}>
              <small>{k}</small>
              <strong>{v}</strong>
            </div>
          ))}
        </div>
        <div className="meter full">
          <span style={{ width: pc(r.count / r.total) }} />
        </div>
        <div className="between wrap">
          <small>
            通过 {r.counts.pass} · 未通过 {r.counts.fail} · 异常 {r.counts.error}
          </small>
          <div className="actions">
            <a
              className="text-link"
              download
              href={'/api/runs/' + id + '/dataset.zip'}
              title="含标准答案和判分脚本，请勿当作盲测题面分享"
            >
              <Download />
              Harbor 任务包
            </a>
            {['csv', 'json', ...(bad.length ? ['jsonl'] : [])].map((k) => (
              <a className="text-link" download href={'/api/runs/' + id + '/export/' + k} key={k}>
                <Download />
                {k === 'jsonl' ? '失败集 JSONL' : k.toUpperCase()}
              </a>
            ))}
          </div>
        </div>
      </section>
      <section className="card">
        <div className="card-head">
          <h2>试验明细</h2>
          <Picker
            value={status}
            set={setStatus}
            label="结果"
            options={{ all: '全部结果', pass: '通过', fail: '未通过', error: '异常' }}
          />
        </div>
        {!!filtered.length ? (
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>任务</th>
                  <th>状态</th>
                  <th>奖励</th>
                  <th>耗时</th>
                  <th>输入 / 输出 tokens</th>
                  <th>任务快照</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {filtered.map((t) => {
                  const task = r.cases.find((c) => c.id === t.task)
                  return (
                    <tr className="linkrow" key={t.id} onClick={() => setTrial(t)}>
                      <td>
                        <button className="rowname">{task?.title || t.task}</button>
                        <small className="mono block">{t.id}</small>
                      </td>
                      <td>
                        <Badge status={t.status} />
                      </td>
                      <td>{num(t.score)}</td>
                      <td>{dur(t.seconds)}</td>
                      <td>
                        {t.input == null
                          ? '—'
                          : t.input.toLocaleString() + ' / ' + t.output?.toLocaleString()}
                      </td>
                      <td className="mono">{task?.version?.slice(0, 8)}</td>
                      <td>
                        <ChevronRight />
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty>{live ? '正在准备环境或等待首个试验完成，页面会自动刷新。' : '暂无试验结果'}</Empty>
        )}
      </section>
      <section className="card padded">
        <details open={r.status === 'error'}>
          <summary>
            <Terminal />
            运行日志与环境
          </summary>
          <p>
            {r.mode === 'direct'
              ? (r.raw ? 'Raw 纯文本补全' : '原始题面直连') +
                ' · ' +
                (r.model_digest?.slice(0, 18) || r.model)
              : 'Harbor ' +
                (r.harbor || '') +
                ' · ' +
                (r.runtime_info?.backend || 'Docker') +
                ' · ' +
                (r.image?.slice(0, 20) || '')}
          </p>
          <div className="between">
            <small>{r.path}</small>
            <Button onClick={() => navigator.clipboard.writeText(r.path).then(() => setCopied(true))}>
              {copied ? <Check /> : <Copy />}复制路径
            </Button>
          </div>
          <pre className="dark">
            {r.log.trim() ||
              (r.mode === 'direct' ? '原始模型请求记录可在试验明细中查看。' : '等待 Harbor 返回输出…')}
          </pre>
        </details>
      </section>
      {trial && (
        <TrialModal
          item={{ run: r, trial }}
          close={() => setTrial(undefined)}
          refresh={() => reload(stamp + 1)}
          retest={again}
        />
      )}
    </>
  )
}

export function Failures({
  runs,
  start,
  refresh,
}: {
  runs: Run[]
  start: (p: Start) => void
  refresh: () => void
}) {
  const [item, setItem] = useState<Inspect>(),
    [state, setState] = useState('todo'),
    [q, setQ] = useState(''),
    [error, setError] = useState('')
  const records = runs.flatMap((run) =>
    run.trials
      .filter((t) => t.status !== 'pass')
      .map((trial) => ({
        run,
        trial,
        review: run.reviews[trial.id],
        task: run.cases.find((t) => t.id === trial.task),
      })),
  )
  const data = records.filter(
    (x) =>
      (state === 'all' || (state === 'done') === !!x.review?.resolved) &&
      [x.task?.title, x.run.name, x.review?.note, x.trial.task, x.review?.label]
        .join(' ')
        .toLowerCase()
        .includes(q.toLowerCase()),
  )
  async function inspect(r: Run, trial: Trial) {
    try {
      setItem({ trial, run: await api<Run>('runs/' + r.id) })
    } catch (e) {
      setError(message(e))
    }
  }
  return (
    <>
      <PageTitle title="失败回流" sub="定位未通过或异常的试验，标注原因并按原快照复测。" />
      <Warning error={error} />
      <section className="card">
        <div className="card-head wrap">
          <Find hint="搜索任务、评测或备注" value={q} set={setQ} />
          <Picker
            value={state}
            set={setState}
            options={{ todo: '待处理', done: '已处理', all: '全部记录' }}
            label="处理状态"
          />
        </div>
        {data.length ? (
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>任务</th>
                  <th>评测名称</th>
                  <th>结果</th>
                  <th>原因</th>
                  <th>状态</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {data.map(({ task, trial: t, run: r, review }) => (
                  <tr key={r.id + t.id} className="linkrow" onClick={() => inspect(r, t)}>
                    <td>
                      <button className="rowname">{task?.title || t.task}</button>
                    </td>
                    <td>{r.name}</td>
                    <td>
                      <Badge status={t.status} />
                    </td>
                    <td>{review?.label || '待标注'}</td>
                    <td>{review?.resolved ? '已处理' : '待处理'}</td>
                    <td>
                      <ChevronRight />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty>没有符合条件的失败试验</Empty>
        )}
      </section>
      {item && (
        <TrialModal
          item={item}
          close={() => setItem(undefined)}
          refresh={refresh}
          retest={(ids) => {
            setItem(undefined)
            start({ ids, base: item.run })
          }}
        />
      )}
    </>
  )
}

function rollup(r: Run, id: string) {
  const ts = r.trials.filter((t) => t.task === id && t.score != null)
  return ts.length ? ts.reduce((s, t) => s + t.score!, 0) / ts.length : null
}
export function Compare({ runs, id }: { runs: Run[]; id?: string }) {
  const done = runs.filter((r) => !active(r))
  const [bId, setB] = useState(id || ''),
    [aId, setA] = useState('')
  const b = done.find((r) => r.id === bId) || done[0]
  const candidates = done.filter((r) => r !== b)
  const a = candidates.find((r) => r.id === aId) || candidates.sort((x, y) => overlap(y) - overlap(x))[0]
  function overlap(r: Run) {
    return r.cases.filter((t) => b?.cases.some((c) => c.version === t.version && c.id === t.id)).length
  }
  if (!a || !b)
    return (
      <>
        <PageTitle title="对比分析" />
        <Empty>至少需要两次有结果的评测</Empty>
      </>
    )
  const rows = [...new Set([...a.tasks, ...b.tasks])].map((k) => {
    const left = a.cases.find((t) => t.id === k),
      right = b.cases.find((t) => t.id === k)
    const l = rollup(a, k),
      r = rollup(b, k)
    return {
      key: k,
      name: left?.title || right?.title,
      l,
      r,
      delta: left?.version === right?.version && l != null && r != null ? r - l : null,
    }
  })
  const same = rows.filter((x) => x.delta != null)
  const avg = (key: 'l' | 'r') =>
    same.length ? same.reduce((s, t) => s + t[key]!, 0) / same.length : null
  return (
    <>
      <PageTitle
        title="对比分析"
        sub="只对比任务编号与快照均相同的有效结果，重复试验先按题取平均奖励。"
      />
      <div className="compare">
        {[a, b].map((r, i) => (
          <section key={i} className="card padded stack">
            <div className="between">
              <b className="with-icon">
                <span className="letter">{i ? 'B' : 'A'}</span>
                {i ? '对照运行' : '基准运行'}
              </b>
              <a className="text-link" href={'#runs/' + r.id}>
                详情
                <ArrowRight />
              </a>
            </div>
            <Picker
              label={i ? '对照运行' : '基准运行'}
              value={r.id}
              set={(v) => {
                if (i) {
                  setB(v)
                  if (v === a.id) setA(b.id)
                } else setA(v)
              }}
              options={Object.fromEntries(
                (i ? done : candidates).map((j) => [j.id, j.name + ' · ' + j.id.slice(0, 4)]),
              )}
            />
            <div className="between">
              <Agent name={r.provider} />
              <small>
                共同任务均分 <b>{num(avg(i ? 'r' : 'l'))}</b>
              </small>
            </div>
            {r.coverage && (
              <div className="coverage">
                <div className="between">
                  <small>最近一次试验有分数</small>
                  <b>
                    {r.coverage.scored} / {r.coverage.total} 题
                  </b>
                </div>
                <div className="meter full">
                  <span style={{ width: pc(r.coverage.scored / r.coverage.total) }} />
                </div>
                <small>
                  异常 {r.coverage.errors} 题 · 无结果 {r.coverage.missing} 题 · 有效零分计入覆盖
                </small>
              </div>
            )}
          </section>
        ))}
      </div>
      <section className="card">
        <div className="card-head wrap">
          <h2>逐题差异</h2>
          <div className="actions">
            <small>可比 {same.length} 题</small>
            <span className="positive">提升 {same.filter((t) => t.delta! > 0).length}</span>
            <span className="negative">下降 {same.filter((t) => t.delta! < 0).length}</span>
          </div>
        </div>
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>任务名称</th>
                <th>基准奖励 A</th>
                <th>对照奖励 B</th>
                <th>变化 B − A</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((t) => (
                <tr key={t.key}>
                  <td>{t.name}</td>
                  <td>{num(t.l)}</td>
                  <td>{num(t.r)}</td>
                  <td>
                    {t.delta == null ? (
                      <small>缺失、异常或版本不同</small>
                    ) : t.delta === 0 ? (
                      '持平'
                    ) : (
                      <b className={'with-icon ' + (t.delta > 0 ? 'positive' : 'negative')}>
                        {t.delta > 0 ? <ArrowUpRight /> : <ArrowDownRight />}
                        {num(t.delta)}
                      </b>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </>
  )
}
