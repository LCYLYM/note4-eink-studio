#include "preview.h"
#include "water-glyphs.inc"

#include <string.h>

typedef struct {
    unsigned width, height, bpp, stride, y, rows;
    uint8_t *data;
} Band;

static void rect(const Band *band, unsigned x, unsigned y, unsigned w, unsigned h, unsigned gray) {
    unsigned left = x * band->width / 480, right = (x + w) * band->width / 480;
    unsigned top = y * band->height / 800, bottom = (y + h) * band->height / 800;
    if (top < band->y) top = band->y;
    if (bottom > band->y + band->rows) bottom = band->y + band->rows;
    unsigned mask = (1u << band->bpp) - 1;
    unsigned value = band->bpp == 1 ? gray >= 2 : gray;
    for (unsigned row = top; row < bottom; row++) {
        uint8_t *data = band->data + (row - band->y) * band->stride;
        for (unsigned col = left; col < right; col++) {
            unsigned bit = col * band->bpp, shift = 8 - band->bpp - bit % 8;
            data[bit / 8] = (uint8_t)((data[bit / 8] & ~(mask << shift)) | (value << shift));
        }
    }
}

static void text(const Band *band, unsigned x, unsigned y, unsigned scale, unsigned gray, const char *str) {
    if ((y + 16 * scale) * band->height / 800 <= band->y ||
        y * band->height / 800 >= band->y + band->rows) return;
    const uint8_t *s = (const uint8_t *)str;
    while (*s) {
        uint32_t code = *s++;
        if (code >= 0x80) {
            unsigned left = code < 0xe0 ? 1 : code < 0xf0 ? 2 : 3;
            code &= 0x7f >> (left + 1);
            while (left-- && *s) code = (code << 6) | (*s++ & 63);
        }
        unsigned advance = code < 128 ? 9 : 16;
        if (x + advance * scale > 448) break;
        for (unsigned i = 0; i < sizeof(water_glyphs) / sizeof(*water_glyphs); i++) {
            if (water_glyphs[i].code != code) continue;
            const uint8_t *glyph = water_glyphs[i].rows;
            for (unsigned j = 0; j < 16; j++) for (unsigned k = 0; k < advance; k++) {
                if (glyph[j * 2 + k / 8] & (128u >> (k % 8)))
                    rect(band, x + k * scale, y + j * scale, scale, scale, gray);
            }
            break;
        }
        x += advance * scale;
    }
}

static unsigned decimal(char *out, unsigned value) {
    unsigned length = value >= 100 ? 3 : value >= 10 ? 2 : 1;
    for (unsigned i = length; i; value /= 10) out[--i] = '0' + value % 10;
    out[length] = 0;
    return length;
}

static void draw(const Band *band, const WaterView *view) {
    const WaterText *labels = view->text;
    char count[4], goal[6] = "/ ";
    unsigned digits = decimal(count, view->count);
    decimal(goal + 2, view->target);
    text(band, 32, 40, 3, 0, labels->header);
    rect(band, 32, 106, 416, 2, 0);
    text(band, 32, 134, 2, 0, labels->metric);
    text(band, 32, 178, 6, 0, count);
    text(band, 48 + digits * 54, 236, 3, 0, goal);

    rect(band, 368, 158, 76, 4, 0);
    rect(band, 372, 162, 4, 108, 0);
    rect(band, 436, 162, 4, 108, 0);
    rect(band, 372, 270, 68, 4, 0);
    unsigned amount = view->count < view->target ? view->count : view->target;
    unsigned water = view->target ? amount * 100 / view->target : 0;
    rect(band, 380, 266 - water, 52, water, 1);
    text(band, 32, 298, 2, 0, labels->progress);
    text(band, 32, 348, 2, 0, labels->hint);
    rect(band, 32, 404, 416, 2, 0);

    for (unsigned i = 0; i < labels->length; i++) {
        unsigned y = 424 + i * 68;
        bool selected = i == view->focus;
        if (selected) rect(band, 32, y, 416, 60, 0);
        else rect(band, 32, y + 58, 416, 2, 1);
        if (selected) {
            rect(band, 49, y + 26, 12, 8, 3);
            rect(band, 55, y + 22, 4, 16, 3);
        }
        text(band, 78, y + 14, 2, selected ? 3 : 0, labels->labels[i]);
    }
}

bool water_preview(const WaterPort *port, const WaterView *view, unsigned width, unsigned height,
                   unsigned bpp, WaterBand band, void *context) {
    if (!width || width > 800 || !height || height > 800 || (bpp != 1 && bpp != 2) || !view->text) return false;
    unsigned stride = (width * bpp + 7) / 8;
    if (stride * height > 98304) return false;
    uint8_t *buffer = port->allocate(port->context, stride * 32);
    if (!buffer) return false;
    bool ok = true;
    for (unsigned y = 0; ok && y < height; y += 32) {
        unsigned rows = height - y < 32 ? height - y : 32;
        memset(buffer, 255, stride * rows);
        Band frame = {width, height, bpp, stride, y, rows, buffer};
        draw(&frame, view);
        ok = band(context, y, rows, stride, buffer, stride * rows);
    }
    port->release(port->context, buffer);
    return ok;
}
