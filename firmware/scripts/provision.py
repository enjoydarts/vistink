"""Register a Vistink E1002 with its server over USB."""

import argparse
import json
import re
import time
from pathlib import Path

import serial


def minutes(value):
    if not re.fullmatch(r"(?:[01][0-9]|2[0-3]):[0-5][0-9]", value):
        raise argparse.ArgumentTypeError("time must be HH:MM in JST")
    hour, minute = map(int, value.split(":"))
    return hour * 60 + minute


def wait_for_reply(port, seconds):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        line = port.readline(256).strip()
        if line in {
            b"PROVISION READY",
            b"PROVISION SAVED",
            b"PROVISION INVALID",
            b"PROVISION TIMEOUT",
            b"PROVISION STORAGE ERROR",
        }:
            return line.decode("ascii")
    return "E1002 did not reply. Check the serial port and maintenance mode."


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", required=True)
    parser.add_argument("--origin", required=True)
    parser.add_argument("--device-id", required=True)
    parser.add_argument("--token-file", required=True, type=Path)
    parser.add_argument("--ca-file", required=True, type=Path)
    parser.add_argument("--reset", action="store_true", help="restart a newly flashed E1002 before registration")
    parser.add_argument("--update-minutes", type=int)
    parser.add_argument("--quiet-start", type=minutes, metavar="HH:MM")
    parser.add_argument("--quiet-end", type=minutes, metavar="HH:MM")
    args = parser.parse_args()
    if args.update_minutes is not None and not 15 <= args.update_minutes <= 180:
        parser.error("--update-minutes must be between 15 and 180")
    if (args.quiet_start is None) != (args.quiet_end is None):
        parser.error("provide both quiet times, or omit both")

    payload = {
        "origin": args.origin,
        "deviceId": args.device_id,
        "token": args.token_file.read_text(encoding="utf-8").strip(),
        "ca": args.ca_file.read_text(encoding="utf-8").strip(),
    }
    for key, value in (
        ("updateMinutes", args.update_minutes),
        ("quietStart", args.quiet_start),
        ("quietEnd", args.quiet_end),
    ):
        if value is not None:
            payload[key] = value
    body = json.dumps(payload, separators=(",", ":")).encode("utf-8")
    if len(body) > 8192:
        parser.error("registration payload exceeds 8192 bytes")

    port = serial.Serial(baudrate=115200, timeout=0.2, write_timeout=5)
    port.dtr = False
    port.rts = False
    port.port = args.port
    with port:
        if args.reset:
            port.rts = True
            time.sleep(0.15)
            port.rts = False
            time.sleep(1)
        port.reset_input_buffer()
        port.write(b"c")
        port.flush()
        ready = wait_for_reply(port, 5)
        if ready != "PROVISION READY":
            raise SystemExit(ready)
        port.write(len(body).to_bytes(2, "little"))
        port.write(body)
        port.flush()
        result = wait_for_reply(port, 8)
        if result != "PROVISION SAVED":
            raise SystemExit(result)
    print("E1002 registered. Its Wi-Fi settings can now be entered on the device.")


if __name__ == "__main__":
    main()
