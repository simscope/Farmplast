// Each instance starts exactly once, as an isolated simulation or a receiver.
// Live never constructs a controller or exchanges panel requests. The module
// has no hardware, network, filesystem or host function imports.
static bool browserLive = false;
#include <string.h>
#include "pair.cpp"

namespace {
bank::Record saved;
int pressed = -1;
Screen::Page pressedPage;
Screen::Area action;
uint32_t pressedRevision, pressedBoot;
bool sliding = false;
uint8_t snapshot[FullSize];

bool visible(int y) {
    if (ui->page == Screen::Home) return y >= 74 && y < 711;
    if (ui->page < Screen::TrendPage) return y >= 75 && y < 725;
    return y >= 0 && y < 800;
}
}

// Only the versioned configuration record survives a reload. Never restore
// outputs, an in-progress batch, button presses or an open edit.
API(settingsSize) int settingsSize() { return saved.Size; }
API(settings) uintptr_t settings() {
    if (plcBoard && plcBoard->owner.revision)
        saved.encode(plcBoard->owner.config, plcBoard->owner.revision);
    return uintptr_t(saved.bytes);
}
API(init) uintptr_t startPanel() {
    if (ui) return 0;
    Config config;
    if (saved.decode(config) && config.english) {
        for (auto &slot : nv) memcpy(slot, saved.bytes, saved.Size);
    }
    const auto pixels = init();
    if (!pixels) return 0;
    // Obtain the first complete snapshot before enabling touches.
    for (int i = 0; i < 10; ++i) step();
    return ui->english && ui->plcWritable() ? pixels : 0;
}
API(initLive) uintptr_t startLive() {
    if (ui || !unpack(bg)) return 0;
    browserLive = true;
    ::panel();
    return uintptr_t(fb);
}
API(liveBuffer) uintptr_t liveBuffer() { return uintptr_t(snapshot); }
API(liveSize) int liveSize() { return FullSize; }
API(liveApply) int liveApply() {
    if (!browserLive) return 0;
    auto &link = ui->link;
    if (!link.observe(link, now, snapshot)) {
        ++link.bad;
        return 0;
    }
    ui->syncFromPlc();
    if (ui->frameChanged()) ui->paint();
    return 1;
}
API(step) int browserStep() {
    if (!browserLive) return step();
    now += 50;
    auto &link = ui->link;
    if (!link.online) return 0;
    link.ageObservation(link, now);
    if (!link.online) {
        ui->discardPlcDraft();
        ui->paint();
        return 1;
    }
    if (now % 1000 == 0 && ui->tick()) return 1;
    return ui->animateP1(now);
}
API(revision) unsigned browserRevision() {
    return browserLive ? ui->link.revision : unsigned(revision());
}
API(outputMask) int browserMask() {
    return browserLive ? ui->link.outputs.enabled : outputMask();
}
API(unit) int unit() { return ui->unit; }
API(target) int target(int x, int y) {
    if (browserLive && !ui->link.online) return -1;
    if (x < 0 || x >= 1280 || !visible(y)) return -1;
    return ui->targetAt(x, y);
}

// Mirror PanelR8.cpp. A drag belongs exclusively to the brightness control.
// A new page, new revision or release over a different control cancels a tap.
API(drag) int drag(int x, int) {
    if (browserLive) return 0;
    if (!sliding || ui->page != Screen::SettingsPage || !ui->plcEditing) return 0;
    x = bound(x, 0, 1279);
    if (ui->lightAt(x) == ui->draftBrightness) return 0;
    ui->act(Screen::LightSlider, x);
    ui->paint(Screen::LightSlider);
    return 1;
}
API(press) int press(int x, int y) {
    pressed = target(x, y);
    pressedPage = ui->page;
    pressedRevision = ui->link.revision;
    pressedBoot = ui->link.controllerBoot();
    sliding = !browserLive && pressed >= 0 && ui->lightContact(x, y);
    if (pressed >= 0) action = ui->hit[pressed];
    return drag(x, y);
}
API(release) int release(int x, int y) {
    const bool tap = pressed >= 0 && !sliding && ui->page == pressedPage &&
                     ui->link.revision == pressedRevision && ui->link.controllerBoot() == pressedBoot;
    pressed = -1;
    sliding = false;
    const int at = target(x, y);
    if (!tap || at < 0) return 0;
    const auto &end = ui->hit[at];
    if (action.cmd != end.cmd || action.arg != end.arg) return 0;
    return ui->tap(x, y, true);
}

// Escape and keyboard entry dispatch the very same active touch targets.
API(key) int key(int code) {
    Screen::Act cmd = Screen::Close;
    if (code != 27) {
        if (ui->page != Screen::NumberPage) return 0;
        if (code >= '0' && code <= '9') cmd = Screen::Digit;
        else if (code == 8) cmd = Screen::Back;
        else if (code == 13) cmd = Screen::Enter;
        else if (code == 46) cmd = Screen::Clear;
        else return 0;
    }
    for (int i = 0; i < ui->used; ++i) {
        const auto &r = ui->hit[i];
        if (r.cmd != cmd || (cmd == Screen::Digit && r.arg != code - '0')) continue;
        const int x = r.x + r.w / 2, y = r.y + r.h / 2;
        if (target(x, y) == i) return ui->tap(x, y, true);
    }
    return 0;
}
