import type React from 'react'
import { ChevronRight } from 'lucide-react'
import { FolderIcon } from '@dianwo.co/ui'
import { formatDateTimeMinute } from '@/lib/date'
import { useTranslate } from '@/services/i18n'
import type { Collection } from '@/types'
import s from './index.module.less'

interface CollectionListItemProps {
  collection: Collection
  onOpen: () => void
}

export const CollectionListItem: React.FC<CollectionListItemProps> = ({ collection, onOpen }) => {
  const t = useTranslate()

  return (
    <button type="button" className={s.Row} onClick={onOpen} title={collection.name}>
      <FolderIcon
        color={collection.color}
        label={collection.name}
        showLabel={false}
        className={s.Folder}
      />
      <span className={s.Info}>
        <span className={s.Name}>{collection.name}</span>
        <span className={s.MetaRow}>
          <span>
            {t('collections.listCounts', {
              words: collection.wordCount,
              sentences: collection.sentenceCount,
            })}
          </span>
          <span className={s.MetaSeparator}>·</span>
          <span>
            {t('collections.updatedAt', {
              date: formatDateTimeMinute(collection.updatedAt),
            })}
          </span>
        </span>
      </span>
      <ChevronRight className={s.Arrow} />
    </button>
  )
}
