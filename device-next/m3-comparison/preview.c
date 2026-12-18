#include "preview.h"
#include "water-glyphs.inc"
#include "water-display.inc"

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

static uint32_t next_code(const uint8_t **s) {
    uint32_t code = *(*s)++;
    if (code >= 0x80) {
        unsigned left = code < 0xe0 ? 1 : code < 0xf0 ? 2 : 3;
        code &= 0x7f >> (left + 1);
        while (left-- && **s) code = (code << 6) | (*(*s)++ & 63);
    }
    return code;
}

static void text(const Band *band, unsigned x, unsigned y, unsigned scale, unsigned gray, const char *str) {
    const uint8_t *s = (const uint8_t *)str;
    unsigned width = 0;
    while (*s) width += next_code(&s) < 128 ? 9 : 16;
    while (scale > 1 && x + width * scale > 448) scale--;
    if ((y + 16 * scale) * band->height / 800 <= band->y ||
        y * band->height / 800 >= band->y + band->rows) return;
    s = (const uint8_t *)str;
    while (*s) {
        uint32_t code = next_code(&s);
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

static void number_line(const Band *band, unsigned x, unsigned y, const char *line) {
    if ((y + 64) * band->height / 800 <= band->y ||
        y * band->height / 800 >= band->y + band->rows) return;
    for (; *line; line++) {
        unsigned index = *line == ' ' ? 11 : *line == '/' ? 10 : *line - '0';
        for (unsigned row = 0; row < 48; row++) for (unsigned col = 0; col < display[index].advance; col++) {
            unsigned i = row * 34 + col;
            unsigned alpha = (display[index].pixels[i / 2] >> (i % 2 ? 0 : 4)) & 15;
            unsigned gray = (17 - alpha) / 5;
            if (gray < 3) {
                unsigned left = col * 4 / 3, top = row * 4 / 3;
                rect(band, x + left, y + top, (col + 1) * 4 / 3 - left, (row + 1) * 4 / 3 - top, gray);
            }
        }
        x += display[index].advance * 4 / 3;
    }
}

static void cups(const Band *band, unsigned count, unsigned target) {
    if (!target) return;
    unsigned rows = (target + 7) / 8;
    if (rows > 8) rows = 8;
    unsigned columns = (target + rows - 1) / rows;
    if (columns < 8) columns = 8;
    unsigned dx = 416 / columns, dy = 60 / rows;
    if (dy > 40) dy = 40;
    unsigned w = dx - (dx >= 8 ? dx / 4 : dx >= 4 ? 1 : 0);
    unsigned h = dy - (dy >= 5 ? 2 : 0);
    unsigned fill_top = h > 3 ? 2 : 1;
    unsigned inset = w >= 8 ? 1 : 0;
    unsigned i = 0;
    for (unsigned r = 0; r < rows; r++) {
        unsigned length = target / rows + (r < target % rows);
        unsigned left = rows > 1 ? (columns - length) * dx / 2 : 0;
        for (unsigned c = 0; c < length; c++, i++) {
            unsigned x = 32 + left + c * dx, y = 290 + r * dy;
            rect(band, x, y, w, 1, 0);
            rect(band, x + inset, y + 1, 1, h - 1, 0);
            rect(band, x + w - inset - 1, y + 1, 1, h - 1, 0);
            rect(band, x + inset, y + h - 1, w - 2 * inset, 1, 0);
            if (i < count && h > 2 && w - 2 * inset > 2)
                rect(band, x + inset + 1, y + fill_top, w - 2 * inset - 2, h - 1 - fill_top, 0);
        }
    }
}

static void draw(const Band *band, const WaterView *view) {
    const WaterText *labels = view->text;
    char line[10];
    unsigned digits = decimal(line, view->count);
    memcpy(line + digits, " / ", 3);
    decimal(line + digits + 3, view->target);
    text(band, 32, 40, 3, 0, labels->header);
    rect(band, 32, 106, 416, 2, 0);
    text(band, 32, 134, 2, 0, labels->metric);
    number_line(band, 32, 178, line);
    text(band, 32, 250, 2, 0, labels->progress);
    cups(band, view->count, view->target);
    text(band, 32, 359, 2, 0, labels->hint);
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
