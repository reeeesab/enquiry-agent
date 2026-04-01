import { supabase } from './supabase'
import type { Message } from '@/types'

export async function ensureChatSession(options: {
  venueId: string
  sessionId: string
  userId?: string | null
  channel?: string | null
  channelId?: string | null
}) {
  const { venueId, sessionId, userId, channel, channelId } = options
  await supabase.from('chat_sessions').upsert(
    {
      venue_id: venueId,
      session_id: sessionId,
      user_id: userId ?? null,
      channel: channel ?? null,
      channel_id: channelId ?? null,
      last_message_at: new Date().toISOString(),
    },
    { onConflict: 'venue_id,session_id' }
  )
}

export async function updateChatSessionUser(options: {
  venueId: string
  sessionId: string
  userId: string
}) {
  const { venueId, sessionId, userId } = options
  await supabase
    .from('chat_sessions')
    .update({ user_id: userId })
    .eq('venue_id', venueId)
    .eq('session_id', sessionId)
}

export async function appendChatMessages(options: {
  venueId: string
  sessionId: string
  messages: Message[]
  userId?: string | null
}) {
  const { venueId, sessionId, messages, userId } = options
  if (!messages.length) return
  const rows = messages.map(message => ({
    venue_id: venueId,
    session_id: sessionId,
    role: message.role,
    content: message.content,
    user_id: userId ?? null,
  }))
  await supabase.from('chat_messages').insert(rows)
  await supabase
    .from('chat_sessions')
    .update({ last_message_at: new Date().toISOString() })
    .eq('venue_id', venueId)
    .eq('session_id', sessionId)
}

export async function getChatHistory(options: {
  venueId: string
  sessionId: string
  limit?: number
}): Promise<Message[]> {
  const { venueId, sessionId, limit = 20 } = options
  const { data } = await supabase
    .from('chat_messages')
    .select('role, content')
    .eq('venue_id', venueId)
    .eq('session_id', sessionId)
    .order('created_at', { ascending: true })
    .limit(limit)

  return (data ?? []).map(row => ({
    role: row.role as Message['role'],
    content: row.content as string,
  }))
}

export async function getSessionFacts(options: {
  venueId: string
  sessionId: string
}): Promise<Record<string, unknown>> {
  const { venueId, sessionId } = options
  const { data } = await supabase
    .from('chat_sessions')
    .select('user_facts')
    .eq('venue_id', venueId)
    .eq('session_id', sessionId)
    .maybeSingle()

  return (data?.user_facts as Record<string, unknown>) ?? {}
}

export async function updateSessionFacts(options: {
  venueId: string
  sessionId: string
  facts: Record<string, unknown>
  userId?: string | null
}) {
  const { venueId, sessionId, facts, userId } = options
  const { data } = await supabase
    .from('chat_sessions')
    .select('user_facts, user_id')
    .eq('venue_id', venueId)
    .eq('session_id', sessionId)
    .maybeSingle()

  const existing = (data?.user_facts as Record<string, unknown>) ?? {}
  const merged = { ...existing, ...facts }
  await supabase
    .from('chat_sessions')
    .update({
      user_facts: merged,
      user_id: userId ?? data?.user_id ?? null,
    })
    .eq('venue_id', venueId)
    .eq('session_id', sessionId)
}
