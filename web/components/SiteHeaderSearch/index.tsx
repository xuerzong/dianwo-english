'use client'

import type React from 'react'
import { useEffect, useState } from 'react'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { LuSearch } from 'react-icons/lu'
import styles from './index.module.less'

export const SiteHeaderSearch: React.FC = () => {
  const pathname = usePathname() ?? '/'
  const router = useRouter()
  const searchParams = useSearchParams()
  const query = pathname === '/resources' ? (searchParams.get('q') ?? '') : ''
  const [value, setValue] = useState(query)

  useEffect(() => {
    setValue(query)
  }, [query])

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const normalized = value.trim()
    if (normalized) {
      router.push(`/resources?q=${encodeURIComponent(normalized)}`)
      return
    }
    router.push('/resources')
  }

  return (
    <form className={styles.Search} role="search" onSubmit={handleSubmit}>
      <input
        className={styles.Input}
        value={value}
        onChange={(event) => setValue(event.target.value)}
        placeholder="搜索资源"
        aria-label="搜索资源"
        autoCapitalize="none"
      />
      <button type="submit" className={styles.Button} aria-label="搜索">
        <LuSearch className={styles.Icon} />
      </button>
    </form>
  )
}
