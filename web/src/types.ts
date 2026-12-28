export type Rule = 'exact' | 'json' | 'number' | 'native' | 'set' | 'keywords' | 'contains'
export type Task = {
  id: string
  title: string
  category: string
  prompt: string
  expected: string
  rule: Rule
  documents?: Record<string, string>
  relevant?: string[]
  top_k?: number
  text_answer?: boolean
  source?: string
  version?: string
}
export type Review = { grounding?: string; label: string; note: string; resolved: boolean }
export type Trial = {
  id: string
  task: string
  status: 'pass' | 'fail' | 'error'
  score: number | null
  error: string
  seconds: number | null
  input: number | null
  output: number | null
  cache: number | null
  cost: number | null
  phases: Record<string, number | null>
}
export type Run = {
  mode?: 'agent' | 'direct' | 'fixed'
  raw?: boolean
  connection?: string
  model_digest?: string
  inference?: { temperature: number; seed: number; num_ctx: number; num_predict: number }
  live?: {
    trial: string
    phase: string
    at: number
    first: number | null
    characters: number
    started: number
  }[]

  id: string
  name: string
  tasks: string[]
  provider: string
  harbor_agent?: string
  harbor_env?: string
  parallel: number
  samples: number
  model: string
  source: string
  runtime?: string
  runtime_info?: { name: string; project: string; actor: string; backend: string }
  group?: string
  agent_label?: string
  instruction?: string
  price?: { input: number; output: number; cached: number | null }
  observations?: Record<string, unknown>
  cases: Task[]
  answers?: Record<string, string>
  created: number
  started?: number
  ended?: number
  status: string
  total: number
  count: number
  counts: { pass: number; fail: number; error: number }
  rate: number | null
  mean: number | null
  seconds: number | null
  tokens: number | null
  coverage?: { total: number; scored: number; errors: number; missing: number }
  trials: Trial[]
  reviews: Record<string, Review>
  message?: string
  log: string
  path: string
  image?: string
  harbor?: string
}
export type Detail = {
  observation?: {
    values: Record<string, number | null>
    meta: { retrieved?: string[]; citations?: string[]; model: string; source: string; finish?: string }
  }
  check?: { actual: string | null; expected: string; rule: Rule }
  trace?: {
    steps: {
      step_id: number
      source: string
      message: string
      tool_calls?: { arguments: { command: string } }[]
      observation?: { results: { content: string }[] }
    }[]
  }
  log: string
  verifier: string
  rewards: Record<string, number>
  checksum: string
}
export type Status = {
  docker: string
  compose: string
  image: string
  harbor: string
  harbor_state?: string
  harbor_sha?: string
  harbor_restart?: boolean
  codex: string
  chatgpt: boolean
  claude: string
  switch: boolean
  colima: string
  folder: string
}
export type Account = { id: string; label: string; enabled: boolean; connected: boolean }
export type Start = {
  model?: string
  runtime?: string
  multi?: boolean
  ids?: string[]
  base?: Run
  provider?: string
}
export const providers: Record<string, string> = {
  harbor: 'Harbor 原生 Agent',
  ollama: 'Ollama 本机',
  service: '外部 Agent 服务',
  mlx: '本地 MLX 微调',
  classifier: '本地分类器',
  'codex-stream': 'Codex 流式',
  compatible: '兼容 API',
  codex: 'Codex CLI',
  chatgpt: 'ChatGPT 直连',
  'switch-codex': 'Codex · CC Switch',
  claude: 'Claude Code',
  oracle: 'Oracle 参考解',
  nop: 'Nop 空操作',
  submit: '导入答案',
}
export const rules: Record<Rule, string> = {
  set: '行集合相等',
  contains: '包含文本',
  keywords: '全部关键词',
  json: 'JSON 结构',
  number: '数值相等',
  exact: '文本匹配',
  native: '脚本判分',
}
export const labels: Record<string, string> = {
  done: '已完成',
  running: '运行中',
  queued: '排队中',
  preparing: '准备中',
  error: '异常',
  cancelled: '已停止',
  stopping: '停止中',
  pass: '通过',
  fail: '未通过',
}
export const active = (r: Run) => ['queued', 'preparing', 'running', 'stopping'].includes(r.status)
export const pc = (x: number | null, digits = 1) => (x == null ? '—' : +(x * 100).toFixed(digits) + '%')
export const num = (x: number | null) => (x == null ? '—' : +x.toFixed(3))
export const dur = (n: number | null) =>
  n == null
    ? '—'
    : n < 60
      ? Math.round(n * 10) / 10 + 's'
      : Math.floor(n / 60) + 'm ' + Math.floor(n % 60) + 's'
export const date = (n: number) =>
  new Date(n * 1000)
    .toLocaleString('zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    })
    .replaceAll('/', '-')
export const usage = 'https://chatgpt.com/settings/usage'
export const goto = (route: string) => {
  location.hash = route
}
export const message = (e: unknown) => (e instanceof Error ? e.message : String(e))
export async function api<T>(path: string, data?: unknown): Promise<T> {
  const r = await fetch(
    '/api/' + path,
    data === undefined
      ? {}
      : {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Theseus': '1' },
          body: JSON.stringify(data),
        },
  )
  if (!r.ok) {
    const d = (await r.json().catch(() => ({}))).detail
    throw new Error(
      Array.isArray(d)
        ? d.map((i) => i.loc.slice(1).join('.') + ' ' + i.msg).join(' · ')
        : d || '服务请求失败，请检查本地进程',
    )
  }
  return r.json()
}
