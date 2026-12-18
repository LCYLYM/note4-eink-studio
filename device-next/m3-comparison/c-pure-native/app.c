#include "water.h"
#include "water-native.inc"

#include <string.h>

const char water_app_id[] = "dev.note4.water.native";
const bool water_external_asset = false;
const size_t water_embedded_bytes = 0;
typedef struct { WaterState state; uint8_t selection; } NativeTracker;

static bool next_day(WaterState *s, int64_t time) {
    int32_t day = water_epoch_day(time, WATER_OFFSET);
    if (day < 0 || day <= s->date) return false;
    if (s->date >= 0) {
        unsigned index = s->history_length;
        if (index == WATER_HISTORY) {
            memmove(s->history, s->history + 1, (WATER_HISTORY - 1) * sizeof(s->history[0]));
            index--;
        } else s->history_length++;
        s->history[index] = (WaterDay){ s->date, s->count, s->target };
        s->count = 0;
        s->undo_length = 0;
    }
    s->date = day;
    return true;
}
static bool confirm(WaterState *s, unsigned selected) {
    switch (selected) {
        case 0:
            if (s->count >= 999) return false;
            if (s->undo_length == WATER_MAX_UNDO) {
                memmove(s->undo, s->undo + 1, (WATER_MAX_UNDO - 1) * sizeof(s->undo[0]));
                s->undo_length--;
            }
            s->undo[s->undo_length] = s->count;
            s->undo_length++;
            s->count++;
            return true;
        case 1:
            if (!s->undo_length) return false;
            s->undo_length--;
            s->count = s->undo[s->undo_length];
            return true;
        case 2:
            if (s->target == WATER_TARGET_MAX) return false;
            s->target++;
            return true;
        case 3:
            if (s->target == WATER_TARGET_MIN) return false;
            s->target--;
            return true;
        case 4: return true;
        default: return false;
    }
}
bool water_event(WaterApp *app, WaterEvent event, int64_t time) {
    WaterPort *port = &app->port;
    NativeTracker *tracker = app->instance;
    if (event == WATER_CLOSE) {
        if (tracker) port->release(port->context, tracker);
        app->instance = NULL;
        return true;
    }
    if (event == WATER_START) {
        if (tracker) return false;
        tracker = port->allocate(port->context, sizeof(*tracker));
        if (!tracker) return false;
        bool missing;
        if (!water_load(port, WATER_OFFSET, WATER_HISTORY, WATER_TARGET_MIN, WATER_TARGET_MAX,
                        WATER_INITIAL, &tracker->state, &missing) ||
            ((next_day(&tracker->state, time) || missing) && !water_save(port, WATER_OFFSET, &tracker->state))) {
            port->release(port->context, tracker);
            return false;
        }
        tracker->selection = 0;
        app->instance = tracker;
    } else if (!tracker) return false;
    else if (event != WATER_SUSPEND && event != WATER_REDRAW) {
        WaterState candidate = tracker->state;
        bool changed = next_day(&candidate, time);
        if (event == WATER_CONFIRM && confirm(&candidate, tracker->selection)) changed = true;
        if (changed && !water_save(port, WATER_OFFSET, &candidate)) return false;
        tracker->state = candidate;
        if (event == WATER_UP) tracker->selection = tracker->selection ? (uint8_t)(tracker->selection - 1) : 4;
        if (event == WATER_DOWN) tracker->selection = tracker->selection == 4 ? 0 : (uint8_t)(tracker->selection + 1);
    }
    if (event != WATER_SUSPEND) {
        WaterView view = { &water_native_text, tracker->state.count, tracker->state.target, tracker->selection };
        port->present(port->context, &view);
    }
    return true;
}
