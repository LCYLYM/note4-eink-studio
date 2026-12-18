#include "ink-player.h"

#include <string.h>

enum { LABEL_BYTES = 73 };
typedef struct {
    WaterState state;
    WaterText text;
    uint16_t initial, min, max;
    int16_t offset;
    uint8_t limit, focus, operations[WATER_MAX_ACTIONS];
    int16_t deltas[WATER_MAX_ACTIONS];
    char labels[4 + WATER_MAX_ACTIONS][LABEL_BYTES];
} InkPlayer;

static unsigned load16(const uint8_t *bytes) {
    return (unsigned)bytes[0] | (unsigned)bytes[1] << 8;
}
static bool text(InkPlayer *player, unsigned slot, const uint8_t **data, const uint8_t *end) {
    if (*data == end) return false;
    unsigned length = *(*data)++;
    if (length >= LABEL_BYTES || end - *data < (ptrdiff_t)length || memchr(*data, 0, length)) return false;
    memcpy(player->labels[slot], *data, length);
    player->labels[slot][length] = 0;
    *data += length;
    return true;
}
static bool decode(InkPlayer *player, const uint8_t *data, size_t size) {
    if (size < 14 || size > WATER_ASSET_LIMIT || memcmp(data, "INK1", 4) != 0) return false;
    player->initial = (uint16_t)load16(data + 4);
    player->min = (uint16_t)load16(data + 6);
    player->max = (uint16_t)load16(data + 8);
    int offset = (int)load16(data + 10) - 720;
    player->limit = data[12];
    unsigned length = data[13];
    if (player->min < 1 || player->initial < player->min || player->initial > player->max ||
        player->max > 999 || offset > 840 || !player->limit || player->limit > WATER_MAX_HISTORY ||
        !length || length > WATER_MAX_ACTIONS) return false;
    player->offset = (int16_t)offset;
    player->text = (WaterText){ .header = player->labels[0], .metric = player->labels[1],
        .progress = player->labels[2], .hint = player->labels[3], .length = (uint8_t)length };
    const uint8_t *end = data + size;
    data += 14;
    for (unsigned i = 0; i < 4; i++) {
        if (!text(player, i, &data, end)) return false;
    }
    for (unsigned i = 0; i < length; i++) {
        if (end - data < 3 || *data < INK_INCREMENT || *data > INK_SAVE) return false;
        player->operations[i] = *data++;
        int delta = (int)load16(data) - 999;
        if (delta < -999 || delta > 999 || ((player->operations[i] == INK_SET_TARGET) != (delta != 0))) return false;
        player->deltas[i] = (int16_t)delta;
        data += 2;
        if (!text(player, 4 + i, &data, end)) return false;
        player->text.labels[i] = player->labels[4 + i];
    }
    return data == end;
}
static bool roll(const InkPlayer *player, WaterState *state, int32_t day) {
    if (day < 0 || day <= state->date) return false;
    if (state->date >= 0) {
        if (state->history_length == player->limit) {
            memmove(state->history, state->history + 1, (--state->history_length) * sizeof(WaterDay));
        }
        state->history[state->history_length++] = (WaterDay){ state->date, state->count, state->target };
        state->count = 0;
        state->undo_length = 0;
    }
    state->date = day;
    return true;
}
static bool execute(const InkPlayer *player, WaterState *state) {
    switch (player->operations[player->focus]) {
        case INK_INCREMENT:
            if (state->count == 999) return false;
            if (state->undo_length == WATER_MAX_UNDO) {
                memmove(state->undo, state->undo + 1, (--state->undo_length) * sizeof(uint16_t));
            }
            state->undo[state->undo_length++] = state->count++;
            return true;
        case INK_UNDO:
            if (!state->undo_length) return false;
            state->count = state->undo[--state->undo_length];
            return true;
        case INK_SET_TARGET: {
            int value = state->target + player->deltas[player->focus];
            if (value < player->min) value = player->min;
            if (value > player->max) value = player->max;
            if (value == state->target) return false;
            state->target = (uint16_t)value;
            return true;
        }
        case INK_SAVE: return true;
        default: return false;
    }
}
static bool start(WaterApp *app, InkPlayer *player, int64_t time, const uint8_t *bytes, size_t size) {
    WaterPort *port = &app->port;
    bool ready;
    if (bytes) ready = decode(player, bytes, size);
    else {
        uint8_t *asset = port->allocate(port->context, WATER_ASSET_LIMIT);
        if (!asset) return false;
        int length = port->asset(port->context, WATER_ASSET, asset, WATER_ASSET_LIMIT);
        ready = length > 0 && decode(player, asset, (size_t)length);
        port->release(port->context, asset);
    }
    bool missing;
    if (!ready || !water_load(port, player->offset, player->limit, player->min, player->max,
                             player->initial, &player->state, &missing)) return false;
    player->focus = 0;
    bool rolled = roll(player, &player->state, water_epoch_day(time, player->offset));
    return !(rolled || missing) || water_save(port, player->offset, &player->state);
}
bool ink_event(WaterApp *app, WaterEvent event, int64_t time, const uint8_t *embedded, size_t size) {
    WaterPort *port = &app->port;
    InkPlayer *player = app->instance;
    if (event == WATER_CLOSE) {
        if (player) port->release(port->context, player);
        app->instance = NULL;
        return true;
    }
    if (event == WATER_START) {
        if (player) return false;
        player = port->allocate(port->context, sizeof(*player));
        if (!player) return false;
        if (!start(app, player, time, embedded, size)) {
            port->release(port->context, player);
            return false;
        }
        app->instance = player;
    } else if (!player) return false;
    else if (event != WATER_SUSPEND && event != WATER_REDRAW) {
        WaterState next = player->state;
        bool changed = roll(player, &next, water_epoch_day(time, player->offset));
        if (event == WATER_CONFIRM) changed = execute(player, &next) || changed;
        if (changed && !water_save(port, player->offset, &next)) return false;
        player->state = next;
        unsigned length = player->text.length;
        if (event == WATER_UP) player->focus = (uint8_t)((player->focus + length - 1) % length);
        if (event == WATER_DOWN) player->focus = (uint8_t)((player->focus + 1) % length);
    }
    if (event != WATER_SUSPEND) {
        WaterView view = { &player->text, player->state.count, player->state.target, player->focus };
        port->present(port->context, &view);
    }
    return true;
}
