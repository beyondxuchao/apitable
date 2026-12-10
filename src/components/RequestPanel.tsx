import { App as AntApp, Button, Drawer, Input, InputNumber, Modal, Select, Switch, Table, Tabs, Tag } from 'antd'
import { ImportOutlined } from '@ant-design/icons'
import { useState } from 'react'
import KvEditor from './KvEditor'
import { parseCurl, type ParsedCurl } from '../curl'
import type { FetchResult, FieldStat, KV } from '../types'

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'].map((m) => ({
  value: m,
  label: m,
}))

const KIND_COLOR: Record<string, string> = {
  number: 'blue',
  boolean: 'orange',
  array: 'purple',
  object: 'geekblue',
  string: 'default',
  null: 'default',
}

interface Props {
  open: boolean
  onClose: () => void
  method: string
  onMethod: (value: string) => void
  url: string
  onUrl: (value: string) => void
  query: KV[]
  onQuery: (rows: KV[]) => void
  headers: KV[]
  onHeaders: (rows: KV[]) => void
  body: string
  onBody: (value: string) => void
  variables: KV[]
  onVariables: (rows: KV[]) => void
  maxRows: number
  onMaxRows: (value: number) => void
  batchMode: boolean
  onBatchMode: (value: boolean) => void
  batchParam: string
  onBatchParam: (value: string) => void
  batchValues: string
  onBatchValues: (value: string) => void
  paginateMode: boolean
  onPaginateMode: (value: boolean) => void
  pageParam: string
  onPageParam: (value: string) => void
  pageSizeParam: string
  onPageSizeParam: (value: string) => void
  result: FetchResult | null
  stats: FieldStat[]
  loading: boolean
  onSend: () => void
  onImport: (parsed: ParsedCurl) => void
}

export default function RequestPanel(props: Props) {
  const { message } = AntApp.useApp()
  const [curlOpen, setCurlOpen] = useState(false)
  const [curlText, setCurlText] = useState('')

  const importCurl = () => {
    const parsed = parseCurl(curlText)
    if (!parsed) {
      message.error('Not a valid curl command')
      return
    }
    props.onImport(parsed)
    setCurlOpen(false)
    setCurlText('')
  }
  const statColumns: any[] = [
    {
      title: 'Field',
      dataIndex: 'title',
      ellipsis: true,
      render: (text: string) => <code className="field-code">{text}</code>,
    },
    {
      title: 'Type',
      dataIndex: 'kind',
      width: 84,
      render: (kind: string) => (
        <Tag color={KIND_COLOR[kind] ?? 'default'} bordered={false}>
          {kind}
        </Tag>
      ),
    },
    {
      title: 'Filled',
      dataIndex: 'ratio',
      width: 64,
      align: 'right',
      render: (ratio: number) => `${Math.round(ratio * 100)}%`,
    },
  ]

  const queryCount = props.query.filter((q) => q.key.trim()).length
  const headerCount = props.headers.filter((h) => h.key.trim()).length

  return (
    <Drawer
      title="Request"
      width={460}
      open={props.open}
      onClose={props.onClose}
      extra={
        <Button size="small" type="text" icon={<ImportOutlined />} onClick={() => setCurlOpen(true)}>
          cURL
        </Button>
      }
      styles={{ body: { padding: 16 }, footer: { padding: '12px 16px' } }}
      footer={
        <Button block type="primary" loading={props.loading} onClick={props.onSend}>
          Save &amp; send
        </Button>
      }
    >
      <div className="form-label">Method</div>
      <Select
        style={{ width: '100%' }}
        value={props.method}
        options={METHODS}
        onChange={(value) => props.onMethod(String(value))}
      />

      <div className="form-label">URL</div>
      <Input
        value={props.url}
        placeholder="https://api.example.com/items"
        onChange={(event) => props.onUrl(event.target.value)}
      />

      <Tabs
        className="settings-tabs"
        size="small"
        defaultActiveKey="query"
        items={[
          {
            key: 'query',
            label: queryCount ? `Params ${queryCount}` : 'Params',
            children: (
              <KvEditor
                rows={props.query}
                onChange={props.onQuery}
                keyPlaceholder="Key"
                valuePlaceholder="Value"
              />
            ),
          },
          {
            key: 'headers',
            label: headerCount ? `Headers ${headerCount}` : 'Headers',
            children: (
              <KvEditor
                rows={props.headers}
                onChange={props.onHeaders}
                keyPlaceholder="Header"
                valuePlaceholder="Value"
              />
            ),
          },
          {
            key: 'body',
            label: 'Body',
            children: (
              <Input.TextArea
                value={props.body}
                placeholder={'{\n  "page": 1,\n  "size": 20\n}'}
                autoSize={{ minRows: 6, maxRows: 12 }}
                onChange={(event) => props.onBody(event.target.value)}
                className="body-input"
              />
            ),
          },
        ]}
      />

      <div className="form-label">Variables</div>
      <KvEditor
        rows={props.variables}
        onChange={props.onVariables}
        keyPlaceholder="Name"
        valuePlaceholder="Value"
      />

      <div className="form-label form-label-row">
        <span>Batch requests</span>
        <Switch size="small" checked={props.batchMode} onChange={props.onBatchMode} />
      </div>
      {props.batchMode && (
        <div className="batch-box">
          <Input
            size="small"
            placeholder="Parameter name, e.g. sid"
            value={props.batchParam}
            onChange={(event) => props.onBatchParam(event.target.value)}
          />
          <Input.TextArea
            className="body-input"
            autoSize={{ minRows: 4, maxRows: 10 }}
            placeholder={'34324\n37620\n26370\n\nor 34324,37620,26370'}
            value={props.batchValues}
            onChange={(event) => props.onBatchValues(event.target.value)}
          />
          <div className="meta-line">
            One request per value, 4 at a time, rows merged into one table.
          </div>
        </div>
      )}

      <div className="form-label form-label-row">
        <span>Auto paginate</span>
        <Switch size="small" checked={props.paginateMode} onChange={props.onPaginateMode} />
      </div>
      {props.paginateMode && (
        <div className="batch-box">
          <Input
            size="small"
            placeholder="Page param, e.g. page"
            value={props.pageParam}
            onChange={(event) => props.onPageParam(event.target.value)}
          />
          <Input
            size="small"
            placeholder="Page size param (optional), e.g. size"
            value={props.pageSizeParam}
            onChange={(event) => props.onPageSizeParam(event.target.value)}
          />
          <div className="meta-line">
            Fetches pages 1–20, stops when a page comes back short or empty.
          </div>
        </div>
      )}

      <div className="form-label">Max rows</div>
      <InputNumber
        min={10}
        max={5000}
        step={50}
        value={props.maxRows}
        onChange={(value) => props.onMaxRows(Number(value) || 500)}
        style={{ width: 120 }}
      />
      <span className="meta-line">rows</span>

      {props.result && (
        <>
          <div className="form-label form-label-gap">
            Fields ({props.result.columns.length})
          </div>
          <Table
            size="small"
            rowKey="key"
            pagination={false}
            columns={statColumns}
            dataSource={props.stats as any}
            scroll={{ y: 220 }}
          />
        </>
      )}

      <Modal
        title="Import cURL"
        open={curlOpen}
        onCancel={() => setCurlOpen(false)}
        onOk={importCurl}
        okText="Import"
        width={640}
        destroyOnHidden
      >
        <Input.TextArea
          className="body-input"
          autoSize={{ minRows: 8, maxRows: 16 }}
          placeholder="curl 'https://api.example.com/items' -H 'Accept: application/json'"
          value={curlText}
          onChange={(event) => setCurlText(event.target.value)}
        />
      </Modal>
    </Drawer>
  )
}