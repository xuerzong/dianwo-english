'use client'

import type React from 'react'
import Link from 'next/link'
import { FolderIcon } from '@dianwo.co/ui'
import { LuChevronRight, LuDownload } from 'react-icons/lu'
import type { AppCollectionResponseData } from '@/lib/schemas/app'
import { formatCount, formatDateTimeMinute } from '@/lib/utils/display'
import styles from './index.module.less'

interface CollectionListItemProps {
  collection: AppCollectionResponseData
  href?: string
  showOrigin?: boolean
}

export const CollectionListItem: React.FC<CollectionListItemProps> = ({
  collection,
  href,
  showOrigin = false,
}) => {
  const detailHref = href ?? `/resources/${encodeURIComponent(collection.id)}`
  const showAddCount = !collection.owner_id || Boolean(collection.share_id)
  const sourceOwnerName =
    collection.forked_from_owner_name ??
    (collection.forked_from_collection_id ? 'Dianwo 英语' : null)

  return (
    <div className={styles.Row}>
      <FolderIcon
        color={collection.color}
        label={collection.name}
        showLabel={false}
        className={styles.Folder}
      />
      <div className={styles.Info}>
        <div className={styles.TitleRow}>
          <h3 className={styles.Name}>{collection.name}</h3>
        </div>
        <div className={styles.MetaRow}>
          <span>{formatCount(collection.word_count)} 个单词/短语</span>
          <span className={styles.MetaSeparator}>·</span>
          <span>{formatCount(collection.sentence_count)} 个句子</span>
          {showAddCount && (
            <>
              <span className={styles.MetaSeparator}>·</span>
              <span
                className={styles.AddCount}
                aria-label={`添加 ${formatCount(collection.add_count)} 次`}
              >
                <LuDownload className={styles.AddCountIcon} />
                {formatCount(collection.add_count)}
              </span>
            </>
          )}
          <span className={styles.MetaSeparator}>·</span>
          <span>更新于 {formatDateTimeMinute(collection.updated_at)}</span>
          {showOrigin && sourceOwnerName && (
            <>
              <span className={styles.MetaSeparator}>·</span>
              {collection.forked_from_owner_id ? (
                <Link
                  href={`/users/${encodeURIComponent(collection.forked_from_owner_id)}`}
                  className={styles.OriginLink}
                >
                  来自 {sourceOwnerName}
                </Link>
              ) : (
                <span>来自 {sourceOwnerName}</span>
              )}
            </>
          )}
        </div>
      </div>
      <LuChevronRight className={styles.RowArrow} />
      <Link
        href={detailHref}
        className={styles.RowLink}
        aria-label={`查看集合 ${collection.name}`}
      />
    </div>
  )
}
