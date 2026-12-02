#include "power_policy.h"

#include <cassert>
#include <cstdint>

using namespace vistink;

int main() {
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

    using Action = ButtonAction;
    UpdateButton awake;
    assert(awake.sample(0, true) == Action::none);
    assert(awake.sample(10, false) == Action::none);
    assert(awake.sample(20, true) == Action::none);
    assert(awake.sample(55, true) == Action::none);
    assert(awake.sample(70, false) == Action::none);
    assert(awake.sample(105, false) == Action::refresh);
    assert(awake.sample(145, false) == Action::none);

    UpdateButton wokeEarly;
    wokeEarly.resumeWake(100);
    assert(wokeEarly.sample(100, false) == Action::none);
    assert(wokeEarly.sample(135, false) == Action::refresh);

    UpdateButton held;
    held.resumeWake(UINT32_MAX - 200);
    assert(held.sample(400, true) == Action::none);
    assert(held.sample(1300, true) == Action::maintenance);
    assert(held.sample(1400, true) == Action::none);
    assert(held.sample(1500, false) == Action::none);
    assert(held.sample(1600, false) == Action::none);
}
