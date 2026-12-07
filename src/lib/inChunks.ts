/**
 * PostgREST sends `.in('id', ids)` in the URL: with ~1000 UUIDs the server answers
 * "400 Bad Request". Split the ids into batches and run one request per batch.
 */
export const IN_CHUNK_SIZE = 200

export function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size))
  return out
}

/** Runs `run` for each batch in order; throws the first error and stops there. */
export async function runInChunks<T>(
  ids: T[],
  run: (part: T[]) => PromiseLike<{ error: unknown }>,
  size = IN_CHUNK_SIZE
): Promise<void> {
  for (const part of chunk(ids, size)) {
    const { error } = await run(part)
    if (error) throw error
  }
}
