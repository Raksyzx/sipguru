"""Compile and execute unmodified function bodies from canonical ESP32 firmware."""

from pathlib import Path
import re
import subprocess

ROOT = Path(__file__).resolve().parents[2]
FIRMWARE = ROOT / "esp32_firmware_final" / "main.cpp"


def function_body(source: str, name: str) -> str:
    match = re.search(r"^(?:void|bool|int|String)\s+" + re.escape(name) + r"\([^\n]*\)\s*\{", source, re.M)
    if not match:
        raise AssertionError(f"missing production definition: {name}")
    opening = source.index("{", match.start())
    # Mask comments and quoted literals without changing offsets.
    masked = re.sub(r'//[^\n]*|/\*[\s\S]*?\*/|"(?:\\.|[^"\\])*"|\'(?:\\.|[^\'\\])*\'',
                    lambda m: " " * len(m[0]), source)
    depth = 0
    for index in range(opening, len(masked)):
        depth += (masked[index] == "{") - (masked[index] == "}")
        if depth == 0:
            return source[match.start():index + 1]
    raise AssertionError(f"unbalanced production definition: {name}")


SUPPORT = r'''
#include <algorithm>
#include <ctime>
#include <cstring>
#include <cstdlib>
#include <iostream>
#include <map>
#include <string>
#include <vector>
class String {
  std::string value;
 public:
  String() = default;
  String(const char* v): value(v ? v : "") {}
  String(const std::string& v): value(v) {}
  String(int v): value(std::to_string(v)) {}
  String(unsigned long v): value(std::to_string(v)) {}
  int length() const { return static_cast<int>(value.size()); }
  const char* c_str() const { return value.c_str(); }
  String substring(int start, int end = -1) const {
    if (start >= length()) return String();
    return String(value.substr(start, end < 0 ? std::string::npos : end - start));
  }
  int toInt() const { return std::atoi(value.c_str()); }
  bool operator==(const String& other) const { return value == other.value; }
  bool operator!=(const String& other) const { return value != other.value; }
  friend String operator+(const String& a, const String& b) { return String(a.value + b.value); }
};
struct JsonObject {
  bool present = false;
  std::string text;
  std::map<std::string, JsonObject> children;
  JsonObject() = default;
  JsonObject(const char* v): present(true), text(v) {}
  JsonObject& operator[](const char* key) { present = true; return children[key]; }
  bool containsKey(const char* key) const { return children.count(key); }
  bool isNull() const { return !present; }
  const char* operator|(const char* fallback) const { return present ? text.c_str() : fallback; }
  template<typename T> T as() const { return *this; }
};
template<int Capacity> struct StaticJsonDocument : JsonObject {};
struct DeserializationError {
  bool failed = false;
  operator bool() const { return failed; }
  const char* c_str() const { return "bad fixture"; }
};
JsonObject backendDocument;
bool badJson = false;
template<int N> DeserializationError deserializeJson(StaticJsonDocument<N>& doc, const String&) {
  static_cast<JsonObject&>(doc) = backendDocument;
  return {badJson};
}
time_t mockEpoch = 1796684767;
time_t fakeTime(time_t*) { return mockEpoch; }
#define time fakeTime
struct DateTime {
  time_t epoch = 0;
  DateTime() = default;
  DateTime(time_t v): epoch(v) {}
  time_t unixtime() const { return epoch; }
};
struct FakeRtc { DateTime now() const { return DateTime(mockEpoch - 25200); } } rtc;
struct FakeSerial {
  template<typename T> void println(const T&) {}
  template<typename... Args> void printf(const char*, Args...) {}
} Serial;
unsigned long tick = 10000;
unsigned long millis() { return tick; }
void yield() {}
void delay(unsigned long) {}
const int WL_CONNECTED = 1;
struct FakeWiFi { int connected = 1; int status() const { return connected; } } WiFi;
struct FakeServer { void handleClient() {} } server;
void connectWiFi() {}
bool httpFails = false;
const String ROOM_CODE = "RR1";
String httpGetWithRetry(const String&) { return httpFails ? String() : String("fixture"); }
const int TOKEN_EXPIRY_SECONDS = 300;
const int QR_DISPLAY_TIME = 15000;
const int DISPLAY_UPDATE_INTERVAL = 1000;
bool rtcAvailable = true;
RoomState currentState = STATE_IDLE;
ScheduleData currentSchedule, nextSchedule;
String currentQRToken, qrTokenType = "entry", teacherName, teachingSince, actualScanTime;
bool hasValidToken = false, teacherScanned = false, qrOnScreen = false;
unsigned long tokenGeneratedAt = 0, teachingStartMillis = 0, lastPollTime = 0;
unsigned long scanTime = 0, lastDisplayUpdate = 0, lastSuccessfulLoop = 0, lastQRRefreshTime = 0;
int qrCountdown = 15, scanTimeSeconds = 0;
bool shouldForceClassActive = false, shouldForcePreClass = false;
int tokenRequests = 0, scanRequests = 0;
String requestedSchedule, requestedType;
bool scanResult = false;
bool checkTeacherScanned() { ++scanRequests; return scanResult; }
bool fetchAutoToken(const String& id, const String& type) {
  ++tokenRequests;
  requestedSchedule = id;
  requestedType = type;
  currentQRToken = "fresh-token";
  qrTokenType = type;
  hasValidToken = true;
  tokenGeneratedAt = millis();
  return true;
}
void updateDisplay() {}
'''

CASES = r'''
int failures = 0, cases = 0;
void expect(bool condition, const char* message) {
  ++cases;
  if (!condition) { ++failures; std::cerr << "FAIL: " << message << "\n"; }
}
void setTime(int h, int m, int s = 0) {
  mockEpoch = 1796688000 + h * 3600 + m * 60 + s;
}
ScheduleData schedule(const char* id, const char* start, const char* end) {
  ScheduleData value;
  value.id = id; value.start_time = start; value.end_time = end;
  return value;
}
JsonObject jsonSchedule(const ScheduleData& value) {
  JsonObject json;
  json["id"] = value.id.c_str();
  json["start_time"] = value.start_time.c_str();
  json["end_time"] = value.end_time.c_str();
  return json;
}
void reset(RoomState state = STATE_TEACHING) {
  currentState = state;
  currentSchedule = schedule("old", "06:22", "07:00");
  nextSchedule = ScheduleData();
  teacherScanned = state == STATE_TEACHING;
  hasValidToken = true; currentQRToken = "stale-entry"; qrTokenType = "entry";
  tokenGeneratedAt = tick - 1000; qrCountdown = 14;
  tokenRequests = scanRequests = 0;
  shouldForceClassActive = shouldForcePreClass = false;
  httpFails = badJson = scanResult = false;
  WiFi.connected = 1;
  backendDocument = JsonObject();
  setTime(7, 6, 7);
}
void expectEnded(const char* message) {
  expect(currentState == STATE_CLASS_ENDED, message);
  expect(!hasValidToken && currentQRToken.length() == 0 && tokenGeneratedAt == 0,
         "ended schedule clears token string, validity flag and timestamp");
  expect(!qrShowable(), "ended QR is not showable");
  expect(tokenRequests == 0, "ended schedule does not request another token");
}
int main() {
  setenv("TZ", "UTC", 1); tzset();
  for (RoomState state : {STATE_TEACHING, STATE_CLASS_ACTIVE, STATE_PRE_CLASS}) {
    for (int minute : {0, 6}) {
      reset(state); setTime(7, minute, minute ? 7 : 0);
      processState();
      expectEnded("processState ends class at 07:00 and 07:06:07");
      processState();
      expectEnded("CLASS_ENDED remains ended instead of falling straight to IDLE");
    }
  }
  reset(); setTime(6, 49, 59);
  processState();
  expect(currentState == STATE_TEACHING, "teaching stays locked until H-10");
  reset(); setTime(6, 50);
  processState();
  expect(currentState == STATE_CLASS_ACTIVE && qrTokenType == "exit",
         "teaching reaches EXIT QR exactly H-10");
  reset(); setTime(6, 55);
  processState();
  expect(currentState == STATE_CLASS_ACTIVE && qrTokenType == "exit",
         "teaching stays EXIT within H-10 window");

  reset(STATE_CLASS_ACTIVE);
  expect(!qrShowable(), "stale valid flag cannot display QR after schedule end");
  reset(STATE_CLASS_ACTIVE); setTime(6, 30); tokenGeneratedAt = tick - 301000UL;
  expect(!qrShowable(), "valid flag cannot bypass token expiry");
  reset(STATE_IDLE); setTime(6, 30);
  expect(!qrShowable(), "non-QR states fail closed with a residual token");
  reset(STATE_CLASS_ACTIVE); setTime(6, 30); currentSchedule.end_time = "";
  expect(!qrShowable(), "missing schedule end fails closed");

  reset(STATE_IDLE); nextSchedule = currentSchedule;
  checkTimeBasedTransition();
  expect(!shouldForceClassActive && !shouldForcePreClass, "expired next schedule cannot be forced active");
  reset(STATE_IDLE); nextSchedule = schedule("new", "08:00", "09:00"); setTime(8, 0);
  checkTimeBasedTransition();
  expect(shouldForceClassActive, "valid next schedule can start");

  reset(STATE_CLASS_ACTIVE);
  backendDocument["state"] = "CLASS_ACTIVE";
  backendDocument["current_schedule"] = jsonSchedule(currentSchedule);
  expect(fetchRoomState(), "room-state fixture fetch succeeds");
  expectEnded("stale backend CLASS_ACTIVE cannot resurrect ended schedule");
  reset(STATE_IDLE);
  backendDocument["state"] = "IDLE";
  backendDocument["next_schedule"] = jsonSchedule(currentSchedule);
  fetchRoomState();
  expect(currentState != STATE_CLASS_ACTIVE, "fetch cannot promote expired next schedule");

  reset(); WiFi.connected = 0;
  lastPollTime = tick; lastDisplayUpdate = tick;
  loop();
  expectEnded("loop enforces schedule end offline without waiting for poll");
  reset(STATE_CLASS_ACTIVE); httpFails = true;
  lastPollTime = tick - 5000; lastDisplayUpdate = tick;
  loop();
  expectEnded("failed room poll cannot leave expired ENTRY visible");
  reset(STATE_IDLE); nextSchedule = currentSchedule;
  shouldForceClassActive = true; lastPollTime = tick;
  loop();
  expect(currentState != STATE_CLASS_ACTIVE, "loop revalidates stale force flags");

  std::cout << (cases - failures) << "/" << cases << " checks passed\n";
  return failures ? 1 : 0;
}
'''


def build_harness(source: str, out_dir: Path) -> Path:
    enum_match = re.search(r"enum RoomState\s*\{[\s\S]*?\};", source)
    struct_match = re.search(r"struct ScheduleData\s*\{[\s\S]*?\};", source)
    assert enum_match is not None and struct_match is not None
    enum, struct = enum_match[0], struct_match[0]
    includes, support = SUPPORT.split("class String", 1)
    support = "class String" + support
    # Types must precede fake globals but String must precede ScheduleData.
    split = support.index("struct JsonObject")
    preamble = includes + support[:split] + enum + "\n" + struct + "\n" + support[split:]
    helpers = ["parseScheduleData", "timeStringToMinutes", "currentMinutesOfDay",
               "scheduleHasEnded", "scheduleWindowOpen"]
    optional = ["clearQRToken", "enforceScheduleEnd"]
    helpers += [name for name in optional if re.search(r"^(?:void|bool) " + name + r"\(", source, re.M)]
    names = helpers + ["qrShowable", "fetchRoomState", "processState", "checkTimeBasedTransition", "loop"]
    definitions = "\n\n".join(function_body(source, name) for name in names)
    path = out_dir / "state_machine_endguard.cpp"
    path.write_text(preamble + "\n" + definitions + "\n" + CASES)
    return path


def test_state_machine_endguard_regression(tmp_path):
    harness = build_harness(FIRMWARE.read_text(), tmp_path)
    binary = tmp_path / "state_machine_endguard"
    command = ["g++", "-std=c++17", "-Wall", "-Wextra", "-Werror", str(harness), "-o", str(binary)]
    compiled = subprocess.run(command, capture_output=True, text=True)
    assert compiled.returncode == 0, compiled.stdout + compiled.stderr
    run = subprocess.run([str(binary)], capture_output=True, text=True)
    print(run.stdout, end="")
    assert run.returncode == 0, run.stdout + run.stderr
