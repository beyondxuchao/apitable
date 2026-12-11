import { useEffect, useMemo, useRef, useState } from 'react'
import {
  App as AntApp,
  Button,
  Checkbox,
  ConfigProvider,
  DatePicker,
  Drawer,
  Empty,
  Image,
  Input,
  InputNumber,
  Modal,
  Popover,
  Radio,
  Select,
  Space,
  Table,
  Tabs,
  Tag,
  Tooltip,
  theme,
} from 'antd'
import enUS from 'antd/locale/en_US'
import dayjs from 'dayjs'
import {
  CodeOutlined,
  CopyOutlined,
  DeleteOutlined,
  DownloadOutlined,
  HistoryOutlined,
  HolderOutlined,
  MoonOutlined,
  PictureOutlined,
  ReloadOutlined,
  SearchOutlined,
  SendOutlined,
  SettingOutlined,
  StarFilled,
  StarOutlined,
  SunOutlined,
  UnorderedListOutlined,
} from '@ant-design/icons'
import { JsonView, darkStyles, defaultStyles } from 'react-json-view-lite'
import 'react-json-view-lite/dist/index.css'
import { Resizable } from 'react-resizable'
import {
  DndContext,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core'
import {
  SortableContext,
  arrayMove,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { invoke } from '@tauri-apps/api/core'
import { save } from '@tauri-apps/plugin-dialog'
import { openUrl } from '@tauri-apps/plugin-opener'
import RequestPanel from './components/RequestPanel'
import type { ParsedCurl } from './curl'
import type { ColumnDef, ExportInfo, FetchResult, KV } from './types'

const CJK = /[\u4e00-\u9fa5]/

interface HistoryItem {
  id: string
  method: string
  url: string
  query: KV[]
  headers: KV[]
  body: string
  batchMode: boolean
  batchParam: string
  batchValues: string
  starred: boolean
  time: number
}

function textWidth(text: string) {
  let width = 0
  for (const ch of text) width += CJK.test(ch) ? 12 : 7
  return width
}

const URL_PATTERN = /^https?:\/\//i
const IMAGE_PATTERN = /\.(png|jpe?g|gif|webp|bmp|svg|avif)(\?|#|$)/i

type FieldKind = 'number' | 'date' | 'enum' | 'url' | 'image' | 'text'

function parseDate(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    if (value > 1e12 && value < 4.1e12) return value
    if (value > 6.3e8 && value < 4.1e9) return value * 1000
    return null
  }
  const text = String(value ?? '').trim()
  if (!text) return null
  if (/^\d{10}$/.test(text)) {
    const seconds = Number(text) * 1000
    return seconds > 631_152_000_000 && seconds < 4_102_444_800_000 ? seconds : null
  }
  if (/^\d{13}$/.test(text)) {
    const ms = Number(text)
    return ms > 631_152_000_000 && ms < 4_102_444_800_000 ? ms : null
  }
  if (/^\d{4}[-/]\d{1,2}[-/]\d{1,2}/.test(text)) {
    const parsed = Date.parse(text.replace(/\//g, '-'))
    return Number.isNaN(parsed) ? null : parsed
  }
  return null
}

function formatDate(ms: number) {
  const d = new Date(ms)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

function detectKind(rows: Record<string, unknown>[], key: string): FieldKind {
  const sample = rows.slice(0, 120)
  let filled = 0
  let numbers = 0
  let dates = 0
  let urls = 0
  let images = 0
  let totalLength = 0
  const distinct = new Set<string>()

  for (const row of sample) {
    const raw = row[key]
    const text = String(raw ?? '')
    if (!text) continue
    filled += 1
    totalLength += text.length
    distinct.add(text)
    if (URL_PATTERN.test(text)) {
      urls += 1
      if (IMAGE_PATTERN.test(text)) images += 1
      continue
    }
    if (parseDate(raw) !== null) {
      dates += 1
      continue
    }
    if (!Number.isNaN(Number(text))) numbers += 1
  }

  if (!filled) return 'text'
  if (images === filled) return 'image'
  if (urls === filled) return 'url'
  if (dates / filled >= 0.8) return 'date'
  if (numbers / filled >= 0.8) return 'number'
  // 短文本、值域小、且确实有重复值，才视为可分类字段
  if (distinct.size < filled && distinct.size <= 20 && totalLength / filled <= 24) return 'enum'
  return 'text'
}

function columnWidth(title: string, rows: Record<string, unknown>[], key: string, kind: FieldKind) {
  if (kind === 'image') return 96
  if (kind === 'date') return 152

  let widest = textWidth(title)
  const limit = Math.min(rows.length, 40)
  for (let i = 0; i < limit; i += 1) {
    const raw = String(rows[i][key] ?? '')
    if (!raw) continue
    const sample = raw.length > 60 ? raw.slice(0, 60) : raw
    const width = textWidth(sample)
    if (width > widest) widest = width
  }
  return Math.min(380, Math.max(96, widest + 72))
}

async function openExternal(url: string) {
  try {
    await openUrl(url)
  } catch {
    window.open(url, '_blank')
  }
}

function shorten(text: string, max = 90) {
  const oneLine = text.replace(/\r?\n/g, ' ')
  return oneLine.length > max ? oneLine.slice(0, max) + '…' : oneLine
}

function LinkCell({ url, label }: { url: string; label?: string }) {
  return (
    <a
      className="cell-link"
      title={url}
      onClick={(event) => {
        event.preventDefault()
        event.stopPropagation()
        void openExternal(url)
      }}
    >
      {label ?? shorten(url, 60)}
    </a>
  )
}

const imageCache = new Map<string, string>()

/** 同时下载的图片数量上限，避免几百行表格一次发起大量请求。 */
const MAX_IMAGE_REQUESTS = 6
let imagesInFlight = 0
const imageQueue: Array<() => void> = []

function acquireImageSlot(): Promise<void> {
  if (imagesInFlight < MAX_IMAGE_REQUESTS) {
    imagesInFlight += 1
    return Promise.resolve()
  }
  return new Promise((resolve) => {
    imageQueue.push(() => {
      imagesInFlight += 1
      resolve()
    })
  })
}

function releaseImageSlot(): void {
  imagesInFlight -= 1
  const next = imageQueue.shift()
  if (next) next()
}

/** 1x1 透明像素，占位用，避免隐藏的 Image 组件预加载真实图片。 */
const TRANSPARENT_PIXEL =
  'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'

function ImageCell({ url }: { url: string }) {
  const [src, setSrc] = useState<string | null>(() => imageCache.get(url) ?? null)
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  const retrying = useRef(false)

  useEffect(() => {
    if (src || error) return
    let alive = true
    void (async () => {
      await acquireImageSlot()
      try {
        const data = await invoke<string>('fetch_image', { url })
        imageCache.set(url, data)
        if (alive) setSrc(data)
      } catch (e) {
        if (alive) setError(e instanceof Error ? e.message : String(e))
      } finally {
        releaseImageSlot()
      }
    })()
    return () => {
      alive = false
    }
  }, [url, src, error])

  /** 之前失败过的地址，点击时再取一次；成功后这个单元格直接换成缩略图。 */
  const retry = () => {
    if (retrying.current) return
    retrying.current = true
    void (async () => {
      try {
        const data = await invoke<string>('fetch_image', { url })
        imageCache.set(url, data)
        setSrc(data)
        setError(null)
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e))
      } finally {
        retrying.current = false
      }
    })()
  }

  const openPreview = (event: React.MouseEvent) => {
    event.preventDefault()
    event.stopPropagation()
    setOpen(true)
    if (!src) retry()
  }

  if (!src && !error) return <span className="cell-thumb-pending" />

  return (
    <>
      {src ? (
        <img
          className="cell-thumb"
          src={src}
          width={64}
          height={36}
          title="Click to enlarge"
          style={{
            objectFit: 'cover',
            borderRadius: 4,
            border: '1px solid var(--app-border)',
            cursor: 'zoom-in',
          }}
          onClick={openPreview}
        />
      ) : (
        <a
          className="cell-image-link"
          title={error ? `${url}\n${error}` : url}
          onClick={openPreview}
        >
          <PictureOutlined />
          <span>Image</span>
        </a>
      )}
      <Image
        src={src ?? TRANSPARENT_PIXEL}
        style={{ display: 'none' }}
        preview={{
          visible: open,
          src: src ?? url,
          onVisibleChange: (value) => setOpen(value),
        }}
      />
    </>
  )
}

function NumberRangeFilter({ selectedKeys, setSelectedKeys, confirm, clearFilters }: any) {
  const raw = String(selectedKeys?.[0] ?? '')
  const [min = '', max = ''] = raw ? raw.split('~') : []
  return (
    <div className="filter-pop">
      <div className="filter-range">
        <InputNumber
          size="small"
          placeholder="Min"
          value={min === '' ? null : Number(min)}
          onChange={(value) => setSelectedKeys([`${value ?? ''}~${max}`])}
        />
        <InputNumber
          size="small"
          placeholder="Max"
          value={max === '' ? null : Number(max)}
          onChange={(value) => setSelectedKeys([`${min}~${value ?? ''}`])}
        />
      </div>
      <div className="filter-actions">
        <Button size="small" type="primary" onClick={confirm}>
          OK
        </Button>
        <Button
          size="small"
          onClick={() => {
            setSelectedKeys([])
            clearFilters?.()
            confirm()
          }}
        >
          Reset
        </Button>
      </div>
    </div>
  )
}

function DateRangeFilter({ selectedKeys, setSelectedKeys, confirm, clearFilters }: any) {
  const raw = String(selectedKeys?.[0] ?? '')
  const parts = raw.split('~').map(Number)
  const valid = parts.length === 2 && parts[0] > 0 && parts[1] > 0
  return (
    <div className="filter-pop">
      <DatePicker.RangePicker
        size="small"
        style={{ width: 248 }}
        value={valid ? [dayjs(parts[0]), dayjs(parts[1])] : null}
        onChange={(dates) => {
          if (dates && dates[0] && dates[1]) {
            setSelectedKeys([`${dates[0].valueOf()}~${dates[1].valueOf()}`])
          } else {
            setSelectedKeys([])
          }
        }}
      />
      <div className="filter-actions">
        <Button size="small" type="primary" onClick={confirm}>
          OK
        </Button>
        <Button
          size="small"
          onClick={() => {
            setSelectedKeys([])
            clearFilters?.()
            confirm()
          }}
        >
          Reset
        </Button>
      </div>
    </div>
  )
}

const ResizableTitle = (props: any) => {
  const { onResize, width, ...restProps } = props
  if (!width) return <th {...restProps} />
  return (
    <Resizable
      width={width}
      height={0}
      handle={
        <span
          className="react-resizable-handle"
          onClick={(event) => event.stopPropagation()}
        />
      }
      onResize={onResize}
      draggableOpts={{ enableUserSelectHack: false }}
    >
      <th {...restProps} />
    </Resizable>
  )
}

function ColumnRow({
  column,
  checked,
  onToggle,
}: {
  column: ColumnDef
  checked: boolean
  onToggle: () => void
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: column.key,
  })
  return (
    <div
      ref={setNodeRef}
      className={isDragging ? 'col-item dragging' : 'col-item'}
      style={{ transform: CSS.Transform.toString(transform), transition }}
    >
      <span className="col-drag" {...attributes} {...listeners}>
        <HolderOutlined />
      </span>
      <Checkbox checked={checked} onChange={onToggle}>
        {column.title}
      </Checkbox>
    </div>
  )
}

function Cell({ value }: { value: unknown }) {
  const raw = value === null || value === undefined ? '' : String(value)
  if (!raw) return <span className="cell-empty">—</span>

  if (URL_PATTERN.test(raw)) {
    if (IMAGE_PATTERN.test(raw)) return <ImageCell url={raw} />
    return <LinkCell url={raw} />
  }

  const node = <span className="cell-text">{shorten(raw)}</span>
  const needsTip = raw.length > 90 || raw.includes('\n')
  return needsTip ? (
    <Tooltip title={<div className="tip-pre">{raw}</div>} placement="topLeft">
      {node}
    </Tooltip>
  ) : (
    node
  )
}

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`
}

function stamp() {
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`
}

interface WorkspaceProps {
  dark: boolean
  onToggleTheme: () => void
}

function Workspace({ dark, onToggleTheme }: WorkspaceProps) {
  const { message } = AntApp.useApp()
  const [method, setMethod] = useState('GET')
  const [url, setUrl] = useState('https://api.bilibili.com/x/web-interface/popular?ps=5&pn=1')
  const [query, setQuery] = useState<KV[]>([{ key: '', value: '' }])
  const [headers, setHeaders] = useState<KV[]>([{ key: 'Accept', value: 'application/json' }])
  const [body, setBody] = useState('')
  const [maxRows, setMaxRows] = useState(500)
  const [batchMode, setBatchMode] = useState(false)
  const [batchParam, setBatchParam] = useState('sid')
  const [batchValues, setBatchValues] = useState('')
  const [paginateMode, setPaginateMode] = useState(false)
  const [pageParam, setPageParam] = useState('page')
  const [pageSizeParam, setPageSizeParam] = useState('size')
  const [variables, setVariables] = useState<KV[]>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('variables') || '[]')
      return saved.length ? saved : [{ key: '', value: '' }]
    } catch {
      return [{ key: '', value: '' }]
    }
  })

  const [loading, setLoading] = useState(false)
  const [result, setResult] = useState<FetchResult | null>(null)
  const [hidden, setHidden] = useState<string[]>([])
  const [error, setError] = useState('')
  const [keyword, setKeyword] = useState('')
  const [pageSize, setPageSize] = useState(50)
  const [currentPage, setCurrentPage] = useState(1)
  const [widths, setWidths] = useState<Record<string, number>>(() => {
    try {
      return JSON.parse(localStorage.getItem('colWidths') || '{}')
    } catch {
      return {}
    }
  })
  const [columnKeyword, setColumnKeyword] = useState('')
  const [columnOrder, setColumnOrder] = useState<string[]>(() => {
    try {
      return JSON.parse(localStorage.getItem('columnOrder') || '[]')
    } catch {
      return []
    }
  })
  const [history, setHistory] = useState<HistoryItem[]>(() => {
    try {
      return JSON.parse(localStorage.getItem('requestHistory') || '[]')
    } catch {
      return []
    }
  })
  const [historyOpen, setHistoryOpen] = useState(false)
  const [historyKeyword, setHistoryKeyword] = useState('')
  const [autoRefresh, setAutoRefresh] = useState(0)
  const [exportOpen, setExportOpen] = useState(false)
  const [exportRange, setExportRange] = useState<'view' | 'all'>('view')
  const [exportFormat, setExportFormat] = useState<'csv' | 'json'>('csv')
  const [exportDelimiter, setExportDelimiter] = useState(',')
  const [exportEncoding, setExportEncoding] = useState<'utf8' | 'gbk'>('utf8')
  const [exportNull, setExportNull] = useState('')
  const [pendingSend, setPendingSend] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [rawOpen, setRawOpen] = useState(false)
  const [rawText, setRawText] = useState('')
  const [rawTab, setRawTab] = useState('body')
  const [detailRow, setDetailRow] = useState<Record<string, unknown> | null>(null)

  const rows = useMemo<Record<string, unknown>[]>(
    () => (result?.rows ?? []).map((row, index) => ({ ...row, __idx: index })),
    [result],
  )

  const filteredRows = useMemo(() => {
    const kw = keyword.trim().toLowerCase()
    if (!kw) return rows
    return rows.filter((row) =>
      Object.keys(row).some(
        (key) => key !== '__idx' && String(row[key] ?? '').toLowerCase().includes(kw),
      ),
    )
  }, [rows, keyword])

  const orderedColumns = useMemo(() => {
    if (!result) return []
    const byKey = new Map(result.columns.map((col) => [col.key, col]))
    const ordered = columnOrder
      .map((key) => byKey.get(key))
      .filter((col): col is (typeof result.columns)[number] => Boolean(col))
    const rest = result.columns.filter((col) => !columnOrder.includes(col.key))
    return [...ordered, ...rest]
  }, [result, columnOrder])

  const columns: any[] = useMemo(() => {
    if (!result) return []
    return orderedColumns
      .filter((col) => !hidden.includes(col.key))
      .map((col, index) => {
        const kind = detectKind(rows, col.key)
        const base: any = {
          title: col.title,
          dataIndex: col.key,
          key: col.key,
          ellipsis: true,
          width: widths[col.key] ?? columnWidth(col.title, rows, col.key, kind),
          fixed: index === 0 ? 'left' : undefined,
          onHeaderCell: (column: any) => ({
            width: column.width,
            onResize: (_event: any, { size }: any) => {
              const next = Math.max(80, Math.round(size.width))
              setWidths((prev) => {
                const merged = { ...prev, [col.key]: next }
                localStorage.setItem('colWidths', JSON.stringify(merged))
                return merged
              })
            },
          }),
          render: (text: unknown) => <Cell value={text} />,
        }

        if (kind === 'number') {
          base.sorter = (a: any, b: any) => Number(a[col.key]) - Number(b[col.key])
          base.filterDropdown = (props: any) => <NumberRangeFilter {...props} />
          base.onFilter = (value: any, record: any) => {
            const [min, max] = String(value).split('~').map(Number)
            const number = Number(record[col.key])
            if (Number.isNaN(number)) return false
            if (!Number.isNaN(min) && number < min) return false
            if (!Number.isNaN(max) && number > max) return false
            return true
          }
        } else if (kind === 'date') {
          base.sorter = (a: any, b: any) =>
            (parseDate(a[col.key]) ?? 0) - (parseDate(b[col.key]) ?? 0)
          base.filterDropdown = (props: any) => <DateRangeFilter {...props} />
          base.onFilter = (value: any, record: any) => {
            const [start, end] = String(value).split('~').map(Number)
            const time = parseDate(record[col.key])
            return time !== null && time >= start && time <= end
          }
          base.render = (text: unknown) => {
            const time = parseDate(text)
            return time === null ? (
              <Cell value={text} />
            ) : (
              <span className="cell-date" title={String(text)}>
                {formatDate(time)}
              </span>
            )
          }
        } else if (kind === 'enum') {
          const distinct = new Map<string, number>()
          for (const row of rows) {
            const text = String(row[col.key] ?? '')
            if (text) distinct.set(text, (distinct.get(text) ?? 0) + 1)
          }
          base.sorter = (a: any, b: any) =>
            String(a[col.key] ?? '').localeCompare(String(b[col.key] ?? ''), 'en')
          base.filters = [...distinct.entries()]
            .slice(0, 40)
            .map(([text]) => ({ text, value: text }))
          base.onFilter = (value: any, record: any) => String(record[col.key] ?? '') === value
        }

        return base
      })
  }, [result, hidden, rows, widths, orderedColumns])

  const stats = useMemo(() => {
    if (!result) return []
    const total = result.rows.length || 1
    return result.columns.map((col) => {
      let filled = 0
      let sample = ''
      for (const row of result.rows) {
        const text = String(row[col.key] ?? '')
        if (text) {
          filled += 1
          if (!sample) sample = text
        }
      }
      return { key: col.key, title: col.title, kind: col.kind, sample, ratio: filled / total }
    })
  }, [result])

  const persistHistory = (next: HistoryItem[]) => {
    setHistory(next)
    localStorage.setItem('requestHistory', JSON.stringify(next))
  }

  const saveHistory = () => {
    const trimmedUrl = url.trim()
    const existing = history.find((item) => item.method === method && item.url === trimmedUrl)
    const entry: HistoryItem = {
      id: `${Date.now()}`,
      method,
      url: trimmedUrl,
      query,
      headers,
      body,
      batchMode,
      batchParam,
      batchValues,
      starred: existing?.starred ?? false,
      time: Date.now(),
    }
    const next = [
      entry,
      ...history.filter((item) => !(item.method === method && item.url === trimmedUrl)),
    ].slice(0, 30)
    persistHistory(next)
  }

  const applyHistory = (item: HistoryItem) => {
    setMethod(item.method)
    setUrl(item.url)
    setQuery(item.query.length ? item.query : [{ key: '', value: '' }])
    setHeaders(item.headers.length ? item.headers : [{ key: '', value: '' }])
    setBody(item.body)
    setBatchMode(item.batchMode)
    setBatchParam(item.batchParam)
    setBatchValues(item.batchValues)
    setHistoryOpen(false)
    setPendingSend(true)
  }

  const toggleStar = (id: string) => {
    persistHistory(
      history.map((item) => (item.id === id ? { ...item, starred: !item.starred } : item)),
    )
  }

  const removeHistory = (id: string) => {
    persistHistory(history.filter((item) => item.id !== id))
  }

  const applyVars = (text: string) => {
    if (!variables.length || !text) return text
    let output = text
    for (const item of variables) {
      const name = item.key.trim()
      if (!name) continue
      output = output.split(`{{${name}}}`).join(item.value)
    }
    return output
  }

  const send = async (options?: { refresh?: boolean; silent?: boolean }) => {
    const refresh = Boolean(options?.refresh)
    const silent = Boolean(options?.silent)
    if (!url.trim()) {
      message.warning('Set the request URL first')
      setSettingsOpen(true)
      return
    }
    setLoading(true)
    setError('')
    try {
      const payload = {
        method,
        url: applyVars(url.trim()),
        query: query
          .filter((item) => item.key.trim())
          .map((item) => ({ ...item, value: applyVars(item.value) })),
        headers: headers
          .filter((item) => item.key.trim())
          .map((item) => ({ ...item, value: applyVars(item.value) })),
        body: body.trim() ? applyVars(body) : null,
        maxRows,
      }
      const res = await (async () => {
        if (paginateMode) {
          if (!pageParam.trim()) {
            throw new Error('Set the page parameter name first')
          }
          return invoke<FetchResult>('fetch_pages', {
            spec: payload,
            pageParam: pageParam.trim(),
            pageSizeParam: pageSizeParam.trim() || null,
            maxPages: 20,
          })
        }
        if (!batchMode) {
          return invoke<FetchResult>('fetch_api', { spec: payload })
        }
        const values = batchValues
          .split(/[\s,，]+/)
          .map((item) => item.trim())
          .filter(Boolean)
        if (!batchParam.trim()) {
          throw new Error('Set the batch parameter name first')
        }
        if (!values.length) {
          throw new Error('Paste batch values first')
        }
        return invoke<FetchResult>('fetch_batch', {
          spec: payload,
          param: batchParam.trim(),
          values,
        })
      })()
      setResult(res)
      if (refresh) {
        const maxPage = Math.max(1, Math.ceil(res.returnedRows / pageSize))
        if (currentPage > maxPage) setCurrentPage(maxPage)
      } else {
        setHidden([])
        setKeyword('')
        setCurrentPage(1)
        setSettingsOpen(false)
      }
      saveHistory()
      if (!silent) {
        message.success(`Detected ${res.columns.length} fields, ${res.totalRows} rows`)
      }
    } catch (e) {
      const text = typeof e === 'string' ? e : String(e)
      setError(text)
      if (!refresh) setSettingsOpen(false)
      if (!silent) {
        message.error('Request failed, see the message above')
      }
    } finally {
      setLoading(false)
    }
  }

  const sendRef = useRef(send)
  sendRef.current = send
  const loadingRef = useRef(loading)
  loadingRef.current = loading

  useEffect(() => {
    if (!autoRefresh) return
    const timer = window.setInterval(() => {
      if (!loadingRef.current) {
        void sendRef.current({ refresh: true, silent: true })
      }
    }, autoRefresh * 1000)
    return () => window.clearInterval(timer)
  }, [autoRefresh])

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
        event.preventDefault()
        void sendRef.current()
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [])

  const runExport = async () => {
    if (!result) return
    try {
      const path = await save({
        defaultPath: `api-data-${stamp()}.${exportFormat}`,
        filters:
          exportFormat === 'json'
            ? [{ name: 'JSON', extensions: ['json'] }]
            : [{ name: 'CSV', extensions: ['csv'] }],
      })
      if (!path) return

      const columns =
        exportRange === 'view'
          ? result.columns.filter((col) => !hidden.includes(col.key)).map((col) => col.key)
          : result.columns.map((col) => col.key)
      const rowIndexes =
        exportRange === 'view' ? filteredRows.map((row) => Number(row.__idx)) : null

      const info = await invoke<ExportInfo>('export_view', {
        path,
        format: exportFormat,
        options: {
          delimiter: exportDelimiter,
          encoding: exportEncoding,
          bom: true,
          nullValue: exportNull,
          columns,
          rowIndexes,
        },
      })
      message.success(`Saved ${info.rows} rows (${formatBytes(info.bytes)})`)
      setExportOpen(false)
    } catch (e) {
      message.error(typeof e === 'string' ? e : String(e))
    }
  }

  const openRaw = async () => {
    try {
      const text = await invoke<string>('get_raw')
      setRawText(text)
      setRawTab(text.length > 500_000 ? 'raw' : 'body')
      setRawOpen(true)
    } catch (e) {
      message.error(typeof e === 'string' ? e : String(e))
    }
  }

  const copyRaw = async () => {
    try {
      await navigator.clipboard.writeText(rawText)
      message.success('Copied')
    } catch {
      message.error('Copy failed')
    }
  }

  const downloadRaw = async () => {
    try {
      const path = await save({
        defaultPath: `response-${stamp()}.json`,
        filters: [{ name: 'JSON', extensions: ['json'] }],
      })
      if (!path) return
      const size = await invoke<number>('save_text', { path, content: rawText })
      message.success(`Saved ${formatBytes(size)}`)
    } catch (e) {
      message.error(typeof e === 'string' ? e : String(e))
    }
  }

  const rawJson = useMemo(() => {
    if (!rawText) return null
    try {
      return JSON.parse(rawText)
    } catch {
      return null
    }
  }, [rawText])

  const importCurl = (parsed: ParsedCurl) => {
    setMethod(parsed.method)
    setUrl(parsed.url)
    setQuery(parsed.query)
    setHeaders(parsed.headers)
    setBody(parsed.body)
    message.success('cURL imported')
  }

  const toggleField = (key: string) => {
    setHidden((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]))
  }

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }))

  const handleColumnDragEnd = (event: DragEndEvent) => {
    const { active, over } = event
    if (!over || active.id === over.id) return
    const keys = orderedColumns.map((col) => col.key)
    const from = keys.indexOf(String(active.id))
    const to = keys.indexOf(String(over.id))
    if (from === -1 || to === -1) return
    const next = arrayMove(keys, from, to)
    setColumnOrder(next)
    localStorage.setItem('columnOrder', JSON.stringify(next))
  }

  const visibleColumns = orderedColumns.filter(
    (col) =>
      !columnKeyword.trim() ||
      col.title.toLowerCase().includes(columnKeyword.trim().toLowerCase()),
  )

  const allVisible = result ? hidden.length === 0 : true
  const someVisible = result ? hidden.length > 0 && hidden.length < result.columns.length : false

  const columnPanel = result ? (
    <div className="col-panel">
      <Input
        size="small"
        allowClear
        prefix={<SearchOutlined />}
        placeholder="Search fields"
        value={columnKeyword}
        onChange={(event) => setColumnKeyword(event.target.value)}
      />
      <div className="col-panel-head">
        <Checkbox
          checked={allVisible}
          indeterminate={someVisible}
          onChange={(event) =>
            setHidden(event.target.checked ? [] : result.columns.map((c) => c.key))
          }
        >
          All fields
        </Checkbox>
      </div>
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        onDragEnd={handleColumnDragEnd}
      >
        <SortableContext
          items={visibleColumns.map((col) => col.key)}
          strategy={verticalListSortingStrategy}
        >
          <div className="col-panel-list">
            {visibleColumns.map((col) => (
              <ColumnRow
                key={col.key}
                column={col}
                checked={!hidden.includes(col.key)}
                onToggle={() => toggleField(col.key)}
              />
            ))}
          </div>
        </SortableContext>
      </DndContext>
    </div>
  ) : null

  const tabTools = result ? (
    <div className="tab-tools">
      <Button
        size="small"
        icon={<ReloadOutlined />}
        loading={loading}
        onClick={() => void send({ refresh: true })}
      />
      <Select
        size="small"
        value={autoRefresh}
        onChange={(value) => setAutoRefresh(Number(value))}
        options={[
          { value: 0, label: 'Off' },
          { value: 30, label: '30s' },
          { value: 60, label: '1min' },
          { value: 300, label: '5min' },
        ]}
        style={{ width: 84 }}
      />
      <Input
        size="small"
        allowClear
        prefix={<SearchOutlined />}
        placeholder="Filter rows"
        value={keyword}
        onChange={(event) => {
          setKeyword(event.target.value)
          setCurrentPage(1)
        }}
        style={{ width: 180 }}
      />
      {keyword && (
        <span className="hit-text">
          {filteredRows.length}/{result.returnedRows}
        </span>
      )}
      <Popover trigger="click" placement="bottomRight" content={columnPanel} title={null}>
        <Button size="small" icon={<UnorderedListOutlined />}>
          Columns
        </Button>
      </Popover>
      <Button size="small" icon={<CodeOutlined />} onClick={openRaw}>
        Raw
      </Button>
    </div>
  ) : null

  const sortedHistory = useMemo(() => {
    const keyword = historyKeyword.trim().toLowerCase()
    const sorted = [...history].sort(
      (a, b) => Number(b.starred) - Number(a.starred) || b.time - a.time,
    )
    if (!keyword) return sorted
    return sorted.filter(
      (item) =>
        item.url.toLowerCase().includes(keyword) || item.method.toLowerCase().includes(keyword),
    )
  }, [history, historyKeyword])

  useEffect(() => {
    if (!pendingSend) return
    setPendingSend(false)
    void send()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingSend])

  useEffect(() => {
    localStorage.setItem('variables', JSON.stringify(variables))
  }, [variables])

  const historyDrawer = (
    <Drawer
      title="History"
      width={420}
      open={historyOpen}
      onClose={() => setHistoryOpen(false)}
      styles={{ body: { padding: 12, display: 'flex', flexDirection: 'column', gap: 8 } }}
      extra={
        <Button
          size="small"
          type="text"
          danger
          disabled={!history.length}
          onClick={() => persistHistory([])}
        >
          Clear all
        </Button>
      }
    >
      <Input
        size="small"
        allowClear
        prefix={<SearchOutlined />}
        placeholder="Search history"
        value={historyKeyword}
        onChange={(event) => setHistoryKeyword(event.target.value)}
      />
      <div className="history-list">
        {sortedHistory.length === 0 ? (
          <div className="history-empty">No requests yet</div>
        ) : (
          sortedHistory.map((item) => (
            <div className="history-item" key={item.id}>
              <button type="button" className="history-main" onClick={() => applyHistory(item)}>
                <span className="history-method">{item.method}</span>
                <span className="history-url" title={item.url}>
                  {item.url.replace(/^https?:\/\//, '')}
                </span>
              </button>
              <span className="history-time">
                {new Date(item.time).toLocaleTimeString('en-US', {
                  hour: '2-digit',
                  minute: '2-digit',
                })}
              </span>
              <Button
                size="small"
                type="text"
                icon={
                  item.starred ? <StarFilled style={{ color: '#f5a623' }} /> : <StarOutlined />
                }
                onClick={() => toggleStar(item.id)}
              />
              <Button
                size="small"
                type="text"
                icon={<DeleteOutlined />}
                onClick={() => removeHistory(item.id)}
              />
            </div>
          ))
        )}
      </div>
    </Drawer>
  )

  return (
    <div className="app">
      <header className="toolbar">
        <div className="spacer" />
        <Tooltip title="History" placement="bottomRight">
          <Button type="text" icon={<HistoryOutlined />} onClick={() => setHistoryOpen(true)} />
        </Tooltip>
        <Tooltip title={dark ? 'Light mode' : 'Dark mode'} placement="bottomRight">
          <Button
            type="text"
            icon={dark ? <SunOutlined /> : <MoonOutlined />}
            onClick={onToggleTheme}
          />
        </Tooltip>
        <Tooltip title="Settings" placement="bottomRight">
          <Button type="text" icon={<SettingOutlined />} onClick={() => setSettingsOpen(true)} />
        </Tooltip>
        <span className="toolbar-divider" />
        <Button type="primary" icon={<SendOutlined />} loading={loading} onClick={() => void send()}>
          Send
        </Button>
        <Button icon={<DownloadOutlined />} disabled={!result} onClick={() => setExportOpen(true)}>
          Export
        </Button>
      </header>

      <div className="content">
        {error && (
          <div className="error-bar">
            <span className="error-text">{error}</span>
            <Button type="link" size="small" onClick={() => setError('')}>
              Dismiss
            </Button>
          </div>
        )}

        {!result ? (
          <div className="placeholder">
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={
                <div className="empty-block">
                  <div className="empty-title">No data yet</div>
                  <div className="meta-line">
                    Set an endpoint in Settings, then hit Send to analyze fields and build the table
                  </div>
                  <Button
                    type="primary"
                    icon={<SettingOutlined />}
                    onClick={() => setSettingsOpen(true)}
                  >
                    Configure
                  </Button>
                </div>
              }
            />
          </div>
        ) : (
          <>
            <div className="summary-row">
              <Tag bordered={false} color={result.status < 400 ? 'success' : 'error'}>
                HTTP {result.status}
              </Tag>
              <Tag bordered={false}>{result.elapsedMs} ms</Tag>
              <Tag bordered={false}>{formatBytes(result.bytes)}</Tag>
              <Tag bordered={false}>{result.totalRows} rows</Tag>
              <Tag bordered={false}>{result.columns.length} fields</Tag>
              {result.wrapperKey && <Tag bordered={false}>in “{result.wrapperKey}”</Tag>}
              {result.note && <span className="meta-line">{result.note}</span>}
            </div>

            <div className="result-card">
              <Tabs
                className="result-tabs"
                activeKey="data"
                tabBarExtraContent={{ right: tabTools }}
                items={[
                  {
                    key: 'data',
                    label: 'Data',
                    children: (
                      <div className="table-wrap">
                        <Table
                          size="middle"
                          columns={columns}
                          dataSource={filteredRows}
                          rowKey="__idx"
components={{ header: { cell: ResizableTitle } }}
                            onRow={(record) => ({
                              onClick: () => {
                                const { __idx, ...rest } = record as any
                                setDetailRow(rest)
                              },
                            })}
                            scroll={{ x: 'max-content', y: 'calc(100vh - 250px)' }}
                          pagination={{
                            current: currentPage,
                            pageSize,
                            size: 'small',
                            showSizeChanger: true,
                            pageSizeOptions: ['20', '50', '100', '200'],
                            onChange: (page, size) => {
                              setCurrentPage(size !== pageSize ? 1 : page)
                              setPageSize(size)
                              // antd 的分页尺寸选择器是带搜索框的 Select，
                              // 选中后焦点会留在空输入框里，视觉上像光标卡住
                              window.setTimeout(() => {
                                const active = document.activeElement
                                if (active instanceof HTMLElement && active.closest('.ant-pagination')) {
                                  active.blur()
                                }
                              }, 0)
                            },
                            showTotal: (total) => `${total} rows`,
                          }}
                          locale={{
                            emptyText: (
                              <Empty
                                image={Empty.PRESENTED_IMAGE_SIMPLE}
                                description={keyword ? 'No matching rows' : 'No fields to show'}
                              />
                            ),
                          }}
                        />
                      </div>
                    ),
                  },
                ]}
              />
            </div>
          </>
        )}
      </div>

      <RequestPanel
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        method={method}
        onMethod={setMethod}
        url={url}
        onUrl={setUrl}
        query={query}
        onQuery={setQuery}
        headers={headers}
        onHeaders={setHeaders}
        body={body}
        onBody={setBody}
        variables={variables}
        onVariables={setVariables}
        maxRows={maxRows}
        onMaxRows={setMaxRows}
        batchMode={batchMode}
        onBatchMode={setBatchMode}
        batchParam={batchParam}
        onBatchParam={setBatchParam}
        batchValues={batchValues}
        onBatchValues={setBatchValues}
        paginateMode={paginateMode}
        onPaginateMode={setPaginateMode}
        pageParam={pageParam}
        onPageParam={setPageParam}
        pageSizeParam={pageSizeParam}
        onPageSizeParam={setPageSizeParam}
        result={result}
        stats={stats}
        loading={loading}
        onSend={send}
        onImport={importCurl}
      />

      <Modal
        title="Export"
        open={exportOpen}
        onCancel={() => setExportOpen(false)}
        onOk={runExport}
        okText="Export"
        width={480}
      >
        <div className="form-label">Range</div>
        <Radio.Group
          value={exportRange}
          onChange={(event) => setExportRange(event.target.value)}
        >
          <Radio.Button value="view">Current view</Radio.Button>
          <Radio.Button value="all">All rows</Radio.Button>
        </Radio.Group>

        <div className="form-label">Format</div>
        <Radio.Group
          value={exportFormat}
          onChange={(event) => setExportFormat(event.target.value)}
        >
          <Radio.Button value="csv">CSV</Radio.Button>
          <Radio.Button value="json">JSON</Radio.Button>
        </Radio.Group>

        {exportFormat === 'csv' && (
          <>
            <div className="form-label">Delimiter</div>
            <Radio.Group
              value={exportDelimiter}
              onChange={(event) => setExportDelimiter(event.target.value)}
            >
              <Radio.Button value=",">Comma</Radio.Button>
              <Radio.Button value=";">Semicolon</Radio.Button>
              <Radio.Button value={'\t'}>Tab</Radio.Button>
            </Radio.Group>

            <div className="form-label">Encoding</div>
            <Radio.Group
              value={exportEncoding}
              onChange={(event) => setExportEncoding(event.target.value)}
            >
              <Radio.Button value="utf8">UTF-8 (BOM)</Radio.Button>
              <Radio.Button value="gbk">GBK</Radio.Button>
            </Radio.Group>

            <div className="form-label">Empty values</div>
            <Radio.Group value={exportNull} onChange={(event) => setExportNull(event.target.value)}>
              <Radio.Button value="">Blank</Radio.Button>
              <Radio.Button value="NULL">NULL</Radio.Button>
            </Radio.Group>
          </>
        )}

        <div className="meta-line" style={{ marginTop: 16 }}>
          Current view exports the visible columns of the filtered rows.
        </div>
      </Modal>

      <Modal
        title="Response"
        open={rawOpen}
        onCancel={() => setRawOpen(false)}
        footer={null}
        width={920}
        styles={{ body: { maxHeight: '72vh', overflow: 'hidden' } }}
      >
        <Tabs
          size="small"
          activeKey={rawTab}
          onChange={(key) => setRawTab(String(key))}
          tabBarExtraContent={{
            right: (
              <Space size={6}>
                <Button size="small" icon={<CopyOutlined />} onClick={copyRaw}>
                  Copy
                </Button>
                <Button size="small" icon={<DownloadOutlined />} onClick={downloadRaw}>
                  Save
                </Button>
              </Space>
            ),
          }}
          items={[
            {
              key: 'body',
              label: 'Body',
              children:
                rawJson !== null && rawText.length <= 500_000 ? (
                  <div className="json-view">
                    <JsonView
                      data={rawJson}
                      shouldExpandNode={(level) => level < 2}
                      style={dark ? darkStyles : defaultStyles}
                    />
                  </div>
                ) : (
                  <pre className="raw-view">{rawText}</pre>
                ),
            },
            {
              key: 'raw',
              label: 'Raw',
              children: <pre className="raw-view">{rawText}</pre>,
            },
            {
              key: 'headers',
              label: `Headers ${result?.headers.length ?? 0}`,
              children: (
                <Table
                  size="small"
                  rowKey={(row) => `${row.name}:${row.value}`}
                  pagination={false}
                  dataSource={result?.headers ?? []}
                  columns={[
                    { title: 'Header', dataIndex: 'name', width: 240 },
                    { title: 'Value', dataIndex: 'value' },
                  ]}
                  scroll={{ y: 360 }}
                />
              ),
            },
          ]}
        />
      </Modal>

      <Drawer
        title="Row detail"
        width={560}
        open={!!detailRow}
        onClose={() => setDetailRow(null)}
        styles={{ body: { padding: 12 } }}
      >
        {detailRow && (
          <div className="json-view" style={{ maxHeight: 'calc(100vh - 120px)' }}>
            <JsonView
              data={detailRow}
              shouldExpandNode={() => true}
              style={dark ? darkStyles : defaultStyles}
            />
          </div>
        )}
      </Drawer>

      {historyDrawer}
      </div>
  )
}

export default function App() {
  const [dark, setDark] = useState(() => {
    const saved = localStorage.getItem('theme')
    if (saved) return saved === 'dark'
    return window.matchMedia('(prefers-color-scheme: dark)').matches
  })

  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light'
    localStorage.setItem('theme', dark ? 'dark' : 'light')
    invoke('set_theme', { dark }).catch(() => undefined)
  }, [dark])

  return (
    <ConfigProvider
      locale={enUS}
      theme={{
        algorithm: dark ? theme.darkAlgorithm : theme.defaultAlgorithm,
        token: {
          borderRadius: 6,
          colorPrimary: dark ? '#4c8dff' : '#2b5fd9',
          colorBgLayout: dark ? '#141414' : '#f5f5f5',
        },
      }}
    >
      <AntApp>
        <Workspace dark={dark} onToggleTheme={() => setDark((value) => !value)} />
      </AntApp>
    </ConfigProvider>
  )
}