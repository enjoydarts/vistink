#include "frame_http.h"

#include <algorithm>
#include <cassert>
#include <string>

using namespace vistink;

namespace {
const std::string digest(64, '0');
const std::string fields = "cOnTeNt-LeNgTh: 192016\r\n"
                           "Content-Type:\tapplication/octet-stream \r\n"
                           "X-Frame-Format: epd6-v1\r\n"
                           "X-Frame-SHA256:" + digest + "\r\n";

struct Source {
    std::string bytes;
    size_t offset = 0;
    size_t fragment = 128;
    size_t limit;

    size_t operator()(uint8_t* output, size_t capacity) {
        const size_t count = std::min({capacity, bytes.size() - offset, fragment, limit - offset});
        std::memcpy(output, bytes.data() + offset, count);
        offset += count;
        return count;
    }
};

HttpFrameResponse parse(const std::string& headers, bool acknowledged = false) {
    Source source{headers, 0, 17, headers.size()};
    FrameHttpReader<Source&> reader(source);
    return reader.readHeaders(acknowledged);
}

std::string ok(const std::string& extra = "") {
    return "HTTP/1.1 200 OK\r\n" + fields + extra + "\r\n";
}
}  // namespace

int main() {
    HttpsOrigin origin{};
    assert(parseHttpsOrigin("https://api.example.invalid", origin));
    assert(std::string(origin.host) == "api.example.invalid" && origin.port == 443);
    assert(parseHttpsOrigin("https://127.0.0.1:8791", origin));
    assert(std::string(origin.host) == "127.0.0.1" && origin.port == 8791);
    for (const auto* bad : {"http://example.com", "https://", "https://host:0",
                            "https://host:65536", "https://host:", "https://a..b",
                            "https://user@host", "https://host/", "https://host\r\nx:y",
                            "https://-host", "https://host-"}) {
        assert(!parseHttpsOrigin(bad, origin));
    }

    Source response{ok() + std::string(kFrameLength, 'a') + "end", 0, 127, kFrameLength + ok().size() + 3};
    FrameHttpReader<Source&> reader(response);
    const auto good = reader.readHeaders(false);
    assert(good.status == HttpFrameStatus::body && good.advertised == FrameDigest{});
    std::string body(kFrameLength, '?');
    assert(reader.readBody(reinterpret_cast<uint8_t*>(&body[0]), body.size()));
    assert(body == std::string(kFrameLength, 'a'));

    assert(parse("HTTP/1.0 204 No Content\r\n\r\n", true).status == HttpFrameStatus::unchanged);
    assert(parse("HTTP/1.1 204 No Content\r\nContent-Length: 0\r\n\r\n", true).status == HttpFrameStatus::unchanged);
    assert(parse("HTTP/1.1 204 No Content\r\n\r\n").status == HttpFrameStatus::error);
    assert(parse("HTTP/1.1 204 No Content\r\nContent-Length: 1\r\n\r\n", true).status == HttpFrameStatus::error);
    assert(parse("HTTP/1.0 304 Not Modified\r\n\r\n", true).status == HttpFrameStatus::error);
    assert(parse(ok("content-length: 192016\r\n")).status == HttpFrameStatus::error);
    assert(parse(ok("X-Frame-SHA256: " + digest + "\r\n")).status == HttpFrameStatus::error);
    assert(parse(ok("Transfer-Encoding: chunked\r\n")).status == HttpFrameStatus::error);
    assert(parse(ok("Content-Encoding: gzip\r\n")).status == HttpFrameStatus::error);
    assert(parse(ok("Content-Encoding: identity\r\n")).status == HttpFrameStatus::body);
    assert(parse(ok("X-Other: " + std::string(1024, 'x') + "\r\n")).status == HttpFrameStatus::error);
    std::string oversize;
    for (int i = 0; i < 7; ++i) oversize += "X-Other: " + std::string(650, 'x') + "\r\n";
    assert(parse(ok(oversize)).status == HttpFrameStatus::error);
    assert(parse(ok("\tx: y\r\n")).status == HttpFrameStatus::error);
    assert(parse(ok("X-Other: x\n")).status == HttpFrameStatus::error);

    Source cut{ok() + "partial", 0, 7, ok().size() + 3};
    FrameHttpReader<Source&> interrupted(cut);
    assert(interrupted.readHeaders(false).status == HttpFrameStatus::body);
    assert(!interrupted.readBody(reinterpret_cast<uint8_t*>(&body[0]), body.size()));
    Source timeout{ok(), 0, 4, 22};
    FrameHttpReader<Source&> late(timeout);
    assert(late.readHeaders(false).status == HttpFrameStatus::error);
}
