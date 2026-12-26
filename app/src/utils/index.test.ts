import { describe, expect, it } from 'vitest'
import { toDpkgFileName } from '@/utils'

describe('toDpkgFileName', () => {
  it('appends the dpkg extension', () => {
    expect(toDpkgFileName('雅思词汇')).toBe('雅思词汇.dpkg')
  })

  it('keeps an existing dpkg extension regardless of case', () => {
    expect(toDpkgFileName('Deck.dpkg')).toBe('Deck.dpkg')
    expect(toDpkgFileName('Deck.DPKG')).toBe('Deck.DPKG')
  })

  it('replaces invalid filename characters and control characters', () => {
    expect(toDpkgFileName('a/b:c*d?e"f<g>h|i\\j')).toBe('a_b_c_d_e_f_g_h_i_j.dpkg')
    expect(toDpkgFileName('line\nbreak')).toBe('line_break.dpkg')
  })

  it('trims whitespace and trailing dots', () => {
    expect(toDpkgFileName('  Deck...  ')).toBe('Deck.dpkg')
  })

  it('falls back to collection when the name is empty after sanitizing', () => {
    expect(toDpkgFileName('')).toBe('collection.dpkg')
    expect(toDpkgFileName('   ')).toBe('collection.dpkg')
    expect(toDpkgFileName('...')).toBe('collection.dpkg')
  })
})
