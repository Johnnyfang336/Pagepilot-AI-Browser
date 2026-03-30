import { apiRequest, buildUrl } from './config'

export type RegisterPayload = {
  email: string
  username: string
  password: string
}

export type LoginPayload = {
  /**
   * 用户名或邮箱
   */
  username: string
  password: string
}

export type UserOut = {
  id: number
  email: string
  username: string
  is_active: boolean
  created_at: string
}

export type TokenResponse = {
  access_token: string
}

export async function register(payload: RegisterPayload): Promise<UserOut> {
  try {
    const user = await apiRequest<UserOut>('/api/auth/register', {
      method: 'POST',
      body: payload
    })
    return user
  } catch (error) {
    if (error instanceof Error) {
      // 直接透传后端 detail 文本，例如：
      // - "Email already registered"
      // - "Username already exists"
      throw new Error(error.message || '注册失败，请稍后重试')
    }
    throw new Error('注册失败，请稍后重试')
  }
}

export async function login(payload: LoginPayload): Promise<TokenResponse & { username: string }> {
  const url = buildUrl('/api/auth/login')

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(payload)
  })

  const contentType = response.headers.get('Content-Type') || ''
  const isJson = contentType.includes('application/json')

  if (!response.ok) {
    if (response.status === 401) {
      // 账号或密码错误 / 用户未激活
      throw new Error('账号或密码错误或用户未激活')
    }

    if (isJson) {
      const data = (await response.json().catch(() => null)) as any
      const detail = data?.detail
      if (typeof detail === 'string' && detail.trim()) {
        throw new Error(detail)
      }
    }

    throw new Error(`登录失败，状态码：${response.status}`)
  }

  const data = (isJson ? ((await response.json()) as TokenResponse) : ({ access_token: '' } as TokenResponse))

  if (!data.access_token) {
    throw new Error('登录响应不包含 access_token')
  }

  return {
    access_token: data.access_token,
    // 前端使用的显示名：沿用用户输入的 username（可以是用户名或邮箱）
    username: payload.username
  }
}

