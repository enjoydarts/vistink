#pragma once

#include <algorithm>
#include <cstddef>
#include <cstdint>

namespace vistink {

struct BatteryPoint {
    uint16_t millivolts;
    uint8_t percent;
};

struct BatteryEstimate {
    int8_t percent;
    bool critical;
};

constexpr uint16_t kDefaultUpdateMinutes = 60;
constexpr uint16_t kCriticalBatteryMillivolts = 3350;
constexpr uint16_t kMaintenanceSeconds = 600;
constexpr BatteryPoint kBatteryCurve[] = {
    {3300, 0}, {3500, 10}, {3650, 20}, {3700, 30},
    {3780, 50}, {3880, 70}, {4020, 90}, {4200, 100},
};

template <size_t Count>
BatteryEstimate estimateBattery(uint32_t millivolts, const BatteryPoint (&curve)[Count],
                                uint16_t criticalMillivolts) {
    static_assert(Count >= 2, "The battery curve needs at least two points");
    if (millivolts < 2500 || millivolts > 4500) return {-1, false};
    const bool critical = millivolts <= criticalMillivolts;
    if (curve[0].percent > 100) return {-1, critical};
    for (size_t i = 1; i < Count; ++i) {
        if (curve[i].millivolts <= curve[i - 1].millivolts ||
            curve[i].percent < curve[i - 1].percent || curve[i].percent > 100) {
            return {-1, critical};
        }
    }
    if (millivolts < curve[0].millivolts) return {static_cast<int8_t>(curve[0].percent), critical};
    for (size_t i = 1; i < Count; ++i) {
        const auto& upper = curve[i];
        if (millivolts > upper.millivolts) continue;
        const auto& lower = curve[i - 1];
        const uint32_t width = upper.millivolts - lower.millivolts;
        const uint32_t extra = (millivolts - lower.millivolts) * (upper.percent - lower.percent);
        return {static_cast<int8_t>(lower.percent + (extra + width / 2) / width), critical};
    }
    return {static_cast<int8_t>(curve[Count - 1].percent), critical};
}

inline BatteryEstimate estimateBattery(uint32_t millivolts) {
    return estimateBattery(millivolts, kBatteryCurve, kCriticalBatteryMillivolts);
}

inline uint16_t quietMinutesRemaining(int now, uint16_t start, uint16_t end) {
    constexpr unsigned day = 24 * 60;
    if (now < 0 || static_cast<unsigned>(now) >= day || start >= day || end >= day || start == end) return 0;
    const unsigned duration = (end + day - start) % day;
    const unsigned elapsed = (now + day - start) % day;
    return elapsed < duration ? static_cast<uint16_t>(duration - elapsed) : 0;
}

inline uint8_t recordCheck(uint8_t failures, bool success) {
    return success ? 0 : std::min<unsigned>(failures + 1, 4);
}

inline uint16_t nextWakeMinutes(uint16_t interval, uint8_t failures, BatteryEstimate battery,
                                uint16_t quietRemaining = 0) {
    constexpr uint16_t backoff[] = {15, 30, 60, 120};
    uint16_t minutes = interval >= 15 && interval <= 180 ? interval : kDefaultUpdateMinutes;
    if (failures) minutes = backoff[std::min<unsigned>(failures, 4) - 1];
    if (battery.critical) minutes = 360;
    else if (battery.percent >= 0 && battery.percent < 20) minutes = std::max<uint16_t>(minutes, 120);
    return std::max(minutes, quietRemaining);
}

enum class ButtonAction { none, refresh, maintenance };

class UpdateButton {
public:
    void resumeWake(uint32_t now) {
        raw_ = pressed_ = true;
        heldEvent_ = false;
        changedAt_ = pressedAt_ = now;
    }

    ButtonAction sample(uint32_t now, bool pressed) {
        constexpr uint32_t debounceMs = 35;
        constexpr uint32_t holdMs = 1500;
        if (pressed != raw_) {
            raw_ = pressed;
            changedAt_ = now;
        }
        if (pressed_ != raw_ && now - changedAt_ >= debounceMs) {
            pressed_ = raw_;
            if (pressed_) {
                pressedAt_ = changedAt_;
                heldEvent_ = false;
            } else if (!heldEvent_) {
                return changedAt_ - pressedAt_ >= holdMs ? ButtonAction::maintenance : ButtonAction::refresh;
            }
        }
        if (pressed_ && raw_ && !heldEvent_ && now - pressedAt_ >= holdMs) {
            heldEvent_ = true;
            return ButtonAction::maintenance;
        }
        return ButtonAction::none;
    }

private:
    uint32_t changedAt_ = 0;
    uint32_t pressedAt_ = 0;
    bool raw_ = false;
    bool pressed_ = false;
    bool heldEvent_ = false;
};

}  // namespace vistink
