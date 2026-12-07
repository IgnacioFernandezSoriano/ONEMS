import { describe, it, expect } from 'vitest'
import { chunk, runInChunks } from '../inChunks'

describe('chunk', () => {
  it('splits into pieces of at most size', () => {
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]])
    expect(chunk([], 3)).toEqual([])
  })
})

describe('runInChunks', () => {
  it('calls once per chunk and covers every id', async () => {
    const seen: string[][] = []
    const ids = Array.from({ length: 1000 }, (_, i) => `id${i}`)
    await runInChunks(ids, async part => { seen.push(part); return { error: null } })
    expect(seen.length).toBe(5)
    expect(seen.every(p => p.length <= 200)).toBe(true)
    expect(seen.flat()).toEqual(ids)
  })

  it('stops and throws at the first error', async () => {
    let calls = 0
    const err = new Error('boom')
    await expect(
      runInChunks(Array.from({ length: 450 }, (_, i) => String(i)), async () => {
        calls++
        return { error: calls === 2 ? err : null }
      })
    ).rejects.toBe(err)
    expect(calls).toBe(2)
  })
})
