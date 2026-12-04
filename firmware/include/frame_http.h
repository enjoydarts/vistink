#pragma once

#include <algorithm>

#include "frame_pages.h"

namespace vistink {

inline bool httpUnsigned(const char* text, size_t maximum, size_t& value) {
    if (!*text) return false;
    value = 0;
    for (; *text; ++text) {
        if (*text < '0' || *text > '9') return false;
        const size_t digit = *text - '0';
        if (value > maximum / 10 || (value == maximum / 10 && digit > maximum % 10)) return false;
        value = value * 10 + digit;
    }
    return true;
}

struct HttpsOrigin {
    char host[254]{};
    uint16_t port = 443;
};

inline bool parseHttpsOrigin(const char* url, HttpsOrigin& origin) {
    constexpr char scheme[] = "https://";
    if (!url || std::strncmp(url, scheme, sizeof(scheme) - 1) != 0) return false;
    const char* host = url + sizeof(scheme) - 1;
    size_t size = 0;
    size_t label = 0;
    char previous = '.';
    for (; host[size] && host[size] != ':'; ++size) {
        const char ch = host[size];
        const bool alnum = (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') ||
                           (ch >= '0' && ch <= '9');
        if (ch == '.') {
            if (!label || previous == '-') return false;
            label = 0;
        } else {
            if (!(alnum || (ch == '-' && label)) || ++label > 63) return false;
        }
        if (size + 1 >= sizeof(origin.host)) return false;
        previous = ch;
    }
    if (!label || previous == '-') return false;
    size_t port = 443;
    if (host[size] == ':' && (!httpUnsigned(host + size + 1, 65535, port) || port == 0)) return false;
    std::memcpy(origin.host, host, size);
    origin.host[size] = '\0';
    origin.port = static_cast<uint16_t>(port);
    return true;
}

enum class HttpFrameStatus { error, unchanged, body, unsupportedPage };

struct HttpFrameResponse {
    HttpFrameStatus status = HttpFrameStatus::error;
    FrameDigest advertised{};
    FramePageResponse page{};
};

// Read returns up to the requested byte count, or zero on disconnect or deadline.
template <typename Read>
class FrameHttpReader {
public:
    explicit FrameHttpReader(Read read) : read_(read) {}

    HttpFrameResponse readHeaders(const FramePageRequest& request) {
        const auto response = readResponse(kFrameLength);
        HttpFrameResponse interpreted{};
        if (response.code == 422 && request.selected.id == PageId::weather) {
            interpreted.status = HttpFrameStatus::unsupportedPage;
            return interpreted;
        }
        auto page = response.page;
        if ((page.id == PageId::weather) != (page.partCount != 0)) return {};
        if (page.id == PageId::none) {
            if (request.selected != PageId::home || response.hasOrder || page.selection[0]) return {};
            page.id = PageId::home;
            page.legacy = true;
        } else if (!response.hasOrder ||
                   (page.id != request.selected.id && !page.selection[0] &&
                    !(request.scheduled && page.id == PageId::home)) ||
                   (page.selection[0] && page.selection == request.applied)) {
            return {};
        }
        if (page.id == PageId::weather) {
            const uint8_t expected = page.selection[0] ? 1 : std::min(request.selected.part, page.partCount);
            if (pageOrderSize(page.order) != kPageCount || page.part != expected) return {};
        }
        if (response.code == 204 && request.acknowledged == request.selected &&
            request.acknowledged.id == page.id && response.length == 0) {
            interpreted.status = HttpFrameStatus::unchanged;
        }
        if (response.code == 200 && response.length == kFrameLength && response.format && response.digest &&
            std::strcmp(response.media, "application/octet-stream") == 0) {
            interpreted.status = HttpFrameStatus::body;
            interpreted.advertised = response.sha256;
        }
        if (interpreted.status != HttpFrameStatus::error) interpreted.page = page;
        return interpreted;
    }

    bool readObjectHeaders(const char* media, size_t maximum, size_t& length) {
        const auto response = readResponse(maximum);
        if (response.code != 200 || !response.length || std::strcmp(response.media, media) != 0) return false;
        length = response.length;
        return true;
    }

    bool readBody(uint8_t* output, size_t size) {
        const size_t buffered = std::min(size, end_ - cursor_);
        std::memcpy(output, buffer_ + cursor_, buffered);
        cursor_ += buffered;
        size_t offset = buffered;
        while (offset < size) {
            const size_t count = read_(output + offset, size - offset);
            if (!count) return false;
            offset += count;
        }
        return true;
    }

private:
    struct Response {
        int code = 0;
        size_t length = 0;
        char media[64]{};
        bool format = false;
        bool digest = false;
        FrameDigest sha256{};
        bool hasOrder = false;
        FramePageResponse page{};
    };

    Response readResponse(size_t maximum) {
        char line[1024];
        if (!readLine(line) || std::strlen(line) < 12 ||
            (std::strncmp(line, "HTTP/1.0 ", 9) != 0 && std::strncmp(line, "HTTP/1.1 ", 9) != 0) ||
            (line[12] && line[12] != ' ')) return {};
        Response response{};
        if (std::strncmp(line + 9, "200", 3) == 0) response.code = 200;
        else if (std::strncmp(line + 9, "204", 3) == 0) response.code = 204;
        else if (std::strncmp(line + 9, "422", 3) == 0) {
            response.code = 422;
            return response;
        } else return {};

        enum Fields : uint16_t {
            length = 1, media = 2, format = 4, hash = 8, coding = 16, page = 32, order = 64,
            selection = 128, weatherParts = 256,
        };
        uint16_t seen = 0;
        while (readLine(line)) {
            if (!*line) return response;

            char* end = std::strchr(line, ':');
            if (!end || end == line) return {};
            for (char* cursor = line; cursor < end; ++cursor) {
                const unsigned char ch = *cursor;
                if (ch >= 'A' && ch <= 'Z') *cursor = ch + ('a' - 'A');
                else if (!((ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9') ||
                           std::strchr("!#$%&'*+-.^_`|~", ch))) return {};
            }
            *end++ = '\0';
            while (*end == ' ' || *end == '\t') ++end;
            char* tail = end + std::strlen(end);
            while (tail > end && (tail[-1] == ' ' || tail[-1] == '\t')) *--tail = '\0';

            uint16_t field = 0;
            bool valid = true;
            if (std::strcmp(line, "content-length") == 0) {
                field = length;
                valid = httpUnsigned(end, maximum, response.length);
            } else if (std::strcmp(line, "content-type") == 0) {
                field = media;
                valid = std::strlen(end) < sizeof(response.media);
                if (valid) std::strcpy(response.media, end);
            } else if (std::strcmp(line, "x-frame-format") == 0) {
                field = format;
                response.format = valid = std::strcmp(end, kFrameFormat) == 0;
            } else if (std::strcmp(line, "x-frame-sha256") == 0) {
                field = hash;
                response.digest = valid = parseFrameSha256(end, response.sha256);
            } else if (std::strcmp(line, "content-encoding") == 0) {
                field = coding;
                valid = std::strcmp(end, "identity") == 0;
            } else if (std::strcmp(line, "x-frame-page") == 0) {
                field = page;
                response.page.id = parsePageId(end, std::strlen(end));
                valid = validPage(response.page.id);
            } else if (std::strcmp(line, "x-vistink-page-order") == 0) {
                field = order;
                response.hasOrder = valid = parsePageOrder(end, response.page.order);
            } else if (std::strcmp(line, "x-vistink-page-selection") == 0) {
                field = selection;
                valid = std::strlen(end) + 1 == response.page.selection.size();
                if (valid) {
                    std::strcpy(response.page.selection.data(), end);
                    valid = validSelection(response.page.selection);
                }
            } else if (std::strcmp(line, "x-vistink-weather-parts") == 0) {
                field = weatherParts;
                char* slash = std::strchr(end, '/');
                if (!slash) return {};
                *slash = '\0';
                size_t part = 0;
                size_t total = 0;
                valid = httpUnsigned(end, kMaxWeatherParts, part) &&
                        httpUnsigned(slash + 1, kMaxWeatherParts, total) && part > 0 && part <= total;
                response.page.part = static_cast<uint8_t>(part);
                response.page.partCount = static_cast<uint8_t>(total);
            } else if (std::strcmp(line, "transfer-encoding") == 0) {
                return {};
            }
            if (!valid || (seen & field)) return {};
            seen |= field;
        }
        return {};
    }

    bool readByte(uint8_t& byte) {
        if (!headRemaining_) return false;
        if (cursor_ == end_) {
            end_ = read_(buffer_, std::min(sizeof(buffer_), headRemaining_));
            cursor_ = 0;
            if (!end_) return false;
        }
        byte = buffer_[cursor_++];
        --headRemaining_;
        return true;
    }

    bool readLine(char (&line)[1024]) {
        size_t pos = 0;
        uint8_t byte = 0;
        while (readByte(byte)) {
            if (byte == '\r') {
                line[pos] = '\0';
                return readByte(byte) && byte == '\n';
            }
            if ((byte < ' ' && byte != '\t') || byte == 0x7f || pos + 1 == sizeof(line)) return false;
            line[pos++] = static_cast<char>(byte);
        }
        return false;
    }

    Read read_;
    uint8_t buffer_[512];
    size_t cursor_ = 0;
    size_t end_ = 0;
    size_t headRemaining_ = 4096;
};

}  // namespace vistink
