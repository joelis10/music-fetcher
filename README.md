# Music Fetcher

A mobile-first web app for discovering music and requesting it through [Lidarr](https://lidarr.audio), in the
spirit of Overseerr. It suggests albums based on what you play and own, with an easy way to download them and add to your library.

## Features

- **Personal suggestions** from your Last.fm or ListenBrainz history, or from your Lidarr library if you use neither
- **Browsing** by genre, new releases and what's trending
- **One-tap requests** for an album, everything by an artist, or only their future releases
- **30-second previews** before you request, powered by Deezer
- **Spotify link** support for quickly searching for a specific artist, album or track
- **Live downloads** from Lidarr's queue and slskd (if used as your download client)
- **Notifications** when a download finishes, fails or needs your help (requires HTTPS)
- **Installable** as a webapp on mobile + account-wide accent colour customisation 

<details>
<summary><strong>Screenshots</strong></summary>

![Discover on a computer](docs/screenshots/discover.png)

| Search | Artist | Album | Activity |
| --- | --- | --- | --- |
| ![Search](docs/screenshots/search.png) | ![Artist](docs/screenshots/artist.png) | ![Album](docs/screenshots/album.png) | ![Activity](docs/screenshots/activity.png) |

</details>

## Installation

You need a running Lidarr. Images are built for `amd64` and `arm64`.

### Docker Compose

```yaml
services:
  music-fetcher:
    image: ghcr.io/joelis10/music-fetcher:latest
    container_name: music-fetcher
    restart: unless-stopped
    ports:
      - "5056:5056"
    environment:
      LIDARR_URL: http://lidarr:8686
      LIDARR_API_KEY: your-key
      # Add any optional settings from the tables below.
    volumes:
      - data:/data # Storage location for app settings, necessary for persistence
      - cache:/cache # Optional if you don't have much space but allows for faster startups and navigation

# below are only necessary if the above host paths have not been changed from default
volumes: 
  data:
  cache:
```

If using the `docker` CLI, save the above (with your modifications) as `docker-compose.yml`, then run `docker compose up -d`. Otherwise, copy and paste into your container manager (such as Portainer).

### Docker run

```sh
docker run -d \
  --name music-fetcher \
  --restart unless-stopped \
  -p 5056:5056 \
  -e LIDARR_URL=http://192.168.1.10:8686 \
  -e LIDARR_API_KEY=your-key \
  -v music-fetcher-data:/data \
  -v music-fetcher-cache:/cache \
  ghcr.io/joelis10/music-fetcher:latest
```

### First start

Open `http://your-server:5056` and create your account. **It's recommended to do this before making the app reachable from the internet**. It can take a few minutes after first startup for the Discover page to fully stock up.

Forgot your password? Run `docker exec -it music-fetcher app password-reset`.

## Services and API keys

### Required

| Service | Used for | Settings | Where to get it |
| --- | --- | --- | --- |
| Lidarr | Search, your library, requests and downloads | `LIDARR_URL`<br>`LIDARR_API_KEY` | Lidarr: Settings > General |

### Optional

| Service | Adds | Settings | Where to get it |
| --- | --- | --- | --- |
| ListenBrainz | Suggestions from your listening history | `LISTENBRAINZ_USER`<br>`LISTENBRAINZ_TOKEN` | Free, from [your settings](https://listenbrainz.org/settings/) |
| Last.fm | Suggestions from your scrobbles, more similar artists | `LASTFM_API_KEY`<br>`LASTFM_USER` | [Create an API account](https://www.last.fm/api/account/create). Needs Last.fm Pro |
| slskd | Live Soulseek transfers | `SLSKD_URL`<br>`SLSKD_API_KEY` | A key you define in `slskd.yml` |

If you use both Last.fm and ListenBrainz, env var `PREFERRED_SOURCE` (`lastfm` or `listenbrainz`) picks which one gets more shelves and appears higher on Discover.

MusicBrainz, Cover Art Archive, Deezer and ListenBrainz's public data are used without a key (used for album art, genre matching and sample previews). The remaining settings are in [.env.example](.env.example). If you want to know everything this app does, read [guide](docs/guide.md).

## Development

Needs Node 24 or newer.

```sh
cp .env.example .env   # then fill in LIDARR_URL and LIDARR_API_KEY
npm install
npm run dev            # http://localhost:5173, with live reload
npm test
```

To run it without Docker, use `npm run build`, then `npm start`.
