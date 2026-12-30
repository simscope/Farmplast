#pragma once
#include "MaterialFlowFrame.h"
#include "Provisioned.h"
#include <ETH.h>
#include <esp_http_client.h>
#include <atomic>
#include <time.h>

// Waveshare ESP32-S3-POE-ETH-8DI-8DO only. DHCP on the onboard W5500.
// No Wi-Fi, network listener, command decoder, or write path to the controller.
namespace material {
static QueueHandle_t samples = nullptr;
static std::atomic<int> status{0};
static std::atomic<uint32_t> sent{0};
enum { NoLink=-1, AwaitingIP=-2, AwaitingTime=-3, Starting=-4,
       NetworkError=-5, NoEthernet=-6, NoTask=-7, Expired=-8 };

inline void pauseMs(uint32_t ms) { vTaskDelay(pdMS_TO_TICKS(ms)); }

inline esp_http_client_handle_t newClient() {
    esp_http_client_config_t config = {};
    config.url = "https://msi.tail4626fb.ts.net:10000/v1/ingest/pa-r8";
    config.cert_pem = trust;
    config.method = HTTP_METHOD_POST;
    config.timeout_ms = 5000;
    config.disable_auto_redirect = true;
    config.keep_alive_enable = true;
    config.buffer_size_tx = 1024;
    config.buffer_size = 1024;
    auto client = esp_http_client_init(&config);
    if (!client) return nullptr;
    if (esp_http_client_set_header(client, "Authorization", authorization) != ESP_OK ||
        esp_http_client_set_header(client, "Content-Type", "application/octet-stream") != ESP_OK ||
        esp_http_client_set_header(client, "Connection", "keep-alive") != ESP_OK) {
        esp_http_client_cleanup(client);
        return nullptr;
    }
    return client;
}

inline int publish(esp_http_client_handle_t client, Sample &s) {
    const int size = sizeof(s.bytes);
    if (esp_http_client_open(client, size) != ESP_OK) return NetworkError;
    // DHCP, DNS and TLS can outlive the first sample. Pick up the latest
    // complete sample immediately before writing and never drain a backlog.
    Sample latest;
    if (xQueueReceive(samples, &latest, 0) == pdTRUE) s = latest;
    if (uint32_t(millis() - s.captured) > 500) return Expired;
    if (esp_http_client_write(client, reinterpret_cast<const char *>(s.bytes), size) != size)
        return NetworkError;
    if (esp_http_client_fetch_headers(client) < 0) return NetworkError;
    const int code = esp_http_client_get_status_code(client);
    return code > 0 ? code : NetworkError;
}

inline void worker(void *) {
    if (!ETH.begin(ETH_PHY_W5500, 1, 16, 12, 39, SPI2_HOST, 15, 14, 13)) {
        status = NoEthernet;
        vTaskDelete(nullptr);
        return;
    }
    bool syncing = false;
    uint32_t backoff = 800;
    esp_http_client_handle_t client = nullptr;
    for (;;) {
        int wait = 0;
        if (!ETH.linkUp()) wait = NoLink;
        else if (!ETH.hasIP()) wait = AwaitingIP;
        else {
            if (!syncing) {
                configTime(0, 0, "time.cloudflare.com", "time.google.com", "pool.ntp.org");
                syncing = true;
            }
            if (time(nullptr) < 1735689600) wait = AwaitingTime;
        }
        if (wait) {
            status = wait;
            if (client) { esp_http_client_cleanup(client); client = nullptr; }
            pauseMs(500);
            continue;
        }
        Sample s;
        if (xQueueReceive(samples, &s, pdMS_TO_TICKS(800)) != pdTRUE) {
            status = Expired;
            continue;
        }
        if (!client) { status = Starting; client = newClient(); }
        int result = client ? publish(client, s) : NetworkError;
        status = result;
        if (result == 204) {
            ++sent;
            backoff = 800;
        } else {
            if (client) { esp_http_client_cleanup(client); client = nullptr; }
            pauseMs(backoff);
            if (backoff < 6400) backoff *= 2;
        }
    }
}

inline void start() {
    samples = xQueueCreate(1, sizeof(Sample));
    if (!samples || xTaskCreatePinnedToCore(worker, "pa-meter", 16384, nullptr, 1, nullptr, 0) != pdPASS)
        status = NoTask;
}

// Run on the original control core only, after outputs and UART service.
// A full queue is overwritten in place. No network activity on this core.
inline void tick(const r8::plc::Server &plc, uint32_t now, uint32_t uptime, uint8_t inputs) {
    static uint32_t last = 0, sequence = 0;
    if (!samples || uint32_t(now - last) < 400) return;
    last = now;
    if (!++sequence) ++sequence;
    Sample sample;
    capture(sample, plc, sequence, now, uptime, inputs);
    xQueueOverwrite(samples, &sample);
}
}
