import { NextRequest } from 'next/server'
import { supabase } from '@/lib/supabase'
import { getEmbedding, chunkText } from '@/lib/embed'

export async function POST(req: NextRequest) {
  const { venueId, documents } = await req.json()
  // documents: array of strings (paragraphs, FAQs, policy text, etc.)

  if (!venueId || !documents?.length) {
    return Response.json({ error: 'Missing venueId or documents' }, { status: 400 })
  }

  const results = []

  for (const doc of documents) {
    const chunks = chunkText(doc, 400, 50)
    for (const chunk of chunks) {
      const embedding = await getEmbedding(chunk)
      const { error } = await supabase.from('venue_docs').insert({
        venue_id: venueId,
        content: chunk,
        embedding,
      })
      results.push({ chunk: chunk.slice(0, 60), ok: !error })
    }
  }

  return Response.json({ seeded: results.length, results })
}
