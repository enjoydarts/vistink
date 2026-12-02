#include "setup_request.h"

#include <cassert>
#include <string>

using namespace vistink;

int main() {
    const std::string body = R"JSON({
        "origin":"https://setup.example.invalid",
        "deviceId":"e1002-test",
        "token":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
        "ca":"-----BEGIN CERTIFICATE-----\nfixture\n-----END CERTIFICATE-----\n",
        "updateMinutes":15,
        "quietStart":1380,
        "quietEnd":360,
        "wifi":[{"ssid":"合成","password":"fixture-passphrase"},{"ssid":"backup","password":"backup-password"}]
    })JSON";
    DeviceSettings settings{};
    assert(parseSetupRequest(body.data(), body.size(), settings));
    assert(settings.wifiCount == 2 && settings.updateMinutes == 15 && settings.quietEnd == 360);
    assert(std::strcmp(settings.wifi[1].ssid, "backup") == 0);

    const auto change = [&](const std::string& from, const std::string& to) {
        auto modified = body;
        modified.replace(modified.find(from), from.size(), to);
        return parseSetupRequest(modified.data(), modified.size(), settings);
    };
    assert(!change("backup", R"(bad\u0000ssid)"));
    assert(!change("fixture-passphrase", "short"));
    assert(!change("1380", "1800"));
    assert(!change("360", "-1"));
    assert(!change("15,", "\"15\","));
    assert(!change("https://", "http://"));
    assert(!parseSetupRequest(body.data(), body.size() - 1, settings));
    assert(!parseSetupRequest(body.data(), kMaxSetupBody + 1, settings));

    assert(isSetupOrigin("192.168.4.1", "http://192.168.4.1"));
    assert(isSetupOrigin("192.168.4.1:80", "http://192.168.4.1"));
    assert(!isSetupOrigin("example.invalid", "http://192.168.4.1"));
    assert(!isSetupOrigin("192.168.4.1", "https://example.invalid"));
    assert(!isSetupOrigin("192.168.4.1", ""));
}
