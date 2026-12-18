#include <note_app.h>

int quality_event(int key);
const unsigned char *quality_pixels(void);

static unsigned frame_id;

int32_t note_app_on_event(NoteAppCall *call) {
    if (call->event != NOTE_APP_START && call->event != NOTE_APP_REDRAW && call->event != NOTE_APP_KEY)
        return NOTE_APP_OK;
    if (call->width != 480 || call->height != 800 || call->pixel_format != 2) return NOTE_APP_INVALID;
    if (call->event == NOTE_APP_START) {
        frame_id = 0;
        if (quality_event(0) < 0) return NOTE_APP_INVALID;
    } else if (call->event == NOTE_APP_KEY) {
        int key;
        switch (call->input_key) {
            case NOTE_APP_KEY_UP: key = 1; break;
            case NOTE_APP_KEY_DOWN: key = 2; break;
            case NOTE_APP_KEY_CONFIRM: key = 3; break;
            default: return NOTE_APP_OK;
        }
        if (quality_event(key) < 0) return NOTE_APP_INVALID;
    }
    if (note_app_frame_begin(call, ++frame_id) != NOTE_APP_OK) return NOTE_APP_INVALID;
    const unsigned char *pixels = quality_pixels();
    for (unsigned y = 0; y < 800; y += 32) {
        if (note_app_frame_write(call, frame_id, 0, y, 480, 32, 120, pixels + y * 120, 32 * 120) != NOTE_APP_OK) {
            (void)note_app_frame_cancel(call, frame_id);
            return NOTE_APP_INVALID;
        }
    }
    return note_app_frame_commit(call, frame_id);
}
