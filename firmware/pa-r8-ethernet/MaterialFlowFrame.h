#pragma once
#include "R8PlcServer.h"

// Capture a normal full V8 Read reply without sending or receiving anything
// on the panel link. In particular this cannot acknowledge the link watchdog.
namespace material {
struct Sample {
    uint32_t captured;
    uint8_t bytes[r8::plc::FullSize];
};
static_assert(r8::plc::FullSize == 212, "Unexpected R8 version");

inline void capture(Sample &s, const r8::plc::Server &plc, uint32_t sequence,
                    uint32_t now, uint32_t uptime, uint8_t inputs) {
    using namespace r8;
    using namespace r8::plc;
    s.captured = now;
    auto *b = s.bytes;
    header(b, Snapshot, sequence, plc.epoch, plc.owner.revision);
    b[Head] = Read;
    b[Head + 1] = plc.owner.healthy ? Ok : MemoryError;
    b[Head + 2] = uint8_t(plc.owner.healthy) | (plc.owner.recovered ? 2 : 0) |
                  (plc.p1Available ? 4 : 0) | (plc.p1.active ? 8 : 0) |
                  (plc.p1.active && plc.owner.staged ? 16 : 0) |
                  (plc.p1.tankQueued ? 32 : 0);
    auto *body = b + Head + Metadata;
    body[0] = inputs;
    put32(body + 1, uptime);
    plc.gateway.outputs.encode(body + 5);
    for (int i = 0; i < buswire::Count; ++i)
        plc.gateway.nodes[i].encode(body + 5 + buswire::OutputBytes + buswire::NodeSize * i);
    plc.p1.view(now).encode(body + InputBytes);
    plc.owner.config.encode(body + InputBytes + ProcessBytes);
    buswire::finish(b, FullSize);
}
}
