#include "operation_timeouts.h"

using namespace vistink;

#ifdef VISTINK_TEST_CUSTOM_TIMEOUTS
static_assert(kWifiTimeoutMs == 18000);
static_assert(kSntpTimeoutMs == 9000);
static_assert(kTcpTimeoutMs == 6000);
static_assert(kTlsHandshakeTimeoutSeconds == 9);
static_assert(kHttpIdleTimeoutMs == 21000);
static_assert(kFrameTimeoutMs == 26000);
static_assert(kOtaManifestTimeoutMs == 27000);
static_assert(kOtaImageTimeoutMs == 130000);
static_assert(kPanelBusyTimeoutUs == 95000000);
static_assert(kPanelWatchdogTimeoutUs == 125000000);
#else
static_assert(kWifiTimeoutMs == 20000);
static_assert(kSntpTimeoutMs == 10000);
static_assert(kTcpTimeoutMs == 5000);
static_assert(kTlsHandshakeTimeoutSeconds == 8);
static_assert(kHttpIdleTimeoutMs == 20000);
static_assert(kFrameTimeoutMs == 25000);
static_assert(kOtaManifestTimeoutMs == 25000);
static_assert(kOtaImageTimeoutMs == 120000);
static_assert(kPanelBusyTimeoutUs == 90000000);
static_assert(kPanelWatchdogTimeoutUs == 120000000);
#endif

int main() {}
