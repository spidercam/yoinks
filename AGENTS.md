# AGENTS.md

`snag` is a terminal video downloader and optimizer CLI built with TypeScript, OpenTUI, yt-dlp, and FFmpeg (with an experimental Blood native CLI under `blood/`). Originally forked from Pablo Stanley's `yoinks`.

## Verification

Run the full local check before committing or pushing:

```bash
mise run verify
```

This executes `pnpm typecheck`, `pnpm lint`, `pnpm run build`, and the Node test suite (`tsx --test src/**/*.test.ts`).
