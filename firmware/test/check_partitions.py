"""Validate the E1002 partition table and optionally a built application."""
import argparse
import csv
from pathlib import Path

FIRMWARE = Path(__file__).resolve().parents[1]
FLASH_SIZE = 32 * 1024 * 1024
TABLE_END = 0x9000
IMAGE_MAGIC = 0xE9
FLASH_SIZE_32MB = 0x50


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
        if not 0 < args.app.stat().st_size <= slot_size:
            raise ValueError("Application must fit in a single OTA slot")
        with args.app.open("rb") as image:
            header = image.read(4)
        if len(header) != 4 or header[0] != IMAGE_MAGIC or header[3] & 0xF0 != FLASH_SIZE_32MB:
            raise ValueError("Application image must target 32 MB flash")
    print(f"E1002 partition layout validated, {slot_size} bytes per application slot")


if __name__ == "__main__":
    main()
