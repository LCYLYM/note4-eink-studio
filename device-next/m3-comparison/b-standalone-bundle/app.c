#include "ink-player.h"
#include "water-bundle.inc"

const char water_app_id[] = "dev.note4.water.bundle";
const bool water_external_asset = false;
const size_t water_embedded_bytes = sizeof(water_bundle);

bool water_event(WaterApp *app, WaterEvent event, int64_t time) {
    return ink_event(app, event, time, water_bundle, sizeof(water_bundle));
}
