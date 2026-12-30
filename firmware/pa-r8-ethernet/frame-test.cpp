// Offline test against the unmodified V8 controller and HMI preview.
// This file is never included in a device build.
#include "pair.cpp"
#include "MaterialFlowFrame.h"
static material::Sample current;
static uint32_t sampleCounter = 0;
API(report) uintptr_t report() {
    const auto count = plcBoard->requests;
    const auto ack = plcBoard->acknowledgedAt;
    const auto serial = transport.end;
    material::capture(current, *plcBoard, ++sampleCounter, now, (now-resetAt)/1000, di);
    if (count != plcBoard->requests || ack != plcBoard->acknowledgedAt || serial != transport.end)
        return 0;
    return uintptr_t(current.bytes);
}
API(firstRead) uintptr_t firstRead() {
    return transport.end == FullSize ? uintptr_t(transport.reply) : 0;
}
