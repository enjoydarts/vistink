#include "setup_request.h"

#include <cassert>
#include <string>

using namespace vistink;

int main() {
    char passphrase[9]{};
    const uint32_t samples[] = {UINT32_MAX, 23};
    size_t attempt = 0;
    makeSetupPassphrase(passphrase, [&] { return samples[attempt++]; });
    assert(attempt == 2 && std::strcmp(passphrase, "00000023") == 0);
    makeSetupPassphrase(passphrase, [] { return 99999999U; });
    assert(std::strcmp(passphrase, "99999999") == 0);

    JsonDocument detected;
    const auto choices = detected.to<JsonArray>();
    std::string scanned = "合成 <fixture>\"";
    assert(appendSetupNetwork(choices, scanned.c_str(), scanned.size()));
    assert(!appendSetupNetwork(choices, scanned.c_str(), scanned.size()));
    scanned.clear();
    assert(!appendSetupNetwork(choices, "", 0));
    assert(!appendSetupNetwork(choices, "bad\xFF", 4));
    assert(!appendSetupNetwork(choices, "line\nbreak", 10));
    assert(appendSetupNetwork(choices, "0123456789abcdefghijklmnopqrstuv", 32));
    assert(!appendSetupNetwork(choices, "0123456789abcdefghijklmnopqrstuvw", 33));
    std::string json;
    serializeJson(detected, json);
    assert(json == R"JSON(["合成 <fixture>\"","0123456789abcdefghijklmnopqrstuv"])JSON");

    const std::string registration = R"JSON({
        "origin":"https://setup.example.invalid",
        "deviceId":"e1002-test",
        "token":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
        "ca":"-----BEGIN CERTIFICATE-----\nfixture\n-----END CERTIFICATE-----\n",
        "updateMinutes":15,
        "quietStart":1380,
        "quietEnd":360
    })JSON";
    const std::string body = R"JSON({
        "wifi":[{"ssid":"合成","password":"fixture-passphrase"},{"ssid":"backup","password":"backup-password"}]
    })JSON";
    DeviceSettings settings{};
    assert(!parseSetupRequest(body.data(), body.size(), settings));
    assert(parseProvisionRequest(registration.data(), registration.size(), settings));
    assert(validDeviceSettings(settings) && settings.wifiCount == 0);
    assert(parseSetupRequest(body.data(), body.size(), settings));
    assert(settings.wifiCount == 2 && settings.updateMinutes == 15 && settings.quietEnd == 360);
    assert(std::strcmp(settings.wifi[1].ssid, "backup") == 0);
    assert(std::strcmp(settings.origin, "https://setup.example.invalid") == 0);
    assert(std::strcmp(settings.deviceId, "e1002-test") == 0 && std::strlen(settings.token) == 43);
    assert(!parseSetupRequest(registration.data(), registration.size(), settings));
    const std::string injected = R"({"origin":"https://elsewhere.invalid","wifi":[{"ssid":"guest","password":"fixture-passphrase"}]})";
    assert(!parseSetupRequest(injected.data(), injected.size(), settings));

    const auto change = [&](const std::string& from, const std::string& to) {
        const bool provisioning = registration.find(from) != std::string::npos;
        auto modified = provisioning ? registration : body;
        auto scratch = settings;
        modified.replace(modified.find(from), from.size(), to);
        return provisioning ? parseProvisionRequest(modified.data(), modified.size(), scratch)
                            : parseSetupRequest(modified.data(), modified.size(), scratch);
    };
    assert(!change("backup", R"(bad\u0000ssid)"));
    assert(!change("fixture-passphrase", "short"));
    assert(!change("1380", "1800"));
    assert(!change("360", "-1"));
    assert(!change("15,", "\"15\","));
    assert(!change("https://", "http://"));
    assert(!parseSetupRequest(body.data(), body.size() - 1, settings));
    assert(!parseSetupRequest(body.data(), kMaxSetupBody + 1, settings));
    assert(parseProvisionRequest(registration.data(), registration.size(), settings));
    assert(settings.wifiCount == 2 && std::strcmp(settings.wifi[1].ssid, "backup") == 0);

    assert(isSetupOrigin("192.168.4.1", "http://192.168.4.1"));
    assert(isSetupOrigin("192.168.4.1:80", "http://192.168.4.1"));
    assert(!isSetupOrigin("example.invalid", "http://192.168.4.1"));
    assert(!isSetupOrigin("192.168.4.1", "https://example.invalid"));
    assert(!isSetupOrigin("192.168.4.1", ""));

    assert(isSetupOrigin("vistink.local", "http://vistink.local"));
    assert(isSetupOrigin("vistink.local:80", "http://vistink.local"));
    assert(isSetupOrigin("vistink-2.local", "http://vistink-2.local"));
    assert(isSetupOrigin("vistink-12.local:80", "http://vistink-12.local"));
    assert(!isSetupOrigin("vistink.local", "http://192.168.4.1"));
    assert(!isSetupOrigin("192.168.4.1", "http://vistink.local"));
    assert(!isSetupOrigin("vistink-2.local", "http://vistink.local"));
    assert(!isSetupOrigin("vistink.local", "http://vistink.local/"));
    assert(!isSetupOrigin("vistink.local:81", "http://vistink.local"));
    assert(!isSetupOrigin("vistink.local.example", "http://vistink.local.example"));
    assert(!isSetupOrigin("vistink-1.local", "http://vistink-1.local"));
    assert(!isSetupOrigin("vistink-02.local", "http://vistink-02.local"));
    assert(!isSetupOrigin("vistink-extra.local", "http://vistink-extra.local"));
}
