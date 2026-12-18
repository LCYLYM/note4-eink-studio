#include "ink-player.h"

const char water_app_id[] = "dev.note4.water.shared";
const bool water_external_asset = true;
const size_t water_embedded_bytes = 0;

bool water_event(WaterApp *app, WaterEvent event, int64_t time) {
    return ink_event(app, event, time, NULL, 0);
}
