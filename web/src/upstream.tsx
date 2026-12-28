import { useEffect, useState } from 'react'
import { api, message } from './types'
import { Button, External, Warning } from './ui'
type Status = {
  state?: string
  active: { version?: string; sha?: string }
  checked?: number
  latest?: string
  error?: string
}
export function HarborUpdate() {
  const [item, show] = useState<Status>(),
    [error, fail] = useState(''),
    [busy, setBusy] = useState(false)
  async function load(force = false) {
    if (force) setBusy(true)
    try {
      show(await api<Status>(force ? 'upstream/check' : 'upstream', force ? {} : undefined))
      fail('')
    } catch (e) {
      fail(message(e))
    } finally {
      if (force) setBusy(false)
    }
  }
  useEffect(() => {
    load()
    const id = setInterval(() => load(), 5000)
    return () => clearInterval(id)
  }, [])
  const state = item?.state || 'checking',
    checking = busy || ['checking', 'installing'].includes(state)
  return (
    <div className="setting wrap">
      <div>
        <b>Harbor 自动更新 · GitHub 默认分支</b>
        <p>
          {
            {
              checking: '检查中',
              installing: '正在独立环境安装并验证',
              updated: '已更新',
              current: '已是最新提交',
              fallback: '检查或安装失败，继续使用可运行版本',
            }[state]
          }
          　{item?.checked ? new Date(item.checked * 1000).toLocaleString() : ''}
        </p>
        {item?.active.sha && (
          <External url={'https://github.com/harbor-framework/harbor/commit/' + item.active.sha}>
            当前 {item.active.version} · {item.active.sha.slice(0, 12)}
          </External>
        )}
        <Warning error={error || item?.error || ''} />
        <small className="block">
          每次启动、打开工作台或刷新页面时检查。更新成功后新作业使用新环境，已有试验不中断。
        </small>
      </div>
      <Button disabled={checking} onClick={() => load(true)}>
        {checking ? '处理中…' : '检查更新'}
      </Button>
    </div>
  )
}
