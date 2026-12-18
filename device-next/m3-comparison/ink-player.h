#ifndef M3_INK_PLAYER_H
#define M3_INK_PLAYER_H
#include "water.h"
enum { INK_INCREMENT = 1, INK_UNDO, INK_SET_TARGET, INK_SAVE };
bool ink_event(WaterApp *app, WaterEvent event, int64_t time, const uint8_t *embedded, size_t size);
#endif
