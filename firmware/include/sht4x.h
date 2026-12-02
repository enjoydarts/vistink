#pragma once

#include <cstdint>

namespace vistink {

struct IndoorReading {
    float temperatureC;
    float humidityPercent;
};

inline uint8_t sht4xCrc(uint8_t first, uint8_t second) {
    uint8_t crc = 0xFF;
    const uint8_t bytes[] = {first, second};
    for (uint8_t byte : bytes) {
        crc ^= byte;
        for (uint8_t bit = 0; bit < 8; ++bit) {
            crc = static_cast<uint8_t>((crc << 1) ^ ((crc & 0x80) ? 0x31 : 0));
        }
    }
    return crc;
}

inline bool decodeSht4x(const uint8_t (&sample)[6], IndoorReading& reading) {
    if (sht4xCrc(sample[0], sample[1]) != sample[2] ||
        sht4xCrc(sample[3], sample[4]) != sample[5]) {
        return false;
    }
    const uint16_t temperatureRaw = (sample[0] << 8) | sample[1];
    const uint16_t humidityRaw = (sample[3] << 8) | sample[4];
    const float humidity = -6.0f + 125.0f * humidityRaw / 65535.0f;
    reading.temperatureC = -45.0f + 175.0f * temperatureRaw / 65535.0f;
    reading.humidityPercent = humidity < 0.0f ? 0.0f : (humidity > 100.0f ? 100.0f : humidity);
    return true;
}

}  // namespace vistink
