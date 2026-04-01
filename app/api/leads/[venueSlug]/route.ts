import { getVenueBySlug } from '@/lib/venue'
import { supabase } from '@/lib/supabase'

export async function GET(
  _req: Request,
  { params }: { params: { venueSlug: string } }
) {
  const venue = await getVenueBySlug(params.venueSlug)
  if (!venue) return new Response('Venue not found', { status: 404 })

  const { data, error } = await supabase
    .from('leads')
    .select('*')
    .eq('venue_id', venue.id)
    .order('created_at', { ascending: false })
    .limit(100)

  if (error) return Response.json({ error: error.message }, { status: 500 })
  return Response.json({ leads: data })
}
