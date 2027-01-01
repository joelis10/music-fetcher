# Guide
Every setting below is described in [.env.example](../.env.example) where applicable.

## Discover

Suggestions come from the artists you play on Last.fm and ListenBrainz, excluding albums you already have. `PREFERRED_SOURCE` sets which service leads: it gets four rows, and the other gets two further down. If ListenBrainz or Last FM don't have many plays, it works from your Lidarr library instead.
Opening a suggested album shows why it was picked to appear in that shelf. The first start can take a few minutes due to rate limits (we like to keep these free-to-use services happy), but subsequent opens and startups should be instant thanks to server and client-side caching of various items. 

### Genre pages

Genre pages start with the genre's most listened albums, which rarely change. The shelves below keep moving:

- **Trending this week**: albums played more than usual on ListenBrainz. Smaller genres often don't have enough of them, so they get **Popular right now** instead: albums by the genre's artists that are in Last.fm's chart.
- **New releases**: from the last three months, or the last year for smaller genres.
- **Today's picks**: a different selection every day, from 500 albums that Last.fm's listeners put in the genre.

With a Last.fm API key, Last.fm decides which albums belong to a genre, which works much better for smaller ones. Without it, that comes from MusicBrainz, with fewer albums and no "Popular right now".

### Ignoring albums and artists

Use **Ignore album** or **Ignore artist** on their pages to keep them out of Discover and the genre pages, for example when you have an album in a format Lidarr can't see. They still show up in search, greyed out, and **Stop ignoring** on the same page brings them back (some rows only pick them up again at the next hourly refresh).

Ignoring an artist hides their music, but if you play them a lot, they still count towards suggestions for similar artists.

The lists are `ignored-albums.json` and `ignored-artists.json`, next to your account in the `data` volume. They hold MusicBrainz IDs with a name to recognise them by, and you can edit them while the app is running.

## slskd

Any slskd-related settings are optional. I added support for it because I personally use Lidarr nightly with [this plugin](https://github.com/matrix-runout/Lidarr.Plugin.Slskd) that adds it as both an indexer and download client. If you add your slskd details to Music Fetcher, it can give you a couple extra details on the transfer, such as who it's coming from.

## Spotify

Pasting a Spotify album, artist or track link attempts to find the applicable artist or album and navigate you directly to it. It works by first asking Musicbrainz, then trying Spotify's public link preview (and matching by name), then falling back to a basic search.

Additionally, you can share directly to Music Fetcher from Spotify once it is installed as a webapp on Android. Open the share sheet in Spotify and choose Music Fetcher as the destination. iOS doesn't support this yet, so the closest you can get there is creating a new Shortcut that does similar.

If you use Listenbrainz, you can further tailor your recommendations by connecting it to your Spotify account. Go to [Settings > Connect services](https://listenbrainz.org/settings/music-services/details/) and make sure you set the `LISTENBRAINZ_USER` env var. Note that Spotify will require reconnecting the two every six months.

## Stuck downloads, warnings and errors

Sometimes Lidarr requires manual intervention, such as when you're replacing an album that already exists or if the download includes extra files it can't match. When this happens, Music Fetcher will offer a link to your Lidarr instance (using `LIDARR_URL`) to sort it out. Obviously will only work if your device can reach it from where you are. 

Across the app, other errors can happen, such as Discover rows failing to load or search not working. Each error is accompanied by an info icon that lets you see more technical details so you know who to blame. 

## Notifications

Turn them on under Settings, on each device that should get them. You'll hear when a download finishes, fails or needs manual intervention in Lidarr, even when the app is closed. Tapping a notification opens Activity. They show the album's cover, except on iPhone and iPad, which always show the app's icon.

- They need HTTPS. On iPhone and iPad, they also need the app to be [on your home screen](#installing-the-webapp).
- Lidarr is checked every 30 seconds, but only while at least one device has them on.
- When a download fails, Lidarr usually looks for another copy, so you're only told if it hasn't found one after three minutes. Albums that finish together share one notification.
- Only downloads Lidarr manages count, not ones you started in slskd yourself.
- They're delivered by your browser's push service (Google, Apple, Mozilla or Microsoft). The contents are encrypted, so it can't read them. The server needs to be able to reach the internet to send them.

## Logs

The log says when the app is looking things up, how long each part took, and what you requested. During
long work a progress line appears every 15 seconds with how many answers each service gave. If it says
"none", that service is slow or down. `LOG_LEVEL=debug` adds every request to other services.

## Caching

- **Discover** is refreshed once an hour in the background, and visits are answered from the server's
  copy. If a service is down, the last good results stay up. "In library" and "Requested" are not part
  of this: they come from Lidarr, and update when you request something, when a download
  finishes, and otherwise every few minutes. 
- **Images** are thumbnails (250px on cards, 500px on artist and album pages), downloaded once and kept on the server, up to `IMAGE_CACHE_MB` (1 GB by default).
- **On your device**, the installed app keeps up to 500 images and the last Discover page, so it opens
  with content. Over plain HTTP, the browser's normal image cache is used instead.

The server's cache is in `.cache`, or the `cache` volume in Docker. Deleting it is always safe, it'll obviously just cause things to load a bit slower on the next startup or open.

## Installing the webapp

- **iOS:** open it in Safari, then Share > Add to Home Screen.
- **Android:** Chrome only offers a full install over HTTPS. When you have that setup, tap the three dots > Install / Add to Home Screen. The wording changes occasionally, but you need to make sure you choose Install and not Add Shortcut (or similar).

## Account(s)

The first time you open the app, it asks you to create an account. That's the only one there can be: after
that, nobody else can sign up. Do it before making the app reachable from the internet, because until then
whoever opens it first gets the account. 

It's a complex task allowing multiple users to share the app, because you'd likely have separate Lidarr / Plex / Jellyfin / whatever libraries and not want to share music between you. Therefore, the best way to handle multiple users is simply to set up a new Lidarr + Music Fetcher (+ optionally slskd) instance per user.

**Forgot your password?** Choose a new one from the server. This also signs out every device.

```sh
docker exec -it music-fetcher app password-reset
npm run app password-reset   # without Docker
app password-reset # should work inside the container shell
```

Your app colours are saved to your account, so other devices use them as soon as you login.

You stay signed in for 90 days after your last visit. The account is in the `data` volume, or `.data` without
Docker. Include it in your backups, as deleting it lets a new account be created.

## Security

- Put the app behind a reverse proxy with HTTPS before exposing it. Over plain HTTP, your password and
  session can be read along the way, and the sign-in page warns you about it.
- The server answers nothing but the sign-in page and a health check until you've signed in.
- After 10 wrong passwords, an address has to wait 15 minutes. Failed attempts are in the log.
- Passwords are stored as scrypt hashes. API keys stay on the server and never reach the browser.
