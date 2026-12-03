"""Record E1002 wake, panel, battery voltage, and heap diagnostics over USB."""

import argparse
import os
import re
import time
from datetime import datetime, timezone
from pathlib import Path

DIAGNOSTIC_LINES = re.compile(
    rb"Vistink v[0-9]{1,5}\.[0-9]{1,5}\.[0-9]{1,5} E1002 \(reset [0-9]{1,2}, wake [0-9]{1,2}\)"
    rb"|Application partition: ota_[01]"
    rb"|Battery: (?:[0-9]{1,4} mV, estimated [0-9]{1,3} %|unavailable)"
    rb"|Frame (?:drawn|unchanged(?: \(204\))?|download failed|integrity check failed|could not be applied)"
    rb"|Panel update returned in [0-9]{1,6} ms"
    rb"|Sleeping for up to [0-9]{1,4} minutes \(failures [0-9]{1,2}, "
    rb"free heap [0-9]{1,8}, free PSRAM [0-9]{1,8} bytes\)"
)


def diagnostic_line(raw):
    line = raw.rstrip(b"\r\n")
    return line.decode("ascii") if DIAGNOSTIC_LINES.fullmatch(line) else None


def record(port, path, seconds):
    def private_file(filename, flags):
        return os.open(filename, flags, 0o600)

    with open(path, "x", encoding="ascii", opener=private_file) as output:
        def log(message):
            timestamp = datetime.now(timezone.utc).isoformat(timespec="seconds")
            output.write(f"{timestamp}\t{message}\n")
            output.flush()

        log("Observation started")
        deadline = time.monotonic() + seconds
        while time.monotonic() < deadline:
            line = diagnostic_line(port.readline(256))
            if line:
                log(line)
        log("Observation complete")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", required=True)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--minutes", type=int, default=1440)
    args = parser.parse_args()
    if args.minutes <= 0:
        parser.error("--minutes must be positive")

    import serial

    try:
        with serial.Serial(baudrate=115200, timeout=0.2, exclusive=True) as port:
            port.dtr = False
            port.rts = False
            port.port = args.port
            port.open()
            record(port, args.output, args.minutes * 60)
    except KeyboardInterrupt:
        raise SystemExit("Observation stopped. Recorded events are in the output file.")


if __name__ == "__main__":
    main()
