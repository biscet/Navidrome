import { Link } from 'react-router-dom'

export const BrandMark = () => (
  <svg viewBox="0 0 32 32" fill="none" aria-hidden="true">
    <path
      d="M5 20V12M11 25V7M17 29V3M23 24V8M29 19V13"
      stroke="currentColor"
      strokeWidth="3"
      strokeLinecap="round"
    />
  </svg>
)

export default function Brand() {
  return (
    <Link className="studio-brand" to="/" aria-label="Navidrome — главная">
      <BrandMark />
      <span>
        navidrome<span className="studio-brand-dot">.</span>
      </span>
    </Link>
  )
}
