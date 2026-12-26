import React from 'react'
import { useEffect, useRef, useState } from 'react'
import { Slot } from 'radix-ui'
import { useLocalStorageState } from 'ahooks'
import { openUrl } from '@tauri-apps/plugin-opener'
import { PanelLeftClose, TextAlignStart, UserRound, X } from 'lucide-react'
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom'
import { Drawer } from 'vaul'
import { Logo, LogoIcon } from '@/components/Logo'
import { SyncProgressToast } from '@/components/SyncProgressToast'
import { UserAvatar } from '@/components/UserAvatar'
import { Tooltip, TooltipProvider } from '@dianwo.co/ui'
import { useAuth } from '@/context/AuthContext'
import { useSettingsModal } from '@/context/SettingsModalContext'
import { useIsMobileViewport } from '@/hooks/useIsMobileViewport'
import { HouseIcon, FolderIcon, SettingsAltIcon } from '@coolicons/react/fill'
import { useTranslate } from '@/services/i18n'
import { GithubIcon } from '@/components/GithubIcon'
import s from './index.module.less'

const GITHUB_URL = 'https://github.com/xuerzong/dianwo-english'

interface SidebarTooltipProps {
  label: string
  collapsed: boolean
}

const SidebarTooltip: React.FC<React.PropsWithChildren<SidebarTooltipProps>> = ({
  label,
  collapsed,
  children,
}) => (collapsed ? <Tooltip content={label}>{children}</Tooltip> : <>{children}</>)

export const AppShell: React.FC = () => {
  const t = useTranslate()
  const { pathname } = useLocation()
  const { openSettings } = useSettingsModal()
  const { user } = useAuth()
  const accountLabel = user ? user.name || t('account.userName') : t('account.login')
  const [collapsed, setCollapsed] = useLocalStorageState('dianwo.sidebar.collapsed', {
    defaultValue: false,
  })
  const mobile = useIsMobileViewport()
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false)
  const sidebarCollapsed = mobile ? false : Boolean(collapsed)
  const showMobileMenuButton = mobile && (pathname === '/' || pathname === '/collections')
  const mainRef = useRef<HTMLElement>(null)

  useEffect(() => {
    mainRef.current?.scrollTo({ top: 0, behavior: 'auto' })
    window.scrollTo({ top: 0, behavior: 'auto' })
    setMobileMenuOpen(false)
  }, [pathname])

  useEffect(() => {
    if (!mobile) {
      return
    }
    const root = document.getElementById('root')
    root?.setAttribute('data-mobile-shell', 'true')
    return () => {
      root?.removeAttribute('data-mobile-shell')
    }
  }, [mobile])

  const closeMobileMenu = () => {
    setMobileMenuOpen(false)
  }

  const handleCollapse = () => {
    if (mobile) {
      closeMobileMenu()
      return
    }
    setCollapsed(true)
  }

  const handleAccountClick = () => {
    if (mobile) {
      closeMobileMenu()
    }
    openSettings('account')
  }

  const menus = [
    {
      path: '/',
      label: t('nav.home'),
      icon: HouseIcon,
    },
    {
      path: '/collections',
      label: t('nav.collections'),
      icon: FolderIcon,
    },
  ]

  const sidebarContent = (
    <TooltipProvider delayDuration={250}>
      <div className={s.SidebarHeader}>
        <SidebarTooltip label={t('nav.expand')} collapsed={sidebarCollapsed}>
          <Link
            to="/"
            className={s.Brand}
            onClick={(event) => {
              if (mobile) {
                closeMobileMenu()
                return
              }
              if (sidebarCollapsed) {
                event.preventDefault()
                setCollapsed(false)
              }
            }}
            title={sidebarCollapsed ? undefined : t('nav.home')}
            aria-label={sidebarCollapsed ? t('nav.expand') : t('nav.home')}
          >
            {sidebarCollapsed ? <LogoIcon /> : <Logo />}
          </Link>
        </SidebarTooltip>

        {!sidebarCollapsed && (
          <button
            type="button"
            className={s.Toggle}
            onClick={() => handleCollapse()}
            title={mobile ? t('common.close') : t('nav.collapse')}
            aria-label={mobile ? t('common.close') : t('nav.collapse')}
          >
            {mobile ? <X /> : <PanelLeftClose />}
          </button>
        )}
      </div>

      <nav className={s.Nav} aria-label={t('nav.ariaLabel')}>
        {menus.map((menu) => (
          <SidebarTooltip key={menu.path} label={menu.label} collapsed={sidebarCollapsed}>
            <NavLink
              to={menu.path}
              end={menu.path === '/'}
              className={s.NavItem}
              title={sidebarCollapsed ? undefined : menu.label}
              onClick={() => {
                if (mobile) {
                  closeMobileMenu()
                }
              }}
            >
              <Slot.Root className={s.NavIcon}>{React.createElement(menu.icon)}</Slot.Root>
              <span className={s.NavLabel}>{menu.label}</span>
            </NavLink>
          </SidebarTooltip>
        ))}
      </nav>

      <div className={s.Footer}>
        <SidebarTooltip label={accountLabel} collapsed={sidebarCollapsed}>
          <button
            type="button"
            className={s.NavItem}
            onClick={() => {
              handleAccountClick()
            }}
            title={sidebarCollapsed ? undefined : accountLabel}
            aria-label={accountLabel}
          >
            {user ? (
              <span className={s.NavAvatar}>
                <UserAvatar seed={user.id} src={user.avatar} alt={accountLabel} />
              </span>
            ) : (
              <UserRound className={s.NavIcon} />
            )}
            <span className={s.NavLabel}>{accountLabel}</span>
          </button>
        </SidebarTooltip>
        <SidebarTooltip label="GitHub" collapsed={sidebarCollapsed}>
          <button
            type="button"
            className={s.NavItem}
            onClick={() => {
              if (mobile) {
                closeMobileMenu()
              }
              openUrl(GITHUB_URL).catch(() => {
                window.open(GITHUB_URL, '_blank', 'noopener,noreferrer')
              })
            }}
            title={sidebarCollapsed ? undefined : 'GitHub'}
            aria-label="GitHub"
          >
            <GithubIcon className={s.NavIcon} />
            <span className={s.NavLabel}>GitHub</span>
          </button>
        </SidebarTooltip>
        <SidebarTooltip label={t('nav.settings')} collapsed={sidebarCollapsed}>
          <button
            type="button"
            className={s.NavItem}
            onClick={() => {
              if (mobile) {
                closeMobileMenu()
              }
              openSettings()
            }}
            title={sidebarCollapsed ? undefined : t('nav.settings')}
            aria-label={t('nav.settings')}
          >
            <SettingsAltIcon className={s.NavIcon} />
            <span className={s.NavLabel}>{t('nav.settings')}</span>
          </button>
        </SidebarTooltip>
      </div>
    </TooltipProvider>
  )

  return (
    <div
      className={s.Shell}
      data-collapse={!mobile && sidebarCollapsed ? '' : undefined}
      data-mobile={mobile ? '' : undefined}
      data-mobile-menu={showMobileMenuButton ? '' : undefined}
    >
      {mobile ? (
        <Drawer.Root direction="left" open={mobileMenuOpen} onOpenChange={setMobileMenuOpen}>
          <Drawer.Portal>
            <Drawer.Overlay className={s.DrawerOverlay} />
            <Drawer.Content className={s.DrawerContent}>
              <aside className={s.DrawerSidebar}>{sidebarContent}</aside>
            </Drawer.Content>
          </Drawer.Portal>
        </Drawer.Root>
      ) : (
        <aside className={s.Sidebar}>{sidebarContent}</aside>
      )}

      {showMobileMenuButton && !mobileMenuOpen && (
        <button
          type="button"
          className={s.MobileExpand}
          onClick={() => setMobileMenuOpen(true)}
          title={t('nav.expand')}
          aria-label={t('nav.expand')}
        >
          <TextAlignStart />
        </button>
      )}

      <main ref={mainRef} className={s.Main}>
        <Outlet />
      </main>

      <SyncProgressToast />
    </div>
  )
}
