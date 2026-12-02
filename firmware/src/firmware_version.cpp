#include "firmware_version.h"
#include "ota_manifest.h"

extern "C" __attribute__((section(".rodata_custom_desc"), used, aligned(4)))
const vistink::FirmwareIdentity vistink_firmware_identity = {
    "VSTKOTA", "vistink", "e1002", VISTINK_FW_VERSION, VISTINK_OTA_CHANNEL,
#if __has_include("wifi.local.h") || __has_include("frame.local.h")
    "seeded",
#else
    "nvs",
#endif
};
