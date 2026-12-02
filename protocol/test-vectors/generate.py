"""Create the packet described by the shared vector."""
import hashlib
import json
import sys
from pathlib import Path

vector = json.loads(Path(__file__).with_name("epd6-v1.json").read_text(encoding="utf-8"))
header = bytes.fromhex(vector["header_hex"])
first = bytes.fromhex(vector["first_payload_hex"])
last = bytes.fromhex(vector["last_payload_hex"])
filler = bytes([vector["fill_byte"]]) * (vector["packet_size"] - len(header + first + last))
packet = header + first + filler + last
assert hashlib.sha256(packet).hexdigest() == vector["sha256"]
Path(sys.argv[1]).write_bytes(packet)
print(vector["sha256"])
