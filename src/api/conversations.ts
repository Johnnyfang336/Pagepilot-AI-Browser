import { apiRequest } from './config'

export interface CreateConversationRequest {
  prompt: string
}

export interface CreateConversationResponse {
  id?: string
}

export function createConversation(payload: CreateConversationRequest): Promise<CreateConversationResponse> {
  return apiRequest<CreateConversationResponse>('/api/conversations', {
    method: 'POST',
    auth: true,
    body: payload
  })
}
