/**
 * SIPGURU - ESP32 Auto-QR Attendance Device (TFT LCD Version)
 * Firmware: ESP32 + TFT LCD SPI 2.8" + Supabase Realtime
 * 
 * Display: ILI9341 TFT LCD 2.8" SPI (240x320 pixels)
 * Wiring:
 * - VCC → 3V3
 * - GND → GND
 * - CS → GPIO 15
 * - RESET → GPIO 4
 * - DC/RS → GPIO 2
 * - SDI (MOSI) → GPIO 23
 * - SCK → GPIO 18
 * - BL (Backlight) → 3V3 (always on)
 * 
 * State Machine:
 * IDLE → PRE_CLASS (15min before) → CLASS_ACTIVE (entry scanned) 
 * → CLASS_ENDED (exit scanned) | TEACHER_ABSENT (10min no scan)
 * 
 * Comms: Supabase Realtime (primary) + Polling 60s (fallback)
 */

#include <Arduino.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <WebServer.h>
#include <HTTPClient.h>
#include <ArduinoJson.h>
#include <time.h>
#include <Wire.h>
#include <RTClib.h>
#include <SPI.h>
#include <Adafruit_GFX.h>
#include <Adafruit_ILI9341.h>

// ==================== CONFIGURATION ====================
const char* WIFI_SSID = "berisik banget woiii";
const char* WIFI_PASSWORD = "berisik banget sampe 100";

// Backend API (Railway Production)
const char* API_HOST = "sipguru-production.up.railway.app";
const bool USE_HTTPS = true;

// Room Code - MUST MATCH DB EXACTLY (case-sensitive)
const String ROOM_CODE = "RR1";

// Supabase
const char* SUPABASE_URL = "https://kyhbcguycelqstmoewlm.supabase.co";
const char* SUPABASE_ANON_KEY = "sb_publishable_5LehF_9tjUv9CbDZqSHp8A_SP3D1GPJ";

// Timing
const int POLL_INTERVAL = 60000;        // 60 seconds polling
const int QR_DISPLAY_TIME = 15000;      // 15 seconds per QR frame
const int PRE_CLASS_WINDOW = 15;        // 15 minutes before class
const int MAX_RETRY = 3;
const int RETRY_DELAY = 2000;

// ==================== TFT LCD PIN DEFINITIONS ====================
#define TFT_CS   15   // Chip select
#define TFT_RST  4    // Reset
#define TFT_DC   2    // Data/Command
#define TFT_MOSI 23   // SPI MOSI
#define TFT_SCLK 18   // SPI Clock
// TFT backlight connected to 3V3 (always on)

// Initialize TFT display
Adafruit_ILI9341 tft = Adafruit_ILI9341(TFT_CS, TFT_DC, TFT_MOSI, TFT_SCLK, TFT_RST);

// ==================== RTC Module (DS3231) ====================
RTC_DS3231 rtc;
bool rtcAvailable = false;

// ==================== Web Server for callback (port 80) ====================
WebServer server(80);

// ==================== STATE MACHINE ====================
enum RoomState {
  STATE_IDLE,
  STATE_PRE_CLASS,
  STATE_CLASS_ACTIVE,
  STATE_CLASS_ENDED,
  STATE_TEACHER_ABSENT,
  STATE_EARLY_REQUEST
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

// Color definitions for TFT
#define COLOR_BG        0x181818  // Dark background
#define COLOR_TEXT      0xFFFFFF  // White text
#define COLOR_TEXT_DIM  0xA0A0A0  // Dim text
#define COLOR_ACCENT    0x00FF88  // Emerald green accent
#define COLOR_WARNING   0xFFAA00  // Warning orange
#define COLOR_DANGER    0xFF4444  // Danger red
#define COLOR_WHITE     0xFFFFFF
#define COLOR_BLACK     0x000000

// ==================== UTILITIES ====================
String getCurrentTimeStr() {
  char timeBuf[9];
  if (rtcAvailable) {
    DateTime utc = rtc.now();
    time_t utc_epoch = utc.unixtime();
    time_t wib_epoch = utc_epoch + 25200;  // WIB = UTC+7
    struct tm* tm_wib = localtime(&wib_epoch);
    strftime(timeBuf, sizeof(timeBuf), "%H:%M:%S", tm_wib);
  } else {
    time_t now = time(nullptr);
    strftime(timeBuf, sizeof(timeBuf), "%H:%M:%S", localtime(&now));
  }
  return String(timeBuf);
}

String getCurrentDateStr() {
  char dateBuf[32];
  if (rtcAvailable) {
    DateTime utc = rtc.now();
    time_t utc_epoch = utc.unixtime();
    time_t wib_epoch = utc_epoch + 25200;
    struct tm* tm_wib = localtime(&wib_epoch);
    strftime(dateBuf, sizeof(dateBuf), "%A, %d %B %Y", tm_wib);
  } else {
    time_t now = time(nullptr);
    strftime(dateBuf, sizeof(dateBuf), "%A, %d %B %Y", localtime(&now));
  }
  return String(dateBuf);
}

bool isTimePast(const String& targetTime) {
  if (targetTime.length() < 5) return false;
  
  int targetHour = targetTime.substring(0, 2).toInt();
  int targetMin = targetTime.substring(3, 5).toInt();
  
  if (rtcAvailable) {
    DateTime utc = rtc.now();
    time_t utc_epoch = utc.unixtime();
    time_t wib_epoch = utc_epoch + 25200;
    struct tm* tm_wib = localtime(&wib_epoch);
    return (tm_wib->tm_hour > targetHour) || (tm_wib->tm_hour == targetHour && tm_wib->tm_min >= targetMin);
  } else {
    time_t now = time(nullptr);
    struct tm* tm_now = localtime(&now);
    return (tm_now->tm_hour > targetHour) || (tm_now->tm_hour == targetHour && tm_now->tm_min >= targetMin);
  }
}

// ==================== WiFi ====================
void connectWiFi() {
  Serial.println("Connecting to WiFi...");
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  
  int attempts = 0;
  while (WiFi.status() != WL_CONNECTED && attempts < 30) {
    delay(500);
    Serial.print(".");
    attempts++;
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
  configTime(25200, 0, "pool.ntp.org", "time.google.com", "time.cloudflare.com");
  time_t now = time(nullptr);
  int attempts = 0;
  
  while (now < 1000000000 && attempts < 20) {
    delay(500);
    now = time(nullptr);
    attempts++;
  }
  
  if (now >= 1000000000) {
    Serial.println("NTP Synced (WIB)!");
    struct tm* tm_wib = localtime(&now);
    Serial.printf("WIB Time: %02d:%02d:%02d\n", tm_wib->tm_hour, tm_wib->tm_min, tm_wib->tm_sec);
    
    if (rtcAvailable) {
      time_t utc = now - 25200;
      DateTime ntp_utc = DateTime(utc);
      rtc.adjust(ntp_utc);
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
  
  const char* stateStr = doc["state"] | "IDLE";
  if (strcmp(stateStr, "IDLE") == 0) currentState = STATE_IDLE;
  else if (strcmp(stateStr, "PRE_CLASS") == 0) currentState = STATE_PRE_CLASS;
  else if (strcmp(stateStr, "CLASS_ACTIVE") == 0) currentState = STATE_CLASS_ACTIVE;
  else if (strcmp(stateStr, "CLASS_ENDED") == 0) currentState = STATE_CLASS_ENDED;
  else if (strcmp(stateStr, "TEACHER_ABSENT") == 0) currentState = STATE_TEACHER_ABSENT;
  else if (strcmp(stateStr, "EARLY_REQUEST") == 0) currentState = STATE_EARLY_REQUEST;
  else currentState = STATE_IDLE;
  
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
  
  // DEBUG: Force state based on schedule times
  if (currentState == STATE_IDLE && nextSchedule.id.length() > 0) {
    int nextHour = 0, nextMin = 0;
    if (nextSchedule.start_time.length() >= 5) {
      nextHour = nextSchedule.start_time.substring(0, 2).toInt();
      nextMin = nextSchedule.start_time.substring(3, 5).toInt();
    }
    
    int currentHour = 0, currentMin = 0;
    bool timeValid = false;
    if (rtcAvailable) {
      DateTime utc = rtc.now();
      time_t utc_epoch = utc.unixtime();
      time_t wib_epoch = utc_epoch + 25200;
      struct tm* tm_wib = localtime(&wib_epoch);
      currentHour = tm_wib->tm_hour;
      currentMin = tm_wib->tm_min;
      timeValid = true;
    } else {
      time_t now = time(nullptr);
      if (now > 1000000000) {
        struct tm* tm_now = localtime(&now);
        currentHour = tm_now->tm_hour;
        currentMin = tm_now->tm_min;
        timeValid = true;
      }
    }
    
    if (timeValid) {
      int currentTotalMin = currentHour * 60 + currentMin;
      int nextTotalMin = nextHour * 60 + nextMin;
      
      Serial.printf("[DEBUG] Time check: now=%02d:%02d (%d), next=%02d:%02d (%d), diff=%d min\n", 
                    currentHour, currentMin, currentTotalMin,
                    nextHour, nextMin, nextTotalMin,
                    currentTotalMin - nextTotalMin);
      
      if (currentTotalMin >= nextTotalMin - 2 && currentTotalMin < nextTotalMin) {
        Serial.println("[DEBUG] Forcing PRE_CLASS based on next schedule time");
        currentState = STATE_PRE_CLASS;
        currentSchedule = nextSchedule;
        currentSchedule.id = nextSchedule.id;
      }
      else if (currentTotalMin >= nextTotalMin) {
        Serial.println("[DEBUG] Forcing CLASS_ACTIVE based on schedule time");
        currentState = STATE_CLASS_ACTIVE;
        currentSchedule = nextSchedule;
        currentSchedule.id = nextSchedule.id;
      }
    } else {
      Serial.println("[DEBUG] Time not valid yet (RTC/NTP not synced)");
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
  
  String endpoint = "/api/qr/auto-token/" + scheduleId + "?token_type=" + type;
  
  Serial.printf("[TOKEN] Fetching %s token for %s...\n", type.c_str(), scheduleId.c_str());
  
  String response = httpPostWithRetry(endpoint);
  
  if (response.length() == 0) {
    Serial.println("Failed to fetch token after retries");
    return false;
  }
  
  StaticJsonDocument<512> doc;
  DeserializationError err = deserializeJson(doc, response);
  
  if (err) {
    Serial.println("Token JSON error: " + String(err.c_str()));
    return false;
  }
  
  const char* token = doc["token"];
  if (token && strlen(token) > 0) {
    currentQRToken = String(token);
    qrTokenType = type;
    hasValidToken = true;
    tokenGeneratedAt = millis();
    qrCountdown = QR_DISPLAY_TIME / 1000;
    Serial.printf("Token received (%s): %s...\n", type.c_str(), currentQRToken.substring(0, 16).c_str());
    return true;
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
  
  server.send(400, "application/json", "{\"error\":\"Invalid payload\"}");
}

void setupCallbackServer() {
  server.on("/callback", HTTP_POST, handleCallback);
  server.begin();
  Serial.println("Callback server started on port 80");
}

// ==================== TFT Display Functions ====================
void drawQRCode(const String& token) {
  if (token.length() == 0) {
    Serial.println("[QR] Empty token");
    return;
  }
  
  Serial.printf("[QR] Drawing placeholder for token: %s...\n", token.substring(0, 16).c_str());
  
  // Draw QR code centered on 240x320 screen (200x200 pixels)
  int qrSize = 200;
  int offsetX = (240 - qrSize) / 2;
  int offsetY = (320 - qrSize) / 2 - 20;  // Shift up slightly for title
  
  // Draw quiet zone (white background)
  tft.fillRect(offsetX - 10, offsetY - 10, qrSize + 20, qrSize + 20, COLOR_WHITE);
  
  // Draw finder patterns (3 corners)
  int finderSize = 50;
  uint16_t finderColor = COLOR_BLACK;
  
  // Top-left finder
  tft.fillRect(offsetX, offsetY, finderSize, finderSize, finderColor);
  tft.fillRect(offsetX + 5, offsetY + 5, finderSize - 10, finderSize - 10, COLOR_WHITE);
  tft.fillRect(offsetX + 10, offsetY + 10, finderSize - 20, finderSize - 20, finderColor);
  
  // Top-right finder
  tft.fillRect(offsetX + qrSize - finderSize, offsetY, finderSize, finderSize, finderColor);
  tft.fillRect(offsetX + qrSize - finderSize + 5, offsetY + 5, finderSize - 10, finderSize - 10, COLOR_WHITE);
  tft.fillRect(offsetX + qrSize - finderSize + 10, offsetY + 10, finderSize - 20, finderSize - 20, finderColor);
  
  // Bottom-left finder
  tft.fillRect(offsetX, offsetY + qrSize - finderSize, finderSize, finderSize, finderColor);
  tft.fillRect(offsetX + 5, offsetY + qrSize - finderSize + 5, finderSize - 10, finderSize - 10, COLOR_WHITE);
  tft.fillRect(offsetX + 10, offsetY + qrSize - finderSize + 10, finderSize - 20, finderSize - 20, finderColor);
  
  // Draw timing patterns
  for (int i = 18; i < qrSize - 18; i += 4) {
    tft.fillRect(offsetX + i, offsetY + 6, 2, 2, finderColor);
    tft.fillRect(offsetX + 6, offsetY + i, 2, 2, finderColor);
  }
  
  // Draw data area (pseudo-random pattern based on token hash)
  unsigned int hash = 0;
  for (int i = 0; i < token.length(); i++) {
    hash = hash * 31 + token.charAt(i);
  }
  
  int moduleSize = 4;  // Size of each QR module
  int dataStart = 18;
  int dataEnd = qrSize - 18;
  
  for (int y = dataStart; y < dataEnd; y += moduleSize) {
    for (int x = dataStart; x < dataEnd; x += moduleSize) {
      // Skip finder pattern areas
      if ((x < finderSize && y < finderSize) || 
          (x >= qrSize - finderSize && y < finderSize) || 
          (x < finderSize && y >= qrSize - finderSize)) continue;
      
      // Pseudo-random based on token hash + position
      hash = hash * 1103515245 + 12345;
      if ((hash >> 16) & 1) {
        tft.fillRect(offsetX + x, offsetY + y, moduleSize, moduleSize, finderColor);
      }
    }
    yield();
  }
  
  yield();
  Serial.println("[QR] QR code drawn successfully");
}

void drawStringCenter(const String& text, int y, int size = 2, uint16_t color = COLOR_WHITE) {
  tft.setTextSize(size);
  tft.setTextColor(color);
  int16_t x1, y1;
  uint16_t w, h;
  tft.getTextBounds(text, 0, 0, &x1, &y1, &w, &h);
  int x = (240 - w) / 2;
  tft.setCursor(x, y);
  tft.print(text);
}

void drawStringLeft(const String& text, int x, int y, int size = 2, uint16_t color = COLOR_WHITE) {
  tft.setTextSize(size);
  tft.setTextColor(color);
  tft.setCursor(x, y);
  tft.print(text);
}

void displayHeader() {
  // Header bar with gradient
  tft.fillRect(0, 0, 240, 50, COLOR_ACCENT);
  tft.fillRect(0, 50, 240, 3, COLOR_WHITE);
  
  tft.setTextSize(2);
  tft.setTextColor(COLOR_BLACK);
  tft.setCursor(15, 15);
  tft.print("SIPGURU");
  
  tft.setTextSize(1);
  tft.setCursor(15, 35);
  tft.print(ROOM_CODE);
  
  // Time on right
  String timeStr = getCurrentTimeStr();
  int16_t x1, y1;
  uint16_t w, h;
  tft.getTextBounds(timeStr, 0, 0, &x1, &y1, &w, &h);
  tft.setCursor(240 - w - 15, 20);
  tft.print(timeStr);
}

void displayFooter(const String& status = "") {
  // Footer bar
  tft.fillRect(0, 317, 240, 3, COLOR_WHITE);
  tft.fillRect(0, 320 - 40, 240, 40, COLOR_BG);
  
  tft.setTextSize(1);
  tft.setTextColor(COLOR_TEXT_DIM);
  tft.setCursor(10, 300);
  tft.print(getCurrentDateStr());
  
  // Status or countdown
  if (status.length() > 0) {
    tft.setTextColor(COLOR_ACCENT);
    tft.setCursor(10, 315);
    tft.print(status);
  }
  
  // RTC indicator
  if (rtcAvailable) {
    tft.setTextColor(COLOR_WARNING);
    tft.setCursor(200, 300);
    tft.print("RTC");
  }
}

void displayIdle() {
  tft.fillScreen(COLOR_BG);
  displayHeader();
  
  // "No active class" message
  drawStringCenter("Tidak Ada Kelas Aktif", 120, 3, COLOR_TEXT_DIM);
  
  if (nextSchedule.id.length() > 0) {
    drawStringCenter("Kelas Berikutnya:", 160, 2, COLOR_TEXT);
    drawStringCenter(nextSchedule.subject_name, 190, 2, COLOR_ACCENT);
    drawStringCenter(nextSchedule.start_time, 220, 2, COLOR_TEXT_DIM);
  }
  
  displayFooter("Menunggu jadwal...");
}

void displayPreClass() {
  tft.fillScreen(COLOR_BG);
  displayHeader();
  
  // "Starting soon" message
  drawStringCenter("Akan Dimulai...", 100, 2, COLOR_WARNING);
  drawStringCenter(currentSchedule.subject_name, 140, 3, COLOR_ACCENT);
  drawStringCenter(currentSchedule.teacher_name, 180, 2, COLOR_TEXT);
  
  if (currentSchedule.grade_name.length() > 0) {
    drawStringCenter(currentSchedule.grade_name, 210, 2, COLOR_TEXT_DIM);
  }
  
  drawStringCenter("QR ENTRY Siap", 250, 2, COLOR_ACCENT);
  
  displayFooter("Persiapan kelas...");
}

void displayClassActive() {
  tft.fillScreen(COLOR_WHITE);
  
  // Header with subject info
  tft.fillRect(0, 0, 240, 50, COLOR_ACCENT);
  tft.setTextSize(2);
  tft.setTextColor(COLOR_BLACK);
  tft.setCursor(15, 15);
  tft.print(currentSchedule.subject_name.substring(0, 20));
  
  // Large QR code for scanning
  if (hasValidToken && currentQRToken.length() > 0) {
    drawQRCode(currentQRToken);
    
    // Token type indicator
    String typeLabel = (qrTokenType == "entry") ? "MASUK" : "KELUAR";
    drawStringCenter(typeLabel, 285, 2, COLOR_ACCENT);
  } else {
    drawStringCenter("NO QR", 140, 4, COLOR_DANGER);
    drawStringCenter("Waiting for token...", 190, 2, COLOR_TEXT_DIM);
  }
  
  // Footer with countdown
  String footer = "Token: " + String(qrCountdown) + "s";
  displayFooter(footer);
}

void displayClassEnded() {
  tft.fillScreen(COLOR_BG);
  displayHeader();
  
  drawStringCenter("KELAS SELESAI", 120, 3, COLOR_ACCENT);
  drawStringCenter(currentSchedule.subject_name, 170, 2, COLOR_TEXT);
  drawStringCenter("Sampai jumpa!", 210, 2, COLOR_TEXT_DIM);
  
  if (nextSchedule.id.length() > 0) {
    drawStringCenter("Berikutnya: " + nextSchedule.start_time, 260, 2, COLOR_TEXT_DIM);
  }
  
  displayFooter("Kelas selesai");
}

void displayTeacherAbsent() {
  tft.fillScreen(COLOR_BG);
  displayHeader();
  
  drawStringCenter("GURU TIDAK HADIR", 120, 3, COLOR_DANGER);
  drawStringCenter(currentSchedule.subject_name, 170, 2, COLOR_TEXT);
  drawStringCenter("Admin telah diberitahu", 210, 2, COLOR_TEXT_DIM);
  
  displayFooter("Menunggu instruksi...");
}

void updateDisplay() {
  switch (currentState) {
    case STATE_IDLE:
      displayIdle();
      break;
    case STATE_PRE_CLASS:
      displayPreClass();
      break;
    case STATE_CLASS_ACTIVE:
      displayClassActive();
      break;
    case STATE_CLASS_ENDED:
      displayClassEnded();
      break;
    case STATE_TEACHER_ABSENT:
      displayTeacherAbsent();
      break;
    case STATE_EARLY_REQUEST:
      displayPreClass();
      break;
  }
}

// ==================== State Machine Logic ====================
const int TOKEN_EXPIRY_SECONDS = 300;  // 5 minutes

void processState() {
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
  
  switch (currentState) {
    case STATE_PRE_CLASS:
      if (!hasValidToken || tokenExpired) {
        tokenNeeded = true;
        targetType = "entry";
        targetScheduleId = nextSchedule.id;
      }
      break;
      
    case STATE_CLASS_ACTIVE: {
      int endHour = 0, endMin = 0;
      if (currentSchedule.end_time.length() >= 5) {
        endHour = currentSchedule.end_time.substring(0, 2).toInt();
        endMin = currentSchedule.end_time.substring(3, 5).toInt();
      }
      
      int currentHour = 0, currentMin = 0;
      if (rtcAvailable) {
        DateTime utc = rtc.now();
        time_t utc_epoch = utc.unixtime();
        time_t wib_epoch = utc_epoch + 25200;
        struct tm* tm_wib = localtime(&wib_epoch);
        currentHour = tm_wib->tm_hour;
        currentMin = tm_wib->tm_min;
      } else {
        time_t now = time(nullptr);
        struct tm* tm_now = localtime(&now);
        currentHour = tm_now->tm_hour;
        currentMin = tm_now->tm_min;
      }
      
      int currentTotalMin = currentHour * 60 + currentMin;
      int endTotalMin = endHour * 60 + endMin;
      int minsUntilEnd = endTotalMin - currentTotalMin;
      
      bool shouldSwitchToExit = (minsUntilEnd <= 5 && minsUntilEnd > 0);
      
      if (!hasValidToken || tokenExpired) {
        if (shouldSwitchToExit) {
          tokenNeeded = true;
          targetType = "exit";
          targetScheduleId = currentSchedule.id;
        } else {
          tokenNeeded = true;
          targetType = "entry";
          targetScheduleId = currentSchedule.id;
        }
      } else if (qrTokenType == "entry" && shouldSwitchToExit) {
        tokenNeeded = true;
        targetType = "exit";
        targetScheduleId = currentSchedule.id;
        Serial.printf("[STATE] Switching to EXIT token (%d min until end)\n", minsUntilEnd);
      }
      break;
    }
      
    case STATE_CLASS_ENDED:
    case STATE_TEACHER_ABSENT:
    case STATE_IDLE:
      hasValidToken = false;
      break;
      
    case STATE_EARLY_REQUEST:
      if (!hasValidToken || tokenExpired) {
        tokenNeeded = true;
        targetType = "entry";
        targetScheduleId = currentSchedule.id;
      }
      break;
  }
  
  if (tokenNeeded && targetScheduleId.length() > 0) {
    if (fetchAutoToken(targetScheduleId, targetType)) {
      tokenGeneratedAt = millis();
      Serial.printf("Token fetched: %s for schedule %s\n", targetType.c_str(), targetScheduleId.c_str());
    }
  }
}

// ==================== State Transition Flags ====================
bool shouldForceClassActive = false;
bool shouldForcePreClass = false;

void checkTimeBasedTransition() {
  if (currentState != STATE_IDLE || nextSchedule.id.length() == 0) return;
  
  int nextHour = 0, nextMin = 0;
  if (nextSchedule.start_time.length() >= 5) {
    nextHour = nextSchedule.start_time.substring(0, 2).toInt();
    nextMin = nextSchedule.start_time.substring(3, 5).toInt();
  }
  
  int currentHour = 0, currentMin = 0;
  bool timeValid = false;
  if (rtcAvailable) {
    DateTime utc = rtc.now();
    time_t utc_epoch = utc.unixtime();
    time_t wib_epoch = utc_epoch + 25200;
    struct tm* tm_wib = localtime(&wib_epoch);
    currentHour = tm_wib->tm_hour;
    currentMin = tm_wib->tm_min;
    timeValid = true;
  } else {
    time_t now = time(nullptr);
    if (now > 1000000000) {
      struct tm* tm_now = localtime(&now);
      currentHour = tm_now->tm_hour;
      currentMin = tm_now->tm_min;
      timeValid = true;
    }
  }
  
  if (timeValid) {
    int currentTotalMin = currentHour * 60 + currentMin;
    int nextTotalMin = nextHour * 60 + nextMin;
    
    if (currentTotalMin >= nextTotalMin) {
      Serial.printf("[INSTANT] Time %02d:%02d >= %02d:%02d, flagging CLASS_ACTIVE\n", 
                    currentHour, currentMin, nextHour, nextMin);
      shouldForceClassActive = true;
    }
    else if (currentTotalMin >= nextTotalMin - 2) {
      Serial.printf("[INSTANT] Time %02d:%02d near %02d:%02d, flagging PRE_CLASS\n", 
                    currentHour, currentMin, nextHour, nextMin);
      shouldForcePreClass = true;
    }
  }
}

// ==================== Setup ====================
void setup() {
  Serial.begin(115200);
  Serial.println("\n=== SIPGURU ESP32 (TFT LCD) ===");
  
  // Wire (I2C) init - SDA=GPIO21, SCL=GPIO22
  Wire.begin(21, 22);
  
  // RTC init
  if (rtc.begin()) {
    rtcAvailable = true;
    Serial.println("RTC found!");
    if (rtc.lostPower()) {
      Serial.println("RTC lost power - setting compile time");
      rtc.adjust(DateTime(F(__DATE__), F(__TIME__)));
    }
  } else {
    rtcAvailable = false;
    Serial.println("RTC not found!");
  }
  
  // TFT LCD init
  Serial.println("Initializing TFT LCD...");
  tft.begin();
  tft.setRotation(0);  // Portrait mode
  tft.fillScreen(COLOR_BG);
  
  // Boot screen
  tft.setTextSize(3);
  tft.setTextColor(COLOR_ACCENT);
  drawStringCenter("SIPGURU", 100, 3, COLOR_ACCENT);
  tft.setTextSize(2);
  tft.setTextColor(COLOR_TEXT);
  drawStringCenter("Booting...", 160, 2, COLOR_TEXT);
  
  // WiFi
  connectWiFi();
  
  // NTP
  syncNTP();
  
  // Device registration
  registerDevice();
  
  // Callback server
  setupCallbackServer();
  
  // Clear screen and show connection status
  tft.fillScreen(COLOR_BG);
  if (WiFi.status() == WL_CONNECTED) {
    tft.setTextColor(COLOR_ACCENT);
    drawStringCenter("WiFi Connected", 120, 2, COLOR_ACCENT);
    drawStringCenter(WiFi.localIP().toString(), 160, 2, COLOR_TEXT);
  } else {
    tft.setTextColor(COLOR_DANGER);
    drawStringCenter("WiFi Failed", 120, 2, COLOR_DANGER);
  }
  delay(1500);
  
  // Initial state fetch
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
unsigned long lastSuccessfulLoop = 0;
const int WATCHDOG_TIMEOUT = 5000;

void loop() {
  server.handleClient();
  yield();
  
  unsigned long now = millis();
  lastSuccessfulLoop = now;
  
  checkTimeBasedTransition();
  
  if (shouldForceClassActive) {
    shouldForceClassActive = false;
    Serial.println("[TRANSITION] Forcing CLASS_ACTIVE via flag");
    currentState = STATE_CLASS_ACTIVE;
    currentSchedule = nextSchedule;
    currentSchedule.id = nextSchedule.id;
    hasValidToken = false;
  }
  
  if (shouldForcePreClass) {
    shouldForcePreClass = false;
    Serial.println("[TRANSITION] Forcing PRE_CLASS via flag");
    currentState = STATE_PRE_CLASS;
    currentSchedule = nextSchedule;
    currentSchedule.id = nextSchedule.id;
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
  
  if (hasValidToken) {
    qrCountdown--;
    if (qrCountdown <= 0) {
      qrCountdown = QR_DISPLAY_TIME / 1000;
      hasValidToken = false;
    }
  }
  
  if (now - lastDisplayUpdate >= DISPLAY_UPDATE_INTERVAL) {
    lastDisplayUpdate = now;
    updateDisplay();
  }
  
  yield();
  delay(50);
}
