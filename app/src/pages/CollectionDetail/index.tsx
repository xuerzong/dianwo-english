import type React from 'react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  BookOpen,
  ChevronRight,
  Copy,
  Download,
  Ellipsis,
  FileText,
  Languages,
  Pencil,
  Play,
  Plus,
  Quote,
  Search,
  Trash2,
  Upload,
} from 'lucide-react'
import { useLocation, useNavigate, useParams } from 'react-router-dom'
import { toast } from 'sonner'
import { save } from '@tauri-apps/plugin-dialog'
import { api, ApiError, contentsApi } from '@/api/client'
import {
  Button,
  CommandSelect,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Input,
  Select,
  Spinner,
} from '@dianwo.co/ui'
import { CollectionDialog } from '@/components/CollectionDialog'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { ReviewModeDialog } from '@/components/ReviewModeDialog'
import { TitleBar } from '@/components/TitleBar'
import { useGoBack } from '@/hooks/useGoBack'
import { formatDateTimeMinute } from '@/lib/date'
import { contentNewPath } from '@/lib/navigation'
import type { CollectionDetailState, ContentDetailState } from '@/lib/navigation'
import { useTranslate } from '@/services/i18n'
import type { Collection, Content, WordState } from '@/types'
import { cx, toDpkgFileName } from '@/utils'
import { parseContent } from '@/utils/content'
import s from './index.module.less'

type CardFilter = 'all' | 'sentence' | 'word' | 'phrase'
type StatusFilter = 'all' | WordState

const PAGE_SIZE = 20

const contentState = (content: Content): WordState => content.card?.state ?? 'unadded'

const matchesKind = (content: Content, filter: CardFilter): boolean =>
  filter === 'all' || content.kind === filter

const matchesStatus = (content: Content, filter: StatusFilter): boolean =>
  filter === 'all' || contentState(content) === filter

const collectContentSearchText = (content: Content): string => {
  const parts: string[] = [content.text, content.lemma ?? '', content.translation ?? '']
  for (const chunk of content.meta.chunks ?? []) {
    parts.push(chunk.text, chunk.translation ?? '')
  }
  for (const unit of content.meta.units ?? []) {
    parts.push(unit.text)
  }
  for (const inflection of content.meta.inflections ?? []) {
    parts.push(inflection.label, inflection.form)
  }
  for (const sense of content.meta.senses ?? []) {
    parts.push(sense.upos, sense.translation)
    for (const phrase of sense.phrases) {
      parts.push(phrase.phrase, phrase.translation)
      for (const example of phrase.examples) {
        parts.push(example.sentence, example.translation ?? '')
      }
    }
  }
  for (const collocation of content.meta.collocations ?? []) {
    parts.push(collocation.phrase, collocation.meaning ?? '')
    if (collocation.example) {
      parts.push(collocation.example, collocation.exampleTranslation ?? '')
    }
    for (const example of collocation.examples) {
      parts.push(example.sentence, example.translation ?? '')
    }
  }
  for (const example of content.meta.examples ?? []) {
    parts.push(example.sentence, example.translation ?? '')
  }
  return parts.filter(Boolean).join('\n').toLowerCase()
}

const matchesQuery = (searchText: string, terms: string[]): boolean => {
  if (terms.length === 0) {
    return true
  }
  return terms.every((term) => searchText.includes(term))
}

const stateLabel = (state: string, t: ReturnType<typeof useTranslate>): string => {
  if (state === 'unadded') {
    return t('words.stateUnadded')
  }
  if (state === 'learning') {
    return t('words.stateLearning')
  }
  if (state === 'relearning') {
    return t('words.stateRelearning')
  }
  return t('words.stateReview')
}

const CollectionDetailPage: React.FC = () => {
  const t = useTranslate()
  const location = useLocation()
  const navigate = useNavigate()
  const goBack = useGoBack('/collections')
  const { id } = useParams<{ id: string }>()
  const collectionId = id ?? ''

  const routeCollection = useMemo(() => {
    const state = location.state as CollectionDetailState | null
    const next = state?.collection
    return next && next.id === collectionId ? next : null
  }, [collectionId, location.state])

  const [collection, setCollection] = useState<Collection | null>(null)
  const [contents, setContents] = useState<Content[]>([])
  const [filter, setFilter] = useState<CardFilter>('all')
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all')
  const [query, setQuery] = useState('')
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [reviewOpen, setReviewOpen] = useState(false)
  const [editOpen, setEditOpen] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [copying, setCopying] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [enablingSync, setEnablingSync] = useState(false)
  const [syncConfirmOpen, setSyncConfirmOpen] = useState(false)

  const load = useCallback(async () => {
    if (!collectionId) {
      setLoading(false)
      setError(t('collections.loadFailed', { message: t('common.unknown') }))
      return
    }
    setLoading(true)
    setVisibleCount(PAGE_SIZE)
    try {
      const [nextCollection, nextContents] = await Promise.all([
        api.getCollection(collectionId),
        contentsApi.list({ collectionId: collectionId }),
      ])
      setCollection(nextCollection)
      setContents(nextContents)
      setError(null)
    } catch (nextError) {
      setError(
        t('collections.loadFailed', {
          message: nextError instanceof Error ? nextError.message : t('common.unknown'),
        })
      )
    } finally {
      setLoading(false)
    }
  }, [collectionId, t])

  useEffect(() => {
    load()
  }, [load])

  const searchTerms = useMemo(
    () => query.trim().toLowerCase().split(/\s+/).filter(Boolean),
    [query]
  )
  const searchIndex = useMemo(
    () => new Map(contents.map((content) => [content.id, collectContentSearchText(content)])),
    [contents]
  )

  const counts = useMemo<Record<CardFilter, number>>(() => {
    const next: Record<CardFilter, number> = {
      all: 0,
      sentence: 0,
      word: 0,
      phrase: 0,
    }
    for (const content of contents) {
      if (
        !matchesStatus(content, statusFilter) ||
        !matchesQuery(searchIndex.get(content.id) ?? '', searchTerms)
      ) {
        continue
      }
      next.all += 1
      next[content.kind] += 1
    }
    return next
  }, [searchIndex, searchTerms, contents, statusFilter])

  const statusCounts = useMemo<Record<StatusFilter, number>>(() => {
    const next: Record<StatusFilter, number> = {
      all: 0,
      unadded: 0,
      learning: 0,
      review: 0,
      relearning: 0,
    }
    for (const content of contents) {
      if (
        !matchesKind(content, filter) ||
        !matchesQuery(searchIndex.get(content.id) ?? '', searchTerms)
      ) {
        continue
      }
      next.all += 1
      next[contentState(content)] += 1
    }
    return next
  }, [contents, filter, searchIndex, searchTerms])

  const items = useMemo(
    () =>
      contents.filter(
        (content) =>
          matchesKind(content, filter) &&
          matchesStatus(content, statusFilter) &&
          matchesQuery(searchIndex.get(content.id) ?? '', searchTerms)
      ),
    [contents, filter, searchIndex, searchTerms, statusFilter]
  )
  const sentenceCount = useMemo(
    () => contents.filter((content) => content.kind === 'sentence').length,
    [contents]
  )
  const visibleItems = items.slice(0, visibleCount)
  const hasMore = visibleCount < items.length
  const headerCollection =
    collection && collection.id === collectionId ? collection : routeCollection
  const headerCounts = loading
    ? {
        sentences: headerCollection?.sentenceCount ?? 0,
        words: headerCollection?.wordCount ?? 0,
      }
    : { sentences: sentenceCount, words: contents.length - sentenceCount }

  const openContent = (content: Content) => {
    if (!headerCollection) {
      return
    }
    navigate(`/contents/${content.id}`, {
      state: { content, collection: headerCollection } satisfies ContentDetailState,
    })
  }

  const handleCopy = async () => {
    const target = headerCollection
    if (!target || copying) {
      return
    }
    setCopying(true)
    try {
      const copied = await api.copyCollection(target.id)
      toast.success(t('collections.copySuccess'), { description: copied.name })
      navigate(`/collections/${copied.id}`, {
        state: { collection: copied } satisfies CollectionDetailState,
      })
    } catch (nextError) {
      toast.error(
        nextError instanceof ApiError
          ? nextError.message
          : t('collections.copyFailed', {
              message: nextError instanceof Error ? nextError.message : t('common.unknown'),
            })
      )
    } finally {
      setCopying(false)
    }
  }

  const handleExport = async () => {
    const target = headerCollection
    if (!target || exporting) {
      return
    }
    setExporting(true)
    try {
      const selectedPath = await save({
        title: t('collections.export'),
        defaultPath: toDpkgFileName(target.name),
        filters: [{ name: t('collections.dpkgFileType'), extensions: ['dpkg'] }],
      })
      if (!selectedPath) {
        return
      }
      const path = selectedPath.toLowerCase().endsWith('.dpkg')
        ? selectedPath
        : `${selectedPath}.dpkg`
      await api.exportCollection(target.id, path)
      toast.success(t('collections.exported'), { description: path })
    } catch (nextError) {
      toast.error(
        nextError instanceof ApiError
          ? nextError.message
          : t('collections.exportFailed', {
              message: nextError instanceof Error ? nextError.message : t('common.unknown'),
            })
      )
    } finally {
      setExporting(false)
    }
  }

  const handleEnableSync = async () => {
    const target = headerCollection
    if (!target || enablingSync) {
      return
    }
    setEnablingSync(true)
    try {
      const updated = await api.enableCollectionSync(target.id)
      setCollection(updated)
      setSyncConfirmOpen(false)
      toast.success(t('collections.syncEnabled'))
    } catch (nextError) {
      toast.error(
        nextError instanceof ApiError
          ? nextError.message
          : t('collections.syncFailed', {
              message: nextError instanceof Error ? nextError.message : t('common.unknown'),
            })
      )
    } finally {
      setEnablingSync(false)
    }
  }

  const handleDelete = async () => {
    if (!collection) {
      return
    }
    setDeleting(true)
    try {
      await api.deleteCollection(collection.id)
      toast.success(t('collections.deleted'))
      setDeleteOpen(false)
      navigate('/collections')
    } catch (nextError) {
      toast.error(
        t('library.collectionDeleteFailed', {
          message:
            nextError instanceof ApiError
              ? nextError.message
              : nextError instanceof Error
                ? nextError.message
                : t('common.unknown'),
        })
      )
    } finally {
      setDeleting(false)
    }
  }

  const isSnapshot = headerCollection?.forkMode === 'snapshot'

  const filters: Array<{ key: CardFilter; label: string }> = [
    { key: 'all', label: t('collections.all') },
    { key: 'sentence', label: t('collections.sentences') },
    { key: 'word', label: t('collections.words') },
    { key: 'phrase', label: t('collections.phrases') },
  ]

  const statusFilters: Array<{ key: StatusFilter; label: string }> = [
    { key: 'all', label: t('collections.all') },
    { key: 'unadded', label: t('collections.statusNew') },
    { key: 'learning', label: t('words.stateLearning') },
    { key: 'review', label: t('words.stateReview') },
    { key: 'relearning', label: t('words.stateRelearning') },
  ]

  if (!headerCollection) {
    if (loading) {
      return (
        <div className={s.Loading}>
          <Spinner className={s.Spin} />
        </div>
      )
    }
    return (
      <div className={s.Page}>
        <TitleBar
          breadcrumbs={[{ label: t('collections.title'), to: '/collections' }]}
          title={t('collections.title')}
          onBack={() => goBack()}
        />
        <p className={s.Error}>{error ?? t('common.unknown')}</p>
      </div>
    )
  }

  let contentBody: React.ReactNode
  if (loading) {
    contentBody = (
      <div className={s.Loading}>
        <Spinner className={s.Spin} />
      </div>
    )
  } else {
    contentBody = (
      <>
        <div className={s.Filters}>
          <div className={cx(s.FilterField, s.SearchFilter)}>
            <span className={s.FilterLabel}>{t('collections.searchLabel')}</span>
            <div className={s.SearchField}>
              <Search className={s.SearchIcon} />
              <Input
                value={query}
                className={s.SearchInput}
                placeholder={t('collections.searchPlaceholder')}
                aria-label={t('collections.searchLabel')}
                onChange={(event) => {
                  setQuery(event.target.value)
                  setVisibleCount(PAGE_SIZE)
                }}
              />
            </div>
          </div>
          <div className={s.FilterField}>
            <span className={s.FilterLabel}>{t('collections.contentType')}</span>
            <Select
              value={filter}
              aria-label={t('collections.contentType')}
              onChange={(event) => {
                setFilter(event.target.value as CardFilter)
                setVisibleCount(PAGE_SIZE)
              }}
            >
              {filters.map((item) => (
                <option key={item.key} value={item.key}>
                  {item.label} ({counts[item.key]})
                </option>
              ))}
            </Select>
          </div>
          <div className={s.FilterField}>
            <span className={s.FilterLabel}>{t('collections.studyStatus')}</span>
            <CommandSelect
              value={statusFilter}
              ariaLabel={t('collections.studyStatus')}
              options={statusFilters.map((item) => ({
                value: item.key,
                label: (
                  <span className={s.StatusOption} data-state={item.key}>
                    {item.key !== 'all' && <span className={s.StatusDot} />}
                    {item.label} ({statusCounts[item.key]})
                  </span>
                ),
              }))}
              onValueChange={(value) => {
                setStatusFilter(value as StatusFilter)
                setVisibleCount(PAGE_SIZE)
              }}
            />
          </div>
        </div>

        {items.length === 0 ? (
          contents.length > 0 ? (
            <div className={s.Empty}>
              <Languages />
              <h2>{t('collections.noFilteredCards')}</h2>
              <p>{t('collections.noFilteredCardsDesc')}</p>
              <div className={s.EmptyActions}>
                <Button
                  variant="secondary"
                  onClick={() => {
                    setQuery('')
                    setFilter('all')
                    setStatusFilter('all')
                    setVisibleCount(PAGE_SIZE)
                  }}
                >
                  {t('collections.clearFilter')}
                </Button>
              </div>
            </div>
          ) : (
            <div className={s.Empty}>
              <Languages />
              <h2>{t('collections.noCards')}</h2>
              <p>{t('collections.noCardsDesc')}</p>
              <div className={s.EmptyActions}>
                <Button
                  variant="secondary"
                  onClick={() =>
                    navigate(contentNewPath({ collectionId: headerCollection.id, kind: 'sentence' }))
                  }
                >
                  <FileText />
                  {t('collections.newSentence')}
                </Button>
                <Button
                  variant="secondary"
                  onClick={() =>
                    navigate(contentNewPath({ collectionId: headerCollection.id, kind: 'word' }))
                  }
                >
                  <BookOpen />
                  {t('collections.newWord')}
                </Button>
                <Button
                  variant="secondary"
                  onClick={() =>
                    navigate(contentNewPath({ collectionId: headerCollection.id, kind: 'phrase' }))
                  }
                >
                  <Quote />
                  {t('collections.newPhrase')}
                </Button>
              </div>
            </div>
          )
        ) : (
          <div className={s.List}>
            {visibleItems.map((content) => {
              const state = contentState(content)
              if (content.kind === 'sentence') {
                return (
                  <article
                    key={`sentence-${content.id}`}
                    className={s.Row}
                    role="button"
                    tabIndex={0}
                    onClick={() => openContent(content)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        openContent(content)
                      }
                    }}
                  >
                    <span className={cx(s.Kind, s.KindSentence)}>
                      {t('collections.sentenceBadge')}
                    </span>
                    <div className={s.RowMain}>
                      <strong className={s.RowTitle}>{content.text}</strong>
                      <span className={s.RowSub}>
                        {content.translation || t('review.noTranslation')}
                      </span>
                    </div>
                    <span className={cx(s.State, s[`State_${state}`])}>
                      {stateLabel(state, t)}
                    </span>
                    <ChevronRight className={s.Chevron} />
                  </article>
                )
              }
              const parsed = parseContent(content)
              return (
                <article
                  key={`content-${content.id}`}
                  className={s.Row}
                  role="button"
                  tabIndex={0}
                  onClick={() => openContent(content)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      openContent(content)
                    }
                  }}
                >
                  <span
                    className={cx(s.Kind, content.kind === 'phrase' ? s.KindPhrase : s.KindWord)}
                  >
                    {content.kind === 'phrase'
                      ? t('collections.phraseBadge')
                      : t('collections.wordBadge')}
                  </span>
                  <div className={s.RowMain}>
                    <strong className={s.RowTitle}>{content.text}</strong>
                    <span className={s.RowSub}>
                      {content.translation || t('words.noMeaning')}
                      {parsed.card.due ? ` · ${formatDateTimeMinute(parsed.card.due)}` : ''}
                    </span>
                  </div>
                  <span className={cx(s.State, s[`State_${state}`])}>
                    {stateLabel(state, t)}
                  </span>
                  <ChevronRight className={s.Chevron} />
                </article>
              )
            })}
          </div>
        )}

        {hasMore && (
          <div className={s.LoadMore}>
            <Button
              variant="secondary"
              onClick={() => {
                setVisibleCount((count) => count + PAGE_SIZE)
              }}
            >
              {t('collections.loadMore')}
            </Button>
          </div>
        )}
      </>
    )
  }

  return (
    <div className={s.Page}>
      <TitleBar
        breadcrumbs={[
          { label: t('collections.title'), to: '/collections' },
          {
            label: headerCollection.name,
            prefix: <span className={s.Dot} style={{ backgroundColor: headerCollection.color }} />,
          },
        ]}
        title={headerCollection.name}
        desktopExtra={
          <p className={s.Subtitle}>
            {t('collections.counts', headerCounts)}
            {headerCollection.syncEnabled === false
              ? ` · ${t('collections.syncDisabled')}`
              : ''}
          </p>
        }
        onBack={() => goBack()}
        actions={
          isSnapshot ? (
            <>
              <Button variant="primary" size="sm" loading={copying} onClick={() => handleCopy()}>
                <Copy />
                {copying ? t('collections.copying') : t('collections.copyAsMine')}
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="secondary"
                    size="sm"
                    icon
                    disabled={loading}
                    aria-label={t('common.more')}
                    title={t('common.more')}
                  >
                    <Ellipsis />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onSelect={() => setReviewOpen(true)}>
                    <Play />
                    {t('collections.review')}
                  </DropdownMenuItem>
                  <DropdownMenuItem disabled={exporting} onSelect={() => handleExport()}>
                    <Download />
                    {exporting ? t('collections.exporting') : t('collections.export')}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </>
          ) : (
            <>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="primary" size="sm" disabled={loading}>
                    <Plus />
                    {t('collections.add')}
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem
                    onSelect={() =>
                      navigate(
                        contentNewPath({ collectionId: headerCollection.id, kind: 'sentence' })
                      )
                    }
                  >
                    <FileText />
                    {t('collections.newSentence')}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onSelect={() =>
                      navigate(contentNewPath({ collectionId: headerCollection.id, kind: 'word' }))
                    }
                  >
                    <BookOpen />
                    {t('collections.newWord')}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onSelect={() =>
                      navigate(contentNewPath({ collectionId: headerCollection.id, kind: 'phrase' }))
                    }
                  >
                    <Quote />
                    {t('collections.newPhrase')}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="secondary"
                    size="sm"
                    icon
                    disabled={loading}
                    aria-label={t('common.more')}
                    title={t('common.more')}
                  >
                    <Ellipsis />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onSelect={() => setReviewOpen(true)}>
                    <Play />
                    {t('collections.review')}
                  </DropdownMenuItem>
                  <DropdownMenuItem disabled={exporting} onSelect={() => handleExport()}>
                    <Download />
                    {exporting ? t('collections.exporting') : t('collections.export')}
                  </DropdownMenuItem>
                  {headerCollection.syncEnabled === false && (
                    <DropdownMenuItem
                      disabled={enablingSync}
                      onSelect={() => setSyncConfirmOpen(true)}
                    >
                      <Upload />
                      {enablingSync
                        ? t('collections.syncingCloud')
                        : t('collections.syncToCloud')}
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={() => setEditOpen(true)}>
                    <Pencil />
                    {t('common.edit')}
                  </DropdownMenuItem>
                  <DropdownMenuItem variant="danger" onSelect={() => setDeleteOpen(true)}>
                    <Trash2 />
                    {t('common.delete')}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </>
          )
        }
      />

      {error && <p className={s.Error}>{error}</p>}

      {contentBody}

      <ReviewModeDialog
        open={reviewOpen}
        onOpenChange={setReviewOpen}
        collectionId={headerCollection.id}
      />

      <CollectionDialog
        open={editOpen}
        onOpenChange={setEditOpen}
        collection={collection}
        onSaved={(saved) => {
          setCollection(saved)
          toast.success(t('common.saveSuccess'))
        }}
      />

      <ConfirmDialog
        open={syncConfirmOpen}
        title={t('collections.syncConfirmTitle')}
        description={
          headerCollection.forkMode === 'reference'
            ? t('collections.syncConfirmReference', { name: headerCollection.name })
            : t('collections.syncConfirmCopy', {
                name: headerCollection.name,
                count: headerCounts.sentences + headerCounts.words,
              })
        }
        confirmLabel={t('collections.syncToCloud')}
        busy={enablingSync}
        onConfirm={() => handleEnableSync()}
        onCancel={() => setSyncConfirmOpen(false)}
      />

      <ConfirmDialog
        open={deleteOpen}
        title={t('library.collectionDeleteTitle')}
        description={t('library.collectionDeleteConfirm', {
          name: collection?.name ?? headerCollection.name,
        })}
        confirmLabel={t('common.delete')}
        danger
        busy={deleting}
        onConfirm={() => handleDelete()}
        onCancel={() => setDeleteOpen(false)}
      />
    </div>
  )
}

export default CollectionDetailPage
