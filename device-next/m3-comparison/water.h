#ifndef M3_WATER_H
#define M3_WATER_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

enum { WATER_IO_LIMIT = 2048, WATER_STATE_BYTES = 696, WATER_ASSET_LIMIT = 1024,
       WATER_MAX_HISTORY = 60, WATER_MAX_UNDO = 99, WATER_MAX_ACTIONS = 5 };
#define WATER_ASSET "water-tracker.ink"
#define WATER_STATE_FILE "water-state.bin"

typedef struct { int32_t date; uint16_t count, target; } WaterDay;
typedef struct {
    int32_t date;
    uint16_t count, target;
    uint8_t history_length, undo_length;
    WaterDay history[WATER_MAX_HISTORY];
    uint16_t undo[WATER_MAX_UNDO];
} WaterState;

typedef struct {
    const char *header, *metric, *progress, *hint;
    const char *labels[WATER_MAX_ACTIONS];
    uint8_t length;
} WaterText;
typedef struct { const WaterText *text; uint16_t count, target; uint8_t focus; } WaterView;
typedef enum { WATER_START, WATER_REDRAW, WATER_UP, WATER_DOWN, WATER_CONFIRM, WATER_TIMER,
               WATER_SUSPEND, WATER_CLOSE } WaterEvent;

typedef struct {
    void *context;
    void *(*allocate)(void *, size_t);
    void (*release)(void *, void *);
    int (*load)(void *, const char *app_id, uint8_t *, size_t);
    bool (*save)(void *, const char *app_id, const uint8_t *, size_t);
    int (*asset)(void *, const char *name, uint8_t *, size_t);
    void (*present)(void *, const WaterView *);
} WaterPort;
typedef struct { WaterPort port; void *instance; } WaterApp;

extern const char water_app_id[];
extern const bool water_external_asset;
extern const size_t water_embedded_bytes;
bool water_event(WaterApp *app, WaterEvent event, int64_t utc_ms);
int32_t water_epoch_day(int64_t utc_ms, int offset_minutes);
bool water_decode(const uint8_t bytes[WATER_STATE_BYTES], int offset, unsigned history_limit, WaterState *state);
void water_encode(const WaterState *state, int offset, uint8_t bytes[WATER_STATE_BYTES]);
bool water_load(const WaterPort *port, int offset, unsigned history_limit, unsigned min, unsigned max,
                unsigned initial, WaterState *state, bool *missing);
bool water_save(const WaterPort *port, int offset, const WaterState *state);

#endif
