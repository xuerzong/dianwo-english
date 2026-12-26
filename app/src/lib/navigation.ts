import type { Collection, Content, ContentKind } from '@/types'

export interface CollectionHeader
  extends
    Pick<Collection, 'id' | 'name' | 'color'>,
    Partial<Pick<Collection, 'sentence_count' | 'word_count' | 'fork_mode' | 'sync_enabled'>> {}

export interface CollectionDetailState {
  collection?: CollectionHeader
}

export interface ContentDetailState {
  content?: Content
  collection?: CollectionHeader
}

export interface NewContentPathOptions {
  kind?: ContentKind
  collectionId?: string | null
}

export const contentNewPath = (options: NewContentPathOptions = {}): string => {
  const params = new URLSearchParams()
  if (options.collectionId) {
    params.set('collection', options.collectionId)
  }
  if (options.kind) {
    params.set('kind', options.kind)
  }
  const search = params.toString()
  return search ? `/contents/new?${search}` : '/contents/new'
}

export const contentEditPath = (id: string): string => {
  return `/contents/${id}/edit`
}
