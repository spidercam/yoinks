# yoinks

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.svg">
  <img src="assets/logo-light.svg" alt="yoinks" width="288">
</picture>

yoink any video. paste. yoink. done.

Download videos from YouTube, X/Twitter, Instagram, Threads, TikTok and
1,800+ other sites — right from your terminal. Paste a url, pick a
resolution (or audio-only mp3), done. No popups, no fake download buttons,
no sketchy redirects.

<img src="assets/home.png" alt="yoinks home screen — paste a link and hit yoink" width="100%">

## Install the spidercam fork

Use Node 26.4+ and pnpm on macOS or Linux. The installer builds the current
`master` branch and installs into pnpm's global bin directory.

```sh
curl -fsSL https://raw.githubusercontent.com/spidercam/yoinks/master/install.sh | sh
yoinks --version
yoinks --doctor
yoinks --update
```

To pin the source, set `YOINKS_REF` to a commit SHA or a tag such as
`refs/tags/v1.2.3`. Set `YOINKS_SHA256` to the trusted SHA256 hex digest of
the compressed source archive to verify it before extraction. Both settings
apply to `sh install.sh` and `yoinks --update`.

The npm registry package is the upstream project. This fork identifies
itself as `spidercam/yoinks`. The doctor command checks the active tools
and fetches yt-dlp on first use if missing. `yoinks --update` updates both
`yoinks` and `yt-dlp`.

## Direct and batch downloads

```sh
yoinks --best "$url"
yoinks --1080p "$url" "$second_url"
yoinks --audio "$url"
yoinks --original "$url"
yoinks --cookies chrome "$url"
yoinks --playlist "$playlist_url"
yoinks --start 0:15 --end 1:30 "$url"
yoinks --subs=en "$url"
yoinks --concurrency 3 "$url" "$second_url" "$third_url"
yoinks --save --720p --mp4 --cookies safari --theme dark --output "$HOME/Movies"
yoinks < urls.txt
```

Paste several whitespace-separated URLs in the input box or pass them
together on the command line. Batch mode processes each in order, prints
completed paths to stdout and reports progress and errors on stderr.
It continues after individual failures and exits nonzero if any failed.

Use `--save` to persist format, resolution, output directory, browser
cookies, and compression preset in `~/.config/yoinks/preferences.json`. Pass `--cookies none` with
`--save` to clear a saved browser. Saved choices come first in the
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

Drag a local video into the Yoinks input box or run `yoinks "My video.mov"`
to open the compression picker. For a link, choose **Download & optimize…**
in the format picker. To skip the picker, use these commands.

```sh
yoinks --optimize "My video.mov"
yoinks --optimize --720p "My video.mov"
yoinks --optimize --hevc "My video.mov"
yoinks --max-size 25MB "My video.mov"
yoinks --optimize --no-keep-original --preset light "$url"
yoinks --optimize --preset maximum one.mp4 two.mov
```

**Balanced** is the default (or your saved `--preset`). **Light** favors
quality and **Maximum** favors smaller files. All three use lossy H.264
video (or H.265 with `--hevc`) and AAC audio, keeping the first video and
first audio track. On macOS, Yoinks tries VideoToolbox first and falls
back to libx264/libx265. Pass `--max-size` (e.g. `25MB`, `10M`, `500KB`)
to set a hard size limit. Yoinks checks the two-pass encode and retries once
at a lower bitrate if possible. If the result still exceeds the limit, Yoinks
reports an error and discards the oversized copy. The original stays in place.
Local files only require FFmpeg.

Yoinks keeps the source resolution (rounded to even dimensions) unless
you pass a height cap such as `--720p`. Saved download resolution limits
do not apply. For links, Yoinks downloads the best original first.

Yoinks saves a numbered, collision-safe
`.optimized.mp4` copy in your output directory (normally `~/Downloads`,
or use `--output DIR`). It reports both sizes and the percentage saved.
If the copy is no smaller, Yoinks discards it and returns the original
path. With `--optimize`, piped input accepts one file or URL per line.

## Usage

```sh
$ yoinks https://youtu.be/dQw4w9WgXcQ    # straight to the format picker
$ yoinks                                 # prompts for a url
$ yoinks --theme light                   # force the light palette
```

yoinks takes over the terminal (full-screen, centered — and restores your
scrollback on exit). Pick a format with ↑/↓ (or j/k, or number keys) and
hit enter. `esc` goes back, `^c` quits. In the optimize picker, press `h`
to toggle HEVC, `r` to cycle resolution caps, and `s` to cycle target file
sizes. On the done screen, press `o` to open the file, `f` to reveal it in
Finder/your file manager, `c` to copy its path, or `z` to optimize it. Or
just use the mouse — the yoink button, the format list and the footer hints
are all clickable, and clicking the logo takes you back home. Files are
saved to `~/Downloads`, and the file path is printed to your terminal when
you're done.

The default `auto` theme uses your terminal's own foreground and background,
so it follows light and dark terminal themes without guessing. Press `^t` or
click the theme control in the footer to cycle through `auto`, `light`, and
`dark` for the current session. Use `--theme auto`, `--theme light`, or
`--theme dark` to choose the starting theme for one launch.

<img src="assets/download-options.png" alt="yoinks format picker — resolutions with estimated file sizes, plus audio-only mp3" width="100%">

## How it works

- Powered by [yt-dlp](https://github.com/yt-dlp/yt-dlp). On first run,
  yoinks downloads the standalone yt-dlp binary to `~/.yoinks/bin` —
  no Python required. If you already have yt-dlp installed, it uses yours.
- ffmpeg (needed for merging high-res streams and mp3 extraction) is found
  on your PATH, with `ffmpeg-static` as a bundled fallback.
- The UI is [OpenTUI](https://github.com/anomalyco/opentui) — a native
  Zig-backed terminal renderer.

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
`yoinks` anywhere.

## A note on fair use

yoinks is a personal-archiving tool. Downloading content may violate a
platform's terms of service — only download what you have the right to
keep, and be excellent to creators.

## License

[MIT](LICENSE)
