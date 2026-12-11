import React from 'react'
import { useSelector } from 'react-redux'
import { Layout as RALayout } from 'react-admin'
import { useMediaQuery } from '@material-ui/core'
import { NavLink, useLocation } from 'react-router-dom'
import {
  LuHeadphones,
  LuSearch,
  LuLibrary,
  LuListMusic,
  LuCompass,
} from 'react-icons/lu'
import Menu from './Menu'
import AppBar from './AppBar'
import Notification from './Notification'
import useCurrentTheme from '../themes/useCurrentTheme'
import { useSearchRefocus } from '../common'
import { PlaybackQueue } from '../studio/DesktopPlayer'
import { usePlayback } from '../studio/PlaybackContext'
import ScrollRestoration from '../studio/ScrollRestoration'
import { AlbumRouletteProvider } from '../studio/AlbumRoulette'
import { DiscoveryProvider } from '../discovery/useDiscovery'
import DiscoveryActivity from './DiscoveryActivity'
import RouteTransition from './RouteTransition'

const Sidebar = ({ children }) => {
  const desktop = useMediaQuery('(min-width:960px)')
  return desktop ? (
    <aside className="studio-shell-sidebar">{children}</aside>
  ) : null
}

const Layout = (props) => {
  const theme = useCurrentTheme()
  const location = useLocation()
  const queue = useSelector((state) => state.player?.queue || [])
  const { remoteSelected, externalActive, queueOpen } = usePlayback()
  const hasPlayer = queue.length > 0 || remoteSelected || externalActive
  const customHeading =
    ['/', '/listen', '/search', '/discover'].includes(location.pathname) ||
    /\/(album|artist|playlist)\/[^/]+\/show/.test(location.pathname)
  useSearchRefocus()
  return (
    <DiscoveryProvider
      key={localStorage.getItem('userId') || localStorage.getItem('username')}
    >
      <AlbumRouletteProvider>
        <RALayout
          {...props}
          className={`music-shell ${hasPlayer ? 'has-player' : ''} ${queueOpen ? 'has-queue' : ''}`}
          menu={Menu}
          sidebar={Sidebar}
          appBar={AppBar}
          theme={theme}
          notification={Notification}
        >
          <ScrollRestoration />
          <RouteTransition>
            <div
              id="react-admin-title"
              className={
                customHeading ? 'studio-route-title' : 'studio-resource-title'
              }
            />
            <div className="studio-content-body">{props.children}</div>
          </RouteTransition>
          <PlaybackQueue />
        </RALayout>
        <nav
          className="studio-mobile-nav"
          style={{ gridTemplateColumns: 'repeat(5, minmax(0, 1fr))' }}
          aria-label="Основная навигация"
        >
          <NavLink
            to="/"
            exact
            isActive={() =>
              location.pathname === '/' ||
              /^\/(album|artist|song)/.test(location.pathname)
            }
          >
            <LuLibrary />
            <span>Медиатека</span>
          </NavLink>
          <NavLink to="/listen">
            <LuHeadphones />
            <span>Слушать</span>
          </NavLink>
          <NavLink to="/discover" className="music-discovery-nav-link">
            <LuCompass />
            <span>Открывать</span>
            <DiscoveryActivity />
          </NavLink>
          <NavLink to="/playlist">
            <LuListMusic />
            <span>Плейлисты</span>
          </NavLink>
          <NavLink to="/search">
            <LuSearch />
            <span>Поиск</span>
          </NavLink>
        </nav>
      </AlbumRouletteProvider>
    </DiscoveryProvider>
  )
}

export default Layout
