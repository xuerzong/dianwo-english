'use client'

import type React from 'react'
import { useEffect, useState } from 'react'
import Link from 'next/link'
import { useMutation } from '@tanstack/react-query'
import { Button, Checkbox, FolderIcon, toast } from '@dianwo.co/ui'
import { LuChevronRight, LuDownload, LuSearch } from 'react-icons/lu'
import { Settings } from 'lucide-react'
import type {
  AppCollectionResponseData,
  AppContentKind,
  AppContentResponseData,
} from '@/lib/schemas/app'
import {
  CollectionRequestError,
  exportCollectionOfflinePackage,
  joinCollection,
} from '@/services/collections'
import { ContentDetailDialog } from '@/components/ContentDetailDialog'
import { LoginDialog } from '@/components/LoginDialog'
import { PaginationBar } from '@/components/PaginationBar'
import { UserAvatar } from '@/components/UserAvatar'
import { useAuthMeQuery } from '@/hooks/queries/useAuthMeQuery'
import { useDebouncedSearchParam } from '@/hooks/useDebouncedSearchParam'
import { usePagination } from '@/hooks/usePagination'
import { useRouterStuff } from '@/hooks/useRouterStuff'
import { RESOURCE_CONTENT_KINDS } from '@/lib/resource-query'
import {
  CONTENT_KIND_LABELS,
  formatCount,
  formatDateTimeMinute,
} from '@/lib/utils/display'
import styles from './index.module.less'

interface ResourceCollectionViewProps {
  collection: AppCollectionResponseData
  ownerName: string | null
  ownerAvatar: string | null
  ownerAvatarSeed: string | null
  contents: AppContentResponseData[]
  query: string
  kinds: AppContentKind[]
  pageSize: number
  total: number
  joined?: boolean
}

export const ResourceCollectionView: React.FC<ResourceCollectionViewProps> = ({
  collection,
  ownerName,
  ownerAvatar,
  ownerAvatarSeed,
  contents,
  query,
  kinds,
  pageSize,
  total,
  joined = false,
}) => {
  const { pagination, setPagination } = usePagination(pageSize)
  const { searchInput, setSearchInput, queryParams } = useDebouncedSearchParam(query)
  const { router } = useRouterStuff()
  const [isJoined, setIsJoined] = useState(joined)
  const [detailContent, setDetailContent] = useState<AppContentResponseData | null>(null)
  const [detailOpen, setDetailOpen] = useState(false)
  const [loginOpen, setLoginOpen] = useState(false)

  useEffect(() => {
    setIsJoined(joined)
  }, [joined])

  const userQuery = useAuthMeQuery()

  const addMutation = useMutation({
    mutationFn: () => joinCollection(collection.id),
    onSuccess: () => {
      setIsJoined(true)
      toast.success('已加入')
      router.refresh()
    },
    onError: (nextError) => {
      if (nextError instanceof CollectionRequestError && nextError.status === 401) {
        setLoginOpen(true)
        return
      }
      toast.error(nextError instanceof Error ? nextError.message : '加入失败，请稍后重试。')
    },
  })

  const handleJoin = () => {
    if (addMutation.isPending || userQuery.isPending) {
      return
    }
    if (!userQuery.data) {
      setLoginOpen(true)
      return
    }
    addMutation.mutate()
  }

  const allKindsChecked = kinds.length === 0 || kinds.length === RESOURCE_CONTENT_KINDS.length

  const toggleKind = (kind: AppContentKind, checked: boolean) => {
    const next = checked ? [...kinds, kind] : kinds.filter((item) => item !== kind)
    const ordered = RESOURCE_CONTENT_KINDS.filter((item) => next.includes(item))
    if (ordered.length === 0) {
      queryParams({ del: ['kinds', 'page', 'pageNo'] })
      return
    }
    queryParams({ set: { kinds: ordered.join(',') }, del: ['page', 'pageNo'] })
  }

  const selectAllKinds = () => {
    queryParams({ del: ['kinds', 'page', 'pageNo'] })
  }

  const showAddCount = !collection.owner_id || Boolean(collection.share_id)
  const canDownloadOffline = !collection.owner_id && collection.visibility === 'public'

  const offlineExportMutation = useMutation({
    mutationFn: () => exportCollectionOfflinePackage(collection.id, collection.name),
    onSuccess: ({ blob, url, fileName }) => {
      if (url) {
        const link = document.createElement('a')
        link.href = url
        link.download = fileName
        link.rel = 'noopener'
        document.body.appendChild(link)
        link.click()
        link.remove()
        return
      }
      if (!blob) {
        return
      }
      const objectUrl = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = objectUrl
      link.download = fileName
      document.body.appendChild(link)
      link.click()
      link.remove()
      window.setTimeout(() => {
        URL.revokeObjectURL(objectUrl)
      }, 1000)
    },
    onError: (nextError) => {
      toast.error(
        nextError instanceof Error ? nextError.message : '下载离线包失败，请稍后重试。'
      )
    },
  })

  const openContentDetail = (content: AppContentResponseData) => {
    setDetailContent(content)
    setDetailOpen(true)
  }

  return (
    <div className={styles.Content}>
      <div className={styles.ActiveCollection}>
        <div className={styles.ActiveCollectionInfo}>
          <FolderIcon
            color={collection.color}
            label={collection.name}
            showLabel={false}
            className={styles.ActiveCollectionFolder}
          />
          <div className={styles.ActiveCollectionText}>
            <h1 className={styles.ActiveCollectionName}>{collection.name}</h1>
            <p className={styles.ActiveCollectionMeta}>
              {formatCount(collection.word_count)} 个单词/短语 ·{' '}
              {formatCount(collection.sentence_count)} 个句子
              {showAddCount && (
                <>
                  {' '}
                  ·{' '}
                  <span
                    className={styles.AddCount}
                    aria-label={`添加 ${formatCount(collection.add_count)} 次`}
                  >
                    <LuDownload className={styles.AddCountIcon} />
                    {formatCount(collection.add_count)}
                  </span>
                </>
              )}
              {collection.owner_id && ownerName && (
                <>
                  {' '}
                  ·{' '}
                  <Link
                    href={`/users/${encodeURIComponent(collection.owner_id)}`}
                    className={styles.OwnerLink}
                  >
                    <span className={styles.OwnerAvatar}>
                      <UserAvatar
                        seed={ownerAvatarSeed ?? collection.owner_id}
                        src={ownerAvatar}
                        alt={ownerName}
                      />
                    </span>
                    {ownerName}
                  </Link>
                </>
              )}
            </p>
          </div>
          <div className={styles.ActiveCollectionActions}>
            {canDownloadOffline && (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className={styles.JoinButton}
                loading={offlineExportMutation.isPending}
                onClick={() => {
                  offlineExportMutation.mutate()
                }}
              >
                {!offlineExportMutation.isPending && (
                  <LuDownload className={styles.SettingsIcon} />
                )}
                下载离线包
              </Button>
            )}
            {collection.editable ? (
              <Button asChild variant="secondary" size="sm" className={styles.JoinButton}>
                <Link href={`/resources/${encodeURIComponent(collection.id)}/settings`}>
                  <Settings className={styles.SettingsIcon} />
                  设置
                </Link>
              </Button>
            ) : isJoined ? (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className={styles.JoinButton}
                disabled
              >
                已加入
              </Button>
            ) : (
              <Button
                type="button"
                variant="primary"
                size="sm"
                className={styles.JoinButton}
                loading={addMutation.isPending}
                onClick={() => handleJoin()}
              >
                加入
              </Button>
            )}
          </div>
        </div>
        <label className={styles.Search}>
          <LuSearch className={styles.SearchIcon} />
          <input
            className={styles.SearchInput}
            value={searchInput}
            onChange={(event) => setSearchInput(event.target.value)}
            placeholder="搜索当前集合内容"
            aria-label="搜索当前集合内容"
            autoCapitalize="none"
          />
        </label>
        <div className={styles.KindFilters} aria-label="内容类型">
          <Checkbox
            className={styles.KindCheckbox}
            checked={allKindsChecked}
            onCheckedChange={(checked) => {
              if (checked) {
                selectAllKinds()
              }
            }}
          >
            全部
          </Checkbox>
          {RESOURCE_CONTENT_KINDS.map((kind) => {
            return (
              <Checkbox
                key={kind}
                className={styles.KindCheckbox}
                checked={kinds.includes(kind)}
                onCheckedChange={(checked) => {
                  toggleKind(kind, checked)
                }}
              >
                {CONTENT_KIND_LABELS[kind]}
              </Checkbox>
            )
          })}
        </div>
      </div>

      <section className={styles.Results} aria-live="polite">
        {contents.length === 0 ? (
          <div className={styles.StateCard}>
            <LuSearch className={styles.StateIcon} />
            <p>{query ? `该集合中没有找到与「${query}」相关的内容` : '这个集合暂时还没有内容'}</p>
          </div>
        ) : (
          <div className={styles.ContentList}>
            {contents.map((content) => {
              return (
                <button
                  key={content.id}
                  type="button"
                  className={styles.ContentRow}
                  aria-label={`查看${CONTENT_KIND_LABELS[content.kind]}详情 ${content.text}`}
                  onClick={() => openContentDetail(content)}
                >
                  <div className={styles.ContentMain}>
                    <div className={styles.ContentHead}>
                      <span className={styles.KindBadge} data-kind={content.kind}>
                        {CONTENT_KIND_LABELS[content.kind]}
                      </span>
                      <h2 className={styles.ContentText}>{content.text}</h2>
                      {content.meta.phonetic && (
                        <span className={styles.Phonetic}>{content.meta.phonetic}</span>
                      )}
                    </div>
                    {content.translation && (
                      <p className={styles.ContentTranslation}>{content.translation}</p>
                    )}
                    {content.collections.length > 0 && (
                      <div className={styles.ContentCollections}>
                        {content.collections.slice(0, 2).map((item) => {
                          return (
                            <span key={item.id} className={styles.CollectionTag}>
                              {item.name}
                            </span>
                          )
                        })}
                      </div>
                    )}
                  </div>
                  <div className={styles.ContentSide}>
                    <span className={styles.CardDate}>{formatDateTimeMinute(content.updated_at)}</span>
                    <LuChevronRight className={styles.RowArrow} />
                  </div>
                </button>
              )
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
      <ContentDetailDialog content={detailContent} open={detailOpen} onOpenChange={setDetailOpen} />
      <LoginDialog open={loginOpen} onOpenChange={setLoginOpen} />
    </div>
  )
}
