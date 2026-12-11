import React from 'react'
import { LuCheck, LuMinus } from 'react-icons/lu'

const body =
  '-apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif'
const display = body

export default {
  themeName: 'Studio',
  props: {
    MuiCheckbox: {
      icon: React.createElement('span', { className: 'music-checkbox' }),
      checkedIcon: React.createElement(
        'span',
        { className: 'music-checkbox is-checked' },
        React.createElement(LuCheck),
      ),
      indeterminateIcon: React.createElement(
        'span',
        { className: 'music-checkbox is-checked' },
        React.createElement(LuMinus),
      ),
    },
  },
  palette: {
    type: 'dark',
    primary: { main: '#fa586a', contrastText: '#ffffff' },
    secondary: { main: '#fa586a' },
    background: { default: '#1c1c1e', paper: '#252527' },
    text: { primary: '#f5f5f7', secondary: '#a1a1a6', disabled: '#78787d' },
    divider: 'rgba(200,210,225,0.09)',
    action: {
      active: '#a1a1a6',
      hover: 'rgba(220,230,240,0.055)',
      selected: 'rgba(250,88,106,0.12)',
    },
    error: { main: '#f0a09c' },
  },
  typography: {
    fontFamily: body,
    fontSize: 13,
    h4: { fontFamily: display, fontWeight: 650, letterSpacing: '-0.035em' },
    h5: { fontFamily: display, fontWeight: 600, letterSpacing: '-0.025em' },
    h6: { fontFamily: display, fontWeight: 550 },
    button: { textTransform: 'none', fontWeight: 600, letterSpacing: 0 },
  },
  shape: { borderRadius: 6 },
  sidebar: { width: 224, closedWidth: 64 },
  overrides: {
    MuiCssBaseline: { '@global': { body: { fontFamily: body } } },
    MuiButtonBase: {
      root: {
        '&:focus-visible': { outline: '2px solid #fa586a', outlineOffset: 3 },
      },
    },
    MuiButton: {
      root: { borderRadius: 6, padding: '5px 12px', minHeight: 32 },
      contained: { boxShadow: 'none' },
      containedPrimary: {
        '&:hover': { backgroundColor: '#ff6b7b', boxShadow: 'none' },
      },
    },
    MuiPaper: {
      elevation1: { boxShadow: 'none' },
      elevation2: { boxShadow: 'none' },
    },
    MuiCard: { root: { backgroundImage: 'none' } },
    MuiTableCell: {
      root: {
        borderBottom: '1px solid rgba(200,210,225,.065)',
        padding: '7px 12px',
      },
      head: {
        color: '#a1a1a6',
        backgroundColor: '#1c1c1e',
        fontWeight: 500,
        fontSize: 11,
      },
    },
    MuiTableRow: {
      root: { '&$selected': { backgroundColor: 'rgba(250,88,106,.1)' } },
    },
    MuiFilledInput: {
      root: {
        backgroundColor: '#2c2c2e',
        borderRadius: 8,
        '&:hover': { backgroundColor: '#333336' },
      },
      underline: { '&:before, &:after': { display: 'none' } },
    },
    MuiOutlinedInput: {
      root: { borderRadius: 8 },
      notchedOutline: { borderColor: '#38383a' },
    },
    MuiInput: { underline: { '&:before': { borderColor: '#48484a' } } },
    MuiChip: {
      root: {
        backgroundColor: '#303033',
        borderRadius: 6,
        height: 25,
        fontSize: 11,
      },
    },
    MuiTooltip: { tooltip: { backgroundColor: '#38383a', fontSize: 12 } },
    MuiDialog: {
      paper: {
        backgroundColor: '#252527',
        border: '1px solid #38383a',
        boxShadow: '0 24px 80px #14171b66',
      },
    },
    MuiMenu: {
      paper: { backgroundColor: '#2c2c2e', border: '1px solid #38383a' },
    },
    RaLayout: {
      root: {
        minWidth: 0,
        height: '100dvh',
        minHeight: '100dvh',
        overflow: 'hidden',
      },
      appFrame: { marginTop: '64px !important', minHeight: 0 },
      contentWithSidebar: { minHeight: 0 },
      content: {
        padding: '28px 32px 32px',
        minWidth: 0,
        marginLeft: 224,
        overflowY: 'auto',
        overscrollBehaviorY: 'contain',
      },
    },
    RaSidebar: { drawerPaper: { backgroundColor: '#252527' } },
    RaList: {
      content: {
        backgroundColor: 'transparent',
        boxShadow: 'none',
        overflow: 'visible',
      },
    },
    RaDatagrid: {
      rowEven: { backgroundColor: 'transparent' },
      rowOdd: { backgroundColor: 'transparent' },
    },
    RaMenuItemLink: {
      root: { color: '#a1a1a6', borderRadius: 8, minHeight: 42 },
      active: { color: '#fa586a', backgroundColor: 'rgba(250,88,106,.1)' },
    },
    NDAlbumGridView: {
      root: { margin: '20px 0' },
      albumName: {
        fontSize: 14,
        fontWeight: 600,
        marginTop: 12,
        lineHeight: 1.6,
      },
      albumSubtitle: { fontSize: 12, color: '#a1a1a6', lineHeight: 1.8 },
      link: {
        borderRadius: 9,
        overflow: 'hidden',
        boxShadow: '0 6px 16px #14171b25',
      },
      albumContainer: { paddingBottom: 12 },
    },
    NDAlbumDetails: {
      root: {
        backgroundColor: 'transparent',
        padding: '24px 0 !important',
        minWidth: '0 !important',
      },
      cover: { borderRadius: 10, boxShadow: '0 18px 40px #14171b55' },
      cardContents: { gap: 20, alignItems: 'center' },
      recordName: {
        fontFamily: display,
        fontSize: 'clamp(23px, 3vw, 44px)',
        lineHeight: 1.15,
        letterSpacing: '-.035em',
        fontWeight: 650,
      },
      recordArtist: { marginTop: 10, fontSize: 16 },
      recordMeta: { color: '#a1a1a6', marginTop: 10, fontSize: 12 },
    },
  },
  player: { theme: 'dark', stylesheet: '' },
}
