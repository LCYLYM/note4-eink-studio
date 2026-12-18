#include "preview.h"

#include <string.h>

bool water_preview(const WaterPort *port, const WaterView *view, unsigned width, unsigned height,
                   unsigned bpp, WaterBand band, void *context) {
    if (!width || width > 800 || !height || height > 800 || (bpp != 1 && bpp != 2)) return false;
    unsigned stride = (width * bpp + 7) / 8;
    if (stride * height > 98304) return false;
    uint8_t *buffer = port->allocate(port->context, stride * 32);
    if (!buffer) return false;
    unsigned filled = (620 * (view->count < view->target ? view->count : view->target)) / view->target;
    unsigned marker = 400 + view->focus * 95;
    bool ok = true;
    for (unsigned y = 0; ok && y < height; y += 32) {
        unsigned rows = height - y < 32 ? height - y : 32;
        memset(buffer, 255, stride * rows);
        for (unsigned row = 0; row < rows; row++) {
            unsigned dy = 1000 * (y + row) / height;
            for (unsigned x = 0; x < width; x++) {
                unsigned dx = 1000 * x / width;
                bool ink = (dx >= 190 && dx < 810 &&
                    ((dy >= 280 && dy < 330 && (dy < 285 || dy >= 325 || dx < 195 || dx >= 805 ||
                      dx < 190 + filled)) || (dy >= marker && dy < marker + 35)));
                if (ink) {
                    unsigned bit = x * bpp;
                    buffer[row * stride + bit / 8] &= (uint8_t)~(((1u << bpp) - 1) << (8 - bpp - bit % 8));
                }
            }
        }
        ok = band(context, y, rows, stride, buffer, stride * rows);
    }
    port->release(port->context, buffer);
    return ok;
}
