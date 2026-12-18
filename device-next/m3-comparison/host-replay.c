#include "preview.h"

#include <assert.h>
#include <errno.h>
#include <inttypes.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

enum { HEAP_DEFAULT = 256 * 1024 };
typedef union { max_align_t alignment; size_t bytes; } Allocation;
typedef struct {
    const char *asset_file;
    char path[4096];
    size_t live, peak, io_max;
    unsigned writes, renders, blocks, frame_hash;
    bool fail_write;
    WaterView view;
} Host;

static void *allocate(void *context, size_t bytes) {
    Host *host = context;
    if (!bytes || bytes > HEAP_DEFAULT - host->live) return NULL;
    Allocation *slot = malloc(sizeof(*slot) + bytes);
    if (!slot) return NULL;
    slot->bytes = bytes;
    host->live += bytes;
    if (host->live > host->peak) host->peak = host->live;
    return slot + 1;
}
static void release(void *context, void *data) {
    Host *host = context;
    Allocation *slot = (Allocation *)data - 1;
    assert(host->live >= slot->bytes);
    host->live -= slot->bytes;
    free(slot);
}
static void track_io(Host *host, size_t length) {
    assert(length <= WATER_IO_LIMIT);
    if (length > host->io_max) host->io_max = length;
}
static int read_bytes(const char *path, uint8_t *bytes, size_t capacity, int not_found) {
    if (!path) return -1;
    FILE *file = fopen(path, "rb");
    if (!file) return errno == ENOENT ? not_found : -1;
    size_t size = fread(bytes, 1, capacity, file);
    bool eof = fgetc(file) == EOF && !ferror(file);
    int closed = fclose(file);
    return size && eof && !closed ? (int)size : -1;
}
static int load(void *context, const char *id, uint8_t *bytes, size_t limit) {
    Host *host = context;
    assert(!strcmp(id, water_app_id));
    track_io(host, limit);
    return read_bytes(host->path, bytes, limit, 0);
}
static bool save(void *context, const char *id, const uint8_t *bytes, size_t length) {
    Host *host = context;
    assert(!strcmp(id, water_app_id));
    track_io(host, length);
    if (host->fail_write) return false;
    char temp[sizeof(host->path) + 4];
    int used = snprintf(temp, sizeof(temp), "%s.tmp", host->path);
    assert(used > 0 && (size_t)used < sizeof(temp));
    FILE *file = fopen(temp, "wb");
    if (!file) return false;
    bool written = fwrite(bytes, 1, length, file) == length;
    if (fclose(file) || !written || rename(temp, host->path)) {
        remove(temp);
        return false;
    }
    host->writes++;
    return true;
}
static int asset(void *context, const char *name, uint8_t *bytes, size_t limit) {
    Host *host = context;
    assert(!strcmp(name, WATER_ASSET));
    track_io(host, limit);
    return read_bytes(host->asset_file, bytes, limit, -1);
}
static void present(void *context, const WaterView *view) {
    Host *host = context;
    host->view = *view;
    host->renders++;
}
static bool hash_band(void *context, unsigned y, unsigned rows, unsigned stride,
                      const uint8_t *pixels, size_t bytes) {
    Host *host = context;
    assert(y + rows <= 800 && stride == 120 && bytes == stride * rows && ++host->blocks <= 32);
    for (size_t i = 0; i < bytes; i++) host->frame_hash = (host->frame_hash ^ pixels[i]) * 16777619u;
    return true;
}
static void string(const char *text) {
    putchar('"');
    for (const char *p = text; *p; p++) {
        if (*p == '"' || *p == '\\') putchar('\\');
        putchar(*p);
    }
    putchar('"');
}
static void snapshot(Host *host, WaterApp *app) {
    uint8_t bytes[WATER_STATE_BYTES];
    WaterState state;
    assert(load(host, water_app_id, bytes, sizeof(bytes)) == WATER_STATE_BYTES);
    int offset = ((int)bytes[4] | (int)bytes[5] << 8) - 720;
    assert(water_decode(bytes, offset, WATER_MAX_HISTORY, &state));
    WaterView *view = &host->view;
    assert(view->focus < view->text->length && state.count == view->count && state.target == view->target);
    host->blocks = 0;
    host->frame_hash = 2166136261u;
    assert(water_preview(&app->port, view, 480, 800, 2, hash_band, host));
    assert(host->blocks == 25);
    printf("{\"state\":{\"version\":1,\"appId\":\"water-tracker\",\"utcOffsetMinutes\":%d,"
           "\"count\":%u,\"lastDate\":", offset, (unsigned)state.count);
    if (state.date < 0) fputs("null", stdout);
    else printf("%" PRId32, state.date);
    fputs(",\"history\":[", stdout);
    for (unsigned i = 0; i < state.history_length; i++) {
        WaterDay *day = &state.history[i];
        printf("%s{\"date\":%" PRId32 ",\"count\":%u,\"target\":%u}", i ? "," : "",
               day->date, (unsigned)day->count, (unsigned)day->target);
    }
    fputs("],\"undoStack\":[", stdout);
    for (unsigned i = 0; i < state.undo_length; i++) printf("%s%u", i ? "," : "", (unsigned)state.undo[i]);
    printf("],\"params\":{\"dailyTarget\":%u}},\"display\":{\"focus\":%u,\"count\":%u,\"target\":%u,\"labels\":[",
           (unsigned)state.target, (unsigned)view->focus, (unsigned)view->count, (unsigned)view->target);
    string(view->text->header); putchar(',');
    string(view->text->metric); putchar(',');
    string(view->text->progress); putchar(',');
    string(view->text->hint);
    for (unsigned i = 0; i < view->text->length; i++) { putchar(','); string(view->text->labels[i]); }
    printf("]},\"pixels\":%u,\"writes\":%u}\n", host->frame_hash, host->writes);
}
int main(int argc, char **argv) {
    assert(argc == 3 || argc == 4);
    Host host = { .asset_file = argc == 4 ? argv[3] : NULL };
    int used = snprintf(host.path, sizeof(host.path), "%s/%s.bin", argv[1], water_app_id);
    assert(used > 0 && (size_t)used < sizeof(host.path));
    WaterApp app = { .port = { &host, allocate, release, load, save, asset, present } };
    const char *mode = argv[2];
    bool test_failed_start = !strcmp(mode, "reject");
    bool test_failed_write = !strcmp(mode, "failed-write");
    assert(test_failed_start || test_failed_write || !strcmp(mode, "replay"));
    static const WaterEvent events[] = { WATER_START, WATER_REDRAW, WATER_UP, WATER_DOWN, WATER_CONFIRM,
                                        WATER_TIMER, WATER_SUSPEND, WATER_CLOSE };
    unsigned event = 0;
    int64_t time = 0;
    while (scanf("%u %" SCNd64, &event, &time) == 2) {
        assert(event < sizeof(events) / sizeof(events[0]));
        if (test_failed_start) {
            assert(events[event] == WATER_START && !water_event(&app, WATER_START, time));
            assert(!app.instance && !host.live && !host.writes && !host.renders);
            puts("rejected");
            return 0;
        }
        if (test_failed_write && events[event] == WATER_CONFIRM) {
            host.fail_write = true;
            assert(!water_event(&app, WATER_CONFIRM, time));
            host.fail_write = false;
            assert(water_event(&app, WATER_REDRAW, time));
        } else assert(water_event(&app, events[event], time));
        if (events[event] != WATER_CLOSE && events[event] != WATER_SUSPEND) snapshot(&host, &app);
    }
    assert(feof(stdin));
    assert(water_event(&app, WATER_CLOSE, 0) && !host.live);
    printf("{\"peakHeap\":%zu,\"maxIo\":%zu,\"embedded\":%zu,\"appId\":\"%s\"}\n",
           host.peak, host.io_max, water_embedded_bytes, water_app_id);
    return 0;
}
