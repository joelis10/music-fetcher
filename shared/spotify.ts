export type SpotifyLink = { kind: string; id: string } | { short: string }

/** Find a Spotify link anywhere in shared or pasted text. */
export function spotifyLink(text: string): SpotifyLink | undefined {
  const full =
    text.match(/\b(?:open|play)\.spotify\.com\/(?:intl-[\w-]+\/)?(?:embed\/)?([a-z]+)\/([A-Za-z0-9]{22})\b/) ??
    text.match(/\bspotify:([a-z]+):([A-Za-z0-9]{22})\b/)
  if (full) return { kind: full[1], id: full[2] }
  const short = text.match(/\b(?:spotify\.link|spoti\.fi)\/[\w-]+/)
  return short ? { short: `https://${short[0]}` } : undefined
}
