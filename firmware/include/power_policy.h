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
constexpr uint32_t kBootBrandGraceMs = 8000;
constexpr BatteryPoint kBatteryCurve[] = {
    {3300, 0}, {3500, 10}, {3650, 20}, {3700, 30},
    {3780, 50}, {3880, 70}, {4020, 90}, {4200, 100},
};

constexpr bool shouldScheduleBootBrand(bool coldStart, bool needsSetup, bool panelInterrupted,
                                       bool batteryCritical) {
    return coldStart && needsSetup && !panelInterrupted && !batteryCritical;
}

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

// Zero means that the timer is due. A negative result means its deadline cannot be used.
inline int64_t remainingTimerSleep(int64_t now, int64_t deadline) {
    constexpr int64_t maxSleepUs = 24LL * 60 * 60 * 1000000;
    if (now <= 0 || deadline <= 0 || deadline - now > maxSleepUs) return -1;
    return std::max<int64_t>(0, deadline - now);
}

enum class ButtonAction { none, refresh, previous, next, home, maintenance, wifiSetup, ota };

class UserButtons {
public:
    enum Keys : uint8_t { none = 0, left = 1, center = 2, green = 4, setup = left | center };

    void resumeWake(uint32_t now, uint8_t wakeKeys) {
        raw_ = stable_ = wakeKeys;
        changedAt_ = pressedAt_ = now;
    }

    ButtonAction sample(uint32_t now, uint8_t keys, bool maintenance = false) {
        if (keys != raw_) {
            raw_ = keys;
            changedAt_ = now;
            greenStartedInMaintenance_ = raw_ == green && maintenance;
        }
        if (stable_ != raw_ && now - changedAt_ >= kDebounceMs) {
            const uint8_t previous = stable_;
            stable_ = raw_;
            if (stable_ == none) {
                const bool tap = !consumed_ && changedAt_ - pressedAt_ < kHoldMs;
                consumed_ = false;
                if (tap && previous == green) return ButtonAction::refresh;
                if (tap && previous == left) return ButtonAction::previous;
                if (tap && previous == center) return ButtonAction::next;
                return ButtonAction::none;
            }
            // The two navigation buttons can overlap in either order. Once a
            // combination breaks, wait for all keys to be released.
            if (previous != none && !(stable_ == setup && (previous == left || previous == center))) {
                consumed_ = true;
            }
            pressedAt_ = changedAt_;
            otaAllowed_ = greenStartedInMaintenance_;
        }
        if (stable_ != raw_ || consumed_) return ButtonAction::none;
        const uint32_t heldMs = now - pressedAt_;
        if (stable_ == setup && heldMs >= kSetupHoldMs) {
            consumed_ = true;
            return ButtonAction::wifiSetup;
        }
        if (stable_ == center && heldMs >= kHoldMs) {
            consumed_ = true;
            return ButtonAction::maintenance;
        }
        if (stable_ == green && heldMs >= kHoldMs) {
            consumed_ = true;
            if (otaAllowed_ == maintenance) return maintenance ? ButtonAction::ota : ButtonAction::home;
        }
        if (stable_ == left && heldMs >= kHoldMs) consumed_ = true;
        return ButtonAction::none;
    }

    bool pending() const {
        return stable_ != raw_ || (!consumed_ &&
               (stable_ == green || stable_ == center || stable_ == left || stable_ == setup));
    }

private:
    static constexpr uint32_t kDebounceMs = 35;
    static constexpr uint32_t kHoldMs = 1500;
    static constexpr uint32_t kSetupHoldMs = 2000;
    uint32_t changedAt_ = 0;
    uint32_t pressedAt_ = 0;
    uint8_t raw_ = none;
    uint8_t stable_ = none;
    bool consumed_ = false;
    bool greenStartedInMaintenance_ = false;
    bool otaAllowed_ = false;
};

}  // namespace vistink
