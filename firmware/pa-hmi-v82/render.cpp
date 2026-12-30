// Read-only web entry point for JC8012P4A1_HMI V8.2. No controller or touch loop.
#define R8_LIVE_LINK 1
#include "R8Screen.h"

using namespace r8;
namespace {
constexpr int width = 1280, top = 74, bottom = 711;
C background[width * 800], frame[width * 800];
}

// Each level is -1 (unknown) or a whole percent. Mixer feedback is
// 0 unknown, 1 stopped, 2 running, 3 fault. No commands are accepted.
extern "C" __attribute__((export_name("render")))
uintptr_t render(int a, int b, int c, int d, int alarms, int m1, int m2, int m3) {
    if (!unpack(background)) return 0;
    Screen screen;
    screen.english = true;
    screen.bg = background;
    screen.fb = frame;
    screen.clip = {0, top, width, bottom};
    memcpy(frame, background, sizeof(frame));

    const int levels[] = {a, b, c, d};
    for (int i = 0; i < 4; ++i) {
        if (levels[i] < 0 || levels[i] > 100) continue;
        screen.link.online = true;
        auto &node = screen.link.nodes[i];
        node.status = buswire::Online;
        node.ageMs = 0;
        node.percent = levels[i];
    }
    // With no feed, retain the panel's disconnected appearance. A level
    // alone never establishes PLC settings, pump state or a running cycle.
    screen.link.loaded = !screen.link.online;
    screen.englishCaptions();
    screen.workBoard();

    for (int i = 0; i < 4; ++i)
        if (alarms & (1 << i))
            screen.box(848 + 113*i, 211, 50, 4, red, 2);

    const int mixers[] = {m1, m2, m3};
    for (int i = 0; i < 3; ++i) {
        const int state = mixers[i], x = 899 + 144*i;
        if (state < 1 || state > 3) continue;
        const C tint = state == 3 ? red : state == 2 ? mint : text2;
        screen.frame(x - 45, 508, 90, 35, ink, tint, 7);
        screen.center(x, 525, state == 3 ? "Fault" : state == 2 ? "Running" : "Stopped", 18, tint, 78);
    }
    return uintptr_t(frame + width * top);
}
