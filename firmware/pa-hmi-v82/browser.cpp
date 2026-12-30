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
// Export the panel's actual drawing operations and touch rectangles. The
// browser scales these in SVG independently of the hardware framebuffer.
API(shapeCount) int shapeCount() { return r8::vector::count; }
API(shapes) uintptr_t shapes() { return uintptr_t(r8::vector::list); }
API(labels) uintptr_t vectorLabels() { return uintptr_t(r8::vector::labels); }
API(hitCount) int hitCount() { return ui->used; }
API(hitAreas) uintptr_t hitAreas() {
    static_assert(sizeof(Screen::Area) == sizeof(int) * 6, "Panel area layout");
    return uintptr_t(ui->hit);
}
static constexpr char commands[] =
#include "commands.h"
;
API(actions) uintptr_t actionNames() { return uintptr_t(commands); }
API(actionsSize) int actionNameLength() { return sizeof(commands)-1; }

// Resolve readings using the same validity and assignment rules as workBoard.
// Each getter writes to a scratch row so JS never has to infer a C++ ABI or
// inspect pixel colors to identify active equipment.
API(signals) uintptr_t signals() {
    static int data[16];
    auto &link = ui->link;
    auto &s = link.process;
    bool valid = ui->p1Data();
    int bits = 0;
    if (valid) for (int i=0; i<6; ++i) if (link.outputs.level(i)==0) bits |= 1<<i;
    data[0] = ui->plcConnected();
    data[1] = ui->hasPlcSettings();
    data[2] = valid;
    data[3] = valid && link.outputs.ok;
    data[4] = bits;
    data[5] = link.inputs;
    data[6] = valid && s.active;
    data[7] = valid && s.cycle;
    data[8] = ui->p1Route();
    data[9] = ui->manualRoute();
    data[10] = ui->manualPump();
    data[11] = valid && s.tankQueued;
    data[12] = valid ? s.reason : -1;
    data[13] = ui->p1MotorCommand();
    data[14] = ui->p.endless;
    data[15] = ui->serviceAlertCount();
    return uintptr_t(data);
}
API(receiver) uintptr_t receiver(unsigned i) {
    if (i > 4) return 0;
    static int data[10];
    auto &p = ui->p;
    auto &link = ui->link;
    const bool tank = i==4;
    data[0] = tank || p.machine[i];
    data[1] = tank ? p.tankHopper.seconds : p.hopperSeconds[i];
    data[2] = tank ? p.tankHopper.dumpSeconds : p.dumpSeconds[i];
    data[3] = ui->p1Dump(i);
    data[4] = ui->permit(i);
    data[5] = tank ? link.process.tankSeconds : link.process.station[i];
    data[6] = p.low;
    data[7] = p.high;
    data[8] = p.source;
    data[9] = p.autoTank;
    return uintptr_t(data);
}
API(level) int measuredLevel(unsigned i) {
    if (i==4) return ui->p1Data() ? ui->link.process.tank : -1;
    if (i>=4 || !ui->plcConnected() || !ui->link.fresh(i)) return -1;
    return ui->link.nodes[i].percent;
}
API(mixer) uintptr_t mixerData(unsigned i) {
    if (i>=3) return 0;
    static int data[10];
    auto &m = ui->p.mix[i];
    data[0] = m.on;
    data[1] = m.hopper.seconds;
    data[2] = m.hopper.dumpSeconds;
    data[3] = ui->p1Data() ? ui->link.process.phase[i] : 0;
    data[4] = ui->p1Data() ? ui->link.process.remaining[i] : 0;
    data[5] = m.src;
    data[6] = m.minutes;
    for (int k=0; k<3; ++k) data[7+k] = m.recipe[k];
    return uintptr_t(data);
}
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
