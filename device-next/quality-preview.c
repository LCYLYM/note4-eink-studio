typedef struct {
    const char *title, *value, *label, *unit, *note;
    int amount, max, icon, action;
    unsigned char keys[3];
} Row;
typedef struct { int x1, y1, x2, y2; } Segment;
#include "quality-data.inc"

enum { WIDTH = 480, HEIGHT = 800, STRIDE = WIDTH / 4 };
static unsigned char frame[STRIDE * HEIGHT];
static unsigned state, fault;

static void rect(int x, int y, int w, int h) {
    if (x < 0 || y < 0 || w <= 0 || h <= 0 || x + w > WIDTH || y + h > HEIGHT) {
        fault = 1;
        return;
    }
    for (int j = y; j < y + h; ++j) {
        for (int i = x; i < x + w; ++i) {
            frame[j * STRIDE + i / 4] &= ~(192u >> (i % 4 * 2));
        }
    }
}

static int text(int x, int y, int scale, const char *str) {
    for (; *str; ++str) {
        int c = *str - 32;
        for (int j = 0; j < 20; ++j) {
            for (int i = 0; i < 20; ++i) {
                int p = j * 20 + i;
                if ((font[c][p / 4] >> ((3 - p % 4) * 2) & 3) >= 2) rect(x + i * scale, y + j * scale, scale, scale);
            }
        }
        x += advance[c] * scale;
    }
    return x;
}

static void icon(int id, int x, int y, int scale) {
    if (id < 0) return;
    for (const Segment *s = icons[id]; s->x1 >= 0; ++s) {
        int dx = s->x2 - s->x1, dy = s->y2 - s->y1;
        int ax = dx < 0 ? -dx : dx, ay = dy < 0 ? -dy : dy;
        int steps = (ax > ay ? ax : ay) * scale;
        for (int t = 0; t <= steps; ++t)
            rect(x + s->x1 * scale + (steps ? dx * scale * t / steps : 0),
                 y + s->y1 * scale + (steps ? dy * scale * t / steps : 0), scale, scale);
    }
}

static void outline(int x, int y, int w, int h) {
    rect(x,y,w,2); rect(x,y+h-2,w,2); rect(x,y,2,h); rect(x+w-2,y,2,h);
}

int quality_event(int key) {
    if (key < 0 || key > 3) return -1;
    if (key != 0) state = rows[state].keys[key - 1];
    else state = 0;
    fault = 0;
    for (unsigned i = 0; i < sizeof(frame); ++i) frame[i] = 255;
    const Row *r = &rows[state];
    icon(r->icon,32,42,3);
    text(96,44,2,r->title);
    rect(32,108,416,3);
    outline(32,144,416,r->max ? 340 : 220);
    text(56,176,2,r->label);
    int end = text(56,242,r->max ? 4 : 3,r->max ? r->value : r->note);
    text(end+16,279,2,r->unit);
    if (r->max) {
        int total = r->max <= 8 ? r->max : 10;
        for (int i = 0; i < total; ++i) {
            int width = 360 / total - 5;
            int x = 56 + i * (width + 5);
            outline(x,389,width,38);
            int fill = width * (r->amount * total - i * r->max) / r->max;
            if (fill > 0) rect(x,389,fill < width ? fill : width,38);
        }
    }
    if (r->max && *r->note) {
        rect(32,522,4,64);
        text(52,538,2,r->note);
    }
    rect(32,676,416,2);
    if (r->keys[0] != state) icon(0,42,712,3);
    if (r->keys[1] != state) icon(1,118,712,3);
    if (r->keys[2] != state) icon(r->action,381,707,4);
    return fault ? -1 : (int)state;
}

const unsigned char *quality_pixels(void) { return frame; }
