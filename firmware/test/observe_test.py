import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from observe import diagnostic_line, record


class ObserveTest(unittest.TestCase):
    def test_accepts_the_events_needed_for_the_operating_trial(self):
        for line in (
            b"Vistink v0.1.3 E1002 (reset 8, wake 4)",
            b"Application partition: ota_0",
            b"Frame unchanged (204)",
            b"Panel update returned in 29687 ms",
            b"Frame drawn",
            b"Frame download failed",
            b"Battery: 3910 mV, estimated 86 %",
            b"Sleeping for up to 60 minutes (failures 0, free heap 286056, free PSRAM 8385383 bytes)",
        ):
            with self.subTest(line=line):
                self.assertEqual(diagnostic_line(line + b"\r\n"), line.decode("ascii"))

    def test_does_not_record_network_details_or_unrecognized_payload(self):
        for line in (
            b"Wi-Fi: connected to sample-ssid at 192.0.2.1",
            b"Authorization: Bearer synthetic-key",
            b"Frame unchanged (204) sample-ssid",
            b"Battery: 3910 mV, estimated 86 %\x00extra",
            b"OTA verified. Restarting to check the new application.",
            b"\xff\xf0",
        ):
            with self.subTest(line=line):
                self.assertIsNone(diagnostic_line(line + b"\r\n"))

    def test_record_writes_only_the_allowed_lines_to_a_private_new_file(self):
        port = Mock()
        port.readline.side_effect = [b"SSID: synthetic-ssid\n", b"Frame unchanged (204)\n"]
        with tempfile.TemporaryDirectory() as directory:
            log = Path(directory) / "events.log"
            with patch("observe.time.monotonic", side_effect=[0, 1, 2, 3]):
                record(port, log, 3)
            entries = [line.split("\t", 1)[1] for line in log.read_text().splitlines()]
            self.assertEqual(entries, ["Observation started", "Frame unchanged (204)", "Observation complete"])
            self.assertEqual(log.stat().st_mode & 0o777, 0o600)
            with self.assertRaises(FileExistsError):
                record(port, log, 3)


if __name__ == "__main__":
    unittest.main()
