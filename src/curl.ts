import type { KV } from './types'

export interface ParsedCurl {
  method: string
  url: string
  query: KV[]
  headers: KV[]
  body: string
}

function tokenize(text: string): string[] {
  const tokens: string[] = []
  let current = ''
  let quote: string | null = null

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (quote) {
      if (ch === quote) quote = null
      else if (ch === '\\' && quote === '"' && i + 1 < text.length) {
        i += 1
        current += text[i]
      } else current += ch
    } else if (ch === '"' || ch === "'") {
      quote = ch
    } else if (/\s/.test(ch)) {
      if (current) {
        tokens.push(current)
        current = ''
      }
    } else {
      current += ch
    }
  }
  if (current) tokens.push(current)
  return tokens
}

const FLAGS_WITH_VALUE = ['-X', '--request', '-H', '--header', '-d', '--data', '--data-raw', '--data-binary', '--data-ascii', '-u', '--user', '-A', '--user-agent', '-b', '--cookie', '-e', '--referer']

export function parseCurl(input: string): ParsedCurl | null {
  const text = input.replace(/\\\r?\n/g, ' ').replace(/\r?\n/g, ' ').trim()
  if (!/^curl(\s|$)/i.test(text)) return null

  const tokens = tokenize(text)
  let method = ''
  let url = ''
  let body = ''
  const headers: KV[] = []

  for (let i = 1; i < tokens.length; i += 1) {
    const token = tokens[i]

    if (token === '-X' || token === '--request') {
      method = (tokens[i + 1] ?? '').toUpperCase()
      i += 1
    } else if (token === '-H' || token === '--header') {
      const raw = tokens[i + 1] ?? ''
      i += 1
      const index = raw.indexOf(':')
      if (index > 0) {
        headers.push({ key: raw.slice(0, index).trim(), value: raw.slice(index + 1).trim() })
      }
    } else if (['-d', '--data', '--data-raw', '--data-binary', '--data-ascii'].includes(token)) {
      body = tokens[i + 1] ?? ''
      i += 1
      if (!method) method = 'POST'
    } else if (token === '-u' || token === '--user') {
      const credentials = tokens[i + 1] ?? ''
      i += 1
      headers.push({ key: 'Authorization', value: `Basic ${btoa(credentials)}` })
    } else if (token === '-A' || token === '--user-agent') {
      headers.push({ key: 'User-Agent', value: tokens[i + 1] ?? '' })
      i += 1
    } else if (token === '-b' || token === '--cookie') {
      headers.push({ key: 'Cookie', value: tokens[i + 1] ?? '' })
      i += 1
    } else if (token === '-e' || token === '--referer') {
      headers.push({ key: 'Referer', value: tokens[i + 1] ?? '' })
      i += 1
    } else if (token.startsWith('-')) {
      if (FLAGS_WITH_VALUE.includes(token)) i += 1
    } else if (!url) {
      url = token
    }
  }

  if (!url) return null

  const query: KV[] = []
  let base = url
  const index = url.indexOf('?')
  if (index >= 0) {
    base = url.slice(0, index)
    const qs = url.slice(index + 1).split('#')[0]
    for (const part of qs.split('&')) {
      if (!part) continue
      const eq = part.indexOf('=')
      const key = eq === -1 ? part : part.slice(0, eq)
      const value = eq === -1 ? '' : part.slice(eq + 1)
      query.push({
        key: decodeURIComponent(key),
        value: decodeURIComponent(value),
      })
    }
  }

  return {
    method: method || 'GET',
    url: base,
    query: query.length ? query : [{ key: '', value: '' }],
    headers: headers.length ? headers : [{ key: '', value: '' }],
    body,
  }
}