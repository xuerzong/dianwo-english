import type { Metadata } from 'next'
import type React from 'react'
import { notFound } from 'next/navigation'
import { UserProfileView } from '@/components/UserProfileView'
import { getCurrentSession } from '@/lib/auth/session'
import { queryUserByIdOrUnionId } from '@/lib/db/queries/user'
import { queryUserCollections } from '@/lib/db/queries/app'
import { parseResourcePagination } from '@/lib/resource-query'
import { formatDateTimeMinute, formatDisplayUserName } from '@/lib/utils/display'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: '用户主页 — Dianwo 英语',
  description: '查看用户分享的英语学习集合。',
}

interface UserPageProps {
  params: Promise<{
    id: string
  }>
  searchParams: Promise<{
    page?: string | string[]
    pageNo?: string | string[]
    pageSize?: string | string[]
  }>
}

const Page: React.FC<UserPageProps> = async ({ params, searchParams }) => {
  const { id } = await params
  const queryParams = await searchParams
  const userId = id.trim()
  if (!userId) {
    notFound()
  }

  const localUser = await queryUserByIdOrUnionId(userId)
  if (!localUser) {
    notFound()
  }

  const session = await getCurrentSession()
  const isOwner = session?.id === localUser.id
  const { pageSize, offset } = parseResourcePagination(queryParams)
  const result = await queryUserCollections(
    localUser.id,
    {
      limit: pageSize,
      offset,
    },
    isOwner
  )

  return (
    <UserProfileView
      userId={localUser.id}
      userName={formatDisplayUserName(localUser.name, localUser.id)}
      avatarSeed={localUser.id}
      userAvatar={localUser.image ?? null}
      joinedAt={formatDateTimeMinute(localUser.createdAt)}
      isOwner={isOwner}
      collections={result.items}
      pageSize={pageSize}
      total={result.total}
    />
  )
}

export default Page
