import type React from 'react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { FolderPlus, LayoutGrid, List, Upload } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import { toast } from 'sonner'
import { useLocalStorageState } from 'ahooks'
import { api, ApiError } from '@/api/client'
import { Button, Select, Spinner } from '@dianwo.co/ui'
import { CollectionDialog } from '@/components/CollectionDialog'
import { CollectionFolder } from '@/components/CollectionFolder'
import { CollectionListItem } from '@/components/CollectionListItem'
import type { CollectionDetailState } from '@/lib/navigation'
import { useTranslate } from '@/services/i18n'
import type { Collection } from '@/types'
import { cx } from '@/utils'
import s from './index.module.less'

type CollectionSort = 'name' | 'createdAt' | 'updatedAt'
type CollectionViewMode = 'card' | 'list'

const CollectionsPage: React.FC = () => {
  const t = useTranslate()
  const navigate = useNavigate()
  const [collections, setCollections] = useState<Collection[]>([])
  const [loading, setLoading] = useState(true)
  const [importing, setImporting] = useState(false)
  const [sortBy, setSortBy] = useState<CollectionSort>('name')
  const [viewMode, setViewMode] = useLocalStorageState<CollectionViewMode>(
    'dianwo.collections.viewMode',
    { defaultValue: 'card' }
  )
  const [createOpen, setCreateOpen] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const loadCollections = useCallback(async () => {
    setLoading(true)
    try {
      const nextCollections = await api.listCollections()
      setCollections(nextCollections)
    } catch (error) {
      toast.error(
        error instanceof ApiError
          ? error.message
          : t('collections.loadFailed', {
              message: error instanceof Error ? error.message : t('common.unknown'),
            })
      )
    } finally {
      setLoading(false)
    }
  }, [t])

  useEffect(() => {
    loadCollections()
  }, [loadCollections])

  const sortedCollections = useMemo(() => {
    const items = [...collections]
    const compareName = (a: Collection, b: Collection): number =>
      a.name.localeCompare(b.name, 'zh-CN', { sensitivity: 'base' })
    if (sortBy === 'name') {
      items.sort(compareName)
    } else if (sortBy === 'createdAt') {
      items.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || compareName(a, b))
    } else {
      items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || compareName(a, b))
    }
    return items
  }, [collections, sortBy])

  const openCollection = (collection: Collection) => {
    navigate(`/collections/${collection.id}`, {
      state: { collection } satisfies CollectionDetailState,
    })
  }

  const handleCreated = (collection: Collection) => {
    setCreateOpen(false)
    toast.success(t('collections.created'), { description: collection.name })
    loadCollections()
  }

  const handleImportFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file || importing) {
      return
    }
    if (!file.name.toLowerCase().endsWith('.dpkg')) {
      toast.error(t('collections.importInvalidFile'))
      return
    }
    setImporting(true)
    try {
      const content = await file.text()
      const imported = await api.importCollection(content)
      toast.success(t('collections.imported'), { description: imported.name })
      await loadCollections()
    } catch (error) {
      toast.error(
        error instanceof ApiError
          ? error.message
          : t('collections.importFailed', {
              message: error instanceof Error ? error.message : t('common.unknown'),
            })
      )
    } finally {
      setImporting(false)
    }
  }

  return (
    <div className={s.Page}>
      <header className={s.Header}>
        {!loading && collections.length > 0 && (
          <div className={s.Toolbar}>
            <span className={s.SortLabel}>{t('collections.sort')}</span>
            <Select
              value={sortBy}
              aria-label={t('collections.sort')}
              onChange={(event) => setSortBy(event.target.value as CollectionSort)}
            >
              <option value="name">{t('collections.sortName')}</option>
              <option value="createdAt">{t('collections.sortCreatedAt')}</option>
              <option value="updatedAt">{t('collections.sortUpdatedAt')}</option>
            </Select>
            <div className={s.ViewToggle} role="group" aria-label={t('collections.viewMode')}>
              <button
                type="button"
                className={cx(s.ViewButton, viewMode !== 'list' && s.ViewButtonActive)}
                aria-label={t('collections.cardView')}
                aria-pressed={viewMode !== 'list'}
                title={t('collections.cardView')}
                onClick={() => setViewMode('card')}
              >
                <LayoutGrid className={s.ViewIcon} />
              </button>
              <button
                type="button"
                className={cx(s.ViewButton, viewMode === 'list' && s.ViewButtonActive)}
                aria-label={t('collections.listView')}
                aria-pressed={viewMode === 'list'}
                title={t('collections.listView')}
                onClick={() => setViewMode('list')}
              >
                <List className={s.ViewIcon} />
              </button>
            </div>
          </div>
        )}
        <Button
          variant="secondary"
          loading={importing}
          onClick={() => {
            fileInputRef.current?.click()
          }}
        >
          <Upload />
          {importing ? t('collections.importing') : t('collections.import')}
        </Button>
        <input
          ref={fileInputRef}
          type="file"
          accept=".dpkg"
          style={{ display: 'none' }}
          onChange={(event) => {
            handleImportFile(event)
          }}
        />
        <Button variant="primary" onClick={() => setCreateOpen(true)}>
          <FolderPlus />
          {t('library.collectionNew')}
        </Button>
      </header>

      {loading && (
        <div className={s.Loading}>
          <Spinner className={s.Spin} />
        </div>
      )}

      {!loading && collections.length === 0 && (
        <div className={s.Empty}>
          <div className={s.EmptyIcon}>
            <svg
              width="320"
              height="240"
              viewBox="0 0 320 240"
              fill="none"
              xmlns="http://www.w3.org/2000/svg"
            >
              <path
                d="M160 188C211.362 188 253 184.866 253 181C253 177.134 211.362 174 160 174C108.638 174 67 177.134 67 181C67 184.866 108.638 188 160 188Z"
                fill="#DBEAFE"
              />
              <path
                d="M77 76C77 70 80 66.6667 86 66L125 62C129.667 61.6 133.333 63.2667 136 67L142 74C143.333 76 145.667 76.8333 149 76.5L218 70C223.333 69.5333 226 72.2 226 78L228 153C228.2 158.333 225.533 161.333 220 162L94 177C86.6667 177.933 82.6667 174.933 82 168L77 76Z"
                fill="#60A5FA"
              />
              <path
                d="M83 102C83 98.6667 85 96.8333 89 96.5L218 83.5C220.667 83.1667 222.067 84.6667 222.2 88L224 148L236 96L231 160C230.333 164 228 166.333 224 167L97 181C91 181.667 87.6667 179 87 173L83 102Z"
                fill="#1D4ED8"
              />
              <path
                d="M91 118C91.8667 113.2 94.8667 110.533 100 110L242 94C247.333 93.4 249.5 95.7333 248.5 101L236 162C235.133 166.667 232.133 169.267 227 169.8L96 184C90.3333 184.667 87.6667 182.167 88 176.5C88.1333 174.833 88.3 173 88.5 171L91 118Z"
                fill="#2563EB"
              />
              <path
                d="M100.5 111.5L241.6 95.7"
                strokeWidth="1.6"
                strokeLinecap="round"
                stroke="#60A5FA"
              />
              <path
                d="M231 44C232 50 233 51 238 52C233 53 232 54 231 60C230 54 229 53 224 52C229 51 230 50 231 44Z"
                fill="#60A5FA"
              />
              <path
                d="M245 59C245.6 62.4 246.5 63.3 250 64C246.5 64.7 245.6 65.6 245 69C244.3 65.6 243.5 64.7 240 64C243.5 63.3 244.3 62.4 245 59Z"
                fill="#60A5FA"
              />
            </svg>
          </div>
          <h3>{t('collections.emptyTitle')}</h3>
          <p>{t('collections.emptyDesc')}</p>
          <Button variant="primary" onClick={() => setCreateOpen(true)}>
            <FolderPlus />
            {t('library.collectionNew')}
          </Button>
        </div>
      )}

      {!loading && collections.length > 0 && viewMode === 'list' && (
        <div className={s.List}>
          {sortedCollections.map((collection) => (
            <CollectionListItem
              key={collection.id}
              collection={collection}
              onOpen={() => openCollection(collection)}
            />
          ))}
        </div>
      )}

      {!loading && collections.length > 0 && viewMode !== 'list' && (
        <div className={s.Grid}>
          {sortedCollections.map((collection) => (
            <CollectionFolder
              key={collection.id}
              collection={collection}
              onOpen={() => openCollection(collection)}
            />
          ))}
        </div>
      )}

      <CollectionDialog open={createOpen} onOpenChange={setCreateOpen} onSaved={handleCreated} />
    </div>
  )
}

export default CollectionsPage
