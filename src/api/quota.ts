import { apiRequest } from './config'

export type QuotaResponse = {
  quota: number
}

export const QUOTA_STORAGE_KEY = 'pagepilot_quota'

export async function fetchQuota(): Promise<QuotaResponse> {
  return apiRequest<QuotaResponse>('/api/users/me/quota', { auth: true })
}

export function saveQuotaToStorage(quota: number) {
  try {
    localStorage.setItem(QUOTA_STORAGE_KEY, String(quota))
  } catch {
    // ignore storage errors
  }
}

export function loadQuotaFromStorage(): number | null {
  try {
    const raw = localStorage.getItem(QUOTA_STORAGE_KEY)
    if (raw == null) return null
    const value = Number(raw)
    return Number.isFinite(value) ? value : null
  } catch {
    return null
  }
}
