import { useState, useEffect } from 'react'
import { Cpu, Layers, Play, Check, RefreshCw, ArrowUpRight, Plus, X } from 'lucide-react'
import { Account, Task, Start, providers, api, message, goto } from './types'
import { Modal, Button, Picker, Find, Warning, External } from './ui'
import { RuntimeSelect } from './lab'

type Catalog = {
  ollama: { name: string; digest: string; bytes: number }[]
  connections: string[]
  default_api: boolean
  max_targets: number
}
type Runner = { provider: string; model: string; connection: string; account?: string }
type Props = {
  mode: 'direct' | 'fixed'
  tasks: Task[]
  accounts: Account[]
  close: () => void
  refresh: () => void
  preset?: Start
}
const unique = (list: Runner[]) =>
  Array.from(
    new Map(list.map((v) => [v.provider + '\n' + v.connection + '\n' + v.model, v])).values(),
  )
export function ModelModal({ mode, tasks, accounts, close, refresh, preset }: Props) {
  const direct = mode === 'direct',
    base = preset?.base,
    enabled = accounts.filter((x) => x.enabled)
  const eligible = (base?.cases || tasks).filter(
    (t) => !direct || (t.rule !== 'native' && !Object.keys(t.documents || {}).length),
  )
  const eligibleIds = new Set(eligible.map((t) => t.id))
  const [provider, setProvider] = useState(base?.provider || 'ollama')
  const [name, setName] = useState(
    (base ? base.name + ' · 复测' : direct ? '基座直测' : '固定 Agent 模型对照').slice(0, 30),
  )
  const [ids, setIds] = useState(() => {
    const initial = (preset?.ids || base?.tasks || []).filter((id) => eligibleIds.has(id))
    return initial.length ? initial : eligible.slice(0, 2).map((t) => t.id)
  })
  const [account, setAccount] = useState(enabled[0]?.id || '')
  const [catalog, setCatalog] = useState<Catalog>()
  const [catalogModels, setCatalogModels] = useState<{ id: string; name: string }[]>([])
  const [targets, setTargets] = useState<Runner[]>(
    base
      ? [
          {
            provider: base.provider,
            model: base.model,
            connection: base.connection || '',
            account: '',
          },
        ]
      : [],
  )
  const [text, edit] = useState(''),
    [q, setQ] = useState(''),
    [connection, choose] = useState('')
  const [raw, setRaw] = useState(!!base?.raw)
  const [runtime, setRuntime] = useState(base?.runtime || ''),
    [prompt, setPrompt] = useState(base?.instruction || '')
  const [parallel, perTarget] = useState(base?.parallel || 1),
    [samples, sample] = useState(base?.samples || 1),
    [concurrency, setConcurrency] = useState(3)
  const [inference, tune] = useState(
    base?.inference || { temperature: 0, seed: 42, num_ctx: 4096, num_predict: 512 },
  )
  const [error, fail] = useState(''),
    [busy, wait] = useState(false)
  const load = () =>
    api<Catalog>('model-catalog')
      .then(setCatalog)
      .catch((e) => fail(message(e)))
  useEffect(() => {
    load()
  }, [])
  useEffect(() => {
    if (provider !== 'chatgpt' || !account) return
    let ok = true
    setCatalogModels([])
    api<{ id: string; name: string }[]>('models/' + account)
      .then((m) => ok && setCatalogModels(m))
      .catch((e) => ok && fail(message(e)))
    return () => {
      ok = false
    }
  }, [account, provider])
  const opts = Object.fromEntries(
    Object.entries(providers).filter(([k]) =>
      (direct
        ? ['ollama', 'compatible', 'chatgpt']
        : ['ollama', 'compatible', 'chatgpt', 'codex-stream', 'codex', 'switch-codex', 'claude']
      ).includes(k),
    ),
  )
  const filtered = eligible.filter((t) =>
    (t.title + t.category + t.id).toLowerCase().includes(q.toLowerCase()),
  )
  const listed =
    provider === 'ollama'
      ? (catalog?.ollama || []).map((m) => ({
          id: m.name,
          name: m.name + ' · ' + (m.bytes / 1e9).toFixed(1) + ' GB',
        }))
      : catalogModels
  const manual = provider !== 'ollama' && provider !== 'chatgpt'
  const pending = manual
    ? text
        .split(/[,，\s]+/)
        .filter(Boolean)
        .map((model) => ({ provider, model, connection, account: '' }))
    : []
  const all = unique([...targets, ...pending])
  const limit = Math.min(all.length, concurrency || Infinity, catalog?.max_targets || Infinity)
  const toggle = (model: string) =>
    setTargets((old) =>
      old.some((m) => m.provider === provider && m.model === model)
        ? old.filter((m) => !(m.provider === provider && m.model === model))
        : [
            ...old,
            {
              provider,
              model,
              connection: '',
              account: provider === 'chatgpt' ? account : '',
            },
          ],
    )
  async function launch() {
    wait(true)
    fail('')
    const agentList = all.map(({ provider: p, model, connection: conn, account: acc }, i) => {
      const prefix = '#' + (i + 1) + ' '
      const tail = (conn ? conn + '/' : '') + model
      const label =
        prefix.length + tail.length <= 54
          ? prefix + tail
          : prefix + tail.slice(0, 54 - prefix.length - 4) + '…' + tail.slice(-3)
      return {
        label,
        model,
        connection: p === 'compatible' ? conn : '',
        provider: direct ? p : provider,
        account: (direct ? p : provider) === 'chatgpt' ? acc || account : '',
        runtime: direct ? '' : runtime,
        instruction: direct ? '' : prompt,
      }
    })
    try {
      const r = await api<{ group: string }>('matrix', {
        name,
        mode,
        agents: agentList,
        raw: direct && provider === 'ollama' && raw,
        inference,
        samples,
        parallel,
        concurrency,
        tasks: ids,
        source: base?.id || '',
      })
      await refresh()
      close()
      goto((direct ? 'models/' : 'fixed/') + r.group)
    } catch (e) {
      fail(message(e))
      wait(false)
    }
  }
  return (
    <Modal wide close={close} title={direct ? '新建基座直测' : '固定同一 Agent 对比模型'}>
      <div className="modal-body stack modelComposer">
        <div className="modelHint">
          {direct ? <Cpu /> : <Layers />}
          <div>
            <b>
              {direct ? '只发送原始题面，一次请求后直接判分' : '同一运行方案、指令与题集，仅替换模型'}
            </b>
            <p>
              {direct
                ? '不启动 Codex 或其他 Agent，不注入系统提示、检索、记忆、工具或参考答案。对话服务可能使用自身的聊天模板。'
                : '工具和上下文由同一个 Agent 控制。对照结论适用于这套执行流程。'}
            </p>
          </div>
        </div>
        <div className="split">
          <label>
            实验名称
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={30} />
          </label>
          <label>
            {direct ? '添加模型来源（支持跨来源混测）' : '统一接入方式'}
            <Picker
              label={direct ? '添加模型来源（支持跨来源混测）' : '统一接入方式'}
              value={provider}
              options={opts}
              set={(v) => {
                setProvider(v)
                if (!direct) setTargets([])
                edit('')
                choose('')
                fail('')
                setRaw(false)
              }}
            />
          </label>
        </div>
        <div className="between wrap">
          <b>模型列表 · 已选 {all.length}</b>
          <div className="actions">
            {!manual && (
              <button
                className="text-link"
                onClick={() =>
                  setTargets((old) =>
                    unique([
                      ...(direct ? old : []),
                      ...listed.map((m) => ({
                        provider,
                        model: m.id,
                        connection: '',
                        account: provider === 'chatgpt' ? account : '',
                      })),
                    ]),
                  )
                }
              >
                全部选择
              </button>
            )}
            <button
              className="text-link"
              onClick={() => {
                setTargets([])
                edit('')
              }}
            >
              清空
            </button>
            <button className="icon" aria-label="刷新模型" onClick={load}>
              <RefreshCw />
            </button>
          </div>
        </div>
        {provider === 'chatgpt' &&
          (enabled.length ? (
            <>
              <Picker
                label="直连账号"
                value={account}
                options={Object.fromEntries(enabled.map((a) => [a.id, a.label]))}
                set={(v) => {
                  setAccount(v)
                  setTargets((old) => (direct ? old.filter((t) => t.provider !== 'chatgpt') : []))
                }}
              />
              <small>
                使用已授权的 ChatGPT 套餐。
                <External url="https://chatgpt.com/settings/usage">管理用量</External>
              </small>
            </>
          ) : (
            <a className="text-link" href="#settings">
              请先在「模型与环境」授权 ChatGPT 直连 <ArrowUpRight />
            </a>
          ))}
        {provider === 'compatible' && (
          <Picker
            value={connection}
            label="模型连接"
            options={{
              '': '默认 · THESEUS_API_BASE',
              ...Object.fromEntries((catalog?.connections || []).map((n) => [n, n])),
            }}
            set={(v) => {
              setTargets(all)
              edit('')
              choose(v)
            }}
          />
        )}
        {manual ? (
          <>
            <textarea
              rows={3}
              placeholder="逐行输入实际模型 ID，或用逗号分隔。可批量粘贴。"
              value={text}
              onChange={(e) => edit(e.target.value)}
            />
            <div className="between wrap">
              <small>
                相同连接下的同名模型自动去重。
                {provider === 'compatible' ? '可在 models.json 登记多个兼容服务。' : ''}
              </small>
              <Button
                disabled={!pending.length}
                onClick={() => {
                  setTargets(all)
                  edit('')
                }}
              >
                <Plus />
                加入列表
              </Button>
            </div>
            <div className="modelChips">
              {targets.map((m, i) => (
                <button key={i} onClick={() => setTargets((old) => old.filter((t) => t !== m))}>
                  {m.connection ? m.connection + ' / ' : ''}
                  {m.model}
                  <X />
                </button>
              ))}
            </div>
          </>
        ) : (
          <div className="modelChoices">
            {listed.map((m) => (
              <button
                className={
                  targets.some((t) => t.provider === provider && t.model === m.id) ? 'picked' : ''
                }
                key={m.id}
                onClick={() => toggle(m.id)}
              >
                <Cpu />
                <span>{m.name}</span>
                {targets.some((t) => t.provider === provider && t.model === m.id) && <Check />}
              </button>
            ))}
            {provider === 'ollama' && !listed.length && (
              <small>未发现本地模型，请启动 Ollama；也可改用兼容 API 或已授权的 ChatGPT 直连。</small>
            )}
          </div>
        )}
        {direct && targets.length > 0 && !manual && (
          <div className="modelChips">
            {targets.map((m, i) => (
              <button key={i} onClick={() => setTargets((old) => old.filter((t) => t !== m))}>
                {providers[m.provider] || m.provider} · {m.connection ? m.connection + '/' : ''}
                {m.model}
                <X />
              </button>
            ))}
          </div>
        )}
        {provider === 'ollama' && (
          <>
            <small>
              模型只在本机运行。请按可用内存设置并发。冷启动和 Ollama 内部排队会影响响应时间。
            </small>
            {direct && (
              <label className="inline">
                <input type="checkbox" checked={raw} onChange={(e) => setRaw(e.target.checked)} />
                Raw 纯文本补全 · 禁用 Ollama 提示模板，适用于原始补全题
              </label>
            )}
            <details>
              <summary>统一采样与上下文参数</summary>
              <div className="modelOptions">
                {(['temperature', 'seed', 'num_ctx', 'num_predict'] as const).map((k, i) => (
                  <label key={k}>
                    {['温度', '随机种子', '上下文上限', '输出上限'][i]}
                    <input
                      type="number"
                      step={i ? '1' : '0.1'}
                      value={inference[k]}
                      onChange={(e) => tune({ ...inference, [k]: +e.target.value })}
                    />
                  </label>
                ))}
              </div>
            </details>
          </>
        )}
        {!direct && (
          <div className="stack">
            <RuntimeSelect value={runtime} set={setRuntime} />
            <label>
              所有模型共用的 Agent 指令
              <textarea
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                rows={3}
                maxLength={5000}
                placeholder="可留空。所有参测模型使用同一份指令。"
              />
            </label>
          </div>
        )}
        <div className="between wrap">
          <b>
            任务 · {ids.length} / {eligible.length}
          </b>
          <Find value={q} set={setQ} />
          <button className="text-link" onClick={() => setIds(filtered.map((t) => t.id))}>
            选择当前结果
          </button>
          <button className="text-link" onClick={() => setIds([])}>
            清空任务
          </button>
        </div>
        <div className="options matrixChoices">
          {filtered.map((t) => (
            <label key={t.id} className={'option ' + (ids.includes(t.id) ? 'selected' : '')}>
              <input
                type="checkbox"
                checked={ids.includes(t.id)}
                onChange={() =>
                  setIds((old) => (old.includes(t.id) ? old.filter((k) => k !== t.id) : [...old, t.id]))
                }
              />
              {t.title}
            </label>
          ))}
        </div>
        {direct && (
          <small>
            仅显示可独立作答的文本题。需要资料库、脚本或沙箱的题目请到「固定
            Agent」测试。题面须能在模型上下文内完整容纳。
          </small>
        )}
        <div className="rateInputs">
          {[
            ['同时运行模型数', concurrency, setConcurrency],
            ['每模型题目并发', parallel, perTarget],
            ['每题次数', samples, sample],
          ].map(([label, v, set], i) => (
            <label key={i}>
              {String(label)}
              <input
                type="number"
                min={i === 0 ? 0 : 1}
                max={i === 0 ? 200 : i === 1 ? 32 : 50}
                value={Number(v)}
                onChange={(e) => (set as (v: number) => void)(+e.target.value)}
              />
            </label>
          ))}
        </div>
        <small>
          并行模型数填 0
          表示全部同时启动。列表无数量上限，超过并发的目标排队。外部服务限流和机器资源仍会影响实际并发。远程请求可能产生费用。
        </small>
      </div>
      <Warning error={error} />
      <div className="foot">
        <small>
          共 {ids.length * samples * all.length} 次试验 · 同时运行 {limit} 个模型
        </small>
        <Button
          kind="primary"
          disabled={
            !name.trim() ||
            !ids.length ||
            !all.length ||
            busy ||
            !Number.isInteger(samples) ||
            samples < 1 ||
            samples > 50 ||
            !Number.isInteger(parallel) ||
            parallel < 1 ||
            parallel > 32 ||
            concurrency < 0 ||
            concurrency > 200
          }
          onClick={launch}
        >
          <Play />
          {busy ? '正在创建…' : '开始模型评测'}
        </Button>
      </div>
    </Modal>
  )
}
