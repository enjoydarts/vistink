import assert from "node:assert/strict";
import { test } from "node:test";
import {
  readTelemetrySteps,
  telemetryDisplay,
} from "../src/render/telemetry-view.ts";
import type { Telemetry } from "../src/telemetry.ts";

const sample: Telemetry = {
  schema_version: 1,
  firmware_version: "0.1.3",
  temperature_c: 22.37,
  humidity_percent: 48.2,
  battery_voltage: 3.9,
  battery_percent: 86,
  wifi: { ssid: null, ipv4: null, rssi_dbm: -48 },
  last_frame_sha256: null,
};

test("plain text and JSON bindings produce the same displayed telemetry values", () => {
  const steps = {
    temperatureC: 0.2,
    humidityPercent: 5,
    rssiDbm: 7,
    batteryPercent: 10,
  };
  for (const configured of [steps, JSON.stringify(steps)]) {
    const view = telemetryDisplay(sample, readTelemetrySteps(configured));
    assert.deepEqual(view.inside, { temperature: 22.4, humidity: 50 });
    assert.equal(view.device.rssi, -49);
    assert.equal(view.device.battery, 90);
  }
});

test("unset, malformed and out-of-range fields use the established defaults", () => {
  const expected = telemetryDisplay(sample);
  assert.deepEqual(expected.inside, { temperature: 22.5, humidity: 48 });
  assert.equal(expected.device.rssi, -50);
  assert.equal(expected.device.battery, 85);
  for (const config of [
    undefined,
    "[',",
    [],
    { temperatureC: 0, humidityPercent: 101, rssiDbm: "7", batteryPercent: -3 },
  ])
    assert.deepEqual(
      telemetryDisplay(sample, readTelemetrySteps(config)),
      expected,
    );
  const partial = readTelemetrySteps({
    humidityPercent: 5,
    temperatureC: 0.25,
  });
  assert.deepEqual(telemetryDisplay(sample, partial).inside, {
    temperature: 22.5,
    humidity: 50,
  });
});

test("missing readings and physical bounds survive display rounding", () => {
  const steps = readTelemetrySteps({
    temperatureC: 2,
    humidityPercent: 7,
    rssiDbm: 10,
    batteryPercent: 7,
  });
  const view = telemetryDisplay(
    {
      ...sample,
      temperature_c: null,
      humidity_percent: 100,
      battery_percent: 100,
      wifi: { ...sample.wifi, rssi_dbm: -127 },
    },
    steps,
  );
  assert.deepEqual(view.inside, { temperature: null, humidity: 100 });
  assert.equal(view.device.rssi, -127);
  assert.equal(view.device.battery, 100);
});
