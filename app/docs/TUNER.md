# Vetro TV Tuner

Vetro TV Tuner is Vetro's own live TV screen: a channel banner, a channel list, a number pad, a TV guide and an audio switch, drawn in front of the picture. While it is on, it is shown in place of Samsung's tuner. In the dashboard it is the **Live TV** tab of [Vetro UI](VETRO-UI.md), with the remote buttons and a preview of each screen.

**Status:** The tuner was developed and tested on a Q80A with an antenna (DVB-T). The way it is wired into Vetro (start at boot, takeover, restart after an update) is covered by tests on the computer. See Known limits for subtitles and other sources.

## What "replaces Samsung's tuner" means

Samsung's live TV app (`org.tizen.tv-viewer`) is **never disabled, removed or changed.** Turning the tuner on starts a small resident process that stays hidden. Every half second it asks the TV whether Samsung's live TV app is in front; when it is, Vetro's tuner draws itself over it and takes the remote keys. Turn the switch off, or let the tuner stop for any reason, and Samsung's tuner is exactly what it was.

- Press **Home**: the tuner steps aside and the TV's own screen handles the key. The polling does not bring it back while that screen is open. With the Vetro launcher, the tuner comes back as soon as the launcher closes without opening anything (Back, Home again, its 20 s idle time) or after you pick the TV input in it: the launcher writes `resume` on the tuner's control pipe, and the tuner checks that live TV is really what is on screen. With Samsung's Home, it comes back when you leave Samsung's Home for live TV. An app opened from either one keeps it away until you return to live TV. Before this, Home then Back left Samsung's own tuner answering the remote (OK opened Samsung's channel list) until a CH key. **Power** does not hold it away: after standby the tuner is on again with the TV (while the TV powers down the poll may show it again; nobody sees that, but it has not been checked).
- **The TV input only.** Samsung's live TV app also shows the HDMI inputs. The tuner covers the TV tuner only: on an HDMI input (`memory/system/source_type` other than 0) it stays away, and when the TV switches to HDMI while the tuner is on screen (a console turning the TV over through HDMI-CEC) it steps aside within a second, so the remote's keys reach the device again. When the input cannot be read, every input counts as the TV tuner, as before.
- **Never over another app.** Samsung's live TV app can stay "visible" under an app that has see-through parts. Before it shows itself, the tuner also asks the window manager which app has the keys (`aul_window_get_focused_pid`, on a thread of its own so the screen never waits for it): when another app has them, it stays away. On screen, if another app has had the keys for three seconds, it steps aside and comes back with live TV. If Samsung's live TV app itself has taken the keys back while the tuner is on screen (a window that closed handed it the focus), the tuner asks for them again, at most once every three seconds. When the window manager cannot be asked, the tuner goes by the app status alone, as before.
- **Keys only when in front.** The tuner reads the remote straight from the input device, so it sees every key whatever window gets it. While another window has the keyboard focus (an app, Samsung's own 123 pad or panels, the launcher) the tuner leaves the key alone; Home, Menu and Power still make it step aside. It knows from its own window's focus (`elm_win_focus_get`); a TV whose compositor never reports the focus keeps the old behaviour. The Dock, its Task manager and the osd 123 also say they are open with a small file each (`/tmp/vetro-dock.open`, `/tmp/vetro-numpad.open`, holding the launcher's pid; a file older than the window's idle time or whose launcher is dead is ignored): while one is there the tuner neither answers nor wakes up on the keys. The test switch **Keys only when in front** turns the focus check off if the tuner ever stops answering the remote.
- **A TV key brings it back at once.** The remote's keys reach Samsung's app too, and it answers CH +, CH −, Info and Guide with its own banner, list or panel. So when one of those keys arrives while the tuner is hidden, the tuner asks the TV right then whether Samsung's live TV app is in front; if it is, the tuner shows itself, whether or not Back had sent it away. On CH + and CH − it does not step the channel a second time (Samsung's app has already done it): it shows the banner of the channel the TV ends up on, read again 0.8 s and 2.5 s later. Info and Guide open their screens. The arrows and OK are left out on purpose: the launcher and Samsung's own overlays (Source, quick settings) keep the live TV app "in front" while they use those keys, and the tuner would pop up over them. Back, Home, Power and the volume keys never wake it. Samsung's app still sees the same key at the same moment, so its own banner can flash for an instant before the tuner covers it; stopping that would need the tuner to take the remote away from everything else, which it does not do. **Not yet tried on a TV**, and the status values the application manager gives while the launcher is open are unknown (the log now records every change of that status).
- **`tv-viewer` must stay on.** Measured on a Q80A (2026-11-08): with it disabled for a minute the tuner still tuned (its log and `tvs-daemon` were fine) but the screen showed no picture. `tv-viewer` is what puts the video on screen, so the tuner covers it and never replaces it.
- Samsung's app is **not closed** behind the tuner. Measured on a Q80A (2026-11-08): `app_launcher -k org.tizen.tv-viewer` kills it and the platform starts it again at once (a recovery launch), so no memory is freed. Vetro therefore claims no RAM saving for the tuner. An earlier test build had a *Close Samsung's tuner* option; it was removed.
- Quick settings → Debloat will not offer to disable `org.tizen.tv-viewer` while the tuner is on.

## Turning it on

Open **Vetro UI → Live TV** (or the Overview tab) and turn the switch on; Vetro asks once. The page says "Not available on this TV" and leaves the switch off when the TV cannot run the tuner. It needs:

- The firmware's .NET runtime.
- Samsung's TV service client (`/opt/usr/dotnet/Tizen.TV.Broadcast.TVService`).
- The TV's tuner service (`tvs-daemon`) running.
- Root access through Vetro, like the launcher.

The page names the first one that is missing.

It starts again by itself after a restart or a crash (back-off from 30 s up to 5 minutes, like the launcher) and after a Vetro update (that start is quiet: the Banner does not come up by itself over the programme). **Refresh** reads the state again; **Show tuner now** brings it up without waiting for Samsung's app.

## The remote

| Button | What it does |
| --- | --- |
| CH +, CH − | Next and previous channel, with the banner |
| OK | Opens the channel list. In a list it tunes, on the number pad it presses the key, and in the Audio toast it changes the focused row |
| Up / Down | Move in lists and the guide. In the Audio toast, Up selects Audio and Down selects Subtitles. With no panel open, Up opens the TV guide |
| Left | Opens the Audio toast on the current audio track. In the channel list it jumps a page back |
| Right | Opens the number pad; jumps a page on in the list |
| Back | Closes what is open, then clears the banner, then goes to the channel you were watching before (and back again on the next Back), as Samsung's tuner does. The tuner stays up, so Samsung's tuner does not appear |
| Home | The tuner steps aside for the TV's own screen, and comes back when you return to live TV |
| 123 | The launcher's osd 123 when it is on; otherwise Samsung's own pad opens and the tuner closes what it had open and leaves the keys to it |
| Digits (remotes that have them) | Open the number pad with the digit; 2 s later it tunes, OK tunes at once |
| Guide / EPG | Opens and closes the TV guide (remotes that have the key). Held for a second, Samsung's Guide key opens Samsung's channel list, as it does without Vetro: the tuner steps aside first |
| Info | Opens the info panel at the top: programme with times and progress, its description, the clock and date, the tuner and the audio track. Any key closes it (Back and Info only close it); it closes by itself after ten seconds. Remotes that have an Info key; the Smart Control 2016 has none |
| Teletext (TTX/MIX) | The tuner steps aside and Samsung's teletext opens. While a page is open, CH+ and CH− turn its pages, no key brings the tuner back and the osd 123 types page numbers; the tuner comes back by itself when the page closes. Remotes that have the key ([#369](https://github.com/andrearicci93/vetro/issues/369)) |
| Subtitles (SUBT, AD/SUBT) | The tuner steps aside and Samsung's subtitle menu opens. While the subtitles are on it stays away until CH+, CH−, Info or Guide, and comes back by itself when they are turned off. Remotes that have the key ([#369](https://github.com/andrearicci93/vetro/issues/369)) |

The same list, with a picture of every screen, is on the Live TV tab of Vetro UI.

While the Audio toast is open, the tuner handles Up, Down, OK and Back. It ignores keys for its other panels. Vetro's osd 123 also stays closed. Home and Power still go to the system.

## The info panel and the launcher's 123 pad

The tuner opens the info panel on the Info key (evdev code 358) or on `info` written to the control pipe (`echo info > /tmp/vetro-tuner.ctl`). An Info key injected with `input_keyevent XF86Info` (what the launcher's 123 pad sends) does **not** reach the tuner: it goes to `tv-viewer`, which draws its own panel. For the pad's Info key to open Vetro's panel, the launcher has to write `info` to the pipe while the tuner is on screen (the file `/tmp/vetro-tuner.ctl.shown` says so; see `tuner/README.md` for the exact command). Samsung's panel is not covered: when a remote's real Info key is pressed, both panels may appear.

The pad's colour keys and teletext belong to Samsung's live TV app (HbbTV, teletext). Sent by name they go to the window that has the focus, which with the tuner on screen is the tuner's own and would lose them; so the pad first sends the tuner away (`hide`) and then the key, and CH+ or CH− bring the tuner back afterwards. The same holds for the Remapper: a shortcut that sends a key the tuner answers (the arrows, OK, Back, Info, the guide, the channel list, digits) gives it to the tuner while it is on screen (`key CODE` on its pipe), and Home or Menu send it away first. A real remote's own colour keys now take that same route ([#369](https://github.com/andrearicci93/vetro/issues/369)): while the tuner is switched on and the remote interception holds the remote, the bridge keeps 59-62 (`XF86Red`, `XF86Green`, `XF86Yellow`, `XF86Blue` in `tizen_key_layout`), the service asks the tuner to hide and then sends the key to Samsung by name, so Red (the broadcaster's HbbTV page) and Blue (start the programme from the beginning) work with the tuner on. A user's own Remapper rule on one of those keys wins: the key is not held back then. Without the interception the tuner's window still keeps them — its own step-aside list (`tuner/src/Program.cs`: `SystemKeys`, which holds Home, Menu, Home page and Power, then the teletext key 192 and the subtitle keys 207 and 213) is the other half of this.

The panel does not show resolution, audio format, subtitle or teletext badges, or the programme's genre: the tuner has not read them from the TV service yet, and it shows nothing rather than guess.

## IPTV playlist (optional)

For a TV with no antenna (or in addition to it) the tuner can list the channels of an M3U playlist instead of, or next to, Samsung's own. It is off unless the settings file `/opt/usr/home/owner/share/vetro-tuner.json.iptv` exists; without it the tuner is exactly what the rest of this page describes. The file is written by the owner (nothing in Vetro's pages creates it) and is only read at start; Vetro starts the tuner again by itself when it changes:

```json
{"mode": "m3u", "url": "http://host/lineup.m3u", "guide": "", "only": true, "playlistNumbers": true, "start": 1}
```

- `mode`: `m3u`. Other values are ignored (the tuner runs as if there were no file) and `GET /tuner` reports `supported: false`.
- `url`: the playlist, an `http` or `https` address (no login in the address). Nothing is built into the tuner: no host, no provider.
- `guide`: an XMLTV guide (plain or gzip). Empty: the one the playlist names in `#EXTM3U x-tvg-url="…"` (or `url-tvg`).
- `only`: leave Samsung's channels out. The tuner then does not read the TV's channel list at all. Without it the playlist's channels follow Samsung's in the same list.
- `playlistNumbers`: the number typed on the remote is the entry's `tvg-chno`; a number taken, or an entry without one, gets the next free number from `start`. Without it every entry is numbered from `start` in the playlist's order.

What is read from an entry: `#EXTINF:-1 tvg-id=".." tvg-name=".." tvg-logo=".." group-title=".." tvg-chno=".." vetro-fallback="url|url"`, then the address. Entries with the same `tvg-id` and name are one channel with several streams (an FHD, an HD and an SD line, say); `vetro-fallback` lists more addresses for the same channel; `#4k`-style fragments are not sent. A film (a duration above 0) is skipped.

- **Picture.** The TV's media player draws into the tuner's transparent window, so the Banner, the list, the pad, Info and the guide work as on antenna channels. A stream that fails is opened again up to twice, then the channel's next variant is tried; a variant that played ten minutes is left for the main stream on the next switch. When no variant is left the screen says "No signal" and the channel is tried again from its main stream every 30 seconds while it is on.
- **Guide.** The programmes come from the XMLTV guide by `tvg-id` (times with or without a UTC offset), read when the tuner shows its list and every 45 minutes; the logos are fetched on demand into the temporary folder.
- **Favourites.** Hold OK on a row of the list or the guide to mark a channel (a diamond before its name); Left at the start of a row shows only the favourites. They are kept by channel, not by number, in `vetro-tuner-favorites.json`; the control pipe takes `favorite` and `favorites` too.
- **Words.** With a settings file and a TV set to Portuguese (`db/menu_widget/language`), the tuner's own texts are in Portuguese.
- **Not for a playlist channel:** audio and subtitle tracks, teletext and the TV Plus tile (the Audio key says so). `--iptv-check FILE` reads the settings, the playlist and the guide once and prints their sizes, for a shell on the TV.
- **Log.** Lines start with `iptv:` (counts, the variant in use, why a stream failed); no address or login is written.
- `GET /tuner` carries `iptv: {configured, mode, only, playlistNumbers, start, guide, supported, active}` (`active`: the running tuner was started with this very file); never the playlist's address.

## How it fits together

| Part | Where | Role |
| --- | --- | --- |
| `tuner/` | .NET 3.1 app, built from source | The screens and the conversation with Samsung's TV service |
| `app/native/tuner/vetro-tuner.dll` | built with `tuner/build.sh` | The compiled app. Samsung's own DLL is only a compile-time reference and is **never** shipped |
| `app/service/tuner.js` | Vetro service | State, start/stop, probe of the TV, takeover options, control pipe |
| `app/service/plugin-tuner.js` | bundled plugin `tuner` | The dashboard routes `GET /tuner` (state) and `POST /tuner` (`{action: enable, disable, show, hide, toggle, guide}`), behind the same pairing as the rest of the API, and the supervision timer |
| `app/service/tuner-page.js` | dashboard | The key table and the five previews |

Runtime files: state `/opt/usr/home/owner/share/vetro-tuner.json`, process id `/home/owner/vetro-tuner.pid`, the channel on screen for MQTT's Channel sensor `/home/owner/vetro-tuner-channel.json` (number, name, TV Plus, the tuner's pid; rewritten whole at each change, removed when the tuner ends), log `/home/owner/vetro-tuner.log`, control pipe `/tmp/vetro-tuner.ctl` (`show`, `hide`, `toggle`, `guide`, `info`, `list`, `tune N`; `resume` from the launcher when it closes, `rescan` from the service when its remote bridge has made a new forwarding node, `key CODE` for a Remapper shortcut). Next to it, `.shown` while the tuner is on screen and `.tv` while live TV has the keys (the osd 123 sends its digits to the tuner only then). The process runs as root in its own systemd unit, `vetro-tuner`. Vetro updates replace `native/tuner/` like `native/dock/` and restart both. Restore the TV switches the tuner off.

Diagnostic reports include only counts and flags about the tuner, which of its four prerequisites exist and the version numbers of Samsung's TV client, never its log.

## Building

```
tuner/build.sh /path/to/Tizen.TV.Broadcast.TVService.dll    # or TVS_DLL=...
```

The DLL is Samsung's and is read from a TV or a firmware dump. The script writes `vetro-tuner.dll` and its runtime config to `app/native/tuner/` and refuses to continue if Samsung's DLL ended up there. Tests of the logic: `cd tuner/tests && dotnet run`. See `tuner/README.md` for how the tuner talks to the TV service.

## Other TVs: what is the same and what is not known

The tuner leans on a few names and paths that were read on one Q80A. They were compared with the 65 diagnostic reports attached to 60 GitHub issues (52 models from 2018 to 2026, Tizen 5 to 10, 20 firmware builds; 54 of them have a process list because the root agent was connected):

| What the tuner needs | Evidence from other TVs |
| --- | --- |
| Samsung's live TV app `org.tizen.tv-viewer` | In the app inventory of all 65 reports; a process `tv-viewer` in all 54 that list processes. The same id is named in reports from a Frame 2024 (#41), a Frame 2025 (#122) and an AU7100 (#127). **Same.** |
| The tuner service `tvs-daemon` | Running in all 54 reports with a process list (every firmware build among them), next to `tvs-ht-service` and, on most, `tvs-lite` or `tvsensor-iot-se`. **Same.** |
| `/usr/bin/dotnet` and a .NET Core 3.1 target | The launcher needs the same host. Tizen 5 and 5.5 sets (#35, #77, #95) have no `/usr/bin/dotnet`, only `dotnet-launcher`, and runtimes 2.1 to 3.0: the tuner is refused there with *no .NET runtime*, like the launcher. The launcher is enabled and running on a Tizen 6.5 set with runtime family 3.1 (#158, #165) and on a Tizen 9 set with 6.0 (#163), started with the same line and runtime file as the tuner's. **Different on Tizen 5; same from Tizen 6.** |
| Samsung's client, `/opt/usr/dotnet/Tizen.TV.Broadcast.TVService/<version>/` | Seen only in the Q80A firmware dump (version 1.1.12; two more copies of the DLL sit under `/usr/apps/`). The reports do not list it. **Unknown.** |
| The calls to `tvs-daemon` (set channel, read schedule, audio) | Their numbers were read from the Q80A's client and are called through reflection. Whether other firmware versions use the same ones is **unknown**; a failing call is logged and the tuner falls back to a plain channel change where it can. |
| `aul_app_get_status`, the remote's key codes (CH + and − as 88 and 87, OK as 28, Home as 63), the Wayland socket | The launcher uses the same socket and Home code on all the TVs it runs on. The status values and the CH and OK codes are **unknown** outside the Q80A. |

Because the client folder and the service cannot be seen in the old reports, **diagnostic reports now carry the answer**: the `tuner` section lists which of the four prerequisites exist (`dotnet`, `client`, `tvs`, `viewer`) and the version folders of Samsung's client (numbers only). The tuner switch is refused, with the first missing item named, on a TV that lacks any of them, so a TV that differs cannot be left half set up. If a report shows `client: false` on a TV with a running `tvs-daemon`, the client lives somewhere else there.

## Known limits

- One TV tried (Q80A, DVB-T). Cable, satellite and other regions are untested.
- Samsung TV Plus channels are in the channel list, but their programmes come from Samsung's TV Plus service, not from the broadcast: the guide, the Banner and Info do not show them and point to Samsung TV Plus instead.
- In the Audio toast, select Subtitles with Down and cycle Off and the available tracks with OK. On the Q80A, track selection works, but Samsung draws the subtitles only when its own live TV window has focus. Audio switching cycles the available tracks.
- The takeover polling, the key wake, Home, Power and Source while the tuner is shown, still need runs on a TV.
- Not yet seen on a TV (2026-11-12): whether the tuner's notification window reports the keyboard focus reliably and how soon after another window takes it, what the window manager names as the focused app while the launcher, Samsung's 123 pad or YouTube are open, the HDMI step-aside, the launcher's `resume`. The log (`/home/owner/vetro-tuner.log`) records every change: `focus:`, `front:`, `input:` and `takeover:` lines, and each key with the input node it came from.
