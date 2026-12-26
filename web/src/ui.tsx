import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  ArrowUpRight,
  Box,
  ChevronDown,
  ChevronRight,
  CircleDashed,
  Command,
  FileInput,
  FlaskConical,
  LoaderCircle,
  Search,
  SquareTerminal,
  X,
  Orbit,
  Braces,
  Plus,
  ChevronLeft,
} from 'lucide-react'
import { Run, labels, providers, pc, date, dur, goto } from './types'

export function Button({
  children,
  onClick,
  disabled = false,
  kind = '',
  title = '',
  type = 'button',
}: {
  children: ReactNode
  onClick?: () => void
  disabled?: boolean
  kind?: string
  title?: string
  type?: 'button' | 'submit'
}) {
  return (
    <button type={type} title={title} className={'btn ' + kind} onClick={onClick} disabled={disabled}>
      {children}
    </button>
  )
}
export function New({ onClick }: { onClick: () => void }) {
  return (
    <Button kind="primary" onClick={onClick}>
      <Plus />
      新建评测
    </Button>
  )
}
export function PageTitle({
  title,
  sub,
  children,
}: {
  title: string
  sub?: string
  children?: ReactNode
}) {
  return (
    <div className="page-title">
      <div>
        <h1>{title}</h1>
        {sub && <p>{sub}</p>}
      </div>
      <div className="actions">{children}</div>
    </div>
  )
}
export function Picker({
  value,
  set,
  options,
  icon,
  label,
  disabled = false,
}: {
  value: string
  set: (s: string) => void
  options: Record<string, string>
  icon?: ReactNode
  label: string
  disabled?: boolean
}) {
  return (
    <div className={'picker ' + (disabled ? 'disabled' : '')}>
      {icon}
      <span>{options[value] || '请选择'}</span>
      <ChevronDown />
      <select aria-label={label} disabled={disabled} value={value} onChange={(e) => set(e.target.value)}>
        {Object.entries(options).map(([id, text]) => (
          <option key={id} value={id}>
            {text}
          </option>
        ))}
      </select>
    </div>
  )
}
export function Find({
  value,
  set,
  hint = '搜索任务',
}: {
  value: string
  set: (s: string) => void
  hint?: string
}) {
  return (
    <div className="find">
      <Search />
      <input aria-label={hint} placeholder={hint} value={value} onChange={(e) => set(e.target.value)} />
      {value && (
        <button aria-label="清空" onClick={() => set('')}>
          <X />
        </button>
      )}
    </div>
  )
}
export function Badge({ status }: { status: string }) {
  return (
    <span className={'badge ' + status}>
      {['running', 'preparing', 'stopping'].includes(status) ? <LoaderCircle className="spin" /> : <i />}
      {labels[status] || status}
    </span>
  )
}
export function Empty({ children }: { children: ReactNode }) {
  return (
    <div className="empty">
      <Box />
      {children}
    </div>
  )
}
export function Warning({ error }: { error: string }) {
  return error ? (
    <div className="warning" role="alert">
      {error}
    </div>
  ) : null
}
export function Modal({
  title,
  close,
  children,
  wide = false,
}: {
  title: string
  close: () => void
  children: ReactNode
  wide?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const d = ref.current!
    d.showModal()
    return () => d.close()
  }, [])
  return (
    <dialog
      ref={ref}
      className={wide ? 'wide' : ''}
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
    >
      <div className="modal-title">
        <h2>{title}</h2>
        <button className="icon" aria-label="关闭" onClick={close}>
          <X />
        </button>
      </div>
      {children}
    </dialog>
  )
}
export function Agent({ name }: { name: string }) {
  const Icon =
    (
      {
        oracle: FlaskConical,
        nop: CircleDashed,
        submit: FileInput,
        codex: SquareTerminal,
        chatgpt: Orbit,
        claude: Command,
        'switch-codex': Braces,
      } as Record<string, typeof Box>
    )[name] || Box
  return (
    <span className={'agent ' + name}>
      <Icon />
      {providers[name]}
    </span>
  )
}
export function RunsTable({ data, recent = false }: { data: Run[]; recent?: boolean }) {
  const [page, setPage] = useState(0)
  const limit = recent ? 5 : 12,
    last = Math.max(0, Math.ceil(data.length / limit) - 1),
    p = Math.min(page, last)
  if (!data.length) return <Empty>没有符合条件的运行记录</Empty>
  return (
    <>
      <div className="scroll">
        <table>
          <thead>
            <tr>
              <th>评测名称</th>
              <th>执行入口</th>
              <th>状态</th>
              <th>试验数</th>
              <th>通过率</th>
              <th>耗时</th>
              <th>创建时间</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {data.slice(p * limit, (p + 1) * limit).map((r) => (
              <tr key={r.id} className="linkrow" onClick={() => goto('runs/' + r.id)}>
                <td>
                  <a className="rowname" href={'#runs/' + r.id}>
                    {r.name}
                  </a>
                </td>
                <td>
                  <Agent name={r.provider} />
                  <small className="block">
                    {r.mode === 'direct'
                      ? r.raw
                        ? 'Raw 补全'
                        : '基座直测'
                      : r.mode === 'fixed'
                        ? '固定 Agent'
                        : 'Agent 评测'}
                  </small>
                </td>
                <td>
                  <Badge status={r.status} />
                </td>
                <td>{r.count === r.total ? r.count : r.count + ' / ' + r.total}</td>
                <td>
                  <div className="rate">
                    <div className="meter">
                      <span style={{ width: pc(r.rate || 0) }} />
                    </div>
                    {pc(r.rate)}
                  </div>
                </td>
                <td className="muted">{dur(r.seconds)}</td>
                <td className="muted">{date(r.created)}</td>
                <td>
                  <ChevronRight />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!recent && last > 0 && (
        <div className="foot">
          <small>{data.length} 条记录</small>
          <div className="actions">
            <Button disabled={!p} onClick={() => setPage(p - 1)}>
              <ChevronLeft />
            </Button>
            {p + 1} / {last + 1}
            <Button disabled={p === last} onClick={() => setPage(p + 1)}>
              <ChevronRight />
            </Button>
          </div>
        </div>
      )}
    </>
  )
}
export function External({ url, children }: { url: string; children: ReactNode }) {
  return (
    <a className="text-link" href={url} target="_blank" rel="noreferrer">
      {children}
      <ArrowUpRight />
    </a>
  )
}
