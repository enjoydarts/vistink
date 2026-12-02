#include "sht4x.h"

#include <cassert>
#include <cmath>

int main() {
    uint8_t sample[] = {0x66, 0x66, 0x93, 0x80, 0x00, 0xA2};
    vistink::IndoorReading reading{};
    assert(vistink::decodeSht4x(sample, reading));
    assert(std::abs(reading.temperatureC - 25.0f) < 0.01f);
    assert(std::abs(reading.humidityPercent - 56.5f) < 0.01f);
    sample[2] ^= 1;
    assert(!vistink::decodeSht4x(sample, reading));
    sample[2] ^= 1;
    sample[5] ^= 1;
    assert(!vistink::decodeSht4x(sample, reading));
}
