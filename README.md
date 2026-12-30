# Music Fetcher

A mobile-first web app for discovering music and requesting it through [Lidarr](https://lidarr.audio), in the
spirit of Overseerr. It suggests albums based on what you play and own, and one tap adds them to your library.

## Features

- **Personal suggestions** from your Last.fm or ListenBrainz history, or from your Lidarr library if you use neither
- **Browsing** by genre, new releases and what's trending
- **One-tap requests** for an album, everything by an artist, or only their future releases
- **30-second previews** before you request
- **Spotify links** to albums, songs and artists open the same music here
- **Live downloads** from Lidarr's queue and slskd, with a clear message when one gets stuck
- **Installable** on your phone, in the colours you choose
- **Private**, with a single account protecting the whole app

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
      - data:/data # Your account. Keep this one.
      - cache:/cache # Safe to delete.

volumes:
  data:
  cache:
```

Save it as `docker-compose.yml`, then run `docker compose up -d`.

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

Inside a container, `localhost` means the container itself. For `LIDARR_URL`, use your server's network address, or
Lidarr's container name if both are on the same Docker network.

### First start

Open `http://your-server:5056` and create your account. It's the only one there can be, so **do this before making the
app reachable from the internet**, and put it behind a reverse proxy with HTTPS when you do. The first Discover
page takes a few minutes to fill up.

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

If you use both Last.fm and ListenBrainz, `PREFERRED_SOURCE` (`lastfm` or `listenbrainz`) picks which one leads.

MusicBrainz, Cover Art Archive, Deezer and ListenBrainz's public data are used without a key. The remaining settings are in
[.env.example](.env.example), and the [guide](docs/guide.md) covers phones, Spotify, caching and security.

## Development

Needs Node 24 or newer.

```sh
cp .env.example .env   # then fill in LIDARR_URL and LIDARR_API_KEY
npm install
npm run dev            # http://localhost:5173, with live reload
npm test
```

To run it without Docker, use `npm run build`, then `npm start`.
