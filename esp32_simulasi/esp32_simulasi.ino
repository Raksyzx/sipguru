#include <WiFi.h>
#include <WiFiClient.h>
#include <WiFiClientSecure.h>
#include <WebServer.h>
#include <HTTPClient.h>

#include <SPI.h>
#include <Wire.h>

#include <ArduinoJson.h>
#include <Adafruit_GFX.h>
#include <Adafruit_ILI9341.h>
#include <RTClib.h>
#include <qrcode.h>

// ==================== CONFIGURATION ====================
const char* WIFI_SSID = "Wokwi-GUEST";
const char* WIFI_PASSWORD = "";

const char* API_HOST = "sipguru-production.up.railway.app";
const bool USE_HTTPS = true;

const String ROOM_CODE = "RR1";

const char* SUPABASE_URL = "https://kyhbcguycelqstmoewlm.supabase.co";
const char* SUPABASE_ANON_KEY = "sb_publishable_5LehF_9tjUv9CbDZqSHp8A_SP3D1GPJ";

const int POLL_INTERVAL = 60000;
const int QR_DISPLAY_TIME = 15000;
const int PRE_CLASS_WINDOW = 15;
const int MAX_RETRY = 3;
const int RETRY_DELAY = 2000;

const long WIB_OFFSET_SEC = 25200;  // UTC+7

#define TFT_CS    5
#define TFT_RST   4
#define TFT_DC    2
#define SCREEN_WIDTH  320
#define SCREEN_HEIGHT 240
Adafruit_ILI9341 tft(TFT_CS, TFT_DC, TFT_RST);

RTC_DS1307 rtc;
bool rtcAvailable = false;

WebServer server(80);

// ==================== STATE MACHINE ====================
enum RoomState {
  STATE_IDLE,
  STATE_PRE_CLASS,
  STATE_CLASS_ACTIVE,
  STATE_CLASS_ENDED,
  STATE_TEACHER_ABSENT,
  STATE_EARLY_REQUEST,
  STATE_TEACHING  // Setelah guru scan QR
};

struct ScheduleData {
  String id;
  String subject_name;
  String teacher_name;
  String grade_name;
  String start_time;
  String end_time;
};

RoomState currentState = STATE_IDLE;
ScheduleData currentSchedule;
ScheduleData nextSchedule;
String currentQRToken = "";
String qrTokenType = "entry";
unsigned long lastPollTime = 0;
unsigned long lastQRRefreshTime = 0;
unsigned long tokenGeneratedAt = 0;
bool hasValidToken = false;
int qrCountdown = QR_DISPLAY_TIME / 1000;
bool deviceRegistered = false;
String deviceId = "";

// Attendance tracking
bool teacherScanned = false;
unsigned long teachingStartMillis = 0;  // millis() saat timer durasi dimulai
long teachingOffsetSec = 0;             // detik yang sudah berlalu sejak scan saat scan terdeteksi
int scanTimeSeconds = -1;               // detik sejak tengah malam dari backend (-1 = tidak ada)
long secondsSinceScanFromBackend = -1;  // opsional: dihitung server (paling akurat)
String teacherName = "";
String teachingSince = "";
String actualScanTime = "";

// ==================== TIME UTILITIES ====================
// Mengisi struct tm dengan waktu WIB. Return false jika waktu belum valid.
// RTC menyimpan UTC -> tambah 7 jam -> gmtime_r (supaya offset tidak ditambah 2x).
// Tanpa RTC: time() = epoch UTC, configTime(25200) membuat localtime_r = WIB.
bool getWIBTime(struct tm* out) {
  if (rtcAvailable) {
    time_t wib = (time_t)rtc.now().unixtime() + WIB_OFFSET_SEC;
    gmtime_r(&wib, out);
    return true;
  }
  time_t now = time(nullptr);
  if (now < 1000000000) return false;
  localtime_r(&now, out);
  return true;
}

// Detik sejak tengah malam (WIB). -1 jika waktu belum valid.
long getNowSecondsWIB() {
  struct tm t;
  if (!getWIBTime(&t)) return -1;
  return t.tm_hour * 3600L + t.tm_min * 60L + t.tm_sec;
}

// "HH:MM" atau "HH:MM:SS" -> detik sejak tengah malam. -1 jika tidak valid.
long timeStrToSeconds(const String& s) {
  if (s.length() < 5) return -1;
  long sec = s.substring(0, 2).toInt() * 3600L + s.substring(3, 5).toInt() * 60L;
  if (s.length() >= 8) sec += s.substring(6, 8).toInt();
  return sec;
}

// Sisa menit sampai jadwal saat ini selesai. 999 jika tidak diketahui.
int minutesUntilEnd() {
  long nowSec = getNowSecondsWIB();
  long endSec = timeStrToSeconds(currentSchedule.end_time);
  if (nowSec < 0 || endSec < 0) return 999;
  return (int)((endSec - nowSec) / 60);
}

String getCurrentTimeStr() {
  struct tm t;
  if (!getWIBTime(&t)) return "--:--:--";
  char timeBuf[9];
  strftime(timeBuf, sizeof(timeBuf), "%H:%M:%S", &t);
  return String(timeBuf);
}

bool isTimePast(const String& targetTime) {
  if (targetTime.length() < 5) return false;
  struct tm t;
  if (!getWIBTime(&t)) return false;
  int targetHour = targetTime.substring(0, 2).toInt();
  int targetMin = targetTime.substring(3, 5).toInt();
  return (t.tm_hour > targetHour) || (t.tm_hour == targetHour && t.tm_min >= targetMin);
}

long classDurationSec() {
  long s = timeStrToSeconds(currentSchedule.start_time);
  long e = timeStrToSeconds(currentSchedule.end_time);
  long d = e - s;
  return (s >= 0 && e >= 0 && d > 0) ? d : 4 * 3600L;
}

// Mulai timer durasi tepat saat scan terdeteksi.
// Prioritas offset:
//  1) seconds_since_scan dari backend (jika ada)
//  2) selisih jam ESP32 - scan_time backend (dengan koreksi zona waktu +/-7 jam)
//  3) 0 detik (mulai dari sekarang)
void startTeachingTimer() {
  long offset = 0;

  if (secondsSinceScanFromBackend >= 0) {
    offset = secondsSinceScanFromBackend;
  } else {
    long nowSec = getNowSecondsWIB();
    if (scanTimeSeconds >= 0 && nowSec >= 0) {
      long maxSec = classDurationSec() + 300;
      long diff = nowSec - scanTimeSeconds;
      long cands[5] = { diff, diff + WIB_OFFSET_SEC, diff - WIB_OFFSET_SEC,
                        diff + 86400L, diff - 86400L };
      for (int i = 0; i < 5; i++) {
        if (cands[i] >= 0 && cands[i] <= maxSec) { offset = cands[i]; break; }
      }
    }
  }

  teachingOffsetSec = offset;
  teachingStartMillis = millis();
  Serial.printf("[TIMER] Teaching timer start, offset=%lds\n", offset);
}

// ==================== WiFi ====================
void connectWiFi() {
  if (WiFi.status() == WL_CONNECTED) {
    Serial.println("WiFi Already Connected!");
    return;
  }

  Serial.println("Connecting to WiFi...");

  WiFi.mode(WIFI_STA);
  WiFi.disconnect();
  delay(200);

  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);

  unsigned long startAttempt = millis();

  while (WiFi.status() != WL_CONNECTED &&
         millis() - startAttempt < 15000) {
    delay(500);
    Serial.print(".");
  }

  if (WiFi.status() == WL_CONNECTED) {
    Serial.println("\nWiFi Connected!");
    Serial.print("IP: ");
    Serial.println(WiFi.localIP());
  } else {
    Serial.println("\nWiFi Failed!");
  }
}

// ==================== NTP Time Sync ====================
void syncNTP() {
  configTime(WIB_OFFSET_SEC, 0, "pool.ntp.org", "time.google.com", "time.cloudflare.com");
  time_t now = time(nullptr);
  int attempts = 0;

  while (now < 1000000000 && attempts < 20) {
    delay(500);
    now = time(nullptr);
    attempts++;
  }

  if (now >= 1000000000) {
    Serial.println("NTP Synced (WIB)!");
    struct tm tm_wib;
    localtime_r(&now, &tm_wib);
    Serial.printf("WIB Time: %02d:%02d:%02d\n", tm_wib.tm_hour, tm_wib.tm_min, tm_wib.tm_sec);

    if (rtcAvailable) {
      // time() sudah berupa epoch UTC, simpan apa adanya ke RTC
      rtc.adjust(DateTime((uint32_t)now));
      Serial.println("RTC synced from NTP (stored as UTC)");
    }
  } else {
    Serial.println("NTP Failed!");
    if (rtcAvailable && rtc.now().isValid()) {
      Serial.println("Using RTC time");
    }
  }
}

// ==================== HTTP Client with Retry ====================
String httpGetWithRetry(const String& endpoint) {
  if (WiFi.status() != WL_CONNECTED) {
    Serial.println("WiFi not connected");
    return "";
  }

  for (int attempt = 1; attempt <= MAX_RETRY; attempt++) {
    String protocol = USE_HTTPS ? "https://" : "http://";
    String url = protocol + String(API_HOST) + endpoint;

    if (USE_HTTPS) {
      WiFiClientSecure secureClient;
      secureClient.setInsecure();
      HTTPClient http;

      if (!http.begin(secureClient, url)) {
        Serial.printf("HTTPClient.begin failed (attempt %d)\n", attempt);
        continue;
      }
      http.setTimeout(10000);

      int code = http.GET();
      if (code == 200) {
        String payload = http.getString();
        http.end();
        return payload;
      } else {
        Serial.printf("HTTP GET %s failed (attempt %d/%d): %d\n", endpoint.c_str(), attempt, MAX_RETRY, code);
        http.end();
      }
    } else {
      HTTPClient http;
      http.begin(url);
      http.setTimeout(10000);

      int code = http.GET();
      if (code == 200) {
        String payload = http.getString();
        http.end();
        return payload;
      } else {
        Serial.printf("HTTP GET %s failed (attempt %d/%d): %d\n", endpoint.c_str(), attempt, MAX_RETRY, code);
        http.end();
      }
    }

    if (attempt < MAX_RETRY) {
      delay(RETRY_DELAY);
      yield();
    }
  }

  return "";
}

String httpPostWithRetry(const String& endpoint, const String& body = "") {
  if (WiFi.status() != WL_CONNECTED) {
    return "";
  }

  for (int attempt = 1; attempt <= MAX_RETRY; attempt++) {
    String protocol = USE_HTTPS ? "https://" : "http://";
    String url = protocol + String(API_HOST) + endpoint;

    if (USE_HTTPS) {
      WiFiClientSecure secureClient;
      secureClient.setInsecure();
      HTTPClient http;

      if (!http.begin(secureClient, url)) {
        Serial.printf("HTTPClient.begin failed (attempt %d)\n", attempt);
        continue;
      }
      http.addHeader("Content-Type", "application/json");
      http.setTimeout(10000);

      int code = http.POST(body);
      if (code == 200 || code == 201) {
        String payload = http.getString();
        http.end();
        return payload;
      } else {
        Serial.printf("HTTP POST %s failed (attempt %d/%d): %d\n", endpoint.c_str(), attempt, MAX_RETRY, code);
        http.end();
      }
    } else {
      HTTPClient http;
      http.begin(url);
      http.addHeader("Content-Type", "application/json");
      http.setTimeout(10000);

      int code = http.POST(body);
      if (code == 200 || code == 201) {
        String payload = http.getString();
        http.end();
        return payload;
      } else {
        Serial.printf("HTTP POST %s failed (attempt %d/%d): %d\n", endpoint.c_str(), attempt, MAX_RETRY, code);
        http.end();
      }
    }

    if (attempt < MAX_RETRY) {
      delay(RETRY_DELAY);
      yield();
    }
  }

  return "";
}

// ==================== Device Registration ====================
void registerDevice() {
  Serial.println("Device registration skipped (requires auth)");
  deviceRegistered = true;
  deviceId = "esp32-" + ROOM_CODE;
}

// ==================== Check Last Scan from Backend ====================
// Hanya membaca data scan. teacherScanned & timer diatur oleh pemanggil.
bool checkTeacherScanned() {
  String response = httpGetWithRetry("/api/attendance/last-scan/" + ROOM_CODE);
  if (response.length() == 0) return false;

  StaticJsonDocument<512> doc;
  DeserializationError err = deserializeJson(doc, response);
  if (err) return false;
  if (!(doc["has_scanned"] | false)) return false;

  // CRITICAL: Pastikan scan milik jadwal yang sedang berjalan
  // Jika backend mengirim schedule_id, harus cocok dengan currentSchedule.id
  const char* sid = doc["schedule_id"];
  if (sid && strlen(sid) > 0 && currentSchedule.id.length() > 0) {
    if (currentSchedule.id != String(sid)) {
      Serial.printf("[SCAN] schedule_id mismatch: backend=%s, current=%s\n", sid, currentSchedule.id.c_str());
      return false;  // Scan milik jadwal lain, abaikan
    }
  }

  const char* name = doc["teacher_name"];
  if (!name) return false;
  teacherName = String(name);

  scanTimeSeconds = -1;
  actualScanTime = "";
  const char* scan_time = doc["scan_time"];
  if (scan_time && strlen(scan_time) >= 8) {
    String st = String(scan_time);
    scanTimeSeconds = (int)timeStrToSeconds(st);
    actualScanTime = st;
    Serial.printf("[SCAN] Teacher scanned at %s (%ds from midnight), schedule=%s\n", actualScanTime.c_str(), scanTimeSeconds, sid ? sid : "unknown");
  }

  // Opsional (paling akurat): detik sejak scan, dihitung oleh server
  secondsSinceScanFromBackend = doc["seconds_since_scan"] | -1L;

  return true;
}

// ==================== Room State Polling ====================
bool fetchRoomState() {
  String response = httpGetWithRetry("/api/qr/room-state/" + ROOM_CODE);

  if (response.length() == 0) {
    Serial.println("Failed to fetch room state after retries");
    return false;
  }

  StaticJsonDocument<2048> doc;
  DeserializationError err = deserializeJson(doc, response);

  if (err) {
    Serial.println("JSON parse error: " + String(err.c_str()));
    return false;
  }

  // Jangan timpa state TEACHING dari backend
  if (currentState != STATE_TEACHING) {
    const char* stateStr = doc["state"] | "IDLE";
    if (strcmp(stateStr, "IDLE") == 0) currentState = STATE_IDLE;
    else if (strcmp(stateStr, "PRE_CLASS") == 0) currentState = STATE_PRE_CLASS;
    else if (strcmp(stateStr, "CLASS_ACTIVE") == 0) currentState = STATE_CLASS_ACTIVE;
    else if (strcmp(stateStr, "CLASS_ENDED") == 0) currentState = STATE_CLASS_ENDED;
    else if (strcmp(stateStr, "TEACHER_ABSENT") == 0) currentState = STATE_TEACHER_ABSENT;
    else if (strcmp(stateStr, "EARLY_REQUEST") == 0) currentState = STATE_EARLY_REQUEST;
    else currentState = STATE_IDLE;
  }

  if (doc.containsKey("current_schedule") && !doc["current_schedule"].isNull()) {
    JsonObject sched = doc["current_schedule"];
    currentSchedule.id = sched["id"] | "";
    currentSchedule.subject_name = sched["subject_name"] | "";
    currentSchedule.teacher_name = sched["teacher_name"] | "";
    currentSchedule.grade_name = sched["grade_name"] | "";
    currentSchedule.start_time = sched["start_time"] | "";
    currentSchedule.end_time = sched["end_time"] | "";
  } else {
    currentSchedule.id = "";
  }

  if (doc.containsKey("next_schedule") && !doc["next_schedule"].isNull()) {
    JsonObject sched = doc["next_schedule"];
    nextSchedule.id = sched["id"] | "";
    nextSchedule.subject_name = sched["subject_name"] | "";
    nextSchedule.start_time = sched["start_time"] | "";
  } else {
    nextSchedule.id = "";
  }

  Serial.printf("State: %d, Current: %s (%s-%s), Next: %s (%s)\n",
                currentState,
                currentSchedule.subject_name.c_str(),
                currentSchedule.start_time.c_str(),
                currentSchedule.end_time.c_str(),
                nextSchedule.subject_name.c_str(),
                nextSchedule.start_time.c_str());

  // Paksa state berdasarkan jam jadwal
  if (currentState == STATE_IDLE && nextSchedule.id.length() > 0) {
    long nowSec = getNowSecondsWIB();
    long nextSec = timeStrToSeconds(nextSchedule.start_time);

    if (nowSec >= 0 && nextSec >= 0) {
      int currentTotalMin = (int)(nowSec / 60);
      int nextTotalMin = (int)(nextSec / 60);

      Serial.printf("[DEBUG] Time check: now=%d, next=%d, diff=%d min\n",
                    currentTotalMin, nextTotalMin, currentTotalMin - nextTotalMin);

      if (currentTotalMin >= nextTotalMin - 2 && currentTotalMin < nextTotalMin) {
        Serial.println("[DEBUG] Forcing PRE_CLASS based on next schedule time");
        currentState = STATE_PRE_CLASS;
        currentSchedule = nextSchedule;
      } else if (currentTotalMin >= nextTotalMin) {
        Serial.println("[DEBUG] Forcing CLASS_ACTIVE based on schedule time");
        currentState = STATE_CLASS_ACTIVE;
        currentSchedule = nextSchedule;
      }
    }
  }

  return true;
}

// ==================== Auto Token Generation ====================
bool fetchAutoToken(const String& scheduleId, const String& type) {
  if (scheduleId.length() == 0) {
    Serial.println("No schedule ID for token");
    return false;
  }
  
  // Use /api/qr/esp32/token endpoint for short token (~50 chars) - no auth required
  String endpoint = "/api/qr/esp32/token";
  String body = "{\"schedule_id\":\"" + scheduleId + "\",\"room_code\":\"" + ROOM_CODE + "\",\"token_type\":\"" + type + "\"}";
  
  Serial.printf("[TOKEN] POST %s with body: %s\n", endpoint.c_str(), body.c_str());
  
  String response = httpPostWithRetry(endpoint, body);
  
  if (response.length() == 0) {
    Serial.println("Failed to fetch token after retries");
    return false;
  }
  
  StaticJsonDocument<1024> doc;
  DeserializationError err = deserializeJson(doc, response);
  
  if (err) {
    Serial.println("Token JSON error: " + String(err.c_str()));
    Serial.println("Response: " + response);
    return false;
  }
  
  const char* token = doc["token"];
  if (token && strlen(token) > 0) {
    currentQRToken = String(token);
    qrTokenType = type;  // Keep track of entry/exit locally
    hasValidToken = true;
    tokenGeneratedAt = millis();
    qrCountdown = QR_DISPLAY_TIME / 1000;
    int tokenLen = doc["token_length"] | currentQRToken.length();
    Serial.printf("Token received (%s, %d chars): %s...\n", qrTokenType.c_str(), tokenLen, currentQRToken.substring(0, 16).c_str());
    return true;
  }
  
  const char* detail = doc["detail"];
  if (detail) {
    Serial.printf("Backend error: %s\n", detail);
  }
  
  Serial.println("No token in response");
  return false;
}

// ==================== Callback Server ====================
void handleCallback() {
  if (server.method() != HTTP_POST) {
    server.send(405, "application/json", "{\"error\":\"Method not allowed\"}");
    return;
  }

  String body = server.arg("plain");
  StaticJsonDocument<512> doc;
  DeserializationError err = deserializeJson(doc, body);

  if (err) {
    server.send(400, "application/json", "{\"error\":\"Invalid JSON\"}");
    return;
  }

  const char* event = doc["event"];

  if (event && strcmp(event, "qr_generated") == 0) {
    const char* token = doc["token"];
    const char* type = doc["token_type"];

    if (token && strlen(token) > 0) {
      currentQRToken = String(token);
      qrTokenType = type ? String(type) : "entry";
      hasValidToken = true;
      qrCountdown = QR_DISPLAY_TIME / 1000;
      Serial.printf("Callback: QR received (%s)\n", qrTokenType.c_str());
      server.send(200, "application/json", "{\"status\":\"ok\"}");
      return;
    }
  }

  // Callback dari backend saat guru selesai scan
  if (event && strcmp(event, "teacher_scanned") == 0) {
    const char* name = doc["teacher_name"];
    const char* scan_time = doc["scan_time"];

    if (name) {
      teacherScanned = true;
      teacherName = String(name);

      scanTimeSeconds = -1;
      actualScanTime = "";
      if (scan_time && strlen(scan_time) >= 8) {
        String st = String(scan_time);
        scanTimeSeconds = (int)timeStrToSeconds(st);
        actualScanTime = st;
      }
      teachingSince = actualScanTime.length() ? actualScanTime : getCurrentTimeStr();
      secondsSinceScanFromBackend = doc["seconds_since_scan"] | -1L;

      startTeachingTimer();  // durasi mulai dari sekarang (saat scan masuk)
      currentState = STATE_TEACHING;
      Serial.printf("Teacher scanned: %s at %s\n", teacherName.c_str(), teachingSince.c_str());

      server.send(200, "application/json", "{\"status\":\"ok\"}");
      return;
    }
  }

  server.send(400, "application/json", "{\"error\":\"Invalid payload\"}");
}

void setupCallbackServer() {
  server.on("/callback", HTTP_POST, handleCallback);
  server.begin();
  Serial.println("Callback server started on port 80");
}

// ==================== Display Functions ====================
const int TOKEN_EXPIRY_SECONDS = 300;

#define COLOR_BG    ILI9341_BLACK
#define COLOR_FG    ILI9341_WHITE
#define COLOR_BAR   ILI9341_BLUE
#define COLOR_OK    ILI9341_GREEN
#define COLOR_WARN  ILI9341_ORANGE
#define COLOR_ERR   ILI9341_RED

#define HEADER_H 30
#define FOOTER_H 24

String lastScreenSig = "";
int qrPanelX = 0;
bool qrOnScreen = false;

bool qrShowable() {
  if (currentQRToken.length() == 0) return false;
  if (hasValidToken) return true;
  return tokenGeneratedAt > 0 && (millis() - tokenGeneratedAt) < (unsigned long)TOKEN_EXPIRY_SECONDS * 1000UL;
}

String fitText(const String& s, int maxChars) {
  if ((int)s.length() <= maxChars) return s;
  if (maxChars <= 3) return s.substring(0, maxChars);
  return s.substring(0, maxChars - 3) + "...";
}

int qrAreaX, qrAreaY;
int qrAreaW, qrAreaH;
int *qrUsedPx = nullptr;

void drawEspQRCode(esp_qrcode_handle_t qr) {
  int size = esp_qrcode_get_size(qr);
  int quiet = 4;

  int modules = size + quiet * 2;
  int scale = min(qrAreaW, qrAreaH) / modules;

  if (scale < 1) return;

  int px = modules * scale;
  int x0 = qrAreaX + (qrAreaW - px) / 2;
  int y0 = qrAreaY + (qrAreaH - px) / 2;

  tft.fillRect(x0, y0, px, px, ILI9341_WHITE);

  for (int y = 0; y < size; y++) {
    int x = 0;
    while (x < size) {
      if (!esp_qrcode_get_module(qr, x, y)) {
        x++;
        continue;
      }

      int run = x;
      while (run < size && esp_qrcode_get_module(qr, run, y)) {
        run++;
      }

      tft.fillRect(
        x0 + (quiet + x) * scale,
        y0 + (quiet + y) * scale,
        (run - x) * scale,
        scale,
        ILI9341_BLACK
      );

      x = run;
    }
    yield();
  }

  if (qrUsedPx != nullptr) {
    *qrUsedPx = px;
  }
}

bool drawQRCode(const String& token, int areaX, int areaY, int areaW, int areaH, int* usedPx) {
  if (token.length() == 0) {
    Serial.println("[QR] Empty token");
    return false;
  }

  qrAreaX = areaX;
  qrAreaY = areaY;
  qrAreaW = areaW;
  qrAreaH = areaH;
  qrUsedPx = usedPx;

  if (usedPx != nullptr) *usedPx = 0;

  esp_qrcode_config_t config = {};
  config.display_func = drawEspQRCode;
  config.max_qrcode_version = 5;  // UPDATED: 14 → 5 for compact tokens (~50 chars)
  config.qrcode_ecc_level = ESP_QRCODE_ECC_LOW;

  esp_err_t result = esp_qrcode_generate(&config, token.c_str());

  qrUsedPx = nullptr;

  if (result != ESP_OK) {
    Serial.println("[QR] Generate failed");
    return false;
  }

  Serial.println("[QR] Generate success");
  return true;
}

void drawStringCenter(const String& text, int y, int size, uint16_t color) {
  tft.setTextSize(size);
  tft.setTextColor(color);
  int16_t x1, y1;
  uint16_t w, h;
  tft.getTextBounds(text, 0, 0, &x1, &y1, &w, &h);
  int x = (SCREEN_WIDTH - (int)w) / 2;
  if (x < 0) x = 0;
  tft.setCursor(x, y);
  tft.print(text);
}

void displayHeader() {
  tft.fillRect(0, 0, SCREEN_WIDTH, HEADER_H, COLOR_BAR);
  tft.setTextColor(COLOR_FG);
  tft.setTextSize(2);
  tft.setCursor(8, 8);
  tft.print("SIPGURU - " + ROOM_CODE);
}

void displayFooter() {
  int y = SCREEN_HEIGHT - FOOTER_H;
  tft.fillRect(0, y, SCREEN_WIDTH, FOOTER_H, COLOR_BAR);
  tft.setTextColor(COLOR_FG);
  tft.setTextSize(2);
  tft.setCursor(8, y + 5);
  tft.print(getCurrentTimeStr());

  String right = "";
  if (rtcAvailable) right = "RTC";
  else if (hasValidToken) right = String(qrCountdown) + "s";

  if (right.length() > 0) {
    tft.setCursor(SCREEN_WIDTH - 8 - right.length() * 12, y + 5);
    tft.print(right);
  }
}

void drawQRDynamic() {
  int panelW = SCREEN_WIDTH - qrPanelX - 4;
  tft.fillRect(qrPanelX, 150, panelW, 85, COLOR_BG);
  tft.setTextColor(COLOR_FG);
  tft.setTextSize(1);
  tft.setCursor(qrPanelX, 150);
  tft.print("Refresh in");
  tft.setTextSize(3);
  tft.setCursor(qrPanelX, 165);
  tft.print(String(qrCountdown) + "s");
  tft.setTextSize(1);
  tft.setCursor(qrPanelX, 205);
  tft.print(getCurrentTimeStr());
}

void displayIdle() {
  tft.fillScreen(COLOR_BG);
  displayHeader();

  drawStringCenter("No active class", 80, 2, COLOR_FG);

  if (nextSchedule.id.length() > 0) {
    drawStringCenter("Next: " + fitText(nextSchedule.subject_name, 20), 115, 2, COLOR_FG);
    drawStringCenter(nextSchedule.start_time, 145, 3, COLOR_OK);
  }

  displayFooter();
}

void displayPreClass() {
  tft.fillScreen(COLOR_BG);
  displayHeader();
  
  // QR di kiri, info di kanan - QR lebih besar
  if (qrShowable()) {
    int qrSize = 200;  // QR 200x200px (dari 180)
    int qrX = 8;       // Margin kiri lebih kecil
    int qrY = 30;      // Margin atas lebih kecil
    
    int usedPx = 0;
    if (drawQRCode(currentQRToken, qrX, qrY, qrSize, qrSize, &usedPx)) {
      // Panel info di kanan QR
      int infoX = qrX + qrSize + 8;  // Jarak lebih dekat
      int infoY = 45;
      int lineHeight = 16;  // Line height lebih rapat
      
      tft.setTextSize(2);
      tft.setTextColor(COLOR_OK);
      tft.setCursor(infoX, infoY);
      tft.print("ENTRY");
      
      tft.setTextSize(1);
      tft.setTextColor(COLOR_FG);
      
      // Room code
      tft.setCursor(infoX, infoY + lineHeight);
      tft.print(ROOM_CODE);
      
      // Mapel
      tft.setCursor(infoX, infoY + lineHeight * 2);
      tft.print(fitText(currentSchedule.subject_name, 20));
      
      // Guru
      tft.setCursor(infoX, infoY + lineHeight * 3);
      tft.print(fitText(currentSchedule.teacher_name, 20));
      
      // Jam
      tft.setCursor(infoX, infoY + lineHeight * 4);
      tft.print(currentSchedule.start_time + "-" + currentSchedule.end_time);
      
      // Countdown refresh
      tft.setTextColor(COLOR_WARN);
      tft.setCursor(infoX, infoY + lineHeight * 6);
      tft.print(String(qrCountdown) + "s");
      
      displayFooter();
      return;
    }
  }
  
  // Fallback jika QR belum ready
  drawStringCenter("Loading QR...", 80, 2, COLOR_WARN);
  drawStringCenter(fitText(currentSchedule.subject_name, 26), 120, 2, COLOR_FG);
  drawStringCenter(fitText(currentSchedule.teacher_name, 26), 150, 2, COLOR_FG);
  displayFooter();
}

void displayClassActive() {
  tft.fillScreen(COLOR_BG);
  qrOnScreen = false;

  if (qrShowable()) {
    int qrSize = 200;  // QR 200x200px (dari 180)
    int qrX = 8;       // Margin kiri lebih kecil
    int qrY = 30;      // Margin atas lebih kecil
    
    int usedPx = 0;
    if (drawQRCode(currentQRToken, qrX, qrY, qrSize, qrSize, &usedPx)) {
      // Panel info di kanan QR
      int infoX = qrX + qrSize + 8;  // Jarak lebih dekat
      int infoY = 45;
      int lineHeight = 16;  // Line height lebih rapat
      bool isExit = (qrTokenType == "exit");
      
      tft.setTextSize(2);
      tft.setTextColor(isExit ? COLOR_WARN : COLOR_OK);
      tft.setCursor(infoX, infoY);
      tft.print(isExit ? "EXIT" : "ENTRY");
      
      tft.setTextSize(1);
      tft.setTextColor(COLOR_FG);
      
      // Room code
      tft.setCursor(infoX, infoY + lineHeight);
      tft.print(ROOM_CODE);
      
      // Mapel
      tft.setCursor(infoX, infoY + lineHeight * 2);
      tft.print(fitText(currentSchedule.subject_name, 20));
      
      // Guru
      tft.setCursor(infoX, infoY + lineHeight * 3);
      tft.print(fitText(currentSchedule.teacher_name, 20));
      
      // Jam
      tft.setCursor(infoX, infoY + lineHeight * 4);
      tft.print(currentSchedule.start_time + "-" + currentSchedule.end_time);
      
      // Countdown refresh
      tft.setTextColor(COLOR_WARN);
      tft.setCursor(infoX, infoY + lineHeight * 6);
      tft.print(String(qrCountdown) + "s");
      
      displayFooter();
      return;
    }
  }

  drawStringCenter("NO QR", 80, 4, COLOR_ERR);
  drawStringCenter("Waiting for token...", 130, 2, COLOR_FG);
  displayFooter();
}

// Bagian dinamis layar mengajar: durasi + sisa waktu. Dipanggil tiap detik.
void drawTeachingDynamic() {
  // Durasi = offset saat scan terdeteksi + waktu berjalan (millis, monotonik)
  long elapsed = teachingOffsetSec + (long)((millis() - teachingStartMillis) / 1000UL);
  if (elapsed < 0) elapsed = 0;
  int h = elapsed / 3600;
  int m = (elapsed % 3600) / 60;
  int s = elapsed % 60;

  char buf[24];
  snprintf(buf, sizeof(buf), "Durasi: %02d:%02d:%02d", h, m, s);
  tft.fillRect(0, 185, SCREEN_WIDTH, 16, COLOR_BG);
  tft.setTextColor(COLOR_WARN);
  tft.setTextSize(2);
  tft.setCursor(8, 185);
  tft.print(buf);

  // Info sisa waktu sampai EXIT QR
  int minsUntilEnd = minutesUntilEnd();

  tft.fillRect(0, 205, SCREEN_WIDTH, 10, COLOR_BG);
  tft.setTextSize(1);
  tft.setCursor(8, 205);
  if (minsUntilEnd > 5) {
    tft.setTextColor(COLOR_FG);
    tft.print("EXIT QR dalam " + String(minsUntilEnd - 5) + " menit");
  } else if (minsUntilEnd > 0) {
    tft.setTextColor(COLOR_WARN);
    tft.print("EXIT QR segera muncul...");
  } else {
    tft.setTextColor(COLOR_ERR);
    tft.print("Waktu habis!");
  }
}

// Tampilan saat guru sedang mengajar (setelah scan)
void displayTeaching() {
  tft.fillScreen(COLOR_BG);
  displayHeader();

  // Status bar hijau
  tft.fillRect(0, HEADER_H, SCREEN_WIDTH, 40, COLOR_OK);
  tft.setTextColor(COLOR_BG);
  tft.setTextSize(2);
  tft.setCursor(8, HEADER_H + 10);
  tft.print("SEDANG MENGAJAR");

  // Nama guru
  tft.setTextColor(COLOR_FG);
  tft.setTextSize(2);
  tft.setCursor(8, 85);
  tft.print("Guru:");
  tft.setTextColor(COLOR_OK);
  tft.setCursor(8, 108);
  tft.print(fitText(teacherName, 26));

  // Mapel & kelas
  tft.setTextColor(COLOR_FG);
  tft.setTextSize(1);
  tft.setCursor(8, 140);
  tft.print("Mapel: " + fitText(currentSchedule.subject_name, 35));
  tft.setCursor(8, 155);
  tft.print("Kelas: " + fitText(currentSchedule.grade_name, 35));
  if (actualScanTime.length() >= 5) {
    tft.setCursor(8, 170);
    tft.print("Scan: " + actualScanTime.substring(0, 5));
  }

  drawTeachingDynamic();
  displayFooter();
}

void displayClassEnded() {
  tft.fillScreen(COLOR_BG);
  displayHeader();

  drawStringCenter("CLASS ENDED", 70, 3, COLOR_WARN);
  drawStringCenter(fitText(currentSchedule.subject_name, 26), 120, 2, COLOR_FG);
  drawStringCenter("See you next time!", 160, 2, COLOR_OK);

  displayFooter();
}

void displayTeacherAbsent() {
  tft.fillScreen(COLOR_BG);
  displayHeader();

  drawStringCenter("TEACHER ABSENT", 70, 3, COLOR_ERR);
  drawStringCenter(fitText(currentSchedule.subject_name, 26), 120, 2, COLOR_FG);
  drawStringCenter("Admin notified", 160, 2, COLOR_FG);

  displayFooter();
}

void updateDisplay() {
  String sig = String((int)currentState) + "|" + currentQRToken + "|" + qrTokenType + "|" +
               currentSchedule.id + "|" + nextSchedule.id + "|" + (qrShowable() ? "1" : "0") + "|" +
               String(teacherScanned ? "1" : "0") + "|" + teacherName;

  if (sig != lastScreenSig) {
    lastScreenSig = sig;
    qrOnScreen = false;

    switch (currentState) {
      case STATE_IDLE:           displayIdle();          break;
      case STATE_PRE_CLASS:      displayPreClass();      break;
      case STATE_CLASS_ACTIVE:   displayClassActive();   break;
      case STATE_TEACHING:       displayTeaching();      break;
      case STATE_CLASS_ENDED:    displayClassEnded();    break;
      case STATE_TEACHER_ABSENT: displayTeacherAbsent(); break;
      case STATE_EARLY_REQUEST:  displayPreClass();      break;
    }
  } else {
    if (currentState == STATE_CLASS_ACTIVE && qrOnScreen) drawQRDynamic();
    else if (currentState == STATE_TEACHING) {
      // Hanya refresh durasi + footer tiap detik (tanpa fillScreen, tidak berkedip)
      drawTeachingDynamic();
      displayFooter();
    }
    else displayFooter();
  }
  yield();
}

// ==================== State Machine Logic ====================
void processState() {
  // Saat mengajar: tunggu sampai waktunya EXIT QR
  if (currentState == STATE_TEACHING) {
    int minsLeft = minutesUntilEnd();
    if (minsLeft <= 5 && minsLeft > 0) {
      currentState = STATE_CLASS_ACTIVE;
      hasValidToken = false;  // paksa ambil token baru
      qrTokenType = "exit";
      Serial.printf("[STATE] Switching to EXIT QR (%d min until end)\n", minsLeft);
      // lanjut ke bawah agar token EXIT langsung diambil
    } else if (minsLeft <= 0) {
      currentState = STATE_CLASS_ENDED;
      hasValidToken = false;
      Serial.println("[STATE] Class time over while teaching -> CLASS_ENDED");
      return;
    } else {
      return;
    }
  }

  bool tokenNeeded = false;
  String targetType = "";
  String targetScheduleId = "";

  bool tokenExpired = false;
  if (hasValidToken && tokenGeneratedAt > 0) {
    unsigned long elapsed = (millis() - tokenGeneratedAt) / 1000;
    if (elapsed >= TOKEN_EXPIRY_SECONDS) {
      tokenExpired = true;
      hasValidToken = false;
      Serial.printf("[TOKEN] Expired after %lu seconds, will refresh\n", elapsed);
    }
  }

  // Cek ke backend apakah guru sudah scan QR ENTRY
  // HANYA cek saat CLASS_ACTIVE dengan token ENTRY (belum scan)
  if (currentState == STATE_CLASS_ACTIVE && !teacherScanned && qrTokenType == "entry") {
    Serial.println("[SCAN] Checking last-scan endpoint...");
    if (checkTeacherScanned()) {
      teacherScanned = true;
      currentState = STATE_TEACHING;
      startTeachingTimer();
      Serial.printf("[STATE] Teacher scanned! Transition to TEACHING (teacher: %s, scan: %s)\n", teacherName.c_str(), actualScanTime.c_str());
      return;
    } else {
      Serial.println("[SCAN] checkTeacherScanned returned false");
    }
  }

  switch (currentState) {
    case STATE_PRE_CLASS:
      // PRE_CLASS bisa berarti 2 hal:
      // 1. Belum mulai (nextSchedule ada) -> ambil dari nextSchedule
      // 2. Sudah waktunya tapi belum scan (currentSchedule ada) -> ambil dari currentSchedule
      if (!hasValidToken || tokenExpired) {
        tokenNeeded = true;
        targetType = "entry";
        if (currentSchedule.id.length() > 0) {
          // Sudah waktunya mapel ini, tapi belum scan
          targetScheduleId = currentSchedule.id;
          Serial.println("[TOKEN] PRE_CLASS: using currentSchedule (sudah waktunya tapi belum scan)");
        } else if (nextSchedule.id.length() > 0) {
          // Belum waktunya, ini early preparation
          targetScheduleId = nextSchedule.id;
          Serial.println("[TOKEN] PRE_CLASS: using nextSchedule (belum waktunya)");
        } else {
          Serial.println("[TOKEN] PRE_CLASS: no schedule ID available");
        }
      }
      break;

    case STATE_CLASS_ACTIVE: {
      int minsLeft = minutesUntilEnd();
      bool shouldSwitchToExit = (minsLeft <= 5 && minsLeft > 0);

      if (!hasValidToken || tokenExpired) {
        tokenNeeded = true;
        targetType = shouldSwitchToExit ? "exit" : "entry";
        targetScheduleId = currentSchedule.id;
      } else if (qrTokenType == "entry" && shouldSwitchToExit) {
        tokenNeeded = true;
        targetType = "exit";
        targetScheduleId = currentSchedule.id;
        Serial.printf("[STATE] Switching to EXIT token (%d min until end)\n", minsLeft);
      }
      break;
    }

    case STATE_TEACHING:
      break;

    case STATE_CLASS_ENDED:
      hasValidToken = false;
      teacherScanned = false;
      break;

    case STATE_TEACHER_ABSENT:
      hasValidToken = false;
      break;

    case STATE_EARLY_REQUEST:
      if (!hasValidToken || tokenExpired) {
        tokenNeeded = true;
        targetType = "entry";
        targetScheduleId = currentSchedule.id;
      }
      break;

    case STATE_IDLE:
      hasValidToken = false;
      teacherScanned = false;
      break;
  }

  if (tokenNeeded && targetScheduleId.length() > 0) {
    if (fetchAutoToken(targetScheduleId, targetType)) {
      tokenGeneratedAt = millis();
      Serial.printf("Token fetched: %s for schedule %s\n", targetType.c_str(), targetScheduleId.c_str());
    }
  }
}

// ==================== Time-based transition ====================
bool shouldForceClassActive = false;
bool shouldForcePreClass = false;

void checkTimeBasedTransition() {
  if (currentState != STATE_IDLE || nextSchedule.id.length() == 0) return;

  long nowSec = getNowSecondsWIB();
  long nextSec = timeStrToSeconds(nextSchedule.start_time);
  if (nowSec < 0 || nextSec < 0) return;

  int currentTotalMin = (int)(nowSec / 60);
  int nextTotalMin = (int)(nextSec / 60);

  if (currentTotalMin >= nextTotalMin) {
    Serial.printf("[INSTANT] now=%d >= next=%d, flagging CLASS_ACTIVE\n", currentTotalMin, nextTotalMin);
    shouldForceClassActive = true;
  } else if (currentTotalMin >= nextTotalMin - 2) {
    Serial.printf("[INSTANT] now=%d near next=%d, flagging PRE_CLASS\n", currentTotalMin, nextTotalMin);
    shouldForcePreClass = true;
  }
}

// ==================== Setup ====================
void setup() {
  Serial.begin(115200);
  Serial.println("\n=== SIPGURU ESP32 ===");

  Wire.begin(21, 22);  // I2C pins for Wokwi ESP32

  if (rtc.begin()) {
    rtcAvailable = true;
    Serial.println("RTC DS1307 ditemukan!");
    if (!rtc.isrunning()) {
      rtc.adjust(DateTime(F(__DATE__), F(__TIME__)));
    }
  } else {
    rtcAvailable = false;
    Serial.println("RTC DS1307 tidak ditemukan!");
  }

  tft.begin();
  tft.setRotation(1);
  tft.fillScreen(COLOR_BG);
  tft.setTextColor(COLOR_FG);
  tft.setTextSize(2);
  tft.setCursor(10, 10);
  tft.println("SIPGURU");
  tft.setCursor(10, 35);
  tft.println("Booting...");

  connectWiFi();
  syncNTP();
  registerDevice();
  setupCallbackServer();

  Serial.println("Fetching initial state...");
  if (fetchRoomState()) {
    processState();
  }
  updateDisplay();

  lastPollTime = millis();
  Serial.println("Setup complete!");
  Serial.println("Device IP: " + WiFi.localIP().toString());
  Serial.println("Callback URL: http://" + WiFi.localIP().toString() + "/callback");
}

// ==================== Loop ====================
unsigned long lastDisplayUpdate = 0;
const int DISPLAY_UPDATE_INTERVAL = 1000;

void loop() {
  server.handleClient();
  yield();

  unsigned long now = millis();

  checkTimeBasedTransition();

  if (shouldForceClassActive) {
    shouldForceClassActive = false;
    Serial.println("[TRANSITION] Forcing CLASS_ACTIVE via flag");
    currentState = STATE_CLASS_ACTIVE;
    currentSchedule = nextSchedule;
    hasValidToken = false;
  }

  if (shouldForcePreClass) {
    shouldForcePreClass = false;
    Serial.println("[TRANSITION] Forcing PRE_CLASS via flag");
    currentState = STATE_PRE_CLASS;
    currentSchedule = nextSchedule;
    hasValidToken = false;
  }

  if (now - lastPollTime >= 5000) {
    lastPollTime = now;

    if (WiFi.status() == WL_CONNECTED) {
      Serial.println("Polling room state...");

      if (fetchRoomState()) {
        processState();
      } else {
        Serial.println("Poll failed, keeping current display");
      }
    } else {
      Serial.println("WiFi not connected, skipping poll");
      connectWiFi();
    }
    yield();
  }

  if (!hasValidToken && currentSchedule.id.length() > 0) {
    if (currentState == STATE_PRE_CLASS || currentState == STATE_CLASS_ACTIVE) {
      Serial.println("[LOOP] Fetching token for current state...");
      processState();
    }
  }

  if (now - lastDisplayUpdate >= DISPLAY_UPDATE_INTERVAL) {
    lastDisplayUpdate = now;

    if (hasValidToken) {
      qrCountdown--;
      if (qrCountdown <= 0) {
        qrCountdown = QR_DISPLAY_TIME / 1000;
        hasValidToken = false;
      }
    }

    updateDisplay();
  }

  yield();
  delay(50);
}
