# Physical iPad acceptance checklist

This checklist is a mandatory release gate. Playwright WebKit is useful but cannot prove physical Safari/PWA audio routing, Files integration, Japanese IME, OS background eviction, storage pressure, or Home Screen update behavior.

Record the test device before starting:

| Field | Value |
| --- | --- |
| iPad model | |
| iPadOS version/build | |
| Safari version | |
| PWA build/commit | |
| Supabase migration | |
| Wi-Fi/network | |
| Tester/date | |

Use the real private collection and real audio. Store screenshots/logs privately.

## Install, authentication, and bootstrap

- [ ] Clear prior website data, open the production URL in Safari, and confirm the private sign-in gate.
- [ ] Complete the magic link on the same iPad and return to the correct Pages subpath.
- [ ] Add to Home Screen, launch standalone, and confirm no browser chrome or clipped safe areas.
- [ ] Keep the PWA foregrounded through fresh-device bootstrap; progress advances and 513 media files complete without white screens.
- [ ] Interrupt bootstrap once by disabling Wi-Fi, relaunch, reconnect, and confirm it resumes verified media rather than restarting from zero.
- [ ] Confirm 500 notes, 918 cards, live installation state, and the expected due count match desktop.
- [ ] Lock/sign in again; the correct account cache returns. Confirm another account is refused until the old offline copy is explicitly removed.

## Reviewer rendering and touch

- [ ] Begin Study from a deliberate tap; the first prompt appears immediately, never blank/white/zero-height.
- [ ] Complete at least 20 mixed cards across all three roles.
- [ ] Front/back transitions do not flash white, jump scroll position, duplicate cards, or accept double grades.
- [ ] Again/Hard/Good/Easy targets are comfortable, respect safe areas, and show plausible intervals.
- [ ] Long answer content scrolls inside the card naturally without pulling the whole PWA or trapping the footer.
- [ ] Rapid show/grade/next interaction produces no stale previous card, lag spike, or missing template script behavior.
- [ ] First-kana and template hints record assistance while leaving manual grading available.
- [ ] Single/double-tap Shirakawa behavior works and only a deliberate HTTPS link opens externally.

## Real audio

- [ ] A Listening prompt plays after the Study tap without an unhandled autoplay exception.
- [ ] `Show answer` remains disabled until the Listening prompt actually played or Replay succeeds.
- [ ] Answer audio begins from the reveal gesture and Replay works on both sides.
- [ ] Silent mode, normal speaker, Bluetooth, and wired/USB audio route changes fail visibly and recover with Replay.
- [ ] A missing required prompt blocks only that card; missing supplementary answer audio does not corrupt or block its schedule.
- [ ] Audio from card N stops completely when exiting, grading, backgrounding, or moving to card N+1.
- [ ] Returning from background never resumes an old prompt unexpectedly.

## Japanese keyboard and accessibility

- [ ] Focus the answer input with the Japanese system IME; kana/kanji composition is not captured before `compositionend`.
- [ ] Candidate selection, backspace, dictation, hardware keyboard, and emoji do not trigger reveal/grade shortcuts.
- [ ] Revealing removes the input cleanly, dismisses/reflows the keyboard, and keeps grade buttons visible.
- [ ] Dynamic Type at the learner's normal setting does not clip essential controls.
- [ ] VoiceOver announces Exit, role/progress, Show answer, Replay, and all grade buttons in a usable order.

## Orientation, multitasking, and lifecycle

- [ ] Rotate portrait ↔ landscape on front, back, long content, and while the keyboard is open; no blank iframe or clipped footer.
- [ ] Test Split View and Stage Manager widths; management may reflow but Study stays usable.
- [ ] Background for 10 seconds and 5 minutes on front/back, then resume without duplicate audio or lost ungraded state.
- [ ] Lock/unlock the iPad during a card; state remains coherent and replay is recoverable.
- [ ] Force-quit after a completed grade and confirm the grade/history/due state survived.
- [ ] Force-quit before grading and confirm no review event was fabricated.

## Offline, reconnect, and cross-device conflict

- [ ] Load once online, enable Airplane Mode, force-quit, relaunch from Home Screen, and reach Study from the service-worker cache.
- [ ] Grade at least five offline cards, force-quit/relaunch still offline, and confirm their due states/history remain.
- [ ] Reconnect; status reaches synced and desktop receives exactly those events once.
- [ ] Repeat reconnect/network flapping during upload; no duplicate history rows appear.
- [ ] Deliberately review the same test card once on desktop and once offline on iPad, reconnect, and confirm both events survive and the rebased schedule converges.
- [ ] Confirm Test-mode reviews/activations never appear on desktop or in canonical history.

## PWA updates and storage pressure

- [ ] Deploy a harmless version change while the reviewer is open. No worker replaces the running reviewer mid-card.
- [ ] Exit Study, accept the update prompt, and confirm one controlled reload to the new version.
- [ ] Decline/postpone once, background/foreground, then apply successfully.
- [ ] Inspect iPad Storage/Safari data: collection/media is present offline and no public Cache Storage entry contains personal audio.
- [ ] If possible, test under low free storage. Quota/write failure must show an error and must not acknowledge a grade that was not persisted.

## Backup and migration operations

- [ ] Select the real APKG from Files, let validation complete without Safari termination, and confirm exact report counts.
- [ ] Cancel before replacement once; the installed collection remains untouched.
- [ ] Export a full backup through the share/download flow and save it outside the repository.
- [ ] Restore that backup only after the safety download appears; counts, representative schedules, history, templates, and media match.
- [ ] Suspend/unsuspend a mature card and verify due/FSRS/history are unchanged.
- [ ] Activate adaptive Listening and verify a single +15-minute target, including offline/reconnect.

## Sign-off

| Gate | Result | Evidence/notes |
| --- | --- | --- |
| Install/auth/bootstrap | NOT RUN | |
| Reviewer/touch/scroll | NOT RUN | |
| Audio routes/autoplay | NOT RUN | |
| IME/accessibility | NOT RUN | |
| Orientation/lifecycle | NOT RUN | |
| Offline/reconnect/conflict | NOT RUN | |
| PWA update | NOT RUN | |
| APKG/backup operations | NOT RUN | |

Any failure in this document blocks “production-ready” and blocks switching from Anki.
