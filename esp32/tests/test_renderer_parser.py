import subprocess
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]
FIRMWARE = ROOT / "esp32_firmware_final" / "main.cpp"


def extract_function(source: str, name: str) -> str:
    marker = source.find(name + "(")
    if marker < 0:
        raise AssertionError(f"production function {name} is missing")
    open_brace = source.find("{", marker)
    if open_brace < 0:
        raise AssertionError(f"production function {name} has no body")
    depth = 0
    in_string = None
    escaped = False
    in_line_comment = False
    in_block_comment = False
    i = open_brace
    while i < len(source):
        char = source[i]
        next_char = source[i + 1] if i + 1 < len(source) else ""
        if in_line_comment:
            if char == "\n":
                in_line_comment = False
        elif in_block_comment:
            if char == "*" and next_char == "/":
                in_block_comment = False
                i += 1
        elif in_string:
            if escaped:
                escaped = False
            elif char == "\\":
                escaped = True
            elif char == in_string:
                in_string = None
        elif char == "/" and next_char == "/":
            in_line_comment = True
            i += 1
        elif char == "/" and next_char == "*":
            in_block_comment = True
            i += 1
        elif char in ('"', "'"):
            in_string = char
        elif char == "{":
            depth += 1
        elif char == "}":
            depth -= 1
            if depth == 0:
                return source[marker - source.rfind("\n", 0, marker) + source.rfind("\n", 0, marker) + 1:i + 1]
        i += 1
    raise AssertionError(f"production function {name} is unbalanced")


def function_block(source: str, name: str) -> str:
    marker = source.find(name + "(")
    if marker < 0:
        raise AssertionError(f"production function {name} is missing")
    line_start = source.rfind("\n", 0, marker) + 1
    open_brace = source.find("{", marker)
    depth = 0
    in_string = None
    escaped = False
    in_line_comment = False
    in_block_comment = False
    i = open_brace
    while i < len(source):
        char = source[i]
        next_char = source[i + 1] if i + 1 < len(source) else ""
        if in_line_comment:
            if char == "\n":
                in_line_comment = False
        elif in_block_comment:
            if char == "*" and next_char == "/":
                in_block_comment = False
                i += 1
        elif in_string:
            if escaped:
                escaped = False
            elif char == "\\":
                escaped = True
            elif char == in_string:
                in_string = None
        elif char == "/" and next_char == "/":
            in_line_comment = True
            i += 1
        elif char == "/" and next_char == "*":
            in_block_comment = True
            i += 1
        elif char in ('"', "'"):
            in_string = char
        elif char == "{":
            depth += 1
        elif char == "}":
            depth -= 1
            if depth == 0:
                return source[line_start:i + 1]
        i += 1
    raise AssertionError(f"production function {name} is unbalanced")


def build_harness(source: str, out_dir: Path) -> Path:
    required = [
        "parseScheduleData",
        "fitText",
        "drawStringCenter",
        "qrShowable",
        "drawEspQRCode",
        "drawQRCode",
        "drawQRDynamic",
        "displayFooter",
        "displayClassActive",
        "updateDisplay",
    ]
    functions = "\n\n".join(function_block(source, name) for name in required)
    harness = f'''#include <algorithm>
#include <cassert>
#include <cstring>
#include <iostream>
#include <map>
#include <string>
#include <vector>

using std::max;
using std::min;
using uint16_t = unsigned short;

class String {{
 public:
  String() = default;
  String(const char* value) : value_(value ? value : "") {{}}
  String(const std::string& value) : value_(value) {{}}
  String(int value) : value_(std::to_string(value)) {{}}
  String(unsigned long value) : value_(std::to_string(value)) {{}}
  int length() const {{ return static_cast<int>(value_.size()); }}
  const char* c_str() const {{ return value_.c_str(); }}
  String substring(int start, int end = -1) const {{
    if (start < 0) start = 0;
    if (start >= length()) return String();
    int count = end < 0 ? length() - start : end - start;
    if (count < 0) return String();
    return String(value_.substr(static_cast<size_t>(start), static_cast<size_t>(count)));
  }}
  int toInt() const {{
    try {{ return std::stoi(value_); }} catch (...) {{ return 0; }}
  }}
  String& operator=(const char* value) {{ value_ = value ? value : ""; return *this; }}
  String& operator+=(const String& other) {{ value_ += other.value_; return *this; }}
  bool operator==(const String& other) const {{ return value_ == other.value_; }}
  bool operator!=(const String& other) const {{ return value_ != other.value_; }}
 private:
  std::string value_;
  friend String operator+(String left, const String& right);
  friend std::ostream& operator<<(std::ostream& out, const String& value);
}};

String operator+(String left, const String& right) {{ left += right; return left; }}
String operator+(const char* left, const String& right) {{ return String(left) + right; }}
std::ostream& operator<<(std::ostream& out, const String& value) {{ return out << value.value_; }}

struct JsonValue {{
  std::string value;
  bool present = false;
  operator String() const {{ return present ? String(value) : String(); }}
  String operator|(const char* fallback) const {{ return present ? String(value) : String(fallback); }}
}};

struct JsonObject {{
  std::map<std::string, JsonValue> fields;
  JsonValue operator[](const char* key) const {{
    auto found = fields.find(key);
    return found == fields.end() ? JsonValue{{}} : found->second;
  }}
}};

struct ScheduleData {{
  String id;
  String subject_name;
  String teacher_name;
  String grade_name;
  String start_time;
  String end_time;
}};

enum RoomState {{ STATE_IDLE, STATE_PRE_CLASS, STATE_CLASS_ACTIVE, STATE_CLASS_ENDED, STATE_TEACHER_ABSENT, STATE_EARLY_REQUEST, STATE_TEACHING }};
const int SCREEN_WIDTH = 320;
const int SCREEN_HEIGHT = 240;
const int HEADER_H = 30;
const int FOOTER_H = 24;
const int ILI9341_BLACK = 0;
const int ILI9341_WHITE = 1;
const int ILI9341_BLUE = 2;
const int ILI9341_GREEN = 3;
const int ILI9341_ORANGE = 4;
const int ILI9341_RED = 5;
const int COLOR_BG = ILI9341_BLACK;
const int COLOR_FG = ILI9341_WHITE;
const int COLOR_BAR = ILI9341_BLUE;
const int COLOR_OK = ILI9341_GREEN;
const int COLOR_WARN = ILI9341_ORANGE;
const int COLOR_ERR = ILI9341_RED;
const int TOKEN_EXPIRY_SECONDS = 300;
const String ROOM_CODE = String("RR1");

struct Rect {{ int x; int y; int w; int h; int color; }};
struct FakeTft {{
  std::vector<String> printed;
  std::vector<Rect> rects;
  int fill_screen_count = 0;
  int text_size = 1;
  void reset() {{ printed.clear(); rects.clear(); fill_screen_count = 0; }}
  void fillScreen(int color) {{ (void)color; fill_screen_count++; }}
  void fillRect(int x, int y, int w, int h, int color) {{ rects.push_back({{x, y, w, h, color}}); }}
  void setTextColor(int color) {{ (void)color; }}
  void setTextSize(int size) {{ text_size = size; }}
  void setCursor(int x, int y) {{ (void)x; (void)y; }}
  void print(const String& value) {{ printed.push_back(value); }}
  void print(const char* value) {{ printed.push_back(String(value)); }}
  void getTextBounds(const String& value, int, int, int16_t* x, int16_t* y, uint16_t* w, uint16_t* h) {{
    *x = 0; *y = 0; *w = static_cast<uint16_t>(value.length() * 6 * text_size); *h = static_cast<uint16_t>(8 * text_size);
  }}
}};
FakeTft tft;

RoomState currentState = STATE_CLASS_ACTIVE;
ScheduleData currentSchedule;
ScheduleData nextSchedule;
String currentQRToken;
String qrTokenType = String("entry");
unsigned long tokenGeneratedAt = 0;
bool hasValidToken = true;
int qrCountdown = 10;
bool rtcAvailable = false;
bool teacherScanned = false;
String lastScreenSig;
int qrPanelX = 0;
bool qrOnScreen = false;
int qrAreaX = 0;
int qrAreaY = 0;
int qrAreaW = 0;
int qrAreaH = 0;
int* qrUsedPx = nullptr;

struct FakeQr {{ int size; }};
using esp_qrcode_handle_t = FakeQr*;
typedef void (*qr_display_func_t)(esp_qrcode_handle_t);
struct esp_qrcode_config_t {{ qr_display_func_t display_func; int max_qrcode_version; int qrcode_ecc_level; }};
using esp_err_t = int;
const int ESP_OK = 0;
const int ESP_QRCODE_ECC_LOW = 0;
int observed_qr_version = 0;
int esp_qrcode_get_size(esp_qrcode_handle_t qr) {{ return qr->size; }}
bool esp_qrcode_get_module(esp_qrcode_handle_t qr, int x, int y) {{
  return x == 0 || y == 0 || x == qr->size - 1 || y == qr->size - 1 || ((x + y) % 11 == 0);
}}
esp_err_t esp_qrcode_generate(const esp_qrcode_config_t* config, const char*) {{
  observed_qr_version = config->max_qrcode_version;
  FakeQr qr{{37}};
  config->display_func(&qr);
  return ESP_OK;
}}

struct FakeSerial {{
  template <typename T> void println(const T&) {{}}
}};
FakeSerial Serial;
unsigned long millis() {{ return 0; }}
void yield() {{}}
String getCurrentTimeStr() {{ return String("12:34:56"); }}
void displayIdle() {{}}
void displayPreClass() {{}}
void displayTeaching() {{}}
void displayClassEnded() {{}}
void displayTeacherAbsent() {{}}

{functions}

JsonValue value(const char* text) {{ return JsonValue{{text, true}}; }}

std::string printed_text() {{
  std::string result;
  for (const String& item : tft.printed) result += item.c_str();
  return result;
}}

void require(bool condition, const char* message) {{
  if (!condition) {{ std::cerr << message << "\\n"; std::exit(1); }}
}}

int main() {{
  JsonObject current{{{{
    {{"id", value("current-1")}}, {{"subject_name", value("Physics")}},
    {{"teacher_name", value("Dr. Ada")}}, {{"grade_name", value("XII RPL 1")}},
    {{"start_time", value("08:00")}}, {{"end_time", value("09:30")}}
  }}}};
  JsonObject next{{{{
    {{"id", value("next-2")}}, {{"subject_name", value("Networks")}},
    {{"teacher_name", value("Mr. Turing")}}, {{"grade_name", value("XI TKJ")}},
    {{"start_time", value("10:00")}}, {{"end_time", value("11:30")}}
  }}}};
  parseScheduleData(current, currentSchedule);
  parseScheduleData(next, nextSchedule);
  require(currentSchedule.teacher_name == String("Dr. Ada"), "current teacher was not parsed");
  require(currentSchedule.grade_name == String("XII RPL 1"), "current grade was not parsed");
  require(nextSchedule.teacher_name == String("Mr. Turing"), "next teacher was not parsed");
  require(nextSchedule.grade_name == String("XI TKJ"), "next grade was not parsed");
  require(nextSchedule.end_time == String("11:30"), "next end time was not parsed");

  currentQRToken = String("entry-token");
  tft.reset();
  displayClassActive();
  std::string first = printed_text();
  require(first.find("Room: RR1") != std::string::npos, "room metadata missing from active QR panel");
  require(first.find("Guru: Dr. Ada") != std::string::npos, "teacher metadata missing from active QR panel");
  require(first.find("Mapel: Physics") != std::string::npos, "subject metadata missing from active QR panel");
  require(first.find("Kelas: XII RPL 1") != std::string::npos, "grade metadata missing from active QR panel");
  require(observed_qr_version == 5, "QR version ceiling changed unexpectedly");
  require(qrPanelX >= 214, "metadata panel overlaps reserved QR area");
  for (const Rect& rect : tft.rects) {{
    require(rect.x >= 0 && rect.y >= 0 && rect.x + rect.w <= SCREEN_WIDTH && rect.y + rect.h <= SCREEN_HEIGHT, "renderer wrote outside TFT bounds");
  }}

  int first_repaints = tft.fill_screen_count;
  currentSchedule.teacher_name = String("Prof. Lovelace");
  tft.reset();
  updateDisplay();
  require(tft.fill_screen_count > 0, "metadata change did not repaint the active panel");
  require(printed_text().find("Prof. Lovelace") != std::string::npos, "repaint did not draw updated teacher");
  require(tft.fill_screen_count >= first_repaints, "invalid repaint accounting");
  std::cout << "renderer/parser regression passed\\n";
}}
'''
    harness_path = out_dir / "renderer_parser_harness.cpp"
    harness_path.write_text(harness)
    return harness_path


def test_renderer_and_parser_regression(tmp_path):
    source = FIRMWARE.read_text()
    harness = build_harness(source, tmp_path)
    binary = tmp_path / "renderer_parser_harness"
    compile_result = subprocess.run(
        ["g++", "-std=c++17", "-Wall", "-Wextra", "-Werror", str(harness), "-o", str(binary)],
        capture_output=True,
        text=True,
    )
    assert compile_result.returncode == 0, compile_result.stderr
    run_result = subprocess.run([str(binary)], capture_output=True, text=True)
    assert run_result.returncode == 0, run_result.stderr + run_result.stdout
    assert run_result.stdout.strip() == "renderer/parser regression passed"
