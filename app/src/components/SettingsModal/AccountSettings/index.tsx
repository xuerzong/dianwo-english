import type React from 'react'
import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import copy from 'copy-to-clipboard'
import { Copy, LogOut, Plus, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { openUrl } from '@tauri-apps/plugin-opener'
import {
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Spinner,
} from '@dianwo.co/ui'
import { getRemoteWebBaseUrl, remoteAuth } from '@/api/remote'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { RemoteServerConfig } from '@/components/RemoteServerConfig'
import { UserAvatar } from '@/components/UserAvatar'
import { useAuth } from '@/context/AuthContext'
import { formatDateTimeMinute } from '@/lib/date'
import { useTranslate } from '@/services/i18n'
import s from './index.module.less'

export const AccountSettings: React.FC = () => {
  const t = useTranslate()
  const queryClient = useQueryClient()
  const { session, user, isAuthenticated, startLogin, logout } = useAuth()
  const [opening, setOpening] = useState(false)
  const [tokenDialogOpen, setTokenDialogOpen] = useState(false)
  const [tokenName, setTokenName] = useState('')
  const [deleteToken, setDeleteToken] = useState<{ id: string; name: string } | null>(null)
  const tokensQueryKey = ['auth', 'tokens', session?.token ?? null]

  const tokensQuery = useQuery({
    queryKey: tokensQueryKey,
    queryFn: () => remoteAuth.listAccessTokens(),
    enabled: isAuthenticated,
    retry: false,
  })

  const createAccessTokenMutation = useMutation({
    mutationFn: (name: string) => remoteAuth.createAccessToken(name),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: tokensQueryKey })
      setTokenDialogOpen(false)
      setTokenName('')
      toast.success(t('account.accessTokenCreated'))
    },
    onError: (error) => {
      const message = error instanceof Error ? error.message : t('common.unknown')
      toast.error(t('account.accessTokenCreateFailed', { message }))
    },
  })

  const deleteAccessTokenMutation = useMutation({
    mutationFn: (tokenId: string) => remoteAuth.deleteAccessToken(tokenId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: tokensQueryKey })
      setDeleteToken(null)
      toast.success(t('account.accessTokenDeleted'))
    },
    onError: (error) => {
      const message = error instanceof Error ? error.message : t('common.unknown')
      toast.error(t('account.accessTokenDeleteFailed', { message }))
    },
  })

  const handleStartLogin = async () => {
    if (opening) {
      return
    }
    setOpening(true)
    try {
      await startLogin()
    } catch (error) {
      const message = error instanceof Error ? error.message : t('common.unknown')
      toast.error(t('account.openLoginFailed', { message }))
    } finally {
      setOpening(false)
    }
  }

  const handleLogout = async () => {
    try {
      await logout()
      toast.success(t('account.loggedOut'))
    } catch (error) {
      const message = error instanceof Error ? error.message : t('common.unknown')
      toast.error(t('account.logoutFailed', { message }))
    }
  }

  const handleOpenWebSettings = () => {
    if (!user?.id) {
      return
    }
    const userSettingsUrl = `${getRemoteWebBaseUrl()}/users/${encodeURIComponent(user.id)}/settings`
    openUrl(userSettingsUrl).catch(() => {
      window.open(userSettingsUrl, '_blank', 'noopener,noreferrer')
    })
  }

  const displayName = user?.name || t('account.userName')
  const contact = user?.phoneNumber || user?.email || t('account.contactUnset')
  const accessTokenUserId = user?.id || ''
  const accessTokens = tokensQuery.data ?? []

  const handleOpenCreateToken = () => {
    setTokenName('')
    setTokenDialogOpen(true)
  }

  const handleTokenDialogOpenChange = (nextOpen: boolean) => {
    if (createAccessTokenMutation.isPending) {
      return
    }
    setTokenDialogOpen(nextOpen)
    if (!nextOpen) {
      setTokenName('')
    }
  }

  const handleCreateAccessToken = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (createAccessTokenMutation.isPending) {
      return
    }
    createAccessTokenMutation.mutate(tokenName)
  }

  const handleDeleteAccessToken = () => {
    if (!deleteToken || deleteAccessTokenMutation.isPending) {
      return
    }
    deleteAccessTokenMutation.mutate(deleteToken.id)
  }

  const handleCopy = async (value: string) => {
    try {
      const copied = await copy(value)
      if (copied) {
        toast.success(t('account.accessTokenCopied'))
      } else {
        toast.error(t('account.accessTokenCopyFailed'))
      }
    } catch {
      toast.error(t('account.accessTokenCopyFailed'))
    }
  }

  let tokensContent: React.ReactNode
  if (tokensQuery.isPending) {
    tokensContent = (
      <div className={s.TokenLoading}>
        <Spinner className={s.Spin} />
        {t('common.loading')}
      </div>
    )
  } else if (tokensQuery.isError) {
    tokensContent = (
      <div className={s.TokenEmpty}>
        {t('account.accessTokenLoadFailed', {
          message:
            tokensQuery.error instanceof Error ? tokensQuery.error.message : t('common.unknown'),
        })}
      </div>
    )
  } else if (accessTokens.length === 0) {
    tokensContent = <div className={s.TokenEmpty}>{t('account.accessTokenEmpty')}</div>
  } else {
    tokensContent = (
      <div className={s.TokenList}>
        {accessTokens.map((tokenItem) => {
          const deleting =
            deleteAccessTokenMutation.isPending &&
            deleteAccessTokenMutation.variables === tokenItem.id
          return (
            <div key={tokenItem.id} className={s.TokenItem}>
              <div className={s.TokenItemHead}>
                <strong>{tokenItem.name}</strong>
                <small>
                  {t('account.accessTokenCreatedAt', {
                    date: formatDateTimeMinute(tokenItem.createdAt),
                  })}
                </small>
              </div>
              <div className={s.TokenRow}>
                <div className={s.TokenValue}>
                  <code title={tokenItem.token}>{tokenItem.token}</code>
                  <button
                    type="button"
                    className={s.CopyButton}
                    title={t('account.accessTokenCopy')}
                    aria-label={t('account.accessTokenCopy')}
                    onClick={() => handleCopy(tokenItem.token)}
                  >
                    <Copy />
                  </button>
                </div>
                <Button
                  type="button"
                  variant="danger"
                  size="sm"
                  icon
                  title={t('account.accessTokenDelete')}
                  aria-label={t('account.accessTokenDelete')}
                  loading={deleting}
                  disabled={deleteAccessTokenMutation.isPending}
                  onClick={() => setDeleteToken({ id: tokenItem.id, name: tokenItem.name })}
                >
                  {!deleting && <Trash2 />}
                </Button>
              </div>
            </div>
          )
        })}
      </div>
    )
  }

  return (
    <section className={s.Section}>
      <div className={s.SectionHead}>
        <h3>{t('settings.tabAccount')}</h3>
        <p>{t('settings.accountDesc')}</p>
      </div>

      {isAuthenticated ? (
        <div className={s.Authenticated}>
          <div className={s.AccountCard}>
            <div className={s.AccountInfo}>
              <button
                type="button"
                className={s.AvatarButton}
                aria-label={t('account.openWebSettings')}
                title={t('account.openWebSettings')}
                disabled={!user?.id}
                onClick={() => handleOpenWebSettings()}
              >
                <span className={s.Avatar}>
                  <UserAvatar seed={user?.id || ''} src={user?.avatar} alt={displayName} />
                </span>
              </button>
              <span className={s.AccountText}>
                <button
                  type="button"
                  className={s.AccountName}
                  disabled={!user?.id}
                  onClick={() => handleOpenWebSettings()}
                >
                  {displayName}
                </button>
                <small>{contact}</small>
              </span>
            </div>
            <Button variant="primary" size="sm" className={s.Logout} onClick={() => handleLogout()}>
              <LogOut />
              {t('account.logout')}
            </Button>
          </div>
          <div className={s.TokenCard}>
            <div className={s.TokenTitle}>
              <strong>{t('account.accessToken')}</strong>
              <small>{t('account.accessTokenDesc')}</small>
            </div>
            <div className={s.TokenFields}>
              <div className={s.TokenField}>
                <span>{t('account.accessTokenUserId')}</span>
                <div className={s.TokenValue}>
                  <code title={accessTokenUserId}>{accessTokenUserId}</code>
                  <button
                    type="button"
                    className={s.CopyButton}
                    title={t('account.accessTokenCopy')}
                    aria-label={t('account.accessTokenCopy')}
                    onClick={() => handleCopy(accessTokenUserId)}
                  >
                    <Copy />
                  </button>
                </div>
              </div>
              <div className={s.TokenListHead}>
                <span>{t('account.accessTokenList')}</span>
                <Button variant="secondary" size="sm" onClick={() => handleOpenCreateToken()}>
                  <Plus />
                  {t('account.accessTokenCreate')}
                </Button>
              </div>
              {tokensContent}
            </div>
          </div>
        </div>
      ) : (
        <div className={s.LoginBox}>
          <Button variant="primary" block loading={opening} onClick={() => handleStartLogin()}>
            {t('account.loginAction')}
          </Button>
        </div>
      )}

      <RemoteServerConfig />

      <Dialog open={tokenDialogOpen} onOpenChange={handleTokenDialogOpenChange}>
        <DialogContent size="sm">
          <DialogHeader>
            <div>
              <DialogTitle>{t('account.accessTokenCreateTitle')}</DialogTitle>
              <DialogDescription>{t('account.accessTokenCreateDesc')}</DialogDescription>
            </div>
            <DialogClose
              aria-label={t('common.close')}
              disabled={createAccessTokenMutation.isPending}
            />
          </DialogHeader>
          <form className={s.TokenCreateForm} onSubmit={handleCreateAccessToken}>
            <Input
              autoFocus
              value={tokenName}
              maxLength={100}
              placeholder={t('account.accessTokenNamePlaceholder')}
              aria-label={t('account.accessTokenNamePlaceholder')}
              onChange={(event) => setTokenName(event.target.value)}
            />
            <DialogFooter>
              <Button
                type="button"
                variant="ghost"
                disabled={createAccessTokenMutation.isPending}
                onClick={() => handleTokenDialogOpenChange(false)}
              >
                {t('common.cancel')}
              </Button>
              <Button type="submit" variant="primary" loading={createAccessTokenMutation.isPending}>
                {t('common.create')}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={deleteToken !== null}
        title={t('account.accessTokenDeleteTitle')}
        description={t('account.accessTokenDeleteConfirm', {
          name: deleteToken?.name ?? '',
        })}
        confirmLabel={t('common.delete')}
        danger
        busy={deleteAccessTokenMutation.isPending}
        onConfirm={() => handleDeleteAccessToken()}
        onCancel={() => {
          if (!deleteAccessTokenMutation.isPending) {
            setDeleteToken(null)
          }
        }}
      />
    </section>
  )
}
