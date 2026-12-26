'use client'

import type React from 'react'
import { LuSearch } from 'react-icons/lu'
import type { AppCollectionResponseData } from '@/lib/schemas/app'
import { CollectionListItem } from '@/components/CollectionListItem'
import { PaginationBar } from '@/components/PaginationBar'
import { useDebouncedSearchParam } from '@/hooks/useDebouncedSearchParam'
import { usePagination } from '@/hooks/usePagination'
import styles from './index.module.less'

interface ResourceCollectionsViewProps {
  collections: AppCollectionResponseData[]
  query: string
  pageSize: number
  total: number
}

export const ResourceCollectionsView: React.FC<ResourceCollectionsViewProps> = ({
  collections,
  query,
  pageSize,
  total,
}) => {
  const { pagination, setPagination } = usePagination(pageSize)
  const { searchInput, setSearchInput } = useDebouncedSearchParam(query)

  return (
    <div className={styles.Content}>
      <section className={styles.Hero} aria-label="资源介绍">
        <h1 className={styles.Title}>发现共享的学习资源</h1>
        <p className={styles.Subtitle}>
          浏览公开的单词本、句库和学习内容，搜索找到适合你的英语学习资料。
        </p>
      </section>

      <section className={styles.Toolbar} aria-label="资源搜索">
        <label className={styles.Search}>
          <LuSearch className={styles.SearchIcon} />
          <input
            className={styles.SearchInput}
            value={searchInput}
            onChange={(event) => setSearchInput(event.target.value)}
            placeholder="搜索集合名称"
            aria-label="搜索集合名称"
            autoCapitalize="none"
          />
        </label>
      </section>

      <section className={styles.Results} aria-live="polite">
        {collections.length === 0 ? (
          <div className={styles.StateCard}>
            <LuSearch className={styles.StateIcon} />
            <p>{query ? `没有找到与「${query}」相关的集合` : '暂时还没有公开资源'}</p>
          </div>
        ) : (
          <div className={styles.CollectionList}>
            {collections.map((collection) => {
              return <CollectionListItem key={collection.id} collection={collection} />
            })}
          </div>
        )}
        <PaginationBar
          page={pagination.pageIndex}
          pageSize={pagination.pageSize}
          total={total}
          setPagination={setPagination}
        />
      </section>
    </div>
  )
}
