#pragma once

namespace vistink {

constexpr char kSetupHost[] = "192.168.4.1";
constexpr char kSetupOrigin[] = "http://192.168.4.1";

enum class SetupResult { unavailable, closed, saved };
using PresentSetup = bool (*)(const char* ssid, const char* password);
using CancelSetup = bool (*)();

SetupResult runSetupPortal(PresentSetup present, CancelSetup cancelled);

}  // namespace vistink
