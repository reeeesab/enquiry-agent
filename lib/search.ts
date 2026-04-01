import { supabase } from './supabase'
import { getEmbedding } from './embed'

export async function searchKnowledge(
  venueId: string,
  query: string,
  openaiApiKey?: string
): Promise<string> {
  const embedding = await getEmbedding(query, openaiApiKey)

  const { data, error } = await supabase.rpc('match_venue_docs', {
    query_embedding: embedding,
    venue_id_filter: venueId,
    match_count: 3,
  })

  if (error || !data?.length) return 'No relevant information found.'

  return data.map((d: { content: string }) => d.content).join('\n\n')
}
