#pragma once

#include <algorithm>
#include <cstdio>

#include "frame.h"
#include "power_policy.h"

namespace vistink {

// Values are persisted. Keep existing IDs stable.
enum class PageId : uint8_t { home, nikkei, sp500, nasdaq, sox, vix, usdjpy, weather, none = 0xff };
constexpr const char* kPageNames[] = {"home", "nikkei", "sp500", "nasdaq", "sox", "vix", "usdjpy", "weather"};
constexpr size_t kPageCount = sizeof(kPageNames) / sizeof(*kPageNames);
constexpr size_t kLegacyPageCount = static_cast<size_t>(PageId::weather);
constexpr uint8_t kLastWeatherPart = 255;
constexpr uint8_t kMaxWeatherParts = kLastWeatherPart - 1;
using PageOrder = std::array<PageId, kPageCount>;
using SelectionId = std::array<char, 37>;
// Learn weather availability on the first page-aware response.
constexpr PageOrder kDefaultPageOrder = {{
    PageId::home, PageId::nikkei, PageId::sp500, PageId::nasdaq, PageId::sox, PageId::vix, PageId::usdjpy, PageId::none,
}};

inline bool validPage(PageId id) {
    return static_cast<uint8_t>(id) < kPageCount;
}

inline const char* pageName(PageId id) {
    return kPageNames[static_cast<uint8_t>(id)];
}

inline PageId parsePageId(const char* text, size_t length) {
    for (size_t i = 0; i < kPageCount; ++i) {
        if (std::strlen(kPageNames[i]) == length && std::memcmp(kPageNames[i], text, length) == 0) {
            return static_cast<PageId>(i);
        }
    }
    return PageId::none;
}

inline size_t pageOrderSize(const PageOrder& order) {
    return order.back() == PageId::none ? kLegacyPageCount : kPageCount;
}

inline bool validPageOrder(const PageOrder& order) {
    const size_t count = pageOrderSize(order);
    unsigned seen = 0;
    for (size_t i = 0; i < count; ++i) {
        const auto id = order[i];
        if (static_cast<size_t>(id) >= count) return false;
        if (id == PageId::weather && (i == 0 || order[i - 1] != PageId::home)) return false;
        const unsigned bit = 1U << static_cast<uint8_t>(id);
        if (seen & bit) return false;
        seen |= bit;
    }
    return true;
}

inline bool parsePageOrder(const char* text, PageOrder& order) {
    PageOrder parsed;
    parsed.fill(PageId::none);
    for (auto& id : parsed) {
        const char* end = std::strchr(text, ',');
        id = parsePageId(text, end ? end - text : std::strlen(text));
        if (!validPage(id)) return false;
        if (!end) {
            if (!validPageOrder(parsed)) return false;
            order = parsed;
            return true;
        }
        text = end + 1;
    }
    return false;
}

inline bool validSelection(const SelectionId& selection) {
    if (selection.back() != '\0') return false;
    for (size_t i = 0; i + 1 < selection.size(); ++i) {
        const char ch = selection[i];
        if (i == 8 || i == 13 || i == 18 || i == 23) {
            if (ch != '-') return false;
        } else if (!((ch >= '0' && ch <= '9') || (ch >= 'a' && ch <= 'f'))) {
            return false;
        }
    }
    return true;
}

struct PagePosition {
    PageId id;
    uint8_t part;

    constexpr PagePosition(PageId id = PageId::none, uint8_t part = 0) : id(id), part(part) {}

    constexpr bool operator==(PagePosition other) const { return id == other.id && part == other.part; }
    constexpr bool operator!=(PagePosition other) const { return !(*this == other); }

    bool valid() const { return validPage(id) && (id == PageId::weather) == (part != 0); }
};

struct FramePageRequest {
    PagePosition selected = PageId::home;
    PagePosition acknowledged;
    SelectionId applied{};
    bool scheduled = false;
};

constexpr size_t kFrameRequestSuffixSize = 120;

inline bool frameRequestSuffix(const FramePageRequest& request, char (&suffix)[kFrameRequestSuffixSize]) {
    if (!request.selected.valid() || (request.applied[0] && !validSelection(request.applied))) return false;
    const bool acknowledged = request.acknowledged == request.selected;
    const int length = std::snprintf(suffix, sizeof(suffix), "frame?page=%s%s%s%s%s%s&weather=1",
        pageName(request.selected.id), acknowledged ? "&displayed=" : "",
        acknowledged ? pageName(request.acknowledged.id) : "", request.scheduled ? "&schedule=1" : "",
        request.applied[0] ? "&applied=" : "", request.applied.data());
    if (length <= 0 || static_cast<size_t>(length) >= sizeof(suffix)) return false;
    if (request.selected.id != PageId::weather) return true;

    const size_t remaining = sizeof(suffix) - length;
    const int written = request.selected.part == kLastWeatherPart
        ? std::snprintf(suffix + length, remaining, "&part=last")
        : std::snprintf(suffix + length, remaining, "&part=%u", static_cast<unsigned>(request.selected.part));
    return written > 0 && static_cast<size_t>(written) < remaining;
}

struct FramePageResponse {
    PageId id = PageId::none;
    PageOrder order{};
    SelectionId selection{};
    bool legacy = false;
    uint8_t part = 0;
    uint8_t partCount = 0;

    PagePosition position() const { return {id, part}; }
};

struct LegacyPageState {
    uint8_t version = 1;
    PageId selected = PageId::home;
    PageId displayed = PageId::none;
    std::array<PageId, kLegacyPageCount> order{};
    SelectionId applied{};
    FrameDigest digest{};
};
static_assert(sizeof(LegacyPageState) == 79, "NVS v1 layout must remain readable");

struct PageState {
    uint8_t version = 2;
    PagePosition selected = PageId::home;
    PagePosition displayed;
    PageOrder order = kDefaultPageOrder;
    SelectionId applied{};
    FrameDigest digest{};
    uint8_t weatherPartCount = 1;

    bool valid() const {
        return version == 2 && validPageOrder(order) && selected.valid() &&
               std::find(order.begin(), order.end(), selected.id) != order.end() &&
               (displayed == PageId::none || (displayed.valid() && displayed.part <= weatherPartCount)) &&
               weatherPartCount > 0 && weatherPartCount <= kMaxWeatherParts &&
               (!applied[0] || validSelection(applied));
    }

    const FrameDigest* acknowledged(PagePosition target) const {
        return target.valid() && displayed == target ? &digest : nullptr;
    }

    void restoreDisplay(bool pending, const FrameDigest* legacyHome) {
        if (pending) {
            displayed = PageId::none;
        } else if (legacyHome) {
            displayed = PageId::home;
            digest = *legacyHome;
        }
    }

    void accept(const FramePageResponse& response) {
        selected = response.position();
        if (!response.legacy) {
            order = response.order;
            if (pageOrderSize(order) == kLegacyPageCount) weatherPartCount = 1;
        }
        if (response.id == PageId::weather) weatherPartCount = response.partCount;
        if (response.selection[0]) applied = response.selection;
    }
};
static_assert(sizeof(PageState) == 83, "NVS v2 layout must stay stable");

inline bool migratePageState(const LegacyPageState& legacy, PageState& state) {
    if (legacy.version != 1 || static_cast<size_t>(legacy.selected) >= kLegacyPageCount ||
        (legacy.displayed != PageId::none && static_cast<size_t>(legacy.displayed) >= kLegacyPageCount)) return false;
    PageState migrated;
    migrated.selected = legacy.selected;
    migrated.displayed = legacy.displayed;
    std::copy(legacy.order.begin(), legacy.order.end(), migrated.order.begin());
    migrated.applied = legacy.applied;
    migrated.digest = legacy.digest;
    if (!migrated.valid()) return false;
    state = migrated;
    return true;
}

class PageInput {
public:
    bool select(ButtonAction action, const PageState& state, uint32_t now) {
        return select(action, state.selected, state.order, now, state.weatherPartCount);
    }

    bool select(ButtonAction action, PagePosition base, const PageOrder& order, uint32_t now, uint8_t weatherPartCount = 1) {
        const auto start = target_ == PageId::none ? base : target_;
        switch (action) {
            case ButtonAction::refresh: target_ = start; break;
            case ButtonAction::home: target_ = PageId::home; break;
            case ButtonAction::previous:
            case ButtonAction::next: {
                const bool forward = action == ButtonAction::next;
                if (start.id == PageId::weather) {
                    const uint8_t part = std::min(start.part, weatherPartCount);
                    if (forward && part < weatherPartCount) {
                        target_ = {PageId::weather, static_cast<uint8_t>(part + 1)};
                        break;
                    }
                    if (!forward && part > 1) {
                        target_ = {PageId::weather, static_cast<uint8_t>(part - 1)};
                        break;
                    }
                }
                const size_t count = pageOrderSize(order);
                const auto index = std::find(order.begin(), order.end(), start.id) - order.begin();
                const size_t step = forward ? 1 : count - 1;
                const auto next = order[(index + step) % count];
                target_ = next;
                if (next == PageId::weather) target_.part = forward ? 1 : kLastWeatherPart;
                break;
            }
            default: return false;
        }
        lastInput_ = now;
        return true;
    }

    PagePosition target() const { return target_; }
    bool ready(uint32_t now) const { return target_ != PageId::none && now - lastInput_ >= 500; }
    void clear() { target_ = PageId::none; }

private:
    PagePosition target_;
    uint32_t lastInput_ = 0;
};

}  // namespace vistink
