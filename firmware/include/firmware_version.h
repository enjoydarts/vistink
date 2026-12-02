#pragma once

#if __has_include("ota.local.h")
#include "ota.local.h"
#endif

#ifndef VISTINK_FW_VERSION
#define VISTINK_FW_VERSION "0.1.0"
#endif

#ifndef VISTINK_OTA_CHANNEL
#define VISTINK_OTA_CHANNEL "production"
#endif

#ifndef VISTINK_OTA_PUBLIC_KEY
#define VISTINK_OTA_PUBLIC_KEY ""
#endif
