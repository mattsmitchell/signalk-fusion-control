# Signal K Fusion Control

Initial development version (0.1.0). Monitor the four zones on a Fusion MS-RA770 over its native Ethernet protocol. Independent from Music Assistant's AirPlay player and Dawggie's playback recovery.

## Installation for development

Clone the repository and run `npm test` (Node.js 20+). Install the local checkout into your Signal K server's configuration directory with `npm install /absolute/path/to/signalk-fusion-control`, restart Signal K and enable **Fusion Control** in Server > Plugin Config. No external runtime dependencies. No npm release yet.

Enter the stereo IPv4 address, choose a stable device ID (default `helm`), and stable zone IDs for all four physical zone indices (default `salon`, `cockpit`, `bow`, `tower`). The display names are reported by the stereo separately and never used as identities for routing writes.

Volume writes are **disabled by default**. First verify the published values with the official controller; only then enable writes. Signal K's authorized PUT/action mechanism is used, not an unauthenticated custom HTTP endpoint.

## Discovery

On the same LAN as the stereo:

    npm run discover -- 10.10.10.255

Use the actual broadcast address for your network. The utility sends the observed Fusion UDP discovery probe from port 9631, listens on UDP 9630 for XML, and reports matching `fusion.audio.server` addresses. Select a discovered stereo explicitly in plugin configuration; automatic selection of arbitrary devices is intentionally not implemented.

## Signal K paths

Default prefix: `entertainment.fusion.helm`. These are plugin-defined paths, not standardized Signal K schema paths.

| Suffix | Type | Meaning |
| --- | --- | --- |
| `online` | boolean | Valid native volume snapshot received on the connected session |
| `name` | string/null | Reported stereo display name (read only) |
| `zones.<zoneId>.name` | string/null | Reported zone display name |
| `zones.<zoneId>.level` | integer/null | Native level, 0–24 on the tested RA770 |
| `zones.<zoneId>.limit` | integer/null | Current native volume limit |
| `zones.<zoneId>.volume` | number/null | Normalized full-scale volume, 0–1 (0.5 = level 12); writable when enabled |
| `zoneVolumes` | array/null | Four native levels in physical zone order; writable as one group |

On disconnection, values are invalidated and the plugin attempts reconnect. A single zone PUT sets only that zone. Group PUT requires exactly four native integers. Above-limit requests are rejected rather than silently clamped. A write is completed only after a matching native volume report, or if the connected snapshot already matches. An unconfirmed write is not automatically retried. Write failures may mean the device applied a command without providing the expected response; inspect actual state before retrying.

Example Signal K PUT payloads, through an authorized caller:

- Set salon volume to about 29%: path `entertainment.fusion.helm.zones.salon.volume`, body `{"value":0.29}`.
- Set all zones to native level 7: path `entertainment.fusion.helm.zoneVolumes`, body `{"value":[7,7,7,7]}`.

## Protocol scope

TCP port 7931. Verified commands from real captures and standalone live tests:

- `0x01`: initial status request
- `0x18`: set individual zone (zone index, level)
- `0x19`: set all four zone levels
- `0x1c` / `0x1d`: reported limits / actual levels
- `0x21` / `0x2d`: reported device / zone names

No device-name, source, power or mute writes are implemented. Do not treat a report opcode as a write command. No raw arbitrary-command endpoint. Tested packet format is little-endian length, flags and XOR checksum. Other models and firmware versions may differ.

This is an initial prototype: mocked protocol and action tests pass, but the integrated Signal K plugin needs live testing. Discovery requires access to the local broadcast network. Dawggie should continue operating independently until the plugin has been tested, including coexistence of the two status connections; later move Dawggie's native volume operations onto this API if appropriate.

Future work: source and playback metadata, verified mute/source commands, a web UI, CZone presets, and multi-device support. Licensing and npm publication are not yet finalized.
