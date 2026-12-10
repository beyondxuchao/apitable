import { useMemo, useState } from 'react'
import { Button, Input } from 'antd'
import { CheckOutlined, DeleteOutlined, EditOutlined, PlusOutlined } from '@ant-design/icons'
import type { KV } from '../types'

interface Props {
  rows: KV[]
  onChange: (rows: KV[]) => void
  keyPlaceholder?: string
  valuePlaceholder?: string
}

function toText(rows: KV[]) {
  return rows
    .filter((row) => row.key.trim() || row.value.trim())
    .map((row) => `${row.key}=${row.value}`)
    .join('\n')
}

function parseText(text: string): KV[] {
  const chunks = text.includes('\n') ? text.split(/\r?\n/) : text.split('&')
  const result: KV[] = []
  for (const chunk of chunks) {
    let line = chunk.trim()
    if (!line || line.startsWith('#')) continue
    if (line.startsWith('?')) line = line.slice(1)
    if (!line) continue
    const index = line.indexOf('=')
    if (index === -1) result.push({ key: line, value: '' })
    else result.push({ key: line.slice(0, index).trim(), value: line.slice(index + 1).trim() })
  }
  return result
}

export default function KvEditor({
  rows,
  onChange,
  keyPlaceholder = 'Key',
  valuePlaceholder = 'Value',
}: Props) {
  const [bulk, setBulk] = useState(false)
  const [draft, setDraft] = useState('')

  const count = useMemo(() => rows.filter((row) => row.key.trim()).length, [rows])

  const update = (index: number, patch: Partial<KV>) => {
    onChange(rows.map((row, i) => (i === index ? { ...row, ...patch } : row)))
  }

  const remove = (index: number) => {
    const next = rows.filter((_, i) => i !== index)
    onChange(next.length ? next : [{ key: '', value: '' }])
  }

  const enterBulk = () => {
    setDraft(toText(rows))
    setBulk(true)
  }

  const applyBulk = () => {
    const parsed = parseText(draft)
    onChange(parsed.length ? parsed : [{ key: '', value: '' }])
    setBulk(false)
  }

  if (bulk) {
    return (
      <div className="kv-editor">
        <Input.TextArea
          value={draft}
          className="body-input"
          autoSize={{ minRows: 8, maxRows: 16 }}
          placeholder={'key=value\nkey2=value2\n\n或直接粘贴 a=1&b=2'}
          onChange={(event) => setDraft(event.target.value)}
        />
        <div className="kv-footer">
          <Button size="small" type="primary" icon={<CheckOutlined />} onClick={applyBulk}>
            Apply {draft.trim() ? `(${parseText(draft).length})` : ''}
          </Button>
          <Button size="small" onClick={() => setBulk(false)}>
            Cancel
          </Button>
          <span className="meta-line">One per line, or paste a query string</span>
        </div>
      </div>
    )
  }

  return (
    <div className="kv-editor">
      {rows.map((row, index) => (
        <div className="kv-row" key={index}>
          <Input
            size="small"
            value={row.key}
            placeholder={keyPlaceholder}
            onChange={(event) => update(index, { key: event.target.value })}
          />
          <Input
            size="small"
            value={row.value}
            placeholder={valuePlaceholder}
            onChange={(event) => update(index, { value: event.target.value })}
          />
          <Button
            size="small"
            type="text"
            icon={<DeleteOutlined />}
            onClick={() => remove(index)}
          />
        </div>
      ))}
      <div className="kv-footer">
        <Button
          size="small"
          type="link"
          icon={<PlusOutlined />}
          className="kv-add"
          onClick={() => onChange([...rows, { key: '', value: '' }])}
        >
          Add row
        </Button>
        <Button size="small" type="link" icon={<EditOutlined />} onClick={enterBulk}>
          Bulk edit{count ? ` (${count})` : ''}
        </Button>
      </div>
    </div>
  )
}