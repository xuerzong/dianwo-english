'use client'

import type React from 'react'
import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, Copy, KeyRound, Plus, Trash2 } from 'lucide-react'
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
  toast,
} from '@dianwo.co/ui'
import { CreateAccessTokenFormData, readSchemaMessage } from '@/lib/schemas'
import { copyText } from '@/lib/clipboard'
import { formatDateTimeMinute } from '@/lib/utils/display'
import {
  createAccessToken,
  deleteAccessToken,
  fetchAccessTokens,
  type AccessToken,
} from '@/services/auth'
import styles from './index.module.less'


const readErrorMessage = (error: unknown, fallback: string): string => {
  return error instanceof Error ? error.message : fallback
}

export const UserTokenSettings: React.FC = () => {
  const queryClient = useQueryClient()
  const [name, setName] = useState('')
  const [createOpen, setCreateOpen] = useState(false)
  const [copiedId, setCopiedId] = useState<string | null>(null)

  const tokensQuery = useQuery({
    queryKey: ['auth', 'tokens'],
    queryFn: fetchAccessTokens,
    retry: false,
  })

  useEffect(() => {
    if (!tokensQuery.isError) {
      return
    }
    toast.error(readErrorMessage(tokensQuery.error, '加载令牌失败，请稍后重试。'))
  }, [tokensQuery.error, tokensQuery.isError])

  const createMutation = useMutation({
    mutationFn: () => createAccessToken(name),
    onSuccess: () => {
      setName('')
      setCreateOpen(false)
      toast.success('令牌已创建')
      queryClient.invalidateQueries({ queryKey: ['auth', 'tokens'] })
    },
    onError: (nextError) => {
      toast.error(readErrorMessage(nextError, '创建令牌失败，请稍后重试。'))
    },
  })

  const deleteMutation = useMutation({
    mutationFn: (tokenId: string) => deleteAccessToken(tokenId),
    onSuccess: () => {
      toast.success('令牌已删除')
      queryClient.invalidateQueries({ queryKey: ['auth', 'tokens'] })
    },
    onError: (nextError) => {
      toast.error(readErrorMessage(nextError, '删除令牌失败，请稍后重试。'))
    },
  })

  const handleCreateOpenChange = (nextOpen: boolean) => {
    if (createMutation.isPending) {
      return
    }
    setCreateOpen(nextOpen)
    if (!nextOpen) {
      setName('')
    }
  }

  const handleCopy = async (tokenItem: AccessToken) => {
    const copied = await copyText(tokenItem.token)
    if (!copied) {
      toast.error('复制失败，请手动复制令牌。')
      return
    }
    setCopiedId(tokenItem.id)
    toast.success('已复制令牌')
    window.setTimeout(() => {
      setCopiedId((current) => (current === tokenItem.id ? null : current))
    }, 1500)
  }

  const tokens = tokensQuery.data ?? []

  let tokensContent: React.ReactNode
  if (tokensQuery.isPending) {
    tokensContent = <div className={styles.Empty}>正在加载令牌…</div>
  } else if (tokensQuery.isError) {
    tokensContent = <div className={styles.Empty}>加载令牌失败</div>
  } else if (tokens.length === 0) {
    tokensContent = (
      <div className={styles.Empty}>
        <KeyRound className={styles.EmptyIcon} />
        还没有创建令牌
      </div>
    )
  } else {
    tokensContent = (
      <div className={styles.TokenList}>
        {tokens.map((tokenItem) => {
          const copying = copiedId === tokenItem.id
          const deleting = deleteMutation.isPending && deleteMutation.variables === tokenItem.id
          return (
            <div key={tokenItem.id} className={styles.TokenRow}>
              <div className={styles.TokenInfo}>
                <div className={styles.TokenTitleRow}>
                  <strong className={styles.TokenName}>{tokenItem.name || 'Access Token'}</strong>
                  <span className={styles.TokenDate}>创建于 {formatDateTimeMinute(tokenItem.createdAt, '-')}</span>
                </div>
                <code className={styles.TokenValue}>{tokenItem.token}</code>
              </div>
              <div className={styles.TokenActions}>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => handleCopy(tokenItem)}
                >
                  {copying ? (
                    <Check className={styles.ButtonIcon} />
                  ) : (
                    <Copy className={styles.ButtonIcon} />
                  )}
                  {copying ? '已复制' : '复制'}
                </Button>
                <Button
                  type="button"
                  variant="danger"
                  size="sm"
                  icon
                  title="删除令牌"
                  aria-label="删除令牌"
                  loading={deleting}
                  disabled={deleteMutation.isPending}
                  onClick={() => deleteMutation.mutate(tokenItem.id)}
                >
                  {!deleting && <Trash2 className={styles.ButtonIcon} />}
                </Button>
              </div>
            </div>
          )
        })}
      </div>
    )
  }

  return (
    <div className={styles.Panel}>
      <section className={styles.Card} aria-label="令牌列表">
        <div className={styles.CardHeadRow}>
          <div className={styles.CardHead}>
            <h2 className={styles.CardTitle}>令牌列表</h2>
            <p className={styles.CardDescription}>
              管理用于 MCP 客户端或外部服务访问 Dianwo 英语的令牌。
            </p>
          </div>
          <Button
            type="button"
            variant="primary"
            size="sm"
            className={styles.CreateButton}
            onClick={() => {
              setName('')
              setCreateOpen(true)
            }}
          >
            <Plus className={styles.ButtonIcon} />
            创建令牌
          </Button>
        </div>
        {tokensContent}
      </section>

      <Dialog open={createOpen} onOpenChange={handleCreateOpenChange}>
        <DialogContent size="sm">
          <DialogHeader>
            <div>
              <DialogTitle>创建令牌</DialogTitle>
              <DialogDescription>为令牌设置一个名称，便于识别使用用途。</DialogDescription>
            </div>
            <DialogClose aria-label="关闭" disabled={createMutation.isPending} />
          </DialogHeader>
          <div className={styles.DialogBody}>
            <Input
              autoFocus
              value={name}
              maxLength={100}
              placeholder="令牌名称（可选）"
              aria-label="令牌名称"
              onChange={(event) => setName(event.target.value)}
            />
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              disabled={createMutation.isPending}
              onClick={() => handleCreateOpenChange(false)}
            >
              取消
            </Button>
            <Button
              type="button"
              variant="primary"
              loading={createMutation.isPending}
              onClick={() => {
                const parsed = CreateAccessTokenFormData.safeParse({ name })
                if (!parsed.success) {
                  toast.error(readSchemaMessage(parsed.error))
                  return
                }
                createMutation.mutate()
              }}
            >
              创建
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
