import { useEffect, useRef, useState } from 'react'
import { api, message } from './types'
import { Button, External, Warning } from './ui'

type UpstreamStatus = {
  state?: string
  active?: { version?: string; sha?: string }
  checked?: number
  latest?: string
  error?: string
  restart_recommended?: boolean
}

export function HarborUpdate({ onUpdated }: { onUpdated?: () => void }) {
  const [item, show] = useState<UpstreamStatus>()
  const [error, fail] = useState('')
  const [busy, setBusy] = useState(false)
  const seq = useRef(0)

  async function load(force = false) {
    const id = ++seq.current
    if (force) setBusy(true)
    try {
      const next = await api<UpstreamStatus>(
        force ? 'upstream/check' : 'upstream',
        force ? {} : undefined,
      )
      if (id !== seq.current) return
      show(next)
      fail('')
      if (next.state === 'updated' && onUpdated) onUpdated()
    } catch (e) {
      if (id !== seq.current) return
      fail(message(e))
    } finally {
      if (force && id === seq.current) setBusy(false)
    }
  }

  useEffect(() => {
    load()
  }, [])

  const state = item?.state || (error ? 'fallback' : 'checking')
  const checking = busy || (!error && ['checking', 'installing'].includes(state))

  useEffect(() => {
    if (!['checking', 'installing'].includes(state) || error) return
    const timer = setInterval(() => load(false), 3000)
    return () => clearInterval(timer)
  }, [state, error])

  const label =
    {
      checking: '检查中',
      installing: '正在独立环境安装并验证',
      updated: '已自动更新到最新提交',
      current: '已是 GitHub 最新提交',
      fallback: '检查或安装失败，继续使用可运行版本',
    }[state] || state

  return (
    <div className="setting wrap">
      <div>
        <b>Harbor 自动更新 · GitHub 默认分支</b>
        <p>
          {label}
          {item?.checked ? ' · ' + new Date(item.checked * 1000).toLocaleString() : ''}
        </p>
        {item?.active?.sha && (
          <External url={'https://github.com/harbor-framework/harbor/commit/' + item.active.sha}>
            当前 {item.active.version} · {item.active.sha.slice(0, 12)}
          </External>
        )}
        {item?.restart_recommended && state === 'updated' && (
          <div className="note">
            已安装新版 Harbor 环境：所有新发起的评测与导入将自动使用新版；重启服务可同步主进程。
          </div>
        )}
        <Warning error={error || item?.error || ''} />
        <small className="block">
          每次启动、打开工作台或刷新页面自动在后台检测并更新 GitHub 最新版，同时自动清理历史冗余缓存。
        </small>
      </div>
      <Button disabled={checking} onClick={() => load(true)}>
        {checking ? '处理中…' : '检查更新'}
      </Button>
    </div>
  )
}
