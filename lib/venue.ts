import { supabase } from './supabase'
import type { Venue } from '@/types'

export async function getVenueBySlug(slug: string): Promise<Venue | null> {
  const { data, error } = await supabase
    .from('venues')
    .select('*')
    .eq('slug', slug)
    .single()
  if (error) return null
  return data
}

export async function getVenueByChannelId(
  channel: string,
  channelId: string
): Promise<Venue | null> {
  const { data, error } = await supabase
    .from('venue_channels')
    .select('venue_id, venues(*)')
    .eq('channel', channel)
    .eq('channel_id', channelId)
    .single()
  if (error) return null
  return (data?.venues as unknown as Venue) ?? null
}
