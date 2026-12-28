import { useEffect, useState } from 'react'
import {
  BookOpen,
  CheckCircle2,
  Eye,
  FileUp,
  Play,
  RefreshCw,
  ScanLine,
  TestTube2,
  TriangleAlert,
  Users,
} from 'lucide-react'
import { Run, Task, Start, api, date, goto, message } from './types'
import { Button, Empty, External, PageTitle, Picker, Warning } from './ui'
import './importers.css'

type Source = { id: string; name: string; ref: string; url: string; note: string; hub: boolean }
type Data = {
  sources: Source[]
  samples: Record<string, Record<string, unknown>>
  names: Record<string, string>
}
type Props = { tasks: Task[]; runs: Run[]; start: (p: Start) => void; refresh: () => void; tab: string }
type Item = {
  id: string
  title: string
  source_id: string
  digest: string
  source_digest: string
  verifier: string
  oracle: boolean
  image: string
  prompt: string
  kind: string
}
type Parity = {
  job: string
  matching: number
  total: number
  rows: { id: string; expected: number | null; seen: number | null; reason: string }[]
}
type Package = {
  uid: string
  mode: string
  name: string
  source: string
  created: number
  total: number
  offset: number
  tasks: Item[]
  revision: string
  path: string
  registered: boolean
  benchmark?: string
  parity?: Parity
}
type Review = {
  content: number
  layout: number
  fit: number
  hierarchy: number
  evidence: string
  reference: string
  input: number
  output: number
}
type Slide = {
  uid: string
  png?: string
  created: number
  page: number
  pages: number
  kind: string
  path: string
  keywords: string[]
  missing: string[]
  warnings: string[]
  hierarchy: boolean
  overflow: number[]
  outside: number[]
  overlaps: number[][]
  small: number[]
  images: number[]
  elements: number
  review?: Review
}
const binary = (file: File) =>
  new Promise<string>((resolve, reject) => {
    if (file.size > 24_000_000) {
      reject(Error('文件超过 24 MB'))
      return
    }
    const reader = new FileReader()
    reader.onerror = () => reject(Error('读取失败'))
    reader.onload = () => resolve(String(reader.result).split(',')[1])
    reader.readAsDataURL(file)
  })
const endpoints = 'importers/'
const serialize = (input: unknown) => JSON.stringify(input, null, 2)
function SlideAudit({ runs, sample }: { runs: Run[]; sample: unknown }) {
  const [history, setHistory] = useState<Slide[]>([]),
    [result, show] = useState<Slide>(),
    [kind, setKind] = useState('json')
  const [body, setBody] = useState(serialize(sample)),
    [keyword, setKeyword] = useState('本月经营,26 万元'),
    [page, setPage] = useState(1),
    [file, setFile] = useState('')
  const [job, setJob] = useState(''),
    [trial, setTrial] = useState(''),
    [error, setError] = useState(''),
    [busy, wait] = useState(false),
    [agree, setAgree] = useState(false),
    [ref, setRef] = useState('')
  const path = endpoints + 'slides'
  const load = () =>
    api<Slide[]>(path)
      .then(setHistory)
      .catch((e) => setError(message(e)))
  useEffect(() => {
    load()
  }, [])
  const jobs = runs.filter((r) => r.cases.some((t) => t.category === 'PPT 设计'))
  const current = jobs.find((r) => r.id === job) || jobs[0]
  const ts =
    current?.trials.filter((t) =>
      current.cases.some((c) => c.id === t.task && c.category === 'PPT 设计'),
    ) || []
  async function inspect(uid?: string) {
    setError('')
    wait(true)
    setAgree(false)
    try {
      const selected = uid
        ? await api<Slide>(path + '/' + uid)
        : await api<Slide>(path, {
            kind,
            page,
            data: kind === 'trial' ? '' : body,
            job: kind === 'trial' ? current?.id : '',
            trial: kind === 'trial' ? trial || ts[0]?.id : '',
            keywords: keyword
              .split(/[，,\n]/)
              .map((a) => a.trim())
              .filter(Boolean),
          })
      show(selected)
      setRef(selected.review?.reference || selected.keywords.join('、'))
      load()
    } catch (e) {
      setError(message(e))
    } finally {
      wait(false)
    }
  }
  async function review() {
    if (!result) return
    setError('')
    wait(true)
    try {
      const visual = await api<Review>(path + '/' + result.uid + '/vision', {
        allow_usage: agree,
        reference: ref,
      })
      show({ ...result, review: visual })
      setAgree(false)
      load()
    } catch (e) {
      setError(message(e))
    } finally {
      wait(false)
    }
  }
  const options: Record<string, string> = { json: '布局 JSON', pptx: 'PPTX 文件', trial: 'PPT 试验' }
  return (
    <>
      <PageTitle title="PPT 渲染验收" sub="使用本机 Chrome 离线渲染指定页面，检查可见内容和布局。">
        <a href="#studio/ppt" className="btn">
          打开原生渲染与动画
        </a>
        <Picker
          label="验收历史"
          options={{
            '': '查看验收历史',
            ...Object.fromEntries(
              history.map((s) => [s.uid, date(s.created) + ' · ' + s.kind + ' · 第 ' + s.page + ' 页']),
            ),
          }}
          value={result?.uid || ''}
          set={(v) => v && inspect(v)}
        />
      </PageTitle>
      <Warning error={error} />
      <div className="inspector">
        <section className="card padded stack">
          <h2>选择幻灯片</h2>
          <div className="tabs">
            {Object.entries(options).map(([k, name]) => (
              <button
                key={k}
                className={kind === k ? 'chosen' : ''}
                onClick={() => {
                  setKind(k)
                  setFile('')
                  setBody(k === 'json' ? serialize(sample) : '')
                  setKeyword(k === 'json' ? '本月经营,26 万元' : '')
                }}
              >
                {name}
              </button>
            ))}
          </div>
          {kind === 'json' ? (
            <textarea
              className="mono"
              rows={13}
              aria-label="布局 JSON"
              value={body}
              onChange={(e) => setBody(e.target.value)}
            />
          ) : kind === 'pptx' ? (
            <>
              <label className="btn upload">
                <FileUp />
                选择 PPTX 文件
                <input
                  type="file"
                  accept=".pptx"
                  onChange={async (e) => {
                    const f = e.target.files?.[0]
                    if (f) {
                      try {
                        setBody(await binary(f))
                        setFile(f.name)
                      } catch (e) {
                        setError(message(e))
                      }
                    }
                  }}
                />
              </label>
              <small>
                {file || '暂未选择文件'} · 最多 18
                MB。常用文本框、矩形和图片会投影到浏览器。图表、动画、母版等请核对原件。
              </small>
            </>
          ) : jobs.length ? (
            <>
              <Picker
                label="PPT 运行"
                value={current.id}
                set={(v) => {
                  setJob(v)
                  setTrial('')
                }}
                options={Object.fromEntries(jobs.map((j) => [j.id, j.name]))}
              />
              <Picker
                label="试验"
                options={Object.fromEntries(ts.map((t) => [t.id, t.id]))}
                value={trial || ts[0]?.id || ''}
                set={setTrial}
              />
            </>
          ) : (
            <small>请先从「基准与专项接入」创建并运行 PPT 设计题。</small>
          )}
          <label>
            页码
            <input type="number" min={1} value={page || ''} onChange={(e) => setPage(+e.target.value)} />
          </label>
          <label>
            必需内容，逗号分隔
            <input value={keyword} onChange={(e) => setKeyword(e.target.value)} />
          </label>
          <Button
            kind="primary"
            disabled={busy || (kind === 'trial' ? !ts.length : !body)}
            onClick={() => inspect()}
          >
            <ScanLine />
            {busy ? '正在处理…' : '渲染并检查'}
          </Button>
        </section>
        <section className="card padded stack">
          {!result ? (
            <Empty>提交后可查看实际渲染截图与问题清单。</Empty>
          ) : (
            <>
              <div className="between">
                <h2>
                  第 {result.page} / {result.pages} 页 · {result.elements} 个元素
                </h2>
                <a
                  className="text-link"
                  href={'data:image/png;base64,' + result.png}
                  download={'page-' + result.page + '.png'}
                >
                  下载截图
                </a>
              </div>
              <img
                className="slideShot"
                alt="浏览器渲染结果"
                src={'data:image/png;base64,' + result.png}
              />
              {result.warnings.map((w) => (
                <small key={w}>{w}</small>
              ))}
              <div className="issues">
                {[
                  ['必需内容', !result.keywords.length ? '未配置' : result.missing.join('、')],
                  [
                    '标题层级',
                    result.kind === 'native' ? '请视觉复核' : result.hierarchy ? '' : '未识别清晰层级',
                  ],
                  ['文本溢出', result.overflow.join(', ')],
                  ['重叠', result.overlaps.map((a) => a.join(' 与 ')).join('、')],
                  ['越界', result.outside.join(', ')],
                  ['小字号', result.small.join(', ')],
                  ['缺失图片', result.images.join(', ')],
                ].map(([k, v]) => (
                  <div key={k}>
                    <small>{k}</small>
                    <span className={v ? 'negative' : 'positive'}>
                      {v || (result.kind === 'native' && k !== '必需内容' ? '未测' : '通过')}
                    </span>
                  </div>
                ))}
              </div>
              <small>
                问题编号对应页面元素顺序。浏览器通过只能说明未触发上述规则，事实与设计质量仍要核实。
              </small>
              <h2>多模态复核</h2>
              <textarea
                rows={2}
                placeholder="验收要求与参考事实"
                value={ref}
                onChange={(e) => setRef(e.target.value)}
              />
              <label className="inline">
                <input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} />
                我允许将此页截图与要求发给 Codex，并使用当前订阅额度
              </label>
              <Button disabled={!agree || busy || !ref.trim()} onClick={review}>
                <Eye />
                独立视觉评审
              </Button>
              {result.review && (
                <div className="note">
                  内容 {result.review.content}　布局 {result.review.layout}　适配 {result.review.fit}
                  　层级 {result.review.hierarchy}（各 100 分）<p>{result.review.evidence}</p>
                  <small>
                    {result.review.input} 输入 · {result.review.output} 输出 tokens
                  </small>
                </div>
              )}
            </>
          )}
        </section>
      </div>
    </>
  )
}

export function ImportersPage({ runs, start, refresh, tab }: Props) {
  const [catalog, setCatalog] = useState<Data>(),
    [profile, setProfile] = useState('sql'),
    [mode, setMode] = useState('records'),
    [name, setName] = useState('DP / Text2SQL')
  const [body, setBody] = useState(''),
    [file, setFile] = useState(''),
    [mapping, setMapping] = useState('{}'),
    [revision, setRevision] = useState('latest')
  const [offset, setOffset] = useState(0),
    [limit, setLimit] = useState(1),
    [history, setHistory] = useState<Package[]>([]),
    [uid, focus] = useState('')
  const [trusted, trust] = useState(false),
    [create, setCreate] = useState(true),
    [error, setError] = useState(''),
    [busy, wait] = useState(false),
    [job, setJob] = useState(''),
    [gold, setGold] = useState('{}'),
    [eps, setEps] = useState(0.000001)
  const [pane, setPane] = useState('records')
  function change(data: Data, key: string) {
    const src = data.sources.find((s) => s.id === key)
    setProfile(key)
    setMode(src?.hub ? 'hub' : 'records')
    setName(src?.name || data.names[key])
    setBody(data.samples[key] ? serialize(data.samples[key]) : '')
    setFile('')
    setError('')
    setMapping(key === 'mapping' ? '{"prompt":"question","expected":"answer"}' : '{}')
  }
  const load = () =>
    api<Package[]>(endpoints + 'history')
      .then(setHistory)
      .catch((e) => setError(message(e)))
  useEffect(() => {
    api<Data>(endpoints + 'catalog')
      .then((data) => {
        setCatalog(data)
        change(data, 'sql')
      })
      .catch((e) => setError(message(e)))
    load()
  }, [])
  const current = history.find((x) => x.uid === uid) || history[0]
  const matchRuns = runs.filter(
    (r) => current && r.cases.some((t) => current.tasks.some((it) => it.id === t.id)),
  )
  const switchTo = (key: string) => {
    focus(key)
    trust(false)
    setError('')
    setJob('')
    setGold('{}')
  }
  async function act(fn: () => Promise<void>) {
    wait(true)
    setError('')
    try {
      await fn()
      await load()
    } catch (e) {
      setError(message(e))
    } finally {
      wait(false)
    }
  }
  if (!catalog) return error ? <Warning error={error} /> : <Empty>加载中…</Empty>
  if (tab.startsWith('slides')) return <SlideAudit runs={runs} sample={catalog.samples.ppt.reference} />
  const source = catalog.sources.find((x) => x.id === profile)
  const options = Object.fromEntries(
    (pane === 'external'
      ? catalog.sources.map((s) => [s.id, s.name])
      : Object.entries(catalog.names).filter(([k]) => !['xbench', 'clinenv'].includes(k))) as [
      string,
      string,
    ][],
  )
  const stage = () =>
    act(async () => {
      const r = await api<Package>(endpoints + 'stage', {
        name,
        profile,
        mode,
        revision,
        offset,
        limit,
        payload: mode === 'hub' ? '' : body,
        mapping: mode === 'records' ? JSON.parse(mapping) : {},
      })
      switchTo(r.uid)
      setPane('history')
    })
  const install = () =>
    act(async () => {
      await api(endpoints + current.uid + '/install', { trusted, as_benchmark: create })
      refresh()
      trust(false)
    })
  const parity = () =>
    act(async () => {
      await api(endpoints + current.uid + '/parity', {
        job: job || matchRuns[0]?.id,
        scores: JSON.parse(gold),
        tolerance: eps,
      })
    })
  const select = (key: string) => {
    setPane(key)
    setError('')
    if (key !== 'history') change(catalog, key === 'external' ? 'swe' : 'sql')
  }
  const pack = current?.tasks.map((t) => t.id) || []
  return (
    <>
      <PageTitle title="基准与专项接入" sub="冻结来源和判分脚本，确认任务内容后再入库。">
        <Button onClick={load}>
          <RefreshCw />
          刷新
        </Button>
        <Button onClick={() => goto('bench')}>
          <BookOpen />
          Benchmark 中心
        </Button>
      </PageTitle>
      <div className="actions wrap">
        <div className="tabs lab-tabs">
          {[
            ['records', '业务专项'],
            ['external', '外部基准'],
            ['history', '转换记录 · ' + history.length],
          ].map(([key, value]) => (
            <button
              key={key}
              className={key === pane ? 'chosen' : ''}
              disabled={busy}
              onClick={() => select(key)}
            >
              {value}
            </button>
          ))}
        </div>
      </div>
      <Warning error={error} />
      {pane !== 'history' ? (
        <div className="inspector">
          <section className="card padded stack">
            <h2>选择来源</h2>
            {Object.entries(options).map(([key, title]) => (
              <button
                className={'sourceTile ' + (profile === key ? 'chosen' : '')}
                key={key}
                disabled={busy}
                onClick={() => change(catalog, key)}
              >
                {title}
              </button>
            ))}
            <small>
              {pane === 'records'
                ? '每类均可从样例开始。Skyline 根据 Persona 和难度组合展开多轮任务。'
                : 'SWE-bench 分 Verified 和 Pro 两个来源。Hub 任务按原生格式下载。受限数据请使用有权访问的本机副本。'}
            </small>
          </section>
          <section className="card padded stack">
            <h2>{source?.name || catalog.names[profile]}</h2>
            {source && (
              <>
                <p>{source.note}</p>
                <External url={source.url}>访问数据来源</External>
                <Picker
                  label="接入方式"
                  value={mode}
                  set={(v) => {
                    setMode(v)
                    setFile('')
                    setBody(v === 'records' ? serialize(catalog.samples[profile]) : '')
                  }}
                  options={{
                    ...(source.hub ? { hub: 'Harbor Hub 下载' } : { records: '授权结构化记录' }),
                    archive: '本地 Harbor ZIP',
                  }}
                />
              </>
            )}
            <label>
              接入名称
              <input value={name} onChange={(e) => setName(e.target.value)} maxLength={64} />
            </label>
            {mode === 'hub' ? (
              <>
                <div className="note">
                  {source?.ref} · 只下载所选范围。此步骤不会启动容器。请检查数据集许可、镜像和硬件要求。
                </div>
                <div className="matrixSettings">
                  <label>
                    版本标识
                    <input value={revision} onChange={(e) => setRevision(e.target.value)} />
                  </label>
                  <label>
                    跳过题数
                    <input
                      type="number"
                      value={offset}
                      min={0}
                      onChange={(e) => setOffset(+e.target.value)}
                    />
                  </label>
                  <label>
                    下载题数
                    <input
                      type="number"
                      min={1}
                      max={100}
                      value={limit}
                      onChange={(e) => setLimit(+e.target.value)}
                    />
                  </label>
                </div>
              </>
            ) : (
              <>
                <div className="between wrap">
                  <label className="btn upload">
                    <FileUp />
                    读取 {mode === 'archive' ? 'ZIP' : 'JSON / JSONL / CSV'}
                    <input
                      type="file"
                      accept={mode === 'archive' ? '.zip' : '.json,.jsonl,.csv'}
                      onChange={async (e) => {
                        const f = e.target.files?.[0]
                        if (!f) return
                        try {
                          setBody(mode === 'archive' ? await binary(f) : await f.text())
                          setFile(f.name)
                        } catch (e) {
                          setError(message(e))
                        }
                      }}
                    />
                  </label>
                  {mode === 'records' && (
                    <button className="text-link" onClick={() => change(catalog, profile)}>
                      恢复样例
                    </button>
                  )}
                </div>
                {file && <small>{file}</small>}
                {mode === 'records' ? (
                  <>
                    <label>
                      源记录
                      <textarea
                        className="mono"
                        rows={13}
                        value={body}
                        onChange={(e) => setBody(e.target.value)}
                      />
                    </label>
                    {['mapping', 'rag'].includes(profile) && (
                      <label>
                        列映射 · 目标字段到原始字段
                        <textarea
                          rows={2}
                          value={mapping}
                          onChange={(e) => setMapping(e.target.value)}
                        />
                      </label>
                    )}
                    <small>
                      单批最多 100 个源对象、8 MB。发布时将保留参考解和隐藏测试，请先处理隐私与授权。
                    </small>
                  </>
                ) : (
                  <small>只接收标准单步 Harbor 目录，最多 24 MB。压缩包不得含符号链接。</small>
                )}
              </>
            )}
            <Button
              kind="primary"
              disabled={busy || !name.trim() || (mode !== 'hub' && !body)}
              onClick={stage}
            >
              <TestTube2 />
              {busy ? '正在处理…' : '转换并预览'}
            </Button>
          </section>
        </div>
      ) : !current ? (
        <Empty>暂无转换记录</Empty>
      ) : (
        <>
          <section className="card padded stack">
            <Picker
              value={current.uid}
              set={switchTo}
              label="转换记录"
              options={Object.fromEntries(history.map((h) => [h.uid, h.name + ' · ' + date(h.created)]))}
            />
            <div className="between wrap">
              <h2>
                {current.name}　{current.tasks.length} 题
              </h2>
              <span className="with-icon">
                {current.registered ? (
                  <>
                    <CheckCircle2 />
                    已入库
                  </>
                ) : (
                  <>
                    <TriangleAlert />
                    待审核
                  </>
                )}
              </span>
            </div>
            <small>
              来源　{current.source}　·　版本 {current.revision}
              <br />
              本地目录　{current.path}
            </small>
            <div className="taskPreviews">
              {current.tasks.map((t) => (
                <details key={t.id}>
                  <summary>
                    {t.title} · {t.oracle ? '有参考解' : '无参考解'}
                  </summary>
                  <pre>{t.prompt}</pre>
                  <small className="mono">
                    {t.id}
                    <br />
                    原题 {t.source_id} · {t.source_digest}
                    <br />
                    任务 {t.digest}
                    <br />
                    判分器 {t.verifier}
                    <br />
                    环境 {t.image} · {t.kind}
                  </small>
                </details>
              ))}
            </div>
            {!current.registered ? (
              <>
                <label className="inline">
                  <input type="checkbox" checked={trusted} onChange={(e) => trust(e.target.checked)} />
                  我已审核目录中的脚本、镜像与挂载，信任此来源
                </label>
                <label className="inline">
                  <input
                    type="checkbox"
                    checked={create}
                    onChange={(e) => setCreate(e.target.checked)}
                  />
                  建立 Benchmark 草稿，每份最多 100 题
                </label>
                <Button kind="primary" disabled={busy || !trusted} onClick={install}>
                  确认入库
                </Button>
              </>
            ) : (
              <div className="actions wrap">
                <Button
                  onClick={() =>
                    start({
                      ids: pack.slice(0, 100),
                      provider: current.tasks.every((t) => t.oracle) ? 'oracle' : 'codex-stream',
                    })
                  }
                >
                  <Play />
                  运行{pack.length > 100 ? '前 100 题' : '评测'}
                </Button>
                <Button onClick={() => start({ ids: pack.slice(0, 100), multi: true })}>
                  <Users />
                  发起横评
                </Button>
                {current.benchmark && <Button onClick={() => goto('bench')}>管理已建草稿</Button>}
              </div>
            )}
          </section>
          {current.registered && (
            <section className="card padded stack">
              <h2>判分器一致性检查</h2>
              {matchRuns.length ? (
                <>
                  <Picker
                    label="校验运行"
                    options={Object.fromEntries(matchRuns.map((r) => [r.id, r.name + ' · ' + r.id]))}
                    value={job || matchRuns[0].id}
                    set={setJob}
                  />
                  <label>
                    各任务的外部参考分，键为任务编号或原始编号
                    <textarea rows={4} value={gold} onChange={(e) => setGold(e.target.value)} />
                  </label>
                  <label>
                    允许的绝对误差
                    <input
                      type="number"
                      min={0}
                      step="any"
                      value={eps}
                      onChange={(e) => setEps(+e.target.value)}
                    />
                  </label>
                  <Button onClick={parity} disabled={busy}>
                    核对分数和版本
                  </Button>
                </>
              ) : (
                <small>先运行转换后的任务，再导入同一批题的外部验收分数。</small>
              )}
              {current.parity && (
                <>
                  <b>
                    一致 {current.parity.matching} / {current.parity.total}
                  </b>
                  <div className="scroll">
                    <table>
                      <thead>
                        <tr>
                          <th>题目</th>
                          <th>参考分</th>
                          <th>实测</th>
                          <th>结论</th>
                        </tr>
                      </thead>
                      <tbody>
                        {current.parity.rows.map((r) => (
                          <tr key={r.id}>
                            <td>{r.id}</td>
                            <td>{r.expected ?? '—'}</td>
                            <td>{r.seen ?? '—'}</td>
                            <td>{r.reason}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </section>
          )}
        </>
      )}
    </>
  )
}
