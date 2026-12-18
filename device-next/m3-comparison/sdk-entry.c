#include <note_app.h>

#include "preview.h"

#include <string.h>

enum { IDLE, WAIT_ASSET, WAIT_FILE, WAIT_START_CLOCK, WAIT_EVENT_CLOCK, WAIT_WRITE, FAILED };
typedef struct {
    WaterApp app;
    NoteAppCall *call;
    WaterView view;
    WaterEvent event;
    unsigned phase;
    uint32_t request, frame;
    uint8_t state[WATER_STATE_BYTES];
    uint8_t asset[WATER_ASSET_LIMIT];
    size_t state_bytes, asset_bytes;
} SdkSession;
static SdkSession session;

static void *allocate(void *context, size_t bytes) {
    (void)context;
    return note_app_alloc(bytes, 8);
}
static void release(void *context, void *bytes) {
    (void)context;
    note_app_free(bytes);
}
static int load(void *context, const char *id, uint8_t *bytes, size_t limit) {
    (void)context;
    if (strcmp(id, water_app_id) || session.state_bytes > limit) return -1;
    memcpy(bytes, session.state, session.state_bytes);
    return (int)session.state_bytes;
}
static bool save(void *context, const char *id, const uint8_t *bytes, size_t length) {
    (void)context;
    if (strcmp(id, water_app_id) || length != WATER_STATE_BYTES || length > WATER_IO_LIMIT) return false;
    NoteAppFileRequest file = { .op = NOTE_APP_FILE_WRITE, .scope = NOTE_APP_FILE_OWN_DATA,
        .path = note_app_text(WATER_STATE_FILE), .data = { bytes, length } };
    if (note_app_file(session.call, &file, &session.request) != NOTE_APP_OK) return false;
    session.phase = WAIT_WRITE;
    return true;
}
static int asset(void *context, const char *name, uint8_t *bytes, size_t limit) {
    (void)context;
    if (strcmp(name, WATER_ASSET) || session.asset_bytes > limit) return -1;
    memcpy(bytes, session.asset, session.asset_bytes);
    return (int)session.asset_bytes;
}
static void present(void *context, const WaterView *view) {
    (void)context;
    session.view = *view;
}
static bool frame_band(void *context, unsigned y, unsigned rows, unsigned stride,
                       const uint8_t *bytes, size_t size) {
    NoteAppCall *call = context;
    return note_app_frame_write(call, session.frame, 0, y, call->width, rows, stride, bytes, size) == NOTE_APP_OK;
}
static int32_t render(NoteAppCall *call) {
    if (!call->width || !call->height || !session.view.text) return NOTE_APP_OK;
    if (note_app_frame_begin(call, ++session.frame) != NOTE_APP_OK) return NOTE_APP_INVALID;
    if (!water_preview(&session.app.port, &session.view, call->width, call->height,
                       call->pixel_format, frame_band, call)) {
        (void)note_app_frame_cancel(call, session.frame);
        return NOTE_APP_INVALID;
    }
    return note_app_frame_commit(call, session.frame);
}
static int32_t failure(NoteAppCall *call) {
    session.phase = FAILED;
    (void)note_app_log(call, NOTE_APP_LOG_ERROR, "water: local data or service failed");
    return NOTE_APP_OK;
}
static int32_t read_file(NoteAppCall *call) {
    NoteAppFileRequest file = { .op = NOTE_APP_FILE_READ, .scope = NOTE_APP_FILE_OWN_DATA,
        .count = WATER_STATE_BYTES + 1, .path = note_app_text(WATER_STATE_FILE) };
    session.phase = WAIT_FILE;
    return note_app_file(call, &file, &session.request) == NOTE_APP_OK ? NOTE_APP_OK : failure(call);
}
static int32_t read_clock(NoteAppCall *call, unsigned phase) {
    session.phase = phase;
    return note_app_clock_read(call, &session.request) == NOTE_APP_OK ? NOTE_APP_OK : failure(call);
}
static int32_t service(NoteAppCall *call, const NoteAppReply *reply) {
    switch (session.phase) {
        case WAIT_ASSET:
            if (reply->value.op != NOTE_APP_ASSET_READ || reply->value.status != NOTE_APP_SERVICE_OK ||
                !reply->data.size || reply->data.size > sizeof(session.asset)) return failure(call);
            session.asset_bytes = reply->data.size;
            memcpy(session.asset, reply->data.data, session.asset_bytes);
            return read_file(call);
        case WAIT_FILE:
            if (reply->value.op != NOTE_APP_FILE_READ) return failure(call);
            if (reply->value.status == NOTE_APP_SERVICE_OK && reply->data.size == WATER_STATE_BYTES) {
                session.state_bytes = reply->data.size;
                memcpy(session.state, reply->data.data, session.state_bytes);
            } else if (reply->value.status != NOTE_APP_SERVICE_NOT_FOUND) return failure(call);
            return read_clock(call, WAIT_START_CLOCK);
        case WAIT_START_CLOCK:
        case WAIT_EVENT_CLOCK: {
            WaterEvent event = session.phase == WAIT_START_CLOCK ? WATER_START : session.event;
            NoteAppClock clock;
            int64_t ms = 0;
            if (note_app_decode_clock(reply, &clock) == NOTE_APP_OK && clock.utc_valid &&
                clock.utc_seconds >= 0 && clock.utc_seconds <= INT64_C(8640000000000)) ms = clock.utc_seconds * 1000;
            session.phase = IDLE;
            session.call = call;
            bool ok = water_event(&session.app, event, ms);
            session.call = NULL;
            if (!ok) return failure(call);
            if (session.phase == IDLE) return render(call);
            return NOTE_APP_OK;
        }
        case WAIT_WRITE:
            if (reply->value.op != NOTE_APP_FILE_WRITE || reply->value.status != NOTE_APP_SERVICE_OK) return failure(call);
            session.phase = IDLE;
            return render(call);
        default:
            return NOTE_APP_OK;
    }
}
int32_t note_app_on_event(NoteAppCall *call) {
    switch (call->event) {
        case NOTE_APP_START:
            session = (SdkSession){0};
            session.app.port = (WaterPort){ NULL, allocate, release, load, save, asset, present };
            if (note_app_timer_set(call, 60000) != NOTE_APP_OK) return failure(call);
            if (!water_external_asset) return read_file(call);
            session.phase = WAIT_ASSET;
            return note_app_asset_read(call, note_app_text(WATER_ASSET), 0, WATER_ASSET_LIMIT, &session.request) ==
                NOTE_APP_OK ? NOTE_APP_OK : failure(call);
        case NOTE_APP_SERVICE_RESULT: {
            NoteAppReply reply;
            if (note_app_reply(call, &reply) == NOTE_APP_OK && reply.value.id == session.request) return service(call, &reply);
            return NOTE_APP_OK;
        }
        case NOTE_APP_REDRAW:
            return session.phase == IDLE ? render(call) : NOTE_APP_OK;
        case NOTE_APP_KEY:
            if (session.phase != IDLE) return NOTE_APP_OK;
            if (call->input_key == NOTE_APP_KEY_UP) session.event = WATER_UP;
            else if (call->input_key == NOTE_APP_KEY_DOWN) session.event = WATER_DOWN;
            else if (call->input_key == NOTE_APP_KEY_CONFIRM) session.event = WATER_CONFIRM;
            else return NOTE_APP_OK;
            return read_clock(call, WAIT_EVENT_CLOCK);
        case NOTE_APP_TIMER:
            if (note_app_timer_set(call, 60000) != NOTE_APP_OK) return failure(call);
            if (session.phase != IDLE) return NOTE_APP_OK;
            session.event = WATER_TIMER;
            return read_clock(call, WAIT_EVENT_CLOCK);
        case NOTE_APP_CLOSE:
            if (session.app.instance) (void)water_event(&session.app, WATER_CLOSE, 0);
            return NOTE_APP_OK;
        default:
            return NOTE_APP_OK;
    }
}
