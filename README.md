# Signal K Fusion Control

Initial development version (0.1.2). Monitor the four zones on a Fusion MS-RA770 over its native Ethernet protocol. Independent from Music Assistant's AirPlay player and Dawggie's playback recovery.

## Installation for development

For development clone this repository directly inside the Signal K configuration directory's `node_modules`, run `npm test` (Node.js 20+) in the checkout and restart Signal K. Update with `git pull --ff-only`, rerun tests and restart. An npm update may prune this checkout. No runtime dependencies.

Enable Fusion Control and leave the IP override blank for discovery. The plugin calculates one directed broadcast per distinct broadcast address from local non-internal IPv4 interfaces and netmasks. Only subnets entirely within 10/8, 172.16/12 or 192.168/16 qualify. Private virtual interfaces can participate. /31 and /32 are skipped. Old broadcast settings are ignored. The plugin waits five seconds for responses and retries after 15 seconds when offline. With several radios specify the desired ESN or a fixed IP. A single responding radio is selected automatically and its ESN, when provided, is retained until plugin restart. Configure the ESN explicitly to keep identity across restarts. An explicit IP bypasses discovery and ESN selection. Check the selected radio before enabling writes.

Choose a stable device ID (default `helm`) and stable physical zone IDs. Display names are independent of these IDs.

Volume writes are **disabled by default**. First verify the published values with the official controller; only then enable writes. Signal K's authorized PUT/action mechanism is used, not an unauthenticated custom HTTP endpoint.

## Discovery

On the same LAN as the stereo:

    npm run discover

The utility sends the observed Fusion UDP discovery probe from port 9631, listens on UDP 9630 for XML, and reports matching `fusion.audio.server` addresses. This command is optional and uses the same UDP ports as automatic discovery.

## Signal K paths

Default prefix: `entertainment.fusion.helm`. These are plugin-defined paths, not standardized Signal K schema paths.

| Suffix | Type | Meaning |
| --- | --- | --- |
| `track.title`, `track.artist`, `track.album` | string/null | Read-only UTF-8 metadata when supplied by the source. Cleared on disconnect or detected source change. |
| `address` | string/null | Selected IPv4 address |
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

Future work: source selection and playback state, verified mute/source commands, a web UI, CZone presets, and multi-device support. Licensing and npm publication are not yet finalized.
