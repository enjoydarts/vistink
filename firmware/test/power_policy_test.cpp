#include "brand_bitmap.h"
#include "power_policy.h"

#include <cassert>
#include <cstdint>

using namespace vistink;

namespace {
using Action = ButtonAction;
using Keys = UserButtons;

void generatedBrandFitsTheSixColorPanel() {
    static_assert(kBrandWidth <= 800 && kBrandHeight <= 480);
    static_assert(sizeof(kBrandRowOffsets) / sizeof(kBrandRowOffsets[0]) == kBrandHeight + 1);
    static_assert(kBrandRowOffsets[kBrandHeight] == sizeof(kBrandSpans) / sizeof(kBrandSpans[0]));
    bool black = false;
    bool green = false;
    for (int row = 0; row < kBrandHeight; ++row) {
        int width = 0;
        for (uint16_t offset = kBrandRowOffsets[row]; offset < kBrandRowOffsets[row + 1]; ++offset) {
            const uint16_t span = kBrandSpans[offset];
            const uint8_t color = span & 7;
            assert((span >> 3) > 0 && color < 6);
            width += span >> 3;
            black |= color == 1;
            green |= color == 5;
        }
        assert(width == kBrandWidth);
    }
    assert(black && green);
}

void greenShortPressRefreshesOnce() {
    UserButtons buttons;
    assert(buttons.sample(0, Keys::green) == Action::none);
    assert(buttons.sample(10, Keys::none) == Action::none);
    assert(buttons.sample(20, Keys::green) == Action::none);
    assert(buttons.sample(55, Keys::green) == Action::none);
    assert(buttons.sample(70, Keys::none) == Action::none);
    assert(buttons.sample(105, Keys::none) == Action::refresh);
    assert(buttons.sample(145, Keys::none) == Action::none);
}

void greenWakeCanFinishBeforeBoot() {
    UserButtons buttons;
    buttons.resumeWake(100, Keys::green);
    assert(buttons.sample(100, Keys::none) == Action::none);
    assert(buttons.pending());
    assert(buttons.sample(135, Keys::none) == Action::refresh);
    assert(!buttons.pending());
}

void greenLongPressRequiresExistingMaintenance() {
    UserButtons normal;
    normal.resumeWake(100, Keys::green);
    assert(normal.sample(1600, Keys::green) == Action::home);
    assert(!normal.pending());
    assert(normal.sample(1650, Keys::none) == Action::none);
    assert(normal.sample(1685, Keys::none) == Action::none);

    UserButtons startedEarly;
    assert(startedEarly.sample(0, Keys::green) == Action::none);
    assert(startedEarly.sample(35, Keys::green, true) == Action::none);
    assert(startedEarly.sample(1500, Keys::green, true) == Action::none);

    UserButtons expired;
    assert(expired.sample(0, Keys::green, true) == Action::none);
    assert(expired.sample(35, Keys::green, true) == Action::none);
    assert(expired.sample(1500, Keys::green) == Action::none);

    UserButtons inMaintenance;
    assert(inMaintenance.sample(0, Keys::green, true) == Action::none);
    assert(inMaintenance.sample(35, Keys::green, true) == Action::none);
    assert(inMaintenance.sample(1500, Keys::green, true) == Action::ota);
    assert(inMaintenance.sample(1600, Keys::green, true) == Action::none);
    assert(inMaintenance.sample(1650, Keys::none, true) == Action::none);
    assert(inMaintenance.sample(1685, Keys::none, true) == Action::none);
}

void navigationTapsSelectAdjacentPages() {
    UserButtons buttons;
    buttons.resumeWake(100, Keys::center);
    assert(buttons.sample(120, Keys::none) == Action::none);
    assert(buttons.sample(155, Keys::none) == Action::next);
    assert(!buttons.pending());
    assert(buttons.sample(170, Keys::left) == Action::none);
    assert(buttons.sample(205, Keys::left) == Action::none);
    assert(buttons.sample(265, Keys::none) == Action::none);
    assert(buttons.sample(300, Keys::none) == Action::previous);
    assert(buttons.sample(350, Keys::left) == Action::none);
    assert(buttons.sample(385, Keys::left) == Action::none);
    assert(buttons.sample(2200, Keys::left) == Action::none);
    assert(!buttons.pending());
    assert(buttons.sample(2250, Keys::none) == Action::none);
    assert(buttons.sample(2285, Keys::none) == Action::none);
}

void centerAloneEntersMaintenanceAcrossClockWrap() {
    UserButtons buttons;
    buttons.resumeWake(UINT32_MAX - 200, Keys::center);
    assert(buttons.sample(400, Keys::center) == Action::none);
    assert(buttons.sample(1300, Keys::center) == Action::maintenance);
    assert(buttons.sample(1400, Keys::center, true) == Action::none);
    assert(buttons.sample(1500, Keys::none, true) == Action::none);
    assert(buttons.sample(1600, Keys::none, true) == Action::none);
}

void navigationChordUsesOverlapAndFiresOncePerHold() {
    UserButtons buttons;
    buttons.resumeWake(100, Keys::center);
    assert(buttons.sample(120, Keys::setup) == Action::none);
    assert(buttons.sample(155, Keys::setup) == Action::none);
    assert(buttons.sample(1600, Keys::setup) == Action::none);
    assert(buttons.sample(2119, Keys::setup) == Action::none);
    assert(buttons.pending());
    assert(buttons.sample(2120, Keys::setup) == Action::wifiSetup);
    assert(!buttons.pending());
    assert(buttons.sample(32000, Keys::setup) == Action::none);
    assert(buttons.sample(33000, Keys::center) == Action::none);
    assert(buttons.sample(33035, Keys::center) == Action::none);
    assert(buttons.sample(35000, Keys::center) == Action::none);
    assert(buttons.sample(35200, Keys::none) == Action::none);
    assert(buttons.sample(35235, Keys::none) == Action::none);
    assert(buttons.sample(36000, Keys::setup) == Action::none);
    assert(buttons.sample(36035, Keys::setup) == Action::none);
    assert(buttons.sample(38000, Keys::setup) == Action::wifiSetup);
}

void releasingPartOfChordDoesNotEnterMaintenance() {
    UserButtons buttons;
    assert(buttons.sample(10, Keys::setup) == Action::none);
    assert(buttons.sample(45, Keys::setup) == Action::none);
    assert(buttons.sample(1500, Keys::center) == Action::none);
    assert(buttons.sample(1535, Keys::center) == Action::none);
    assert(buttons.sample(3600, Keys::center) == Action::none);
    assert(!buttons.pending());
}

void overlappingGreenAndCenterDoesNotArmOta() {
    UserButtons buttons;
    const auto overlapping = Keys::green | Keys::center;
    assert(buttons.sample(0, Keys::center) == Action::none);
    assert(buttons.sample(35, Keys::center) == Action::none);
    assert(buttons.sample(1500, overlapping) == Action::none);
    assert(buttons.sample(1535, overlapping) == Action::none);
    assert(buttons.sample(1600, Keys::green, true) == Action::none);
    assert(buttons.sample(1635, Keys::green, true) == Action::none);
    assert(buttons.sample(3200, Keys::green, true) == Action::none);
    assert(buttons.sample(3250, Keys::none, true) == Action::none);
    assert(buttons.sample(3285, Keys::none, true) == Action::none);
}
}  // namespace

int main() {
    generatedBrandFitsTheSixColorPanel();
    assert(shouldScheduleBootBrand(true, true, false, false));
    assert(!shouldScheduleBootBrand(false, true, false, false));
    assert(!shouldScheduleBootBrand(true, false, false, false));
    assert(!shouldScheduleBootBrand(true, true, true, false));
    assert(!shouldScheduleBootBrand(true, true, false, true));

    const auto normal = estimateBattery(3780);
    assert(normal.percent == 50 && !normal.critical);
    assert(estimateBattery(3650).percent == 20);
    assert(estimateBattery(3500).percent == 10);
    assert(estimateBattery(3000).critical);
    assert(estimateBattery(0).percent == -1 && !estimateBattery(0).critical);
    const BatteryPoint adjusted[] = {{3400, 0}, {3800, 40}, {4200, 100}};
    assert(estimateBattery(4000, adjusted, 3600).percent == 70);
    assert(estimateBattery(3500, adjusted, 3600).critical);

    assert(nextWakeMinutes(60, 0, normal) == 60);
    assert(nextWakeMinutes(1, 0, normal) == 60);
    assert(nextWakeMinutes(180, 0, normal) == 180);
    assert(nextWakeMinutes(60, 1, normal) == 15);
    assert(nextWakeMinutes(60, 2, normal) == 30);
    assert(nextWakeMinutes(60, 3, normal) == 60);
    assert(nextWakeMinutes(60, 5, normal) == 120);
    assert(nextWakeMinutes(60, 1, estimateBattery(3500)) == 120);
    assert(nextWakeMinutes(180, 0, estimateBattery(3500)) == 180);
    assert(nextWakeMinutes(60, 0, estimateBattery(3000)) == 360);
    assert(nextWakeMinutes(60, 1, normal, 225) == 225);
    assert(recordCheck(4, false) == 4 && recordCheck(4, true) == 0);
    assert(recordCheck(0, false) == 1);
    assert(quietMinutesRemaining(-1, 1380, 360) == 0);
    assert(quietMinutesRemaining(1, 0, 0) == 0);
    assert(quietMinutesRemaining(1300, 1380, 360) == 0);
    assert(quietMinutesRemaining(1380, 1380, 360) == 420);
    assert(quietMinutesRemaining(0, 1380, 360) == 360);
    assert(quietMinutesRemaining(360, 1380, 360) == 0);
    assert(quietMinutesRemaining(120, 60, 180) == 60);
    assert(remainingTimerSleep(1000000, 90000000) == 89000000);
    assert(remainingTimerSleep(90000001, 90000000) == 0);
    assert(remainingTimerSleep(0, 90000000) == -1);
    assert(remainingTimerSleep(1000000, 0) == -1);
    assert(remainingTimerSleep(1000000, 90000000000LL) == -1);

    greenShortPressRefreshesOnce();
    greenWakeCanFinishBeforeBoot();
    greenLongPressRequiresExistingMaintenance();
    navigationTapsSelectAdjacentPages();
    centerAloneEntersMaintenanceAcrossClockWrap();
    navigationChordUsesOverlapAndFiresOncePerHold();
    releasingPartOfChordDoesNotEnterMaintenance();
    overlappingGreenAndCenterDoesNotArmOta();
}
