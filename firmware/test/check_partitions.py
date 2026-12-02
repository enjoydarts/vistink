"""Validate the E1002 partition table and optionally a built application."""
import argparse
import csv
import re
from pathlib import Path

FIRMWARE = Path(__file__).resolve().parents[1]
FLASH_SIZE = 32 * 1024 * 1024
TABLE_END = 0x9000
IMAGE_MAGIC = 0xE9
FLASH_SIZE_32MB = 0x50


def verify_image(path: Path, slot_size: int) -> None:
    if not 350 <= path.stat().st_size <= slot_size:
        raise ValueError("Application must fit in a single OTA slot")
    with path.open("rb") as image:
        header = image.read(350)
    if header[0] != IMAGE_MAGIC or header[3] & 0xF0 != FLASH_SIZE_32MB or header[12:14] != b"\x09\x00":
        raise ValueError("Application image must target ESP32-S3 with 32 MB flash")
    if header[32:36] != b"\x32\x54\xcd\xab" or header[288:312] != b"VSTKOTA\0vistink\0e1002\0\0\0":
        raise ValueError("Missing Vistink E1002 firmware identity at the release offset")
    version = header[312:330].rstrip(b"\0")
    channel = header[330:342].rstrip(b"\0")
    provisioning = header[342:350].rstrip(b"\0")
    if (not re.fullmatch(rb"(?:0|[1-9]\d{0,4})(?:\.(?:0|[1-9]\d{0,4})){2}", version)
            or any(int(part) > 65535 for part in version.split(b"."))
            or channel not in (b"production", b"lan")
            or provisioning not in (b"nvs", b"seeded")):
        raise ValueError("Invalid firmware version, channel, or provisioning identity")
    print(f"E1002 image identity validated: {version.decode()} ({channel.decode()}, {provisioning.decode()})")


def verify_layout() -> int:
    with (FIRMWARE / "partitions.csv").open(encoding="utf-8") as partitions:
        rows = csv.reader(line for line in partitions if line.strip() and not line.startswith("#"))
        layout = {}
        end = TABLE_END
        for name, kind, subtype, offset, size, _ in rows:
            kind, subtype = kind.strip(), subtype.strip()
            start, length = int(offset, 0), int(size, 0)
            alignment = 0x10000 if kind == "app" else 0x1000
            if start % alignment or length % 0x1000 or length <= 0 or start < end:
                raise ValueError(f"Invalid alignment, size or overlap in {name}")
            end = start + length
            if end > FLASH_SIZE or name in layout:
                raise ValueError(f"Flash bounds or duplicate name in {name}")
            layout[name] = kind, subtype, length

    if layout.get("nvs", (None, None))[:2] != ("data", "nvs"):
        raise ValueError("NVS is required")
    if layout.get("otadata") != ("data", "ota", 0x2000):
        raise ValueError("otadata must have two sectors")
    kind0, subtype0, length0 = layout["ota_0"]
    kind1, subtype1, length1 = layout["ota_1"]
    if (kind0, subtype0, kind1, subtype1) != ("app", "ota_0", "app", "ota_1") or length0 != length1:
        raise ValueError("Separate equal-sized A/B application slots are required")
    return length0


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("app", type=Path, nargs="?")
    args = parser.parse_args()
    slot_size = verify_layout()
    if args.app:
        verify_image(args.app, slot_size)
    print(f"E1002 partition layout validated, {slot_size} bytes per application slot")


if __name__ == "__main__":
    main()
