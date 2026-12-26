import { useCallback, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  ArrowUpRight,
  ChevronRight,
  CircleHelp,
  Database,
  FileWarning,
  GitCompareArrows,
  History,
  Layers,
  LayoutDashboard,
  Menu,
  PanelLeft,
  RefreshCcw,
  Server,
  Settings2,
  Unplug,
} from 'lucide-react'
import { Account, Run, Start, Status, Task, active, api, goto, message, usage } from './types'
import { Button, Empty, External, Modal, PageTitle, Warning } from './ui'
import { Compare, Failures, History as RunList, RunPage } from './results'
import { Overview } from './overview'
import { RunForm, Library } from './tasks'
import './styles.css'

const links = [
  { page: 'overview', label: '评测总览', Icon: LayoutDashboard },
  { page: 'runs', label: '运行记录', Icon: History },
  { page: 'tasks', label: '任务库', Icon: Database },
  { page: 'compare', label: '对比分析', Icon: GitCompareArrows },
  { page: 'failures', label: '失败回流', Icon: FileWarning },
  { page: 'settings', label: '模型与环境', Icon: Settings2 },
  { page: 'guide', label: '使用指南', Icon: CircleHelp },
]

function Settings({
  status,
  accounts,
  result,
  reload,
}: {
  status?: Status
  accounts: Account[]
  result?: string
  reload: () => void
}) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [notice, setNotice] = useState('')
  const [welcome, setWelcome] = useState(result === 'welcome')
  const ready = status?.docker && status?.compose && status?.image
  const act = async (path: string) => {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const data = await api<{ url?: string; revoked?: boolean }>(path, {})
      if (data.url) {
        location.assign(data.url)
        return
      }
      if (data.revoked === false) setError('本地已退出，但远端撤销未确认，请到 ChatGPT 设置检查授权。')
      else if (path === 'prepare') setNotice('运行环境已就绪')
      if (path.includes('logout')) localStorage.removeItem('account')
      reload()
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }
  const dismiss = () => {
    setWelcome(false)
    history.replaceState(null, '', '#settings')
  }
  return (
    <>
      <PageTitle title="模型与环境" sub="选择登录方式，检查本机运行环境。">
        <Button onClick={reload}>
          <RefreshCcw />
          重新检测
        </Button>
      </PageTitle>
      {welcome && (
        <Modal title="已连接 ChatGPT" close={dismiss}>
          <div className="modal-body stack">
            <p>
              选择 ChatGPT 直连时，符合条件的评测请求将使用你的套餐额度或点数。可随时在 ChatGPT
              设置中管理用量。
            </p>
            <External url={usage}>管理用量</External>
          </div>
          <div className="foot end">
            <Button kind="primary" onClick={dismiss}>
              知道了
            </Button>
          </div>
        </Modal>
      )}
      <Warning
        error={
          error ||
          (result === 'failed'
            ? '登录未完成，请重试或检查网络。'
            : result === 'denied'
              ? '已登录，但尚未授权套餐用量。'
              : '')
        }
      />
      {notice && <div className="note">{notice}</div>}
      <section className="card">
        <div className="card-head">
          <h2>模型连接</h2>
          <External url={usage}>管理用量</External>
        </div>
        <div className="setting">
          <div>
            <b>Codex CLI · ChatGPT 登录</b>
            <p>调用本机官方 CLI，使用已有的 ChatGPT 登录。订阅模式忽略用户的供应商配置。</p>
            <small>
              {status?.codex || '未检测到 CLI'} ·{' '}
              {status?.chatgpt ? '已通过 ChatGPT 登录' : '请在终端运行 codex login'}
            </small>
          </div>
          <span className={status?.chatgpt ? 'positive' : 'muted'}>
            {status?.chatgpt ? '可用' : '待登录'}
          </span>
        </div>
        <div className="setting">
          <div>
            <b>ChatGPT 直连</b>
            <p>
              单独授权 Theseus 通过 Responses API 使用符合条件的 ChatGPT
              套餐或点数。请在官方页面登录并授权。
            </p>
            <External url="https://developers.openai.com/siwc/token-sharing-open-source">
              接入说明
            </External>
          </div>
          <Button kind="black" disabled={busy} onClick={() => act('login')}>
            Continue with ChatGPT
          </Button>
        </div>
        {accounts.map((a) => (
          <div className="setting" key={a.id}>
            <div>
              <b>
                {a.label} · {a.id.slice(0, 4)}
              </b>
              <p>
                {a.enabled ? '已授权使用 ChatGPT 套餐' : a.connected ? '未开启套餐使用权限' : '未登录'}
              </p>
            </div>
            <div className="actions">
              <Button disabled={busy} onClick={() => act('login?account=' + a.id)}>
                重新登录
              </Button>
              {a.connected && (
                <Button disabled={busy} onClick={() => act('logout/' + a.id)}>
                  <Unplug />
                  退出
                </Button>
              )}
            </div>
          </div>
        ))}
        <div className="setting">
          <div>
            <b>CC Switch · Codex / Claude Code</b>
            <p>在 CC Switch 切换供应商，再选择对应的 CLI 评测。服务地址和凭据由本机 CLI 管理。</p>
            <small>
              {status?.claude || '未找到 Claude Code'} · {status?.codex || '未找到 Codex CLI'}
            </small>
          </div>
          {status?.switch ? (
            <Button disabled={busy} onClick={() => act('open-switch')}>
              打开 CC Switch
              <ArrowUpRight />
            </Button>
          ) : (
            <External url="https://github.com/farion1231/cc-switch">查看项目</External>
          )}
        </div>
      </section>
      <section className="card">
        <div className="card-head wrap">
          <h2>运行环境</h2>
          <Button disabled={busy} onClick={() => act('prepare')}>
            <Server />
            {busy ? '处理中…' : ready ? '检查环境' : '启动并准备环境'}
          </Button>
        </div>
        {[
          ['Harbor', status?.harbor],
          ['Docker Engine', status?.docker],
          ['Docker Compose', status?.compose],
          ['Python 容器镜像', status?.image?.slice(0, 26)],
          ['本地数据', status?.folder],
        ].map(([label, val]) => (
          <div className="setting tight" key={label}>
            <span>{label}</span>
            <small className="mono">{val || '未就绪'}</small>
          </div>
        ))}
        <div className="padded">
          <small>
            运行时自动检查 Docker 和 Python 镜像。
            {status?.colima ? '如需启动 Colima，将使用 ' + status.colima + ' 配置。' : ''}{' '}
            结果仅保存在本机，分享导出文件前请检查内容。
          </small>
        </div>
      </section>
    </>
  )
}

function Guide() {
  return (
    <>
      <PageTitle title="使用指南" sub="Theseus · 本地 Agent 评测工作台" />
      <div className="card padded prose">
        <h2>从第一道题开始</h2>
        <ol>
          <li>进入「任务库」，点击题目查看判分规则。勾选任务后点击「评测所选」。</li>
          <li>先选 Oracle 检查参考解，再用 Nop 验证空操作能否被拦下。这两种方式不消耗模型额度。</li>
          <li>
            在「模型与环境」检查账号。用 Codex CLI 测试登录套餐，或在 CC Switch 切换后选择对应的
            CLI。题面及必要的终端输出会发给所选服务。
          </li>
          <li>
            在运行记录中打开任一试验查看判分证据。在「失败回流」添加标注，按原始快照复测，用「对比分析」核对变化。覆盖情况看每题最后一次试验，奖励对比使用该题所有有效试验的平均分。
          </li>
        </ol>
        <h2>分数怎么读</h2>
        <p>
          一次运行包含多次试验，试验数等于题数乘以每题次数。奖励 ≥ 1 视为通过，低于 1
          为未通过。无有效奖励单列为异常，不计入通过率和平均奖励。多维奖励优先取
          reward，没有总分的多维结果保留原始值。
        </p>
        <p>
          总览的比率按有效试验加权，包括对照组。选择具体 Agent 可单独查看。趋势横轴为最近 12
          个已完成运行的顺序，点击数据点可打开记录。耗时含容器准备与清理。
        </p>
        <h2>添加自己的任务</h2>
        <p>
          文本题可导入 JSONL。要使用原生 Harbor 任务，在项目下的 .theseus/native/
          放入已审核的单步任务目录，刷新页面。目录名使用小写英文、数字和短横线。Docker
          配置和脚本都具有执行能力，请只使用可信来源。
        </p>
        <pre>
          {
            './theseusctl doctor\n./theseusctl tasks\n./theseusctl run invoice-net --agent codex --wait\n./theseusctl history\n./theseusctl rank YOUR_GITHUB_LOGIN'
          }
        </pre>
        <div className="actions wrap">
          <External url="https://docs.harborframework.com/tasks/overview">Harbor 任务格式</External>
          <External url="https://github.com/harbor-framework/harbor/blob/main/CONTRIBUTING.md">
            上游贡献指南
          </External>
          <External url="https://github.com/harbor-framework/harbor/graphs/contributors">
            贡献榜
          </External>
        </div>
      </div>
    </>
  )
}

function App() {
  const [hash, setHash] = useState(location.hash)
  const [small, setSmall] = useState(false),
    [menu, setMenu] = useState(false)
  const [status, setStatus] = useState<Status>(),
    [accounts, setAccounts] = useState<Account[]>([])
  const [runs, setRuns] = useState<Run[]>([]),
    [tasks, setTasks] = useState<Task[]>([])
  const [preset, setPreset] = useState<Start>(),
    [error, setError] = useState(''),
    [loaded, setLoaded] = useState(false)
  const [page = 'overview', id] = hash.slice(1).split('/')
  const current = links.find((l) => l.page === page) || links[0]
  const refresh = useCallback(async () => {
    try {
      const values = await api<Run[]>('runs')
      setRuns(values)
      setError('')
      setLoaded(true)
    } catch (e) {
      setError(message(e))
    }
  }, [])
  const loadTasks = useCallback(
    () =>
      api<Task[]>('tasks')
        .then(setTasks)
        .catch((e) => setError(message(e))),
    [],
  )
  const check = useCallback(() => {
    api<Status>('status')
      .then(setStatus)
      .catch((e) => setError(message(e)))
    api<Account[]>('accounts')
      .then(setAccounts)
      .catch((e) => setError(message(e)))
  }, [])
  useEffect(() => {
    const change = () => {
      setHash(location.hash)
      setMenu(false)
      setPreset(undefined)
      window.scrollTo(0, 0)
      refresh()
      loadTasks()
    }
    const focus = () => {
      refresh()
      check()
      loadTasks()
    }
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenu(false)
    }
    window.addEventListener('hashchange', change)
    window.addEventListener('focus', focus)
    window.addEventListener('keydown', key)
    focus()
    return () => {
      window.removeEventListener('hashchange', change)
      window.removeEventListener('focus', focus)
      window.removeEventListener('keydown', key)
    }
  }, [])
  useEffect(() => {
    const timer = setInterval(refresh, runs.some(active) ? 2200 : 15000)
    return () => clearInterval(timer)
  }, [runs])
  useEffect(() => {
    if (page === 'settings') check()
  }, [page])
  const running = runs.filter(active).length
  const todo = runs.reduce(
    (n, r) => n + r.trials.filter((t) => t.status !== 'pass' && !r.reviews[t.id]?.resolved).length,
    0,
  )
  const launch = () => setPreset({})
  const nav = (start: number, end: number) =>
    links.slice(start, end).map(({ Icon, page: p, label }) => {
      const count = p === 'failures' ? todo : p === 'runs' ? running : 0
      return (
        <a
          key={p}
          title={label}
          href={'#' + p}
          className={'nav-link ' + (p === current.page ? 'current' : '')}
          onClick={() => setMenu(false)}
        >
          <Icon />
          <span>{label}</span>
          {count > 0 && <small>{count}</small>}
        </a>
      )
    })
  const ready = status?.docker && status?.compose && status?.image
  return (
    <div className={'shell ' + (small ? 'compact ' : '') + (menu ? 'show-menu' : '')}>
      {menu && <button className="shade" onClick={() => setMenu(false)} aria-label="收起导航" />}
      <aside>
        <a href="#overview" className="brand">
          <img src="/ship.svg" alt="" />
          <b>Theseus</b>
        </a>
        <nav>
          <div className="overline">工作空间</div>
          {nav(0, 5)}
        </nav>
        <nav>
          <div className="overline">配置与支持</div>
          {nav(5, 7)}
        </nav>
        <div className="side-bottom">
          <div className="engine">
            <div className="engine-icon">
              <Layers />
            </div>
            <div>
              <b>Harbor</b>
              <small>v{status?.harbor || '…'}</small>
            </div>
            <i />
          </div>
        </div>
      </aside>
      <div className="desk">
        <header>
          <div className="actions">
            <button className="icon collapse" aria-label="切换侧栏" onClick={() => setSmall(!small)}>
              <PanelLeft />
            </button>
            <button className="icon hamburger" aria-label="展开导航" onClick={() => setMenu(true)}>
              <Menu />
            </button>
            <div className="crumb">
              <span>本地工作区</span>
              <ChevronRight />
              {current.label}
              {page === 'runs' && id && (
                <>
                  <ChevronRight />
                  运行详情
                </>
              )}
            </div>
          </div>
          <div className="actions">
            <button className="connection" onClick={() => goto('settings')}>
              <i className={ready ? 'online' : ''} />
              {ready ? 'Docker 就绪' : status ? '环境待启动' : '检测环境中'}
            </button>
            <div className="separator" />
            <button
              className="icon"
              title="刷新数据"
              aria-label="刷新数据"
              onClick={() => {
                refresh()
                check()
                loadTasks()
              }}
            >
              <RefreshCcw />
            </button>
            <a className="icon" title="使用指南" href="#guide">
              <CircleHelp />
            </a>
          </div>
        </header>
        <main>
          <Warning error={error} />
          {!loaded ? (
            <Empty>正在读取本地工作区…</Empty>
          ) : page === 'runs' ? (
            id ? (
              <RunPage id={id} key={id} start={setPreset} refresh={refresh} />
            ) : (
              <RunList runs={runs} start={launch} />
            )
          ) : page === 'tasks' ? (
            <Library tasks={tasks} start={setPreset} refresh={loadTasks} />
          ) : page === 'compare' ? (
            <Compare runs={runs} id={id} key={id} />
          ) : page === 'failures' ? (
            <Failures runs={runs} start={setPreset} refresh={refresh} />
          ) : page === 'settings' ? (
            <Settings status={status} accounts={accounts} reload={check} result={id} />
          ) : page === 'guide' ? (
            <Guide />
          ) : (
            <Overview runs={runs} start={launch} />
          )}
        </main>
      </div>
      {preset && (
        <RunForm
          preset={preset}
          tasks={tasks}
          accounts={accounts}
          close={() => setPreset(undefined)}
          refresh={() => {
            refresh()
            check()
          }}
        />
      )}
    </div>
  )
}
createRoot(document.getElementById('root')!).render(<App />)
