#ifndef M3_PREVIEW_H
#define M3_PREVIEW_H
#include "water.h"
typedef bool (*WaterBand)(void *, unsigned y, unsigned rows, unsigned stride, const uint8_t *, size_t);
bool water_preview(const WaterPort *, const WaterView *, unsigned width, unsigned height,
                   unsigned bits_per_pixel, WaterBand, void *);
#endif
