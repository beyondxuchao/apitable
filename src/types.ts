export interface KV {
  key: string
  value: string
}

export type FieldKind = 'string' | 'number' | 'boolean' | 'object' | 'array' | 'null'

export interface ColumnDef {
  key: string
  title: string
  kind: FieldKind
}

export interface HeaderPair {
  name: string
  value: string
}

export interface FetchResult {
  status: number
  elapsedMs: number
  bytes: number
  contentType: string
  headers: HeaderPair[]
  columns: ColumnDef[]
  rows: Record<string, unknown>[]
  totalRows: number
  returnedRows: number
  root: string
  wrapperKey: string | null
  rawPreview: string
  note: string
}

export interface FieldStat {
  key: string
  title: string
  kind: FieldKind
  sample: string
  ratio: number
}

export interface ExportInfo {
  path: string
  rows: number
  bytes: number
}