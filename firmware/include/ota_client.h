#pragma once

#include "device_https.h"

namespace vistink {

using OtaPower = bool (*)(bool freshSample);
bool performOta(const FrameEndpoint& endpoint, OtaPower power, bool (*showPrompt)());
bool confirmRunningOta(bool healthy);

}  // namespace vistink
