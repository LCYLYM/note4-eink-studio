typedef struct {
    const char *title, *value, *label, *unit, *note, *map;
    int amount, max, icon, action, player, treasure;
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

static int text_glyph(int x, int y, int scale, int c) {
    for (int j = 0; j < 16; ++j) {
        for (int i = 0; i < text_advance[c]; ++i) {
            if (text_font[c][j] & (0x8000u >> i)) rect(x + i * scale, y + j * scale, scale, scale);
        }
    }
    return x + text_advance[c] * scale;
}

static int text(int x, int y, int scale, const char *str) {
    for (; *str; ++str) x = text_glyph(x, y, scale, *str - 32);
    return x;
}

static int coverage(const unsigned char *glyph, int x, int y) {
    if (x >= 34 || y >= 48) return 0;
    int p = y * 34 + x;
    return (glyph[p / 2] >> ((1 - p % 2) * 4)) & 15;
}

static int number(int x, int y, const char *str) {
    for (; *str; ++str) {
        int c = *str - 32;
        if (!display_advance[c]) {
            x = text_glyph(x, y+15, 5, c);
            continue;
        }
        if (x < 0 || y < 0 || x + 68 > WIDTH || y + 96 > HEIGHT) { fault = 1; return x; }
        const unsigned char *glyph = display_font[c];
        for (int j = 0; j < 96; ++j) for (int i = 0; i < 68; ++i) {
            int a = i / 2, b = j / 2, u = i % 2, v = j % 2;
            int alpha = coverage(glyph,a,b)*(2-u)*(2-v) + coverage(glyph,a+1,b)*u*(2-v)
                      + coverage(glyph,a,b+1)*(2-u)*v + coverage(glyph,a+1,b+1)*u*v;
            int px = x + i, shift = (3 - px % 4) * 2;
            frame[(y+j)*STRIDE + px/4] &= ~(unsigned)(((alpha+10)/20) << shift);
        }
        x += display_advance[c] * 2;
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

static void room(const Row *r) {
    for (int i = 0; i < 12; ++i) {
        int x = 32 + i % 4 * 106, y = 158 + i / 4 * 130;
        outline(x,y,98,122);
        if (r->map[i] == '#') {
            for (int j = 8; j < 114; j += 5) rect(x+8,y+j,82,2);
        }
        if (i == r->treasure && i != r->player) icon(10,x+17,y+26,4);
        if (i == r->player) {
            rect(x+41,y+36,16,16);
            rect(x+28,y+56,42,25);
        }
    }
    text(32,563,2,r->note);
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
    if (*r->map) {
        room(r);
    } else {
        outline(32,151,416,r->max && *r->note ? 374 : 459);
        text(56,188,2,r->label);
        int end = r->max ? number(56,257,r->value) : text(56,257,3,r->note);
        text(end+16,306,2,r->unit);
        if (r->max) {
            int total = r->max <= 8 ? r->max : 10;
            for (int i = 0; i < total; ++i) {
                int width = 360 / total - 5;
                int x = 56 + i * (width + 5);
                outline(x,411,width,52);
                int fill = width * (r->amount * total - i * r->max) / r->max;
                if (fill > 0) rect(x,411,fill < width ? fill : width,52);
            }
        }
        if (r->max && *r->note) {
            rect(32,562,4,58);
            text(52,573,2,r->note);
        }
    }
    rect(32,650,416,2);
    if (r->keys[0] != state) icon(0,42,701,3);
    if (r->keys[1] != state) icon(1,118,701,3);
    if (r->keys[2] != state) icon(r->action,381,696,4);
    return fault ? -1 : (int)state;
}

const unsigned char *quality_pixels(void) { return frame; }
