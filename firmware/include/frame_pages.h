#pragma once

#include <algorithm>
#include <cstdio>

#include "frame.h"
#include "power_policy.h"

namespace vistink {

// Values are persisted. Keep existing IDs stable.
enum class PageId : uint8_t { home, nikkei, sp500, nasdaq, sox, vix, usdjpy, none = 0xff };
constexpr const char* kPageNames[] = {"home", "nikkei", "sp500", "nasdaq", "sox", "vix", "usdjpy"};
constexpr size_t kPageCount = sizeof(kPageNames) / sizeof(*kPageNames);
using PageOrder = std::array<PageId, kPageCount>;
using SelectionId = std::array<char, 37>;
constexpr PageOrder kDefaultPageOrder = {{
    PageId::home, PageId::nikkei, PageId::sp500, PageId::nasdaq, PageId::sox, PageId::vix, PageId::usdjpy,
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

inline bool validPageOrder(const PageOrder& order) {
    unsigned seen = 0;
    for (const auto id : order) {
        if (!validPage(id)) return false;
        const unsigned bit = 1U << static_cast<uint8_t>(id);
        if (seen & bit) return false;
        seen |= bit;
    }
    return true;
}

inline bool parsePageOrder(const char* text, PageOrder& order) {
    PageOrder parsed{};
    for (size_t i = 0; i < parsed.size(); ++i) {
        const char* end = std::strchr(text, ',');
        if ((end != nullptr) != (i + 1 < parsed.size())) return false;
        parsed[i] = parsePageId(text, end ? end - text : std::strlen(text));
        if (end) text = end + 1;
    }
    if (!validPageOrder(parsed)) return false;
    order = parsed;
    return true;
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

struct FramePageRequest {
    PageId selected = PageId::home;
    PageId acknowledged = PageId::none;
    SelectionId applied{};
    bool scheduled = false;
};

inline bool frameRequestSuffix(const FramePageRequest& request, char (&suffix)[100]) {
    if (!validPage(request.selected) || (request.applied[0] && !validSelection(request.applied))) return false;
    const bool acknowledged = request.acknowledged == request.selected;
    const int length = std::snprintf(suffix, sizeof(suffix), "frame?page=%s%s%s%s%s%s",
        pageName(request.selected), acknowledged ? "&displayed=" : "",
        acknowledged ? pageName(request.acknowledged) : "", request.scheduled ? "&schedule=1" : "",
        request.applied[0] ? "&applied=" : "", request.applied.data());
    return length > 0 && static_cast<size_t>(length) < sizeof(suffix);
}

struct FramePageResponse {
    PageId id = PageId::none;
    PageOrder order{};
    SelectionId selection{};
    bool legacy = false;
};

struct PageState {
    uint8_t version = 1;
    PageId selected = PageId::home;
    PageId displayed = PageId::none;
    PageOrder order = kDefaultPageOrder;
    SelectionId applied{};
    FrameDigest digest{};

    bool valid() const {
        return version == 1 && validPage(selected) &&
               (displayed == PageId::none || validPage(displayed)) && validPageOrder(order) &&
               (!applied[0] || validSelection(applied));
    }

    const FrameDigest* acknowledged(PageId target) const {
        return validPage(target) && displayed == target ? &digest : nullptr;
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
        selected = response.id;
        if (!response.legacy) order = response.order;
        if (response.selection[0]) applied = response.selection;
    }
};
static_assert(sizeof(PageState) == 79, "Persistent page layout must stay compact and stable");

class PageInput {
public:
    bool select(ButtonAction action, PageId base, const PageOrder& order, uint32_t now) {
        const auto start = target_ == PageId::none ? base : target_;
        switch (action) {
            case ButtonAction::refresh: target_ = start; break;
            case ButtonAction::home: target_ = PageId::home; break;
            case ButtonAction::previous:
            case ButtonAction::next: {
                const auto index = std::find(order.begin(), order.end(), start) - order.begin();
                const size_t step = action == ButtonAction::next ? 1 : order.size() - 1;
                target_ = order[(index + step) % order.size()];
                break;
            }
            default: return false;
        }
        lastInput_ = now;
        return true;
    }

    PageId target() const { return target_; }
    bool ready(uint32_t now) const { return target_ != PageId::none && now - lastInput_ >= 500; }
    void clear() { target_ = PageId::none; }

private:
    PageId target_ = PageId::none;
    uint32_t lastInput_ = 0;
};

}  // namespace vistink
