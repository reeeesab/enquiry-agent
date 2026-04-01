import { getVenueBySlug } from '@/lib/venue'

export async function GET(
  _req: Request,
  { params }: { params: { slug: string } }
) {
  const venue = await getVenueBySlug(params.slug)
  if (!venue) return new Response('Not found', { status: 404 })
  // Strip sensitive fields before returning
  const { notify_email, cal_event_id, ...safe } = venue
  return Response.json(safe)
}
