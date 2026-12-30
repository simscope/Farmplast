// Included inside the V8 Client only in the web build. The gateway supplies
// complete Read replies. Reuse the original serial parser and semantic checks,
// with no serial port, acknowledgements, polling or requests for a write.
uint8_t lastObserved[FullSize] = {};
template<class Hmi> bool observe(Hmi &h, uint32_t now, const uint8_t *packet) {
    if (packet[0] != 0xa5 || packet[1] != 0x5a || packet[2] != Version ||
        packet[3] != Snapshot || packet[Head] != Read || !get32(packet+4)) return false;
    rx.used = 0;
    for (int i=0; i<FullSize; ++i) {
        if (rx.push(packet[i]) != (i == FullSize-1)) return false;
    }
    const auto sequence = get32(packet+4);
    if (loaded && get32(packet+8) == epoch) {
        // A reader can poll the same frame twice. The second read must not
        // extend freshness or create trend samples without new measurements.
        if (sequence == receipt) return h.online && !memcmp(lastObserved, packet, FullSize);
        if (uint32_t(sequence - receipt) >= 0x80000000u) return false;
    }
    serial = sequence;
    sentAt = now;
    sentKind = Read;
    flight = true;
    const bool valid = accept(h, now);
    flight = false;
    if (valid) {
        memcpy(lastObserved, packet, FullSize);
        lastService = now;
        confirmed.english = 1; // display preference only, never sent to PLC
    }
    return valid;
}
template<class Hmi> void ageObservation(Hmi &h, uint32_t now) {
    for (auto &node : h.nodes) ageNode(node, now-lastService);
    lastService = now;
    if (now-lastGood >= buswire::LinkTimeout) lost(h);
}
