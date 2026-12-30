/** Same drawing as public/icon.svg, but in the chosen accent colour. */
export function Logo() {
  return (
    <svg viewBox="0 0 512 512" aria-hidden="true">
      <rect width="512" height="512" rx="112" fill="var(--raised)" />
      <circle cx="256" cy="256" r="168" fill="var(--accent)" />
      <g fill="none" stroke="var(--raised)" strokeWidth="7" opacity=".45">
        <circle cx="256" cy="256" r="138" />
        <circle cx="256" cy="256" r="110" />
      </g>
      <circle cx="256" cy="256" r="78" fill="var(--raised)" />
      <path d="M256 212v72m-33-31 33 33 33-33" fill="none" stroke="var(--text)" strokeWidth="20" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}
