typedef struct { const char *title, *value; unsigned char keys[3]; } Row;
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

static void text(int x, int y, int scale, const char *str) {
    for (; *str; ++str, x += 9 * scale) {
        const unsigned char *glyph = font + (*str - 32) * 32;
        for (int j = 0; j < 16; ++j) {
            for (int i = 0; i < 9; ++i) {
                if (glyph[j * 2 + i / 8] & (128u >> (i % 8))) rect(x + i * scale, y + j * scale, scale, scale);
            }
        }
    }
}

int quality_event(int key) {
    if (key < 0 || key > 3) return -1;
    if (key != 0) state = rows[state].keys[key - 1];
    else state = 0;
    fault = 0;
    for (unsigned i = 0; i < sizeof(frame); ++i) frame[i] = 255;
    text(32, 66, 2, rows[state].title);
    rect(32, 134, 416, 3);
    text(32, 288, 8, rows[state].value);
    rect(32, 676, 416, 3);
    text(32, 710, 3, "<  >  +");
    return fault ? -1 : (int)state;
}

const unsigned char *quality_pixels(void) { return frame; }
