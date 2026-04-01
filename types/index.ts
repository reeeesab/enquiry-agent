export interface Venue {
  id: string
  name: string
  slug: string
  tone: string
  location: string | null
  capacity: number | null
  cal_event_id: number | null
  calendar_provider: string | null
  google_calendar_id: string | null
  google_calendar_timezone: string | null
  notify_email: string | null
  price_range: string | null
  // Per-venue API keys (stored in DB, set via admin onboarding)
  openai_api_key: string | null
  anthropic_api_key: string | null
  cal_api_key: string | null
  resend_api_key: string | null
  created_at: string
}

export interface Lead {
  id: string
  venue_id: string
  name: string | null
  email: string | null
  phone: string | null
  event_type: string | null
  event_date: string | null
  guest_count: number | null
  message: string | null
  session_id: string | null
  created_at: string
}

export interface Message {
  role: 'user' | 'assistant'
  content: string
}
