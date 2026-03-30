export const BASE_URL = 'http://45.144.136.139:8090'

export function buildUrl(path: string): string {
  if (!path) {
    return BASE_URL
  }

  // 如果已经是完整 URL，则直接返回
  if (/^https?:\/\//i.test(path)) {
    return path
  }

  const base = BASE_URL.replace(/\/+$/, '')
  const normalizedPath = path.replace(/^\/+/, '')

  return `${base}/${normalizedPath}`
}

export interface ApiRequestOptions {
  method?: string
  body?: unknown
  headers?: Record<string, string>
  /**
   * 是否自动附加 Authorization 头
   */
  auth?: boolean
}

export async function apiRequest<T>(path: string, options: ApiRequestOptions = {}): Promise<T> {
  const { method = 'GET', body, headers = {}, auth = false } = options

  const finalHeaders: Record<string, string> = {
    'Content-Type': 'application/json',
    ...headers
  }

  if (auth) {
    try {
      const token = localStorage.getItem('access_token')
      if (token) {
        finalHeaders.Authorization = `Bearer ${token}`
      }
    } catch {
      // ignore storage errors
    }
  }

  const response = await fetch(buildUrl(path), {
    method,
    headers: finalHeaders,
    body: body != null ? JSON.stringify(body) : undefined
  })

  const contentType = response.headers.get('Content-Type') || ''
  const isJson = contentType.includes('application/json')

  if (!response.ok) {
    // 调用方通常会自己处理错误，这里尽量返回后端的 detail
    if (isJson) {
      const data = (await response.json().catch(() => null)) as any
      const detail = data?.detail
      throw new Error(typeof detail === 'string' && detail.trim() ? detail : `Request failed with status ${response.status}`)
    }
    throw new Error(`Request failed with status ${response.status}`)
  }

  if (!isJson) {
    // @ts-expect-error 调用方需要手动处理非 JSON 响应
    return (await response.text()) as T
  }

  return (await response.json()) as T
}

