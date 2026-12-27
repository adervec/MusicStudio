# Overlaps (house standard 27)

Where MusicStudio and another app, or the hub, hold the same data, do the same job, or could feed
each other. A register for the maker, not a to-do list: an entry is not permission to build.

Reviewed: 2026-12-27

- [idea] GuitarPicker + MusicStudio: synthesized backing bands and generated stems are the same need -> a MusicStudio stem as a GuitarPicker backing track, through a `shared-stems.json` index MusicStudio owns
- [idea] classical-journey + MusicStudio: a listening history and a taste profile are kept separately -> one taste profile both read (MusicStudio already writes TASTE.md / taste.json per library)
- [idea] Tachyread + MusicStudio: both can voice text with a TTS engine (MusicStudio's ElevenLabs dialog tracks, Tachyread's narration) -> one voice choice and one ElevenLabs key chosen once, as a font.js setting
- [idea] MusicStudio + the hub: every app keeps its own API keys for paid services (ElevenLabs here) -> a hub-held key vault the apps read, so a key is entered once
- [idea] MusicStudio + every app (font.js): MusicStudio now has its own in-page confirm/prompt dialogs, toasts with Undo and pop-up menus (app/src/ui.jsx) because font.js offers none, and other apps still use the browser's blocking alert/confirm/prompt -> one shared piece in font.js (ask.confirm, ask.prompt, toast, menu) every app calls
- [idea] MusicStudio + the hub (font.js backup, redact): the hub backup keeps secrets out of localStorage by name but copies IndexedDB rows as they are, and redact does not know vendor API key shapes -> skip secret-named fields in databases too, and teach redact the key shapes (MusicStudio moved its key to `ms-secret-keys` meanwhile)
- [idea] MusicStudio + the hub runner: making media through cowork sync needs a runner job that can carry files and call a vendor with keys kept on the desktop -> one media job in runner.py any app could use, planned in the hub
- [idea] MusicStudio + GymTracker + the hub (replay.js): GIF and MP4 writing for posts here (app/src/post/encode.js: gifenc, Mediabunny, with progress and cancel), replays there -> one encoder in the shared replay.js
