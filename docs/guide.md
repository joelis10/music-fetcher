# Guide

More detail than the [README](../README.md). Every setting is described in [.env.example](../.env.example).

## Discover

Suggestions come from the artists you play on Last.fm and ListenBrainz, and leave out albums
you already have. `PREFERRED_SOURCE` sets which service leads: it gets four rows, and the other gets two
further down. Until ListenBrainz has enough of your plays, it works from your Lidarr library instead.
Opening a suggested album shows why it was picked.
The first start takes a few minutes to look everything up. After that, rows load instantly.

## slskd

Lidarr does the downloading, for example through a plugin that adds slskd as an indexer and
download client. This app reads slskd's transfers to add file counts to Lidarr's downloads, and to show
transfers you started in slskd yourself.

## Spotify

Paste an album, song or artist link into the search bar, and the same album or artist opens here. It needs
no Spotify account or key. MusicBrainz is asked about the link first. If it doesn't know it, the title and
artist are read from the link's public preview and matched by name. Without a confident match, you get
a search instead.

- **Android:** once the app is installed over HTTPS, it's in Spotify's share sheet (Share > More).
- **iPhone:** iOS doesn't let web apps into the share sheet. Copy the link and paste it, or make a
  Shortcut that accepts URLs from the share sheet and opens `https://your-address/open?url=` followed by
  the Shortcut Input. That opens in the browser, not the installed app.

**Recommendations from your Spotify listening** go through ListenBrainz: connect Spotify under
[Settings > Connect services](https://listenbrainz.org/settings/music-services/details/), then set
`LISTENBRAINZ_USER`. Its suggestions are based on your plays once it has
enough history. Spotify makes you reconnect every six months.

## Stuck downloads

When Lidarr needs a decision, such as an album it can't match, Activity links to Lidarr's queue. The link
uses `LIDARR_URL`, so it only works if your browser can reach that address too. The info button next to a
problem shows the technical details.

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

The server's cache is in `.cache`, or the `cache` volume in Docker. Deleting it is always safe.

## Installing it on a phone

- **iPhone:** open it in Safari, then Share > Add to Home Screen.
- **Android:** Chrome only offers a full install over HTTPS, so put the app behind your reverse proxy.

## Your account

The first time you open the app, it asks you to create an account. That's the only one there can be: after
that, nobody else can sign up. Do it before making the app reachable from the internet, because until then
whoever opens it first gets the account.

Everyone who uses the app shares its Lidarr library. For someone with their own library, run a second copy
with its own volumes.

**Forgot your password?** Choose a new one from the server. This also signs out every device.

```sh
docker exec -it music-fetcher app password-reset
npm run app password-reset   # without Docker
```

Your app colours are saved to the account, so other devices use them the next time they open the app.

You stay signed in for 90 days after your last visit. The account is in the `data` volume, or `.data` without
Docker. Include it in your backups, as deleting it lets a new account be created.

## Security

- Put the app behind a reverse proxy with HTTPS before exposing it. Over plain HTTP, your password and
  session can be read along the way, and the sign-in page warns you about it.
- The server answers nothing but the sign-in page and a health check until you've signed in.
- After 10 wrong passwords, an address has to wait 15 minutes. Failed attempts are in the log.
- Passwords are stored as scrypt hashes. API keys stay on the server and never reach the browser.
