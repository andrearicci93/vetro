# MQTT with Home Assistant Container

MQTT sends messages through a **broker**. The broker receives a message on a **topic** (a name such as `vetro/command/open-app`) and forwards it to subscribed clients. Mosquitto is the broker; Vetro and Home Assistant are clients. Run Mosquitto as a second Docker container on your Home Assistant server. An add-on is not required.

These files are a setup template to copy to your Docker server. They do not install anything automatically. In Vetro, use the **Docker server's LAN IP** as the broker address.

## 1. Start Mosquitto

Copy this directory to the server running Home Assistant. Open a terminal there and create separate accounts:

```sh
docker compose run --rm --no-deps mosquitto mosquitto_passwd -c /mosquitto/config/passwords vetro
docker compose run --rm --no-deps mosquitto mosquitto_passwd /mosquitto/config/passwords homeassistant
chmod 644 config/passwords
docker compose up -d
docker compose logs --tail=50 mosquitto
```

The commands ask for passwords interactively and save hashes in a local file excluded from Git. Use `-c` only when creating the file: using it again replaces existing accounts. If you already have a broker, skip this step and use its connection details.

Port 1883 must be available on the server and reachable from the TV and Home Assistant. This template uses TCP without TLS on your home network; no router port forwarding is needed. TLS requires a broker listener and certificate configuration. Vetro's TLS switch does not configure the broker.

## 2. Connect Home Assistant

Open **Settings → Devices & services → Add integration → MQTT** and enter:

- Broker: the Docker server's LAN IP.
- Port: `1883`.
- Username: `homeassistant`, with the password you created.

Inside a container, `localhost` refers to that container. Using the server's LAN IP avoids changes to Home Assistant's Docker network.

## 3. Connect Vetro

Open **MQTT** in Vetro's sidebar. Enter the same broker address and port, username `vetro` and its password. Keep the default topic prefix `vetro`, enable the connection and save.

A connected state means the broker accepted the MQTT connection, rather than just a TCP socket opening. Vetro does not return the saved password to the page or include it in diagnostic exports. Leaving the password field blank preserves the saved password.

Every 10 seconds, Vetro publishes available metrics. Home Assistant discovery registers SoC temperature, load average, CPU frequency, RAM used, uptime, foreground app, volume, mute, source, channel and programme. Some metrics may be unavailable on your TV. Discovery records are retained. Metrics use QoS 0; the sent counter does not confirm delivery.

### TV states for automations

On the tested Q80A, audio/source reads run in the background without opening Vetro. Every 10 seconds Vetro reads five of the TV's own settings (input, master volume, the mute of the TV's key, the audio mute and the power state) with one short command, about 34 ms on the Q80A; no .NET program is started for it. Only a TV where those settings cannot be read falls back to the small native helper (`native/TvState.dll`), a .NET program started at each read.

| Entity | State topic suffix | Values |
| --- | --- | --- |
| Volume sensor | `volume` | Integer 0–100, TV volume scale |
| Power state sensor | `power` | `on` while the picture is on, `standby` when it is off (Picture Off or the TV's own standby); Home Assistant shows On / Standby |
| Muted binary sensor | `muted` | `ON` / `OFF` |
| Source sensor | `source` | `TV`, `HDMI1`–`HDMI4`, `DisplayPort` (Samsung monitors) when recognized |
| Channel sensor | `channel` | `<number> <name>`, e.g. `21 Rai 4`; attributes in `channel-attrs`: `number`, `name`, `tv_plus` |
| Programme sensor | `programme` | Title of the programme on air on that channel; attributes in `programme-attrs`: `start`, `end` (ISO 8601, UTC), `next_title`, `next_start` when the schedule has them. The Channel sensor's attributes carry the same as `programme`, `programme_start`, `programme_end`, `next_programme`, `next_programme_start` |
| Playback sensor | `playback` | `Playing`, `Preview` (a small video, such as YouTube's home tile), `Paused` or `Idle`; attributes in `playback-attrs`: `width`, `height`, `x`, `y`, `fullscreen`. Unavailable on a TV where it cannot be told. It reads the hardware video decoder's interrupts and the compositor's video plane, so it needs root and only works where the TV has a decoder Vetro knows (a Freestyle 2nd gen, and an S95F with lines counted on that chip only; not every model) |
| Foreground app sensor | `foreground-app` | App name or ID, or `none` |

The complete topic is `<prefix>/<identity>/<suffix>`. Volume, mute and source states are retained and refreshed every 10 seconds; the channel is retained and published when it changes. Each has an additional `<suffix>/availability` topic; Home Assistant requires both that topic and service availability to be online. A state that cannot be read clears its retained state and marks that entity unavailable instead of keeping a stale value, once: while it stays unknown nothing more is sent for it, and Home Assistant shows the Power and Playback sensors as unavailable without logging a warning. These are state entities, not controls. Existing explicit MQTT remapper rules provide actions such as launching an app or sending a supported native remote key.

The channel comes from Vetro's own tuner (Vetro UI → Live TV): while it runs and the input is `TV`, it writes the channel on screen at every change, and Vetro publishes it. With the tuner off, or on another input, the Channel sensor is unavailable. The programme comes from the schedule the tuner reads for that channel; the tuner writes it when it finds it and again when it ends. Without programme information the Programme sensor is unavailable, never an old title. Samsung TV Plus channels count as channels (`tv_plus` true) when the tuner shows them. Service availability does not establish whether the screen is on: the Power state sensor does (it is unavailable on a TV where the power state cannot be read, and on the .NET fallback).

The fallback helper's source is `native/TvState.cs`; the packaged DLL targets the TV's .NET Core 3.1 runtime. To rebuild it with an existing SDK and reference assemblies, run `python3 scripts/build-tv-state.py --dotnet /absolute/path/to/dotnet --references /absolute/path/to/netcoreapp3.1/references`. No SDK download or installation is performed by this script.

### Availability and TV identity

Vetro stores a separate client identity for each TV and keeps it across configuration changes. Older configurations use a machine identity or a generated identity saved on the TV. The UI reports a temporary identity if saving fails.

Telemetry uses `<prefix>/<identity>/<metric>`. The retained availability topic is `<prefix>/<identity>/availability`. Vetro publishes `online` when connected; the broker publishes the QoS 0 Last Will, `offline`, after an unexpected disconnect. Home Assistant entities use this availability topic.

When reconfiguring or disabling MQTT, Vetro clears discovery records published by the current connection and sends `offline` before disconnecting. These QoS 0 writes are not broker acknowledgements. Legacy entities using the fixed `vetro` identity require manual cleanup; Vetro does not delete records that could belong to another installation. Explicit remapper topics do not change.

### Change channel (control)

Vetro always listens on one extra topic, `<prefix>/<identity>/channel/set` (for example `vetro/vetro-1a2b3c/channel/set`; the identity is shown in Vetro's MQTT page and in the discovery records). Publish a channel number as the payload, `31` or `{"channel": 31}`, not retained:

```yaml
action: mqtt.publish
data:
  topic: vetro/<identity>/channel/set
  payload: "31"
```

Home Assistant also gets a **Tune channel** number entity (`number.<tv>_tune_channel`, 1–9999) from discovery; `number.set_value` on it sends the same message.

- With Vetro's tuner running and Samsung's live TV on screen, the tuner goes to the channel at once (its channel numbers, as in the Channel list).
- Otherwise Vetro sends the digits as remote keys, which opens Samsung's own TV app and tunes after its usual short wait. Which channel list that means is Samsung's.
- Anything but digits 1–9999 is refused (logged in the MQTT events), and messages are limited like the MQTT rules (one per 500 ms).
- It does **not** wake the TV: a TV in standby needs another action first, and the number box keeps the last value it sent (the **Channel** sensor shows what is really on screen).

#### Alexa: "cambia canale a 31"

Alexa reaches Home Assistant through the Alexa smart-home link (Home Assistant Cloud, or your own skill). Alexa can only pass a number to something it sees as a TV or a number control; a routine with a fixed phrase cannot take a variable. Two ways, from simplest:

1. **Expose the number entity.** In Home Assistant's Alexa settings expose `number.<tv>_tune_channel` and rename it "Canale TV". Alexa treats it as a range control: *"Alexa, imposta Canale TV a 31"*.
2. **A TV in Alexa** (for *"Alexa, cambia canale a 31"*). Alexa's channel control applies to a `media_player` entity that supports `play_media`; create one (for example a Universal media player whose play-media command calls `number.set_value` on the entity above) and expose it. Whether your Home Assistant version and Alexa language map "channel" to it should be checked in its Alexa integration docs.

*"Metti canale 31"* exactly is not an Alexa phrase; the two above are the ones Alexa can parse with a number.


### Panel brightness (control)

Vetro also listens on `<prefix>/<identity>/backlight/set`. Publish a whole number from 0 to 50 (the range of the TV's own *Backlight* setting), not retained:

```yaml
action: mqtt.publish
data:
  topic: vetro/<identity>/backlight/set
  payload: "30"
```

Home Assistant gets a **Panel brightness** slider (`number.<tv>_panel_brightness`, 0–50) from discovery; `number.set_value` on it sends the same message. Vetro reads the current value first, writes the new one and checks it, the same as the dashboard's *Settings* page; a TV that does not offer the control ignores the message (the MQTT page's events say why). The slider does not follow changes made on the TV, because Vetro does not publish the value back.

### Remote key presses (event)

**Send remote key presses** on the MQTT page publishes each press of the physical remote to `<prefix>/<identity>/key`. It is **Off** by default. **Only these keys** sends the evdev codes you list (the Remapper's **Listen** shows a key's code). **All keys** sends every key.

```json
{"key": "KEY_UP", "code": 103, "decision": "native", "source": "TV"}
```

`decision` is `native` (the key also worked on the TV as usual), `blocked` (a Remapper shortcut took it) or `wake` (it turned the screen back on in Picture Off). `source` is the TV input at that moment, or `null`. Messages are QoS 0 and not retained. In Home Assistant, use an MQTT trigger on that topic, for example with `value_json.key == 'KEY_RED'` in a condition.

How it works: while the setting is on, Vetro runs a listen-only copy of its remote helper, which reads the remote without holding it, so keys behave exactly as before. When the Remapper's interception is on, it holds the remote and the listen-only copy reads nothing. The interception's own events are sent instead, so each press is sent once.

Limitations:

- **Root is required.** The remote helper reads `/dev/input` through the root agent. Without root, nothing is sent.
- **The physical remote only.** Keys sent from the dashboard, the phone, Home Assistant (`/control`) or SmartThings do not go through the remote's input device and are not sent. Neither is a Bluetooth keyboard.
- **Which remote.** With the interception on, every remote the TV reports is held and sent; a press that reaches the TV over two of them (IR and Bluetooth) within 300 ms is sent once. With the interception off, the listen-only helper watches one remote: the only one found. If the TV reports more than one, nothing is sent until you turn the interception on in the Remapper. The MQTT log says why.
- **Presses only.** Releases and auto-repeat while a key is held are not sent: holding a key sends one message. Long presses cannot be told from short ones.
- **Not instant, not guaranteed.** QoS 0: a press made while the broker is unreachable is lost, not queued. The helper starts up to 5 seconds after the setting is saved, the agent connects or the remote comes back. After a failed start it waits 30 seconds before trying again.
- **Picture Off.** With the interception on, the key that turns the screen back on is sent with `decision: "wake"`. With only the listen-only helper, it is sent as `native`.
- **Cost.** The listen-only helper is a .NET process that runs while the setting is on (about the same memory as the interception helper). Turn the setting off when you do not use it.
- **Not tried on a TV.** Unit and service fixture tests only. The listen-only mode is the one the Remapper's **Listen** already uses.

**Privacy.** A key log reveals what is watched and when, which is what *Stop viewing-data collection* stops Samsung from collecting. Anyone who can subscribe to that topic on your broker sees every key sent. Choose **Only these keys** with the keys your automations need, and give the broker accounts their own passwords (see step 1). If other people or devices use the same broker, limit who can read `<prefix>/+/key` with a Mosquitto ACL. With this template's plain TCP, anyone who can capture traffic on your LAN can read the messages too, so use TLS if that matters. Vetro sends the presses only to your broker, keeps no record of them (not in its MQTT log, the diagnostic report or a file), and stops within 5 seconds when you set the option to Off.

## 4. Try an automation

In Vetro, create a rule with an **MQTT** trigger, topic `vetro/command/open-app`, exact payload `open`, and an **Open app** action. Choose the application to launch. In Home Assistant's developer tools, run:

```yaml
action: mqtt.publish
data:
  topic: vetro/command/open-app
  payload: open
  retain: false
```

Vetro subscribes only to the exact topics of enabled rules, plus the channel command topic above. Retained messages and messages marked as duplicates do not trigger actions. Trigger frequency and queue size are limited. Rules that directly connect an input topic to an output topic are rejected to prevent loops. Use separate topics for commands and state.

A physical remote button can also publish an MQTT message. Enable physical input interception in **Remote** first. Incoming MQTT rules work in the background while the TV and Vetro service are running. MQTT commands do not use the remote WebSocket API.

## Validation status

Protocol handling, trigger validation, discovery cleanup and native state validation have local fixture tests. The owner's TV was verified connected to its real broker on 2026-10-13: a separate diagnostic subscriber received nine retained discovery records, live telemetry, and retained volume `7`, mute `ON` and source `TV`, each with availability `online`. These audio/source values matched the native helper installed on the TV. Home Assistant UI behavior and real-broker TLS still require verification.

References: [Home Assistant MQTT](https://www.home-assistant.io/integrations/mqtt/), [Mosquitto configuration](https://mosquitto.org/man/mosquitto-conf-5.html), [Mosquitto passwords](https://mosquitto.org/man/mosquitto_passwd-1.html).
