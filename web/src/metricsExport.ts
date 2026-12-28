function esc(v: unknown) {
  return String(v)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}
type Sheet = {
  definitions: { id: string; label: string; note: string; unit: string }[]
  shared: number
  reports: {
    agent: string
    provider: string
    id: string
    model: string
    tasks: number
    samples: number
    metrics: Record<string, { value: number | null; n: number }>
    rows: { meta: { model: string; price: string; source: string } }[]
  }[]
}
export function printable(d: Sheet, colors: string[], scope: string, category: string, mode = 'agent') {
  const hdr = d.reports
    .map((r, n) => '<th><i style="background:' + colors[n] + '"></i>' + esc(r.agent) + '</th>')
    .join('')
  const notes = d.reports
    .map(
      (r, n) =>
        '<article><b><i style="background:' +
        colors[n] +
        '"></i>' +
        esc(r.agent) +
        '</b><br>' +
        esc(
          [
            r.provider,
            [...new Set(r.rows.map((x) => x.meta.model).filter(Boolean))].join(', ') ||
              r.model ||
              '默认模型',
            r.tasks + ' 题 × ' + r.samples + ' 次',
            r.id,
          ].join(' · '),
        ) +
        '<br>' +
        esc([...new Set(r.rows.map((x) => x.meta.source + ' / ' + x.meta.price))].join('、')) +
        '</article>',
    )
    .join('')
  const rows = d.definitions
    .map((m) => {
      const max =
        m.unit === '%'
          ? 100
          : Math.max(1e-10, ...d.reports.map((r) => Math.abs(r.metrics[m.id].value || 0)))
      return (
        '<tr><td><b>' +
        esc(m.label) +
        ' ' +
        esc(m.unit) +
        '</b><p>' +
        esc(m.note) +
        '</p></td>' +
        d.reports
          .map((r, n) => {
            const { value: v, n: samples } = r.metrics[m.id]
            return v == null
              ? '<td>— <small>没有完整数据</small></td>'
              : '<td><strong>' +
                  esc(
                    v.toLocaleString('zh-CN', { maximumSignificantDigits: 9 }) +
                      (m.unit === '%' ? '%' : m.unit ? ' ' + m.unit : ''),
                  ) +
                  '</strong><small> n = ' +
                  samples +
                  '</small><div><span style="background:' +
                  colors[n] +
                  ';width:' +
                  Math.min(100, (100 * Math.abs(v)) / max) +
                  '%"></span></div></td>'
          })
          .join('') +
        '</tr>'
      )
    })
    .join('')
  return (
    '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Theseus · 指标清单</title><style>body{margin:3vw auto;padding:0 2vw;max-width:1300px;color:#23273e;font:14px/1.55 system-ui,sans-serif}p,small{font-size:12px;color:#67728d;margin:4px 0}h1{font-size:25px}i{display:inline-block;width:10px;height:10px;border-radius:10px;margin-right:6px}table{text-align:left;border-collapse:collapse;width:100%}th{position:sticky;top:0;background:#f7f8fc}td,th{min-width:140px;max-width:330px;overflow-wrap:anywhere;padding:12px 16px;border-bottom:1px solid #e3e7ef}td:first-child{min-width:220px}td div{height:5px;background:#eff1f8;margin-top:6px}span{display:block;height:100%}section{overflow:auto;max-height:79vh}header{display:flex;gap:10px;flex-wrap:wrap;margin:18px 0}article{border:1px solid #e5e8f0;border-radius:9px;padding:12px;font-size:12px;overflow-wrap:anywhere}article b{font-size:14px}strong{font-size:16px}@media print{section{overflow:visible;max-height:none}th{position:static}tr{break-inside:avoid}*{print-color-adjust:exact}}</style><body><h1>Theseus · ' +
    (mode === 'direct'
      ? '基座模型直测'
      : mode === 'fixed'
        ? '固定 Agent 模型对照'
        : d.reports.length > 1
          ? '多 Agent 横向对比'
          : '单 Agent 原始指标') +
    '</h1><p>' +
    esc(new Date().toLocaleString('zh-CN')) +
    '　' +
    esc(category || '全部分类') +
    '　' +
    (scope === 'common' ? '相同任务与版本' : '各自题集') +
    '　共同任务 ' +
    d.shared +
    ' 题</p><p>按行比较，条长表示原始值，n 为有效样本数。未提供费用时不换算套餐价格。小样本仅供复查。</p><header>' +
    notes +
    '</header><section><table><thead><tr><th>指标与口径</th>' +
    hdr +
    '</tr></thead><tbody>' +
    rows +
    '</tbody></table></section></body></html>'
  )
}
