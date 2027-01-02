# snag

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.svg">
  <img src="assets/logo-light.svg" alt="snag" width="204">
</picture>

snag any video. paste. snag. done.

> Originally forked from Pablo Stanley's [yoinks](https://github.com/pablostanley/yoinks)
> tool, now rebuilt using [OpenTUI](https://github.com/anomalyco/opentui) — a native
> Zig-backed terminal renderer.

Download videos from YouTube, X/Twitter, Instagram, Threads, TikTok and
1,800+ other sites — right from your terminal. Paste a url, pick a
resolution (or audio-only mp3), done. No popups, no fake download buttons,
no sketchy redirects.

<img src="assets/home.png" alt="snag home screen — paste a link and hit snag" width="100%">

## Install

Use Node 26.4+ and pnpm on macOS or Linux. The installer builds the current
`master` branch and installs into pnpm's global bin directory.

```sh
curl -fsSL https://raw.githubusercontent.com/spidercam/snag/master/install.sh | sh
snag --version
snag --doctor
snag --update
```

To pin the source, set `SNAG_REF` to a commit SHA or a tag such as
`refs/tags/v1.2.3`. Set `SNAG_SHA256` to the trusted SHA256 hex digest of
the compressed source archive to verify it before extraction. Both settings
apply to `sh install.sh` and `snag --update`.

The doctor command checks the active tools and fetches `yt-dlp` on first use
if missing. `snag --update` updates both `snag` and `yt-dlp`.

## Direct and batch downloads

```sh
snag --best "$url"
snag --1080p "$url" "$second_url"
snag --audio "$url"
snag --audio-format flac "$url"
snag --original "$url"
snag --cookies chrome "$url"
snag --playlist "$playlist_url"
snag --start 0:15 --end 1:30 "$url"
snag --gif --start 0:10 --end 0:18 --gif-fps 20 --gif-width 720 "$url"
snag --transcript "$url"               # clean plain-text .txt transcript
snag --transcript=srt --subs=en "$url" # SRT subtitles without downloading video
snag --thumbnail "$url"                # cover thumbnail (or PNG frame from local video)
snag --split-chapters "$url"
snag --subs=en --embed-meta --sponsorblock "$url"
snag --proxy http://127.0.0.1:8080 --archive "$playlist_url"
snag --dry-run --json "$url"           # inspect metadata & formats as JSON
snag --notify --limit-rate 5M --template "%(uploader)s - %(title)s.%(ext)s" "$url"
snag --concurrency 3 "$url" "$second_url" "$third_url"
snag --save --720p --mp4 --cookies safari --archive --notify --theme dark --output "$HOME/Movies"
snag --completions zsh > ~/.zsh/completions/_snag
snag < urls.txt
```

Paste several whitespace-separated URLs in the input box or pass them
together on the command line. Batch mode processes each in order, prints
completed paths to stdout and reports progress and errors on stderr.
It continues after individual failures and exits nonzero if any failed.

Use `--save` to persist format, resolution, output directory, browser
cookies, proxy, download archive, notifications, and compression preset in
`~/.config/snag/preferences.json`. Pass `--cookies none`, `--proxy none`, or
`--no-archive` with `--save` to clear saved values. Saved choices come first in the
interactive picker and apply automatically in batch mode. A resolution
flag limits known heights, allowing sources with missing height metadata.
Use `--best` to remove the limit. Original mode keeps source codecs,
merging separate tracks when necessary. Pass `--playlist` to download an
entire playlist instead of a single video.

QuickTime MP4 is the default. On macOS, video transcoding tries VideoToolbox
first and falls back to libx264. Conversion progress uses FFmpeg's reported
duration and speed when available. Video validation decodes the first frame.
Existing files are preserved with numbered names for new downloads.

## Compress videos

Drag a local video into the snag input box or run `snag "My video.mov"`
to open the compression picker. For a link, choose **Download & optimize…**
in the format picker. To skip the picker, use these commands.

```sh
snag --optimize "My video.mov"
snag --optimize --720p --fps 30 --mute "My video.mov"
snag --optimize --hevc "My video.mov"
snag --max-size 25MB "My video.mov"
snag --thumbnail --start 0:05 "My video.mov"
snag --optimize --no-keep-original --preset light "$url"
snag --optimize --preset maximum one.mp4 two.mov
```

**Balanced** is the default (or your saved `--preset`). **Light** favors
quality and **Maximum** favors smaller files. All three use lossy H.264
video (or H.265 with `--hevc`) and AAC audio, keeping the first video and
first audio track. On macOS, snag tries VideoToolbox first and falls
back to libx264/libx265. Pass `--max-size` (e.g. `25MB`, `10M`, `500KB`)
to set a hard size limit. snag checks the two-pass encode and retries once
at a lower bitrate if possible. If the result still exceeds the limit, snag
reports an error and discards the oversized copy. The original stays in place.
Local files only require FFmpeg.

snag keeps the source resolution (rounded to even dimensions) unless
you pass a height cap such as `--720p`. Saved download resolution limits
do not apply. For links, snag downloads the best original first.

snag saves a numbered, collision-safe
`.optimized.mp4` copy in your output directory (normally `~/Downloads`,
or use `--output DIR`). It reports both sizes and the percentage saved.
If the copy is no smaller, snag discards it and returns the original
path. With `--optimize`, piped input accepts one file or URL per line.

## Usage

```sh
$ snag https://youtu.be/dQw4w9WgXcQ    # straight to the format picker
$ snag                                 # prompts for a url
$ snag --theme light                   # force the light palette
```

snag takes over the terminal (full-screen, centered — and restores your
scrollback on exit). Pick a format with ↑/↓ (or j/k, or number keys) and
hit enter. `esc` goes back, `^c` quits.

- **Home screen**: paste a URL, multiple URLs (launches an in-TUI batch queue
  with live progress and `r` retry for failed items), a playlist URL (opens an
  interactive checklist), or drag a local video file. Press `^p` to edit & save
  preferences, or `^r` to search recent downloads.
- **Format picker**: press `t` to trim (`start`/`end`), `c` to clip to a video
  chapter, `p` to split into per-chapter files, `s` to cycle subtitles, `a` to
  cycle audio format (`MP3`/`M4A`/`WAV`/`FLAC`), `b` to toggle SponsorBlock, or
  `m` to embed metadata & cover art. Choose **Export transcript**, **Download
  thumbnail**, **Export as GIF**, or **Download & optimize…** directly from the
  list. On auth, age-gate, or bot-check errors, press `k` to retry inline with
  browser cookies.
- **Optimize & Export (local or remote)**: press `h` to toggle HEVC, `r` to
  cycle resolution caps, `s` to cycle size caps (including Discord 10 MB and
  Slack 25 MB), `f` to cap frame rate, `m` to mute audio, `g` to cycle GIF
  quality, `t` to trim, and `a` to cycle extracted audio formats, or pick
  **Grab frame (PNG)** for local videos.
- **Preferences (`^p`)**: configure default output, format, resolution, browser
  cookies, proxy, download archive, desktop notifications, SponsorBlock,
  metadata embedding, rate limit, filename style, and theme.
- **Done screen**: press `o` to open the file, `f` to reveal it in Finder/your
  file manager, `c` to copy its path, or `z` to optimize it.

Or just use the mouse — the snag button, toggle pills, format list and footer
hints are all clickable with hover feedback, and clicking the logo takes you
back home. Files are saved to `~/Downloads`, and the file path is printed to
your terminal when you're done.

The default `auto` theme uses your terminal's own foreground and background,
so it follows light and dark terminal themes without guessing. Press `^t` or
click the theme control in the footer to cycle through `auto`, `light`, and
`dark` for the current session. Use `--theme auto`, `--theme light`, or
`--theme dark` to choose the starting theme for one launch.

<img src="assets/download-options.png" alt="snag format picker — resolutions with estimated file sizes, plus audio-only mp3" width="100%">

## How it works

- Powered by [yt-dlp](https://github.com/yt-dlp/yt-dlp). On first run,
  snag downloads the standalone yt-dlp binary to `~/.snag/bin` —
  no Python required. If you already have yt-dlp installed, it uses yours.
- ffmpeg (needed for merging high-res streams and mp3 extraction) is found
  on your PATH, with `ffmpeg-static` as a bundled fallback.
- The UI is built with [OpenTUI](https://github.com/anomalyco/opentui) — a
  native Zig-backed terminal renderer.

## Credits

Originally forked from [yoinks](https://github.com/pablostanley/yoinks) by
[Pablo Stanley](https://github.com/pablostanley), and rebuilt from Ink/React
onto [OpenTUI](https://github.com/anomalyco/opentui).

## Development

```sh
pnpm install
pnpm run build        # bundle to dist/ with tsup
pnpm run dev          # rebuild on change
node dist/cli.js <url>
pnpm run typecheck
pnpm test             # build and run unit and integration tests
```

To try it as a global command without publishing: `pnpm add -g link:.`, then run
`snag` anywhere.

## A note on fair use

snag is a personal-archiving tool. Downloading content may violate a
platform's terms of service — only download what you have the right to
keep, and be excellent to creators.

## License

[MIT](LICENSE)
