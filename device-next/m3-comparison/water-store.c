#include "water.h"

#include <string.h>

static unsigned u16(const uint8_t *data) {
    return (unsigned)data[0] | (unsigned)data[1] << 8;
}
static uint32_t u32(const uint8_t *data) {
    return (uint32_t)u16(data) | (uint32_t)u16(data + 2) << 16;
}
static void put16(uint8_t *data, unsigned value) {
    data[0] = (uint8_t)value;
    data[1] = (uint8_t)(value >> 8);
}
static void put32(uint8_t *data, uint32_t value) {
    put16(data, value);
    put16(data + 2, value >> 16);
}
int32_t water_epoch_day(int64_t ms, int offset) {
    if (ms < INT64_C(1600000000000) || ms > INT64_C(8640000000000000)) return -1;
    return (int32_t)((ms + (int64_t)offset * 60000) / 86400000);
}
void water_encode(const WaterState *state, int offset, uint8_t data[WATER_STATE_BYTES]) {
    memset(data, 0, WATER_STATE_BYTES);
    memcpy(data, "WTR1", 4);
    put16(data + 4, (unsigned)(offset + 720));
    put32(data + 6, state->date < 0 ? UINT32_MAX : (uint32_t)state->date);
    put16(data + 10, state->count);
    put16(data + 12, state->target);
    data[14] = state->history_length;
    data[15] = state->undo_length;
    for (unsigned i = 0; i < state->history_length; i++) {
        const WaterDay *day = &state->history[i];
        uint8_t *record = data + 16 + i * 8;
        put32(record, (uint32_t)day->date);
        put16(record + 4, day->count);
        put16(record + 6, day->target);
    }
    for (unsigned i = 0; i < state->undo_length; i++) put16(data + 496 + i * 2, state->undo[i]);
}
bool water_decode(const uint8_t data[WATER_STATE_BYTES], int offset, unsigned history_limit, WaterState *state) {
    uint32_t date = u32(data + 6);
    if (memcmp(data, "WTR1", 4) != 0 || u16(data + 4) != (unsigned)(offset + 720) ||
        (date != UINT32_MAX && date > 100000001) || u16(data + 10) > 999 ||
        u16(data + 12) < 1 || u16(data + 12) > 999 ||
        history_limit > WATER_MAX_HISTORY || data[14] > history_limit || data[15] > WATER_MAX_UNDO ||
        data[15] > u16(data + 10)) return false;
    *state = (WaterState){ .date = date == UINT32_MAX ? -1 : (int32_t)date,
        .count = (uint16_t)u16(data + 10), .target = (uint16_t)u16(data + 12),
        .history_length = data[14], .undo_length = data[15] };
    int32_t prior = -1;
    for (unsigned i = 0; i < state->history_length; i++) {
        const uint8_t *record = data + 16 + i * 8;
        if (state->date < 0 || u32(record) >= date || (prior >= 0 && u32(record) <= (uint32_t)prior) ||
            u16(record + 4) > 999 || u16(record + 6) < 1 || u16(record + 6) > 999) return false;
        prior = (int32_t)u32(record);
        state->history[i] = (WaterDay){ prior, (uint16_t)u16(record + 4), (uint16_t)u16(record + 6) };
    }
    for (unsigned i = 0; i < state->undo_length; i++) {
        unsigned count = u16(data + 496 + i * 2);
        if (count != (unsigned)state->count - state->undo_length + i) return false;
        state->undo[i] = (uint16_t)count;
    }
    return true;
}
bool water_load(const WaterPort *port, int offset, unsigned limit, unsigned min, unsigned max,
                unsigned initial, WaterState *state, bool *missing) {
    uint8_t bytes[WATER_STATE_BYTES];
    int read = port->load(port->context, water_app_id, bytes, sizeof(bytes));
    *missing = read == 0;
    if (*missing) {
        *state = (WaterState){ .date = -1, .target = (uint16_t)initial };
        return true;
    }
    return read == WATER_STATE_BYTES && water_decode(bytes, offset, limit, state) &&
        state->target >= min && state->target <= max;
}
bool water_save(const WaterPort *port, int offset, const WaterState *state) {
    uint8_t bytes[WATER_STATE_BYTES];
    water_encode(state, offset, bytes);
    return port->save(port->context, water_app_id, bytes, sizeof(bytes));
}
