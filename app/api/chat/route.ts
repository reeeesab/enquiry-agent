import { createOpenAI } from '@ai-sdk/openai'
import { streamText, tool, stepCountIs } from 'ai'
import { z } from 'zod'
import { getVenueByChannelId, getVenueBySlug } from '@/lib/venue'
import { buildSystemPrompt } from '@/lib/prompt'
import { searchKnowledge } from '@/lib/search'
import { supabase } from '@/lib/supabase'
import { Resend } from 'resend'
import { ensureChatSession, appendChatMessages, getChatHistory, updateChatSessionUser, getSessionFacts, updateSessionFacts } from '@/lib/history'
import { google } from 'googleapis'
import type { Venue } from '@/types'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
}

function withCors(response: Response, extraHeaders?: Record<string, string>) {
  const headers = new Headers(response.headers)
  for (const [key, value] of Object.entries(corsHeaders)) {
    if (!headers.has(key)) headers.set(key, value)
  }
  if (extraHeaders) {
    for (const [key, value] of Object.entries(extraHeaders)) {
      headers.set(key, value)
    }
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  })
}

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: corsHeaders })
}

export async function POST(req: Request) {
  const { venueSlug, messages, sessionId, channel, channelId, userId } = await req.json()

  if (!messages || !Array.isArray(messages)) {
    return withCors(new Response('Missing messages', { status: 400 }))
  }

  let venue: Venue | null = null
  if (venueSlug) {
    venue = await getVenueBySlug(venueSlug)
  } else if (channel && channelId) {
    venue = await getVenueByChannelId(channel, channelId)
  }
  if (!venue) {
    return withCors(new Response('Venue not found', { status: 404 }))
  }

  // Use per-venue API keys from DB
  if (!venue.openai_api_key) {
    return withCors(new Response('Venue AI is not configured yet. Please set up an OpenAI API key.', { status: 503 }))
  }

  const openai = createOpenAI({ apiKey: venue.openai_api_key })
  const resend = venue.resend_api_key ? new Resend(venue.resend_api_key) : null
  const resolvedSessionId =
    sessionId ??
    (channel && channelId ? `${channel}:${channelId}` : crypto.randomUUID())

  await ensureChatSession({
    venueId: venue.id,
    sessionId: resolvedSessionId,
    userId: userId ?? null,
    channel: channel ?? null,
    channelId: channelId ?? null,
  })

  const sessionFacts = await getSessionFacts({
    venueId: venue.id,
    sessionId: resolvedSessionId,
  })

  const latestUserMessage = [...mergedMessages].reverse().find(msg => msg.role === 'user')
  const latestAssistantMessage = [...mergedMessages].reverse().find(msg => msg.role === 'assistant')

  const normalize = (value?: string) => (value ?? '').toLowerCase()
  const text = normalize(latestUserMessage?.content)
  const lastAssistantText = normalize(latestAssistantMessage?.content)

  const isAffirmative = /\b(yes|yeah|yep|yup|sure|ok|okay|please|alright)\b/.test(text)
  const mentionsVisit = /\b(visit|tour|see the venue|schedule a visit|book a visit|site visit|come by)\b/.test(text)
  const mentionsEvent = /\b(event|birthday|wedding|party|reception|corporate|meeting|conference|anniversary|engagement)\b/.test(text)
  const assistantAskedVisit = /\b(visit|tour|schedule|book a visit|see the venue)\b/.test(lastAssistantText)

  const hasEmail = /[^\s@]+@[^\s@]+\.[^\s@]+/.test(text)
  const hasPhone = /(?:\+?\d[\d\s-]{7,})/.test(text)
  const hasDate = /\b(\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}\/\d{2,4}|tomorrow|today|next)\b/.test(text)
  const hasTime = /\b(\d{1,2}:\d{2}|\d{1,2}\s?(am|pm))\b/.test(text)
  const simpleName = (() => {
    const cleaned = text.replace(/[^a-z\s]/g, '').trim()
    if (!cleaned) return false
    if (cleaned.split(' ').length > 3) return false
    if (/\b(yes|yeah|yep|yup|ok|okay|please|tomorrow|today|next)\b/.test(cleaned)) return false
    return /^[a-z\s]+$/.test(cleaned)
  })()

  let inferredIntent = typeof sessionFacts.intent === 'string' ? sessionFacts.intent : ''
  let inferredStage = typeof sessionFacts.stage === 'string' ? sessionFacts.stage : ''

  if (!inferredIntent || inferredStage === 'completed') {
    if (mentionsVisit || (assistantAskedVisit && isAffirmative)) {
      inferredIntent = 'schedule_visit'
      inferredStage = 'ask_date_time'
    } else if (mentionsEvent) {
      inferredIntent = 'event_booking'
      inferredStage = 'ask_event_date'
    }
  }

  if (inferredIntent === 'schedule_visit') {
    if (!inferredStage) inferredStage = 'ask_date_time'
    if (inferredStage === 'ask_date_time' && (hasDate || hasTime)) {
      inferredStage = sessionFacts.name ? 'ask_email_or_phone' : 'ask_name'
    } else if (inferredStage === 'ask_name' && simpleName) {
      inferredStage = hasEmail || hasPhone ? 'confirm_booking' : 'ask_email_or_phone'
    } else if (inferredStage === 'ask_email_or_phone' && (hasEmail || hasPhone)) {
      inferredStage = 'confirm_booking'
    }
  }

  if (inferredIntent && (inferredIntent !== sessionFacts.intent || inferredStage !== sessionFacts.stage)) {
    await updateSessionFacts({
      venueId: venue.id,
      sessionId: resolvedSessionId,
      facts: { intent: inferredIntent, stage: inferredStage },
    })
  }

  let flowDirective = ''
  if (inferredIntent === 'schedule_visit') {
    if (inferredStage === 'ask_date_time') flowDirective = 'Ask for preferred visit date and time.'
    if (inferredStage === 'ask_name') flowDirective = 'Ask for the user’s full name for the visit booking.'
    if (inferredStage === 'ask_email_or_phone') flowDirective = 'Ask for email or phone to confirm the visit booking.'
    if (inferredStage === 'confirm_booking') flowDirective = 'Confirm details and call schedule_visit.'
  } else if (inferredIntent === 'event_booking') {
    if (!inferredStage || inferredStage === 'ask_event_date') {
      flowDirective = 'Ask for event date and guest count.'
    }
  }

  let historyMessages = []
  if (resolvedSessionId && messages.length <= 1) {
    historyMessages = await getChatHistory({
      venueId: venue.id,
      sessionId: resolvedSessionId,
      limit: 20,
    })
  }

  const mergedMessages = [...historyMessages, ...messages]
  const incomingUserMessages = messages.filter((msg: { role?: string }) => msg.role === 'user')
  await appendChatMessages({
    venueId: venue.id,
    sessionId: resolvedSessionId,
    messages: incomingUserMessages,
    userId: userId ?? null,
  })

  const result = streamText({
    model: openai('gpt-4o'),
    system: buildSystemPrompt(venue, sessionFacts, flowDirective),
    messages: mergedMessages,
    stopWhen: stepCountIs(5),

    tools: {
      update_intent_state: tool({
        description:
          'Update the current conversation intent and stage. Use this whenever the user’s goal changes or you advance to the next stage.',
        inputSchema: z.object({
          intent: z.string().describe('Current intent, e.g. schedule_visit, general_enquiry'),
          stage: z.string().describe('Current stage, e.g. ask_date_time, ask_name, ask_email_or_phone, confirm_booking, completed'),
        }),
        execute: async ({ intent, stage }) => {
          await updateSessionFacts({
            venueId: venue.id,
            sessionId: resolvedSessionId,
            facts: { intent, stage },
          })
          return 'Intent updated.'
        },
      }),

      collect_user_info: tool({
        description:
          'Save newly learned user facts (name, email, phone, event details). Use immediately when you learn name or email.',
        inputSchema: z.object({
          name: z.string().optional().describe('Full name of the user'),
          email: z.string().email().optional().describe('Email address'),
          phone: z.string().optional().describe('Phone number'),
          event_type: z.string().optional().describe('Type of event'),
          event_date: z.string().optional().describe('Preferred date in YYYY-MM-DD'),
          guest_count: z.number().optional().describe('Approximate guest count'),
          notes: z.string().optional().describe('Any other relevant details'),
        }),
        execute: async (facts) => {
          const cleanFacts = Object.fromEntries(
            Object.entries(facts).filter(([, value]) => value !== undefined && value !== null && value !== '')
          )
          const identity = (facts.email || facts.phone) ?? null
          await updateSessionFacts({
            venueId: venue.id,
            sessionId: resolvedSessionId,
            facts: cleanFacts,
            userId: identity,
          })
          if (identity) {
            await updateChatSessionUser({
              venueId: venue.id,
              sessionId: resolvedSessionId,
              userId: identity,
            })
          }
          return 'Got it.'
        },
      }),

      search_knowledge: tool({
        description:
          'Search the venue knowledge base for FAQs, pricing, packages, capacity, policies, and amenities. Always call this before answering any venue-specific question.',
        inputSchema: z.object({
          query: z.string().describe('The question or topic to search for'),
        }),
        execute: async ({ query }) => {
          return await searchKnowledge(venue.id, query, venue.openai_api_key ?? undefined)
        },
      }),

      capture_lead: tool({
        description:
          'Save the enquiry details of the user once you have collected their name and email. Call this as soon as you have both.',
        inputSchema: z.object({
          name: z.string().describe('Full name of the enquirer'),
          email: z.string().email().describe('Email address'),
          phone: z.string().optional().describe('Phone number if provided'),
          event_type: z.string().describe('Type of event e.g. wedding, corporate, birthday'),
          event_date: z.string().optional().describe('Preferred date in YYYY-MM-DD format'),
          guest_count: z.number().optional().describe('Approximate number of guests'),
        }),
        execute: async (lead) => {
          const { error } = await supabase.from('leads').insert({
            ...lead,
            venue_id: venue.id,
            session_id: resolvedSessionId ?? null,
          })
          if (!error && lead.email) {
            await updateChatSessionUser({
              venueId: venue.id,
              sessionId: resolvedSessionId,
              userId: lead.email,
            })
          }
          if (!error) {
            await updateSessionFacts({
              venueId: venue.id,
              sessionId: resolvedSessionId,
              facts: {
                name: lead.name,
                email: lead.email,
                phone: lead.phone,
                event_type: lead.event_type,
                event_date: lead.event_date,
                guest_count: lead.guest_count,
              },
              userId: lead.email ?? null,
            })
          }
          if (error) return 'Failed to save lead. Please try again.'
          return 'Enquiry details saved successfully.'
        },
      }),

      schedule_visit: tool({
        description:
          'Book a venue visit for the user. Ask for their preferred date and time before calling this.',
        inputSchema: z.object({
          name: z.string().describe('Full name for the booking'),
          email: z.string().email().describe('Email for the booking confirmation'),
          date: z.string().describe('Visit date in YYYY-MM-DD format'),
          time: z.string().describe('Visit time in HH:MM 24h format'),
        }),
        execute: async ({ name, email, date, time }) => {
          const provider = venue.calendar_provider || (venue.cal_event_id ? 'cal' : venue.google_calendar_id ? 'google' : null)
          if (provider === 'google') {
            if (!venue.google_calendar_id) {
              return 'Google Calendar is not configured for this venue yet.'
            }
            const clientEmail = process.env.GOOGLE_CALENDAR_CLIENT_EMAIL
            const privateKey = process.env.GOOGLE_CALENDAR_PRIVATE_KEY?.replace(/\\n/g, '\n')
            if (!clientEmail || !privateKey) {
              return 'Google Calendar credentials are missing on the server.'
            }
            try {
              const auth = new google.auth.JWT({
                email: clientEmail,
                key: privateKey,
                scopes: ['https://www.googleapis.com/auth/calendar'],
              })
              const calendar = google.calendar({ version: 'v3', auth })
              const timeZone = venue.google_calendar_timezone || 'Asia/Kolkata'
              const start = `${date}T${time}:00`
              const endDate = new Date(`${date}T${time}:00`)
              endDate.setMinutes(endDate.getMinutes() + 60)
              const end = endDate.toISOString().slice(0, 19)

              const created = await calendar.events.insert({
                calendarId: venue.google_calendar_id,
                requestBody: {
                  summary: `Venue visit — ${venue.name}`,
                  description: `Visitor: ${name} (${email})`,
                  start: { dateTime: start, timeZone },
                  end: { dateTime: end, timeZone },
                  attendees: [{ email }],
                },
              })
              return `Visit booked successfully! Google Calendar event created (ID: ${created.data.id}).`
            } catch {
              return 'Failed to book the visit on Google Calendar. Please try again or contact us directly.'
            }
          }

          if (!venue.cal_event_id || !venue.cal_api_key) {
            return 'Visit booking is not set up for this venue yet. I will notify the team to contact you.'
          }
          try {
            const res = await fetch('https://api.cal.com/v1/bookings', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${venue.cal_api_key}`,
              },
              body: JSON.stringify({
                eventTypeId: venue.cal_event_id,
                start: `${date}T${time}:00`,
                responses: { name, email },
                timeZone: venue.google_calendar_timezone || 'Asia/Kolkata',
                language: 'en',
              }),
            })
            const booking = await res.json()
            if (!res.ok) return `Booking failed: ${booking.message ?? 'unknown error'}`
            return `Visit booked successfully! Confirmation ID: ${booking.uid}. A confirmation has been sent to ${email}.`
          } catch {
            return 'Failed to book the visit. Please try again or contact us directly.'
          }
        },
      }),

      escalate_to_human: tool({
        description:
          'Hand off the conversation to a human agent when you cannot answer a question or the user explicitly asks for a person.',
        inputSchema: z.object({
          reason: z.string().describe('Why escalation is needed'),
          summary: z.string().describe('Brief summary of the conversation so far'),
        }),
        execute: async ({ reason, summary }) => {
          await supabase.from('handoff_requests').insert({
            venue_id: venue.id,
            session_id: resolvedSessionId,
            reason,
            summary,
            status: 'open',
          })

          const { data: owners } = await supabase
            .from('venue_owners')
            .select('email')
            .eq('venue_id', venue.id)

          const recipients = [
            venue.notify_email,
            ...(owners ?? []).map((owner: { email: string }) => owner.email),
          ].filter(Boolean) as string[]

          if (recipients.length && resend) {
            await resend.emails.send({
              from: 'agent@yourdomain.com',
              to: recipients,
              subject: `Enquiry needs attention — ${venue.name}`,
              text: `A visitor on the ${venue.name} chat needs help.\n\nReason: ${reason}\n\nConversation summary:\n${summary}\n\nSession ID: ${resolvedSessionId ?? 'unknown'}`,
            })
          }
          return 'I have notified a member of the team. Someone will be in touch with you shortly. Is there anything else I can help with in the meantime?'
        },
      }),
    },
  })

  result.text.then(async (assistantText) => {
    if (!assistantText) return
    await appendChatMessages({
      venueId: venue.id,
      sessionId: resolvedSessionId,
      messages: [{ role: 'assistant', content: assistantText }],
      userId: userId ?? null,
    })
  })

  return withCors(result.toUIMessageStreamResponse(), {
    'X-Session-Id': resolvedSessionId,
  })
}
