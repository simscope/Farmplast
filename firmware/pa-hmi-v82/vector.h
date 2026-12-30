// The web renderer receives physical units and labels, never bitmap glyphs.
// Observe regular paint calls before pixel clipping. The panel traverses all
// controls even for an incremental update so every list is self-contained.
namespace vector {
struct Primitive {
    int x, y, color;
    // Rectangles store width/height/radius/border. Labels store point size,
    // horizontal anchor, maximum width and a byte count in the UTF-8 pool.
    int a, b, c, d;
    int label; // -1 for a rectangle
};
static_assert(sizeof(Primitive) == 8 * sizeof(int), "Vector layout");
// A 120 second trend can include several bars per sample for every row.
static Primitive list[4096];
static char labels[16384];
static int count = 0, next = 0;
static bool recording = false;

inline void start(bool enabled) {
    count = next = 0;
    recording = enabled;
}
inline void append(Primitive op) {
    if (count < int(sizeof(list) / sizeof(*list))) list[count++] = op;
    else { count = -1; recording = false; }
}
inline void rect(int x, int y, int w, int h, int fill, int r, int border = -1) {
    if (!recording || w <= 0 || h <= 0) return;
    append({x,y,fill,w,h,r,border,-1});
}
inline void label(int x, int y, const char *s, int size, int color, int align, int width) {
    if (!recording || !s || !*s) return;
    // fmt() reuses ten scratch slots, so a pointer into the panel is not stable.
    const int offset = next;
    while (*s && next < int(sizeof(labels))) labels[next++] = *s++;
    if (*s) { count = -1; recording = false; return; }
    append({x,y,color,size,align,width,next-offset,offset});
}
}
