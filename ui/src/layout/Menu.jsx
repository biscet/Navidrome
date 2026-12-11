import { useSelector } from 'react-redux'
import { NavLink } from 'react-router-dom'
import { getResources, useTranslate } from 'react-admin'
import {
  LuHeadphones,
  LuClock3,
  LuDisc3,
  LuMicVocal,
  LuMusic2,
  LuRadio,
  LuHeart,
  LuListMusic,
  LuSettings2,
  LuPlus,
  LuCompass,
} from 'react-icons/lu'
import PlaylistsSubMenu from './PlaylistsSubMenu'
import LibrarySelector from '../common/LibrarySelector'
import config from '../config'
import { SearchField } from '../studio/Search'
import { AlbumRouletteButton } from '../studio/AlbumRoulette'
import DiscoveryActivity from './DiscoveryActivity'

export default function Menu() {
  const resources = useSelector(getResources)
  const translate = useTranslate()
  const link = (to, label, Icon, exact = false) => (
    <NavLink
      key={to}
      to={to}
      exact={exact}
      isActive={
        to === '/album'
          ? (_, location) =>
              location.pathname.startsWith('/album') &&
              !location.pathname.includes('/starred')
          : undefined
      }
      className={`studio-nav-link${to === '/discover' ? ' music-discovery-nav-link' : ''}`}
      activeClassName="is-active"
    >
      <Icon aria-hidden="true" />
      <span>{label}</span>
      {to === '/discover' && <DiscoveryActivity />}
    </NavLink>
  )
  return (
    <nav
      className="studio-sidebar music-sidebar-minimal"
      aria-label="Медиатека"
    >
      <SearchField compact />
      <div className="studio-nav-group music-nav-listen">
        {link('/listen', 'Слушать', LuHeadphones)}
        {link('/discover', 'Открывать', LuCompass)}
        <AlbumRouletteButton />
      </div>
      <div className="studio-nav-label">Медиатека</div>
      <div className="studio-nav-group">
        {link('/', 'Недавно добавлено', LuClock3, true)}
        {link('/artist', 'Исполнители', LuMicVocal)}
        {link('/album', 'Альбомы', LuDisc3)}
        {link('/song', 'Песни', LuMusic2)}
        {config.enableFavourites && link('/album/starred', 'Любимое', LuHeart)}
        {link('/radio', 'Радио', LuRadio)}
        {resources.some((r) => r.name === 'share' && r.hasList) &&
          link(
            '/share',
            translate('resources.share.name', { smart_count: 2 }),
            LuListMusic,
          )}
      </div>
      <div className="music-nav-playlist-section">
        <div className="studio-playlist-heading">
          <NavLink
            to="/playlist"
            exact
            className="music-playlists-title"
            activeClassName="is-active"
          >
            Плейлисты
          </NavLink>
          <NavLink
            to="/playlist/create"
            className="music-playlist-create"
            aria-label="Создать плейлист"
            title="Создать плейлист"
          >
            <LuPlus />
          </NavLink>
        </div>
        {config.devSidebarPlaylists && (
          <div className="studio-playlists">
            <PlaylistsSubMenu compact sidebarIsOpen />
          </div>
        )}
      </div>
      <div className="studio-sidebar-bottom">
        <LibrarySelector />
        {link('/personal', 'Настройки', LuSettings2)}
      </div>
    </nav>
  )
}
